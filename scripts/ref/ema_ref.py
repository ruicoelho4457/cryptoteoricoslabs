#!/usr/bin/env python3
"""
Referência INDEPENDENTE das EMA do Pine (`ema(close, n)`), de duas formas que não partilham código com a implementação TypeScript:
  1) a recursão literal do Pine:  sum := na(sum[1]) ? src : alpha * src + (1 - alpha) * nz(sum[1]),  alpha = 2 / (length + 1)
  2) a forma fechada (sem recursão):  ema_t = alpha × Σ_{k=0}^{t-1} (1 − alpha)^k × c_{t−k}  +  (1 − alpha)^t × c_0
O script confirma que as duas coincidem antes de escrever test/fixtures/ema.json.  Uso: python3 scripts/ref/ema_ref.py
"""
import json, sys, urllib.request

def nz(x, y=0.0): return y if x is None else x

def ema_recursive(src, length):
    alpha = 2.0 / (length + 1)
    out = []
    for i, x in enumerate(src):
        prev = out[i - 1] if i > 0 else None
        out.append(x if prev is None else alpha * x + (1 - alpha) * nz(prev))
    return out

def ema_closed_form(src, length):
    alpha = 2.0 / (length + 1); beta = 1 - alpha
    out = []
    for t in range(len(src)):
        s = sum(beta ** k * src[t - k] for k in range(t))      # k = 0 … t-1
        out.append(alpha * s + beta ** t * src[0])
    return out

def klines(url):
    with urllib.request.urlopen(url, timeout=30) as r: rows = json.load(r)
    return [{'t': int(k[0]), 'o': float(k[1]), 'h': float(k[2]), 'l': float(k[3]), 'c': float(k[4]), 'v': float(k[5])} for k in rows[:-1]]

DEFAULTS = {f'p{i+1}': v for i, v in enumerate([20, 50, 100, 200, 9, 21])}
DEFAULTS.update({f's{i+1}': i < 4 for i in range(6)})
CONFIGS = [
    {},                                                                        # 20/50/100/200, como o script
    {'p1': 9, 'p2': 21, 'p3': 55, 'p4': 89, 's5': True, 'p5': 144, 's6': True, 'p6': 233},
    {'p1': 1, 'p2': 2, 'p3': 3, 'p4': 500, 's5': True, 'p5': 1000, 's6': True, 'p6': 7},
    {'s1': False, 's3': False, 'p2': 34, 'p4': 144},
]
if __name__ == '__main__':
    sets = {
        'BTCUSDT_1h': klines('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=401'),
        'NEARUSDT_5m': klines('https://api.binance.com/api/v3/klines?symbol=NEARUSDT&interval=5m&limit=401'),
        'SHIBUSDT_15m': klines('https://api.binance.com/api/v3/klines?symbol=SHIBUSDT&interval=15m&limit=401'),
        'BTCUSDT_1d': klines('https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&limit=401'),
    }
    out = {}; worst = 0.0
    for name, bars in sets.items():
        closes = [b['c'] for b in bars]; cases = []
        for over in CONFIGS:
            p = dict(DEFAULTS); p.update(over)
            lines = []
            for i in range(6):
                rec = ema_recursive(closes, p[f'p{i+1}'])
                if len(closes) <= 450:                               # forma fechada: O(n²), só nas séries curtas
                    cf = ema_closed_form(closes, p[f'p{i+1}'])
                    worst = max(worst, max(abs(a - b) / max(1.0, abs(a)) for a, b in zip(rec, cf)))
                lines.append(rec if p[f's{i+1}'] else None)
            cases.append({'params': p, 'expected': lines})
        out[name] = {'bars': bars, 'cases': cases}
    print('maior diferença relativa entre a recursão e a forma fechada:', worst, file=sys.stderr)
    assert worst < 1e-9, 'a recursão e a forma fechada divergem'
    json.dump(out, open('test/fixtures/ema.json', 'w'))
