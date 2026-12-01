/**
 * RSI divergence indicator — porte do script Pine v6 «RSI divergence indicator» (RSI com divergências regulares e ocultas, altas e baixas).
 * Origem: indicador do TradingView; o script colado não indica autor nem licença (uso pessoal; ver docs/THIRD_PARTY.md).
 *
 * Equivalência com o Pine (incluindo `na`):
 *  - `osc = ta.rsi(src, len)`: RMA das subidas e das descidas (semente = SMA das primeiras `len` variações): 1.º valor na vela `len`.
 *  - `plFound`/`phFound` = `ta.pivotlow/pivothigh(osc, lbL, lbR)` encontrado: o pivô é a vela `lbR` atrás; esquerda inclusiva, direita estrita
 *    (medido contra o TradingView no OB/FVG); com `na` na janela não há pivô.
 *  - `_inRange(plFound[1])` = `rangeLower <= ta.barssince(plFound[1]) <= rangeUpper`: conta desde o pivô anterior (barssince da série deslocada 1).
 *  - `ta.valuewhen(plFound, x[lbR], 1)` = o valor de `x[lbR]` no pivô ANTERIOR ao atual (a 2.ª ocorrência mais recente, contando a vela atual se for pivô).
 *  - Regular alta: preço faz mínimo mais baixo e o RSI mínimo mais alto; oculta alta: o inverso. Regular baixa: máximo mais alto no preço e mais baixo no RSI;
 *    oculta baixa: o inverso. As condições de alerta saem aqui sem os interruptores `plot*` (esses só decidem o desenho).
 *  - Na vela em formação o resultado é provisório (o script não usa barstate.isconfirmed).
 */
import { normalizeParams } from './params.ts';
import type { IndicatorDef, ParamSpec, Params } from './types.ts';

export interface RsiDivParams extends Params {
  len: number; src: string; lbR: number; lbL: number; rangeUpper: number; rangeLower: number;
  plotBull: boolean; plotHiddenBull: boolean; plotBear: boolean; plotHiddenBear: boolean;
}
export interface RsiDivOut {
  /** `ta.rsi(src, len)`; null enquanto não existe. */
  osc: number | null;
  /** Pivô de mínimo / de máximo do RSI confirmado nesta vela (o pivô é a vela `lbR` atrás). */
  pl: boolean; ph: boolean;
  /** `osc[lbR]`, `low[lbR]`, `high[lbR]`: os valores no pivô (null se ainda não há `lbR` velas). */
  pivotOsc: number | null; pivotLow: number | null; pivotHigh: number | null;
  /** `alertcondition`: divergência regular/oculta, de alta/baixa, encontrada nesta vela (referente ao pivô `lbR` velas atrás). */
  bull: boolean; hiddenBull: boolean; bear: boolean; hiddenBear: boolean;
}
export interface RsiDivState {
  n: number; prevSrc: number | null; seedU: number; seedD: number; rmaU: number | null; rmaD: number | null;
  oscWin: Array<number | null>; lowWin: number[]; highWin: number[];
  prevPl: boolean; prevPh: boolean; bsPl: number | null; bsPh: number | null;
  /** Últimas duas ocorrências de `valuewhen` (mais antiga primeiro). */
  vwPlOsc: number[]; vwPlLow: number[]; vwPhOsc: number[]; vwPhHigh: number[];
}

const SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'] as const;
const PARAMS: readonly ParamSpec[] = [
  { key: 'len', label: 'RSI Period', type: 'int', default: 14, min: 1, max: 500, step: 1 },
  { key: 'src', label: 'RSI Source', type: 'enum', default: 'close', options: SOURCES.map((s) => ({ value: s, label: s })) },
  { key: 'lbR', label: 'Pivot Lookback Right', type: 'int', default: 5, min: 0, max: 100, step: 1 },
  { key: 'lbL', label: 'Pivot Lookback Left', type: 'int', default: 5, min: 0, max: 100, step: 1 },
  { key: 'rangeUpper', label: 'Max of Lookback Range', type: 'int', default: 60, min: 0, max: 5000, step: 1 },
  { key: 'rangeLower', label: 'Min of Lookback Range', type: 'int', default: 5, min: 0, max: 5000, step: 1 },
  { key: 'plotBull', label: 'Plot Bullish', type: 'bool', default: true },
  { key: 'plotHiddenBull', label: 'Plot Hidden Bullish', type: 'bool', default: false },
  { key: 'plotBear', label: 'Plot Bearish', type: 'bool', default: true },
  { key: 'plotHiddenBear', label: 'Plot Hidden Bearish', type: 'bool', default: false },
];

export function sourceValue(src: string, b: { o: number; h: number; l: number; c: number }): number {
  switch (src) {
    case 'open': return b.o; case 'high': return b.h; case 'low': return b.l;
    case 'hl2': return (b.h + b.l) / 2; case 'hlc3': return (b.h + b.l + b.c) / 3; case 'ohlc4': return (b.o + b.h + b.l + b.c) / 4; case 'hlcc4': return (b.h + b.l + 2 * b.c) / 4;
    default: return b.c;
  }
}

/** `ta.pivotlow/pivothigh` com `left`/`right` velas: o pivô é a vela `right` atrás; esquerda inclusiva, direita estrita; `na` na janela = sem pivô. */
export function isPivot(win: ReadonlyArray<number | null>, left: number, right: number, kind: 'high' | 'low'): boolean {
  if (win.length < left + right + 1) return false;
  const ci = win.length - 1 - right; const c = win[ci];
  if (c === null || c === undefined) return false;
  for (let k = 1; k <= left; k++) { const v = win[ci - k]; if (v === null || v === undefined || !(kind === 'high' ? c >= v : c <= v)) return false; }
  for (let k = 1; k <= right; k++) { const v = win[ci + k]; if (v === null || v === undefined || !(kind === 'high' ? c > v : c < v)) return false; }
  return true;
}

