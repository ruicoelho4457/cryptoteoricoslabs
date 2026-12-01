#!/usr/bin/env python3
"""
Referência INDEPENDENTE do «UT Bot Alerts» (Pine v4): tradução literal, vela a vela, com séries indexadas, `na` = None e os `iff` aninhados do script.
Não partilha código nem estrutura com a implementação TypeScript. Uso: python3 scripts/ref/utbot_ref.py  (escreve test/fixtures/utbot.json)
"""
import json, sys, urllib.request
sys.path.insert(0, __import__('os').path.dirname(__file__))
from supertrend_ref import rma_series, tr_series

def nz(x, y=0.0): return y if x is None else x
def gt(a, b): return a is not None and b is not None and a > b
def lt(a, b): return a is not None and b is not None and a < b
def le(a, b): return a is not None and b is not None and a <= b
def pmax(a, b): return None if a is None or b is None else max(a, b)
def pmin(a, b): return None if a is None or b is None else min(a, b)
def sub(a, b): return None if a is None or b is None else a - b
def add(a, b): return None if a is None or b is None else a + b

def ut_bot(bars, a, c, h):
    O = [b['o'] for b in bars]; H = [b['h'] for b in bars]; L = [b['l'] for b in bars]; C = [b['c'] for b in bars]
    n = len(bars)
    xATR = rma_series(tr_series(H, L, C, True), c)                  # atr(c)
    nLoss = [None if x is None else a * x for x in xATR]
    src = [((O[i] + H[i] + L[i] + C[i]) / 4 if h else C[i]) for i in range(n)]   # fecho da vela Heikin Ashi = ohlc4 da vela normal
    stop = [None] * n; pos = [0] * n; out = []
    for i in range(n):
        p = stop[i - 1] if i > 0 else None
        pnz = nz(p, 0.0)
        s = src[i]; s1 = src[i - 1] if i > 0 else None
        # xATRTrailingStop := iff(src > nz(prev,0) and src[1] > nz(prev,0), max(nz(prev), src - nLoss),
        #                     iff(src < nz(prev,0) and src[1] < nz(prev,0), min(nz(prev), src + nLoss),
        #                     iff(src > nz(prev,0), src - nLoss, src + nLoss)))
        if gt(s, pnz) and gt(s1, pnz): stop[i] = pmax(nz(p), sub(s, nLoss[i]))
        elif lt(s, pnz) and lt(s1, pnz): stop[i] = pmin(nz(p), add(s, nLoss[i]))
        elif gt(s, pnz): stop[i] = sub(s, nLoss[i])
        else: stop[i] = add(s, nLoss[i])
        # pos := iff(src[1] < nz(stop[1],0) and src > nz(stop[1],0), 1, iff(src[1] > nz(stop[1],0) and src < nz(stop[1],0), -1, nz(pos[1], 0)))
        if lt(s1, pnz) and gt(s, pnz): pos[i] = 1
        elif gt(s1, pnz) and lt(s, pnz): pos[i] = -1
        else: pos[i] = nz(pos[i - 1] if i > 0 else None, 0)
        # ema(src, 1) = src;  above = crossover(ema, stop);  below = crossover(stop, ema)
        ema, ema1 = s, s1
        above = gt(ema, stop[i]) and le(ema1, p)
        below = gt(stop[i], ema) and le(p, ema1)
        buy = gt(s, stop[i]) and above
        sell = lt(s, stop[i]) and below
        out.append({'src': s, 'atr': xATR[i], 'stop': stop[i], 'pos': pos[i], 'buy': bool(buy), 'sell': bool(sell), 'barBuy': bool(gt(s, stop[i])), 'barSell': bool(lt(s, stop[i]))})
    return out

def klines(url):
    with urllib.request.urlopen(url, timeout=30) as r: rows = json.load(r)
    return [{'t': int(k[0]), 'o': float(k[1]), 'h': float(k[2]), 'l': float(k[3]), 'c': float(k[4]), 'v': float(k[5])} for k in rows[:-1]]

CONFIGS = [
    {'keyValue': 1, 'atrPeriod': 10, 'heikinAshi': False},
    {'keyValue': 2, 'atrPeriod': 10, 'heikinAshi': False},
    {'keyValue': 1, 'atrPeriod': 10, 'heikinAshi': True},
    {'keyValue': 3, 'atrPeriod': 20, 'heikinAshi': True},
    {'keyValue': 1, 'atrPeriod': 1, 'heikinAshi': False},
    {'keyValue': 5, 'atrPeriod': 5, 'heikinAshi': False},
]
if __name__ == '__main__':
    sets = {
        'BTCUSDT_1h': klines('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=401'),
        'NEARUSDT_5m': klines('https://api.binance.com/api/v3/klines?symbol=NEARUSDT&interval=5m&limit=401'),
        'SHIBUSDT_15m': klines('https://api.binance.com/api/v3/klines?symbol=SHIBUSDT&interval=15m&limit=401'),
        'BTCUSDT_1d': klines('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=401'),
    }
    out = {}
    for name, bars in sets.items():
        out[name] = {'bars': bars, 'cases': [{'params': c, 'expected': ut_bot(bars, c['keyValue'], c['atrPeriod'], c['heikinAshi'])} for c in CONFIGS]}
        e = out[name]['cases'][0]['expected']
        print(name, len(bars), 'velas;', sum(1 for r in e if r['buy']), 'buy,', sum(1 for r in e if r['sell']), 'sell (config 1)', file=sys.stderr)
    json.dump(out, open('test/fixtures/utbot.json', 'w'))
