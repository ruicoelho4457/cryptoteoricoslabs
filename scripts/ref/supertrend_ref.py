#!/usr/bin/env python3
"""
Referência INDEPENDENTE do Supertrend: tradução literal, vela a vela, do script Pine v4 (séries com índice, `na` = None, nz/max/min/comparações
com na como no Pine). Não partilha código nem estrutura com a implementação TypeScript: serve para gerar os valores esperados dos testes.
Uso: python3 scripts/ref/supertrend_ref.py   (descarrega velas reais da Binance e escreve test/fixtures/supertrend.json)
"""
import json, sys, urllib.request

def nz(x, y=0.0): return y if x is None else x
def gt(a, b): return a is not None and b is not None and a > b      # comparações com na são falsas
def lt(a, b): return a is not None and b is not None and a < b
def pmax(a, b): return None if a is None or b is None else max(a, b)
def pmin(a, b): return None if a is None or b is None else min(a, b)

def src_of(o, h, l, c, name):
    return {'hl2': (h + l) / 2, 'close': c, 'open': o, 'high': h, 'low': l, 'hlc3': (h + l + c) / 3, 'ohlc4': (o + h + l + c) / 4}[name]

def tr_series(H, L, C, handle_na):
    out = []
    for i in range(len(C)):
        if i == 0:
            out.append(H[i] - L[i] if handle_na else None)     # tr(true) vs variável `tr`
        else:
            out.append(max(H[i] - L[i], abs(H[i] - C[i - 1]), abs(L[i] - C[i - 1])))
    return out

def sma_series(x, n):
    out = []
    for i in range(len(x)):
        w = x[max(0, i - n + 1): i + 1]
        out.append(sum(w) / n if len(w) == n and all(v is not None for v in w) else None)
    return out

def rma_series(x, n):
    out = []; alpha = 1.0 / n
    smas = sma_series(x, n)
    for i in range(len(x)):
        prev = out[i - 1] if i > 0 else None
        out.append(smas[i] if prev is None else alpha * x[i] + (1 - alpha) * nz(prev))
    return out

def supertrend(bars, period, mult, source, change_atr):
    O = [b['o'] for b in bars]; H = [b['h'] for b in bars]; L = [b['l'] for b in bars]; C = [b['c'] for b in bars]
    atr_rma = rma_series(tr_series(H, L, C, True), period)
    atr_sma = sma_series(tr_series(H, L, C, False), period)
    n = len(bars)
    up = [None] * n; dn = [None] * n; trend = [None] * n; res = []
    for i in range(n):
        atr = atr_rma[i] if change_atr else atr_sma[i]
        s = src_of(O[i], H[i], L[i], C[i], source)
        u = None if atr is None else s - mult * atr
        d = None if atr is None else s + mult * atr
        u1 = nz(up[i - 1] if i > 0 else None, u)
        d1 = nz(dn[i - 1] if i > 0 else None, d)
        c1 = C[i - 1] if i > 0 else None
        u = pmax(u, u1) if gt(c1, u1) else u
        d = pmin(d, d1) if lt(c1, d1) else d
        up[i] = u; dn[i] = d
        t = 1
        t = nz(trend[i - 1] if i > 0 else None, t)
        t = 1 if (t == -1 and gt(C[i], d1)) else (-1 if (t == 1 and lt(C[i], u1)) else t)
        trend[i] = t
        tp = trend[i - 1] if i > 0 else None
        res.append({'up': u, 'dn': d, 'atr': atr, 'trend': t, 'line': (u if t == 1 else d),
                    'buy': t == 1 and tp == -1, 'sell': t == -1 and tp == 1})
    return res

def klines(url):
    with urllib.request.urlopen(url, timeout=20) as r: rows = json.load(r)
    return [{'t': int(k[0]), 'o': float(k[1]), 'h': float(k[2]), 'l': float(k[3]), 'c': float(k[4]), 'v': float(k[5])} for k in rows[:-1]]  # sem a vela em formação

CONFIGS = [
    {'period': 10, 'multiplier': 3.0, 'source': 'hl2', 'rmaAtr': True},
    {'period': 10, 'multiplier': 3.0, 'source': 'hl2', 'rmaAtr': False},
    {'period': 7, 'multiplier': 2.0, 'source': 'close', 'rmaAtr': True},
    {'period': 21, 'multiplier': 1.5, 'source': 'ohlc4', 'rmaAtr': False},
    {'period': 1, 'multiplier': 0.5, 'source': 'hlc3', 'rmaAtr': True},
]

if __name__ == '__main__':
    sets = {
        'BTCUSDT_1h': klines('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=401'),
        'NEARUSDT_5m': klines('https://api.binance.com/api/v3/klines?symbol=NEARUSDT&interval=5m&limit=401'),
        'SHIBUSDT_15m': klines('https://api.binance.com/api/v3/klines?symbol=SHIBUSDT&interval=15m&limit=401'),
    }
    out = {}
    for name, bars in sets.items():
        out[name] = {'bars': bars, 'cases': [{'params': c, 'expected': supertrend(bars, c['period'], c['multiplier'], c['source'], c['rmaAtr'])} for c in CONFIGS]}
        flips = sum(1 for r in out[name]['cases'][0]['expected'] if r['buy'] or r['sell'])
        print(name, len(bars), 'velas;', flips, 'viragens na config 1', file=sys.stderr)
    json.dump(out, open('test/fixtures/supertrend.json', 'w'))