const tail = <T>(a: readonly T[], x: T, n: number): T[] => { const r = [...a, x]; return r.length > n ? r.slice(r.length - n) : r; };

export const rsidiv: IndicatorDef<RsiDivParams, RsiDivState, RsiDivOut> = {
  kind: 'step',
  id: 'rsidiv',
  name: 'RSI divergence',
  version: '1.0.0',
  description: 'RSI com divergências regulares (alta/baixa) e ocultas entre o preço e o RSI, numa janela própria sob o gráfico.',
  overlay: false,
  params: PARAMS,
  minHistory: (p) => Math.max(1000, 20 * p.len),
  normalize: (raw, mode = 'strict') => normalizeParams(PARAMS, raw, mode) as RsiDivParams,
  init: () => ({ n: 0, prevSrc: null, seedU: 0, seedD: 0, rmaU: null, rmaD: null, oscWin: [], lowWin: [], highWin: [], prevPl: false, prevPh: false, bsPl: null, bsPh: null, vwPlOsc: [], vwPlLow: [], vwPhOsc: [], vwPhHigh: [] }),
  warmup: (p) => p.len + p.lbL + p.lbR,

  step(s, bar, p) {
    const x = sourceValue(p.src, bar);
    // ta.rsi: RMA das subidas e das descidas (a 1.ª variação existe na vela 1)
    let { seedU, seedD, rmaU, rmaD } = s; let osc: number | null = null; let changes = s.n;
    if (s.prevSrc !== null) {
      const u = Math.max(x - s.prevSrc, 0); const d = Math.max(s.prevSrc - x, 0); changes = s.n + 1;
      if (changes < p.len) { seedU += u; seedD += d; } else if (changes === p.len) { rmaU = (seedU + u) / p.len; rmaD = (seedD + d) / p.len; } else { rmaU = (u + (p.len - 1) * rmaU!) / p.len; rmaD = (d + (p.len - 1) * rmaD!) / p.len; }
      if (rmaU !== null && rmaD !== null) { const v = 100 - 100 / (1 + rmaU / rmaD); osc = Number.isNaN(v) ? null : v; }
    }
    const L = p.lbL; const R = p.lbR;
    const oscWin = tail(s.oscWin, osc, L + R + 1); const lowWin = tail(s.lowWin, bar.l, R + 1); const highWin = tail(s.highWin, bar.h, R + 1);
    const pl = isPivot(oscWin, L, R, 'low'); const ph = isPivot(oscWin, L, R, 'high');
    const have = lowWin.length === R + 1;
    const oscR = oscWin.length >= R + 1 ? oscWin[oscWin.length - 1 - R]! : null; const lowR = have ? lowWin[0]! : null; const highR = have ? highWin[0]! : null;

    // _inRange(plFound[1]): barssince da série deslocada uma vela
    const bsPl = s.prevPl ? 0 : s.bsPl === null ? null : s.bsPl + 1; const bsPh = s.prevPh ? 0 : s.bsPh === null ? null : s.bsPh + 1;
    const inRangePl = bsPl !== null && p.rangeLower <= bsPl && bsPl <= p.rangeUpper; const inRangePh = bsPh !== null && p.rangeLower <= bsPh && bsPh <= p.rangeUpper;

    // ta.valuewhen(cond, x[lbR], 1): a ocorrência anterior à mais recente (a vela atual conta se `cond`)
    const vwPlOsc = pl && oscR !== null ? tail(s.vwPlOsc, oscR, 2) : s.vwPlOsc; const vwPlLow = pl && lowR !== null ? tail(s.vwPlLow, lowR, 2) : s.vwPlLow;
    const vwPhOsc = ph && oscR !== null ? tail(s.vwPhOsc, oscR, 2) : s.vwPhOsc; const vwPhHigh = ph && highR !== null ? tail(s.vwPhHigh, highR, 2) : s.vwPhHigh;
    const plOsc1 = vwPlOsc.length === 2 ? vwPlOsc[0]! : null; const plLow1 = vwPlLow.length === 2 ? vwPlLow[0]! : null;
    const phOsc1 = vwPhOsc.length === 2 ? vwPhOsc[0]! : null; const phHigh1 = vwPhHigh.length === 2 ? vwPhHigh[0]! : null;
    const gt = (a: number | null, b: number | null): boolean => a !== null && b !== null && a > b; const lt = (a: number | null, b: number | null): boolean => a !== null && b !== null && a < b;

    const bull = lt(lowR, plLow1) && gt(oscR, plOsc1) && inRangePl && pl;             // preço: mínimo mais baixo · RSI: mínimo mais alto
    const hiddenBull = gt(lowR, plLow1) && lt(oscR, plOsc1) && inRangePl && pl;       // preço: mínimo mais alto · RSI: mínimo mais baixo
    const bear = gt(highR, phHigh1) && lt(oscR, phOsc1) && inRangePh && ph;           // preço: máximo mais alto · RSI: máximo mais baixo
    const hiddenBear = lt(highR, phHigh1) && gt(oscR, phOsc1) && inRangePh && ph;     // preço: máximo mais baixo · RSI: máximo mais alto

    return {
      state: { n: changes, prevSrc: x, seedU, seedD, rmaU, rmaD, oscWin, lowWin, highWin, prevPl: pl, prevPh: ph, bsPl, bsPh, vwPlOsc, vwPlLow, vwPhOsc, vwPhHigh },
      out: { osc, pl, ph, pivotOsc: oscR, pivotLow: lowR, pivotHigh: highR, bull, hiddenBull, bear, hiddenBear },
    };
  },
};
