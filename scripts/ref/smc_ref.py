#!/usr/bin/env python3
"""
Referência INDEPENDENTE do indicador «SMC Crypto | Perfis e Correcoes» (Pine v5, derivado da LuxAlgo — CC BY-NC-SA 4.0):
tradução literal, vela a vela, do script (séries com índice, na = None, sem partilhar código com a implementação TypeScript).
Gera test/fixtures/smc.json com velas reais da Binance + os resultados esperados (eventos, order blocks por vela, FVG, extremos).
Uso: python3 scripts/ref/smc_ref.py
"""
import json, math, sys, urllib.request
sys.path.insert(0, __import__('os').path.dirname(__file__))
from supertrend_ref import rma_series, tr_series

BULL, BEAR = 1, -1
TF_SEC = {'1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800, '1M': 2628000}

def rnd(x): return int(math.floor(x + 0.5))

# ---------------------------------------------------------------- configuração efetiva (bloco "switch" do Pine)
def effective(inp, tf):
    auto = {'5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1D', '1w': '1W', '1M': '1M'}.get(tf, 'Manual')
    active = auto if inp['profile'] == 'Auto' else inp['profile']
    manual = active == 'Manual'
    ptf = {'5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1D': '1d', '1W': '1w', '1M': '1M'}.get(active)
    matches = manual or TF_SEC[ptf] == TF_SEC[tf]
    slow = active in ('1W', '1M')
    swing = {'5m': 50, '15m': 40, '1h': 30, '4h': 25, '1D': 20, '1W': 10, '1M': 10}.get(active, 20)
    intraday = TF_SEC[tf] < 86400
    M = lambda k, preset: inp[k] if manual else preset
    return {
        'profile': active, 'manual': manual, 'operational': matches,
        'swingLen': inp['swingsLength'] if manual else swing, 'internalLen': inp['internalLength'] if manual else 5, 'atrLen': inp['atrLength'] if manual else 200,
        'showInternals': M('showInternals', not slow), 'internalBull': M('internalBull', 'CHoCH'), 'internalBear': M('internalBear', 'CHoCH'), 'confluence': M('confluence', False),
        'showStructure': M('showStructure', True), 'swingBull': M('swingBull', 'All'), 'swingBear': M('swingBear', 'All'), 'showSwings': M('showSwings', False), 'showHighLow': M('showHighLow', True),
        'showInternalOB': M('showInternalOB', False), 'internalOBCount': M('internalOBCount', 3), 'showSwingOB': M('showSwingOB', True), 'swingOBCount': M('swingOBCount', 3),
        'obFilter': inp['obFilter'] if manual else ('Range' if slow else 'Atr'), 'obMitigation': M('obMitigation', 'Close'),
        'showEQ': M('showEQ', not slow), 'eqLen': M('eqLength', 3), 'eqThreshold': M('eqThreshold', 0.1),
        'showFVG': M('showFVG', False), 'fvgAuto': M('fvgAuto', True), 'fvgExtend': M('fvgExtend', 5),
        'showDaily': M('showDaily', intraday), 'showWeekly': M('showWeekly', not slow), 'showMonthly': M('showMonthly', active in ('1D', '1W')), 'showPD': M('showPD', False),
    }

class Piv:
    def __init__(self): self.cur = None; self.last = None; self.crossed = False; self.t = 0; self.idx = 0

def run(bars, inp, tf):
    E = effective(inp, tf)
    n = len(bars)
    O = [b['o'] for b in bars]; H = [b['h'] for b in bars]; L = [b['l'] for b in bars]; C = [b['c'] for b in bars]; T = [b['t'] for b in bars]
    out = {'eff': E, 'events': [], 'trace': []}
    if True:
        tr = tr_series(H, L, C, True)
        atr = rma_series(tr, E['atrLen'])                       # ta.atr(atrLength)
        cum_tr = 0.0
        # buffers de order blocks
        ph, pl, pt = [], [], []
        legv = {'swing': 0, 'internal': 0, 'equal': 0}
        legprev = {'swing': None, 'internal': None, 'equal': None}
        swingHigh, swingLow, internalHigh, internalLow, equalHigh, equalLow = Piv(), Piv(), Piv(), Piv(), Piv(), Piv()
        swingBias = 0; internalBias = 0
        trailing = {'top': None, 'bottom': None, 'barTime': None, 'barIndex': None, 'lastTopTime': None, 'lastBottomTime': None}
        swingOB, internalOB, fvgs = [], [], []
        cross_hist = {}      # séries dos argumentos de ta.crossover/crossunder
        cum_body = 0.0; body_series = []

        def highest(i, size):
            return None if i < size - 1 else max(H[i - size + 1:i + 1])
        def lowest(i, size):
            return None if i < size - 1 else min(L[i - size + 1:i + 1])
        def leg(i, size, name):
            hs = H[i - size] if i - size >= 0 else None
            ls = L[i - size] if i - size >= 0 else None
            hh = highest(i, size); ll = lowest(i, size)
            newLegHigh = hs is not None and hh is not None and hs > hh
            newLegLow = ls is not None and ll is not None and ls < ll
            if newLegHigh: legv[name] = 0
            elif newLegLow: legv[name] = 1
            return legv[name]

        def getCurrentStructure(i, size, change, equalHighLow=False, internal=False):
            if change is None or change == 0 or not E['operational']: return
            pivotLow = change > 0
            if pivotLow:
                p = equalLow if equalHighLow else internalLow if internal else swingLow
                if equalHighLow and atr[i] is not None and p.cur is not None and abs(p.cur - L[i - size]) < E['eqThreshold'] * atr[i]:
                    out['events'].append({'k': 'eq', 'high': False, 't0': p.t, 'p0': p.cur, 't1': T[i - size], 'p1': L[i - size], 'labelIdx': rnd(0.5 * (p.idx + i - size))})
                p.last = p.cur; p.cur = L[i - size]; p.crossed = False; p.t = T[i - size]; p.idx = i - size
                if not equalHighLow and not internal:
                    trailing['bottom'] = p.cur; trailing['barTime'] = p.t; trailing['barIndex'] = p.idx; trailing['lastBottomTime'] = p.t
                if E['showSwings'] and not internal and not equalHighLow:
                    out['events'].append({'k': 'swing', 'kind': 'LL' if (p.last is not None and p.cur < p.last) else 'HL', 't': p.t, 'level': p.cur})
            else:
                p = equalHigh if equalHighLow else internalHigh if internal else swingHigh
                if equalHighLow and atr[i] is not None and p.cur is not None and abs(p.cur - H[i - size]) < E['eqThreshold'] * atr[i]:
                    out['events'].append({'k': 'eq', 'high': True, 't0': p.t, 'p0': p.cur, 't1': T[i - size], 'p1': H[i - size], 'labelIdx': rnd(0.5 * (p.idx + i - size))})
                p.last = p.cur; p.cur = H[i - size]; p.crossed = False; p.t = T[i - size]; p.idx = i - size
                if not equalHighLow and not internal:
                    trailing['top'] = p.cur; trailing['barTime'] = p.t; trailing['barIndex'] = p.idx; trailing['lastTopTime'] = p.t
                if E['showSwings'] and not internal and not equalHighLow:
                    out['events'].append({'k': 'swing', 'kind': 'HH' if (p.last is not None and p.cur > p.last) else 'LH', 't': p.t, 'level': p.cur})

        def storeOrderBlock(i, p, internal, bias):
            if (not internal and E['showSwingOB']) or (internal and E['showInternalOB']):
                bufferStartBar = i - len(ph) + 1
                startIndex = p.idx - bufferStartBar
                endIndex = len(ph) - 2
                if 0 <= startIndex <= endIndex:
                    parsedIndex = None; extreme = None
                    for k in range(startIndex, endIndex + 1):
                        cand = ph[k] if bias == BEAR else pl[k]
                        if cand is not None:
                            if extreme is None or (cand > extreme if bias == BEAR else cand < extreme):
                                extreme = cand; parsedIndex = k
                    if parsedIndex is not None:
                        arr = internalOB if internal else swingOB
                        if len(arr) >= 100: arr.pop()
                        arr.insert(0, {'high': ph[parsedIndex], 'low': pl[parsedIndex], 't': pt[parsedIndex], 'bias': bias})

        def deleteOrderBlocks(i, internal):
            arr = internalOB if internal else swingOB
            bearSrc = C[i] if E['obMitigation'] == 'Close' else H[i]
            bullSrc = C[i] if E['obMitigation'] == 'Close' else L[i]
            k = len(arr) - 1
            while k >= 0:
                b = arr[k]
                if (b['bias'] == BEAR and bearSrc > b['high']) or (b['bias'] == BULL and bullSrc < b['low']): arr.pop(k)
                k -= 1

        def displayStructure(i, internal, bullCross, bearCross):
            nonlocal swingBias, internalBias
            upperWick = H[i] - max(C[i], O[i]); lowerWick = min(C[i], O[i]) - L[i]
            bullishBar = (not E['confluence']) or upperWick > lowerWick
            bearishBar = (not E['confluence']) or upperWick < lowerWick
            p = internalHigh if internal else swingHigh
            def bias(): return internalBias if internal else swingBias
            def setbias(v):
                nonlocal swingBias, internalBias
                if internal: internalBias = v
                else: swingBias = v
            def ne(a, b): return True if (a is None or b is None) else a != b          # na != x  →  verdadeiro
            extra = (ne(internalHigh.cur, swingHigh.cur) and bullishBar) if internal else True
            if bullCross and not p.crossed and extra:
                tag = 'CHoCH' if bias() == BEAR else 'BOS'
                p.crossed = True; setbias(BULL)
                flt = E['internalBull'] if internal else E['swingBull']
                show = (E['showInternals'] if internal else E['showStructure']) and (flt == 'All' or (flt == 'BOS' and tag != 'CHoCH') or (flt == 'CHoCH' and tag == 'CHoCH'))
                out['events'].append({'k': 'structure', 'internal': internal, 'bullish': True, 'tag': tag, 't0': p.t, 'level': p.cur, 't1': T[i], 'idx0': p.idx, 'idx1': i, 'labelIdx': rnd(0.5 * (p.idx + i)), 'shown': bool(show)})
                if (internal and E['showInternalOB']) or ((not internal) and E['showSwingOB']): storeOrderBlock(i, p, internal, BULL)
            p = internalLow if internal else swingLow
            extra = (ne(internalLow.cur, swingLow.cur) and bearishBar) if internal else True
            if bearCross and not p.crossed and extra:
                tag = 'CHoCH' if bias() == BULL else 'BOS'
                p.crossed = True; setbias(BEAR)
                flt = E['internalBear'] if internal else E['swingBear']
                show = (E['showInternals'] if internal else E['showStructure']) and (flt == 'All' or (flt == 'BOS' and tag != 'CHoCH') or (flt == 'CHoCH' and tag == 'CHoCH'))
                out['events'].append({'k': 'structure', 'internal': internal, 'bullish': False, 'tag': tag, 't0': p.t, 'level': p.cur, 't1': T[i], 'idx0': p.idx, 'idx1': i, 'labelIdx': rnd(0.5 * (p.idx + i)), 'shown': bool(show)})
                if (internal and E['showInternalOB']) or ((not internal) and E['showSwingOB']): storeOrderBlock(i, p, internal, BEAR)

        def crossover(name, a, b, i):             # ta.crossover(close, nível): guarda o histórico do argumento
            prev_b = cross_hist.get(name)
            cross_hist[name] = b
            if i == 0 or b is None or prev_b is None: return False
            return a > b and C[i - 1] <= prev_b
        def crossunder(name, a, b, i):
            prev_b = cross_hist.get(name)
            cross_hist[name] = b
            if i == 0 or b is None or prev_b is None: return False
            return a < b and C[i - 1] >= prev_b

        for i in range(n):
            cum_tr += tr[i]
            cmr = cum_tr / (i + 1)
            vm = (atr[i] if atr[i] is not None else cmr) if E['obFilter'] == 'Atr' else cmr
            highVol = (H[i] - L[i]) >= 2 * vm
            ph.append(None if highVol else H[i]); pl.append(None if highVol else L[i]); pt.append(T[i])
            if len(ph) > 5000: ph.pop(0); pl.pop(0); pt.pop(0)
            body = ((C[i] - O[i]) / O[i] * 100) if O[i] != 0 else 0
            mean_prev = (cum_body / i) if i > 0 else None       # fvgMeanAbsBody[1]
            cum_body += abs(body)

            sw = leg(i, E['swingLen'], 'swing'); it = leg(i, E['internalLen'], 'internal'); eq = leg(i, E['eqLen'], 'equal')
            chg = {k: (None if legprev[k] is None else v - legprev[k]) for k, v in (('swing', sw), ('internal', it), ('equal', eq))}
            legprev['swing'], legprev['internal'], legprev['equal'] = sw, it, eq

            getCurrentStructure(i, E['swingLen'], chg['swing'], False)
            getCurrentStructure(i, E['internalLen'], chg['internal'], False, True)
            if E['showEQ']: getCurrentStructure(i, E['eqLen'], chg['equal'], True)
            ihC = crossover('ih', C[i], internalHigh.cur, i); ilC = crossunder('il', C[i], internalLow.cur, i)
            shC = crossover('sh', C[i], swingHigh.cur, i); slC = crossunder('sl', C[i], swingLow.cur, i)

            if E['operational']:
                if E['showInternals'] or E['showInternalOB']: displayStructure(i, True, ihC, ilC)
                if E['showStructure'] or E['showSwingOB'] or E['showHighLow'] or E['showPD']: displayStructure(i, False, shC, slC)
                if E['showInternalOB']: deleteOrderBlocks(i, True)
                if E['showSwingOB']: deleteOrderBlocks(i, False)
                if E['showFVG']:
                    k = len(fvgs) - 1                                          # deleteFairValueGaps
                    while k >= 0:
                        g = fvgs[k]
                        if (L[i] <= g['bottom']) if g['bias'] == BULL else (H[i] >= g['top']): fvgs.pop(k)
                        k -= 1
                    if i >= 2 and mean_prev is not None:                       # drawFairValueGaps (mesmo timeframe)
                        midClose, midOpen, oldHigh, oldLow = C[i - 1], O[i - 1], H[i - 2], L[i - 2]
                        delta = ((midClose - midOpen) / midOpen * 100) if midOpen != 0 else 0
                        thr = mean_prev * 2 if E['fvgAuto'] else 0
                        bull = L[i] > oldHigh and midClose > oldHigh and delta > thr
                        bear = H[i] < oldLow and midClose < oldLow and -delta > thr
                        aB = bull and L[i] > oldHigh; aS = bear and H[i] < oldLow
                        if aB or aS:
                            x = L[i] if aB else oldLow; y = oldHigh if aB else H[i]
                            dt = T[i] - T[i - 1]
                            fvgs.insert(0, {'top': max(x, y), 'bottom': min(x, y), 'bias': BULL if aB else BEAR, 't0': T[i - 1], 't1': T[i], 'tEnd': T[i] + E['fvgExtend'] * dt})
                            if len(fvgs) > 100: fvgs.pop()
                if E['showHighLow'] or E['showPD']:                            # updateTrailingExtremes
                    if trailing['top'] is not None:
                        trailing['top'] = max(H[i], trailing['top'])
                        if trailing['top'] == H[i]: trailing['lastTopTime'] = T[i]
                    if trailing['bottom'] is not None:
                        trailing['bottom'] = min(L[i], trailing['bottom'])
                        if trailing['bottom'] == L[i]: trailing['lastBottomTime'] = T[i]
            out['trace'].append({'iob': [b['t'] for b in internalOB], 'sob': [b['t'] for b in swingOB], 'fvg': len(fvgs), 'top': trailing['top'], 'bottom': trailing['bottom'], 'sb': swingBias, 'ib': internalBias})
        out['internalOBs'] = internalOB; out['swingOBs'] = swingOB; out['fvgs'] = fvgs; out['trailing'] = trailing
        out['swingBias'] = swingBias; out['internalBias'] = internalBias
    return out

def klines(symbol, interval, limit=801):
    u = f'https://api.binance.com/api/v3/klines?symbol={symbol}&interval={interval}&limit={limit}'
    rows = json.load(urllib.request.urlopen(u, timeout=30))
    return [{'t': int(k[0]), 'o': float(k[1]), 'h': float(k[2]), 'l': float(k[3]), 'c': float(k[4]), 'v': float(k[5])} for k in rows[:-1]]

DEFAULTS = {
    'profile': 'Auto', 'internalLength': 5, 'atrLength': 200, 'showInternals': True, 'internalBull': 'All', 'internalBear': 'All', 'confluence': False,
    'showStructure': True, 'swingBull': 'All', 'swingBear': 'All', 'showSwings': False, 'swingsLength': 50, 'showHighLow': True,
    'showInternalOB': True, 'internalOBCount': 5, 'showSwingOB': False, 'swingOBCount': 5, 'obFilter': 'Atr', 'obMitigation': 'HighLow',
    'showEQ': True, 'eqLength': 3, 'eqThreshold': 0.1, 'showFVG': False, 'fvgAuto': True, 'fvgExtend': 1,
    'showDaily': False, 'showWeekly': False, 'showMonthly': False, 'showPD': False,
}
CASES = [
    ('BTC 1h · perfil Auto', 'BTCUSDT', '1h', '1h', {}),
    ('NEAR 15m · perfil Auto', 'NEARUSDT', '15m', '15m', {}),
    ('ETH 5m · perfil Auto', 'ETHUSDT', '5m', '5m', {}),
    ('BTC 1d · perfil Auto (lento: Range)', 'BTCUSDT', '1d', '1d', {}),
    ('BTC 4h · Manual com tudo ligado', 'BTCUSDT', '4h', '4h', {'profile': 'Manual', 'showSwings': True, 'showFVG': True, 'showPD': True, 'showInternalOB': True, 'showSwingOB': True, 'swingsLength': 30, 'confluence': True, 'obMitigation': 'HighLow'}),
    ('SOL 1h · Manual, filtro Range, CHoCH', 'SOLUSDT', '1h', '1h', {'profile': 'Manual', 'obFilter': 'Range', 'internalBull': 'CHoCH', 'internalBear': 'BOS', 'swingBull': 'BOS', 'showSwingOB': True, 'swingOBCount': 3, 'showSwings': True, 'eqLength': 5, 'eqThreshold': 0.3, 'internalLength': 3, 'swingsLength': 20}),
    ('BTC 1h com perfil 4h (suspenso)', 'BTCUSDT', '1h', '1h', {'profile': '4h'}),
    ('DOGE 30m · sem perfil (Manual automático)', 'DOGEUSDT', '30m', '30m', {'showFVG': True, 'showSwingOB': True, 'swingsLength': 25}),
]
if __name__ == '__main__':
    out = []
    cache = {}
    for name, sym, interval, tf, over in CASES:
        key = (sym, interval)
        if key not in cache: cache[key] = klines(sym, interval)
        bars = cache[key]
        TF_SEC.setdefault(tf, {'30m': 1800}.get(tf, 0))
        inp = dict(DEFAULTS); inp.update(over)
        res = run(bars, inp, tf)
        ev = res['events']
        print(f"{name}: {len(bars)} velas | perfil {res['eff']['profile']} operacional={res['eff']['operational']} | estruturas {sum(1 for e in ev if e['k']=='structure')} swing {sum(1 for e in ev if e['k']=='swing')} eq {sum(1 for e in ev if e['k']=='eq')} | OB int {len(res['internalOBs'])} swing {len(res['swingOBs'])} fvg {len(res['fvgs'])}", file=sys.stderr)
        out.append({'name': name, 'timeframe': tf, 'bars': bars, 'inputs': inp, 'expected': res})
    json.dump(out, open('test/fixtures/smc.json', 'w'))
