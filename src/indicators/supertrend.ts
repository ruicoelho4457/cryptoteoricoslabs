import { normalizeParams } from './params.ts';
import type { Bar, IndicatorDef, ParamSpec, Params } from './types.ts';

/**
 * Supertrend — porte fiel do script Pine v4 "Supertrend" (ATR Period 10, ATR Multiplier 3.0, source hl2, ATR por RMA).
 * Regras de equivalência com o Pine (ver docs/INDICATORS.md):
 *  - `atr(Periods)` (changeATR = true) = RMA de tr(handle_na = true): a 1.ª vela usa high − low; semente = SMA das primeiras N; valor a partir da vela N.
 *  - `sma(tr, Periods)` (changeATR = false) usa a variável `tr` (sem handle_na): a 1.ª vela é na, logo o 1.º valor surge na vela N + 1.
 *  - `nz(up[1], up)` / `nz(dn[1], dn)`: bandas da vela anterior (já ajustadas); `na` propaga-se (max/min com na = na; comparações com na = falso).
 *  - A tendência arranca em 1 e muda quando o fecho cruza a banda da vela ANTERIOR.
 */
export interface SupertrendParams extends Params {
  period: number; multiplier: number; source: string; rmaAtr: boolean; showSignals: boolean; highlighter: boolean;
}
export interface SupertrendOut {
  /** Bandas finais desta vela (null durante o aquecimento). */
  up: number | null; dn: number | null; atr: number | null;
  trend: 1 | -1;
  /** Linha desenhada: `up` em tendência de alta, `dn` em baixa. */
  line: number | null;
  buy: boolean; sell: boolean;
}
export interface SupertrendState {
  n: number; prevClose: number | null; trend: 1 | -1;
  up: number | null; dn: number | null;
  /** RMA corrente e soma da semente (vela 1…N). */
  rma: number | null; seedSum: number;
  /** Janela dos últimos N valores de `tr` para o modo SMA. */
  win: readonly number[];
}

const SOURCES = [
  { value: 'hl2', label: 'hl2' }, { value: 'close', label: 'fecho' }, { value: 'hlc3', label: 'hlc3' },
  { value: 'ohlc4', label: 'ohlc4' }, { value: 'open', label: 'abertura' }, { value: 'high', label: 'máximo' }, { value: 'low', label: 'mínimo' },
];

const PARAMS: readonly ParamSpec[] = [
  { key: 'period', label: 'Período do ATR', type: 'int', default: 10, min: 1, max: 500, step: 1 },
  { key: 'multiplier', label: 'Multiplicador do ATR', type: 'float', default: 3, min: 0.1, max: 50, step: 0.1 },
  { key: 'source', label: 'Fonte', type: 'enum', default: 'hl2', options: SOURCES, hint: 'hl2 = (máximo + mínimo) / 2' },
  { key: 'rmaAtr', label: 'ATR de Wilder (RMA)', type: 'bool', default: true, hint: 'Desligado: média simples do true range' },
  { key: 'showSignals', label: 'Mostrar sinais Buy/Sell', type: 'bool', default: true },
  { key: 'highlighter', label: 'Realçar a tendência', type: 'bool', default: true },
];

export function sourceOf(bar: Bar, source: string): number {
  switch (source) {
    case 'close': return bar.c;
    case 'open': return bar.o;
    case 'high': return bar.h;
    case 'low': return bar.l;
    case 'hlc3': return (bar.h + bar.l + bar.c) / 3;
    case 'ohlc4': return (bar.o + bar.h + bar.l + bar.c) / 4;
    default: return (bar.h + bar.l) / 2;
  }
}

export const supertrend: IndicatorDef<SupertrendParams, SupertrendState, SupertrendOut> = {
  kind: 'step',
  id: 'supertrend',
  name: 'Supertrend',
  version: '1.0.0',
  description: 'Seguidor de tendência baseado no ATR: banda abaixo do preço em tendência de alta, acima em baixa; os sinais Buy/Sell surgem quando o fecho cruza a banda.',
  overlay: true,
  params: PARAMS,
  normalize: (raw, mode = 'strict') => normalizeParams(PARAMS, raw, mode) as SupertrendParams,
  init: () => ({ n: 0, prevClose: null, trend: 1, up: null, dn: null, rma: null, seedSum: 0, win: [] }),
  warmup: (p) => p.period,

  step(s, bar, p) {
    const N = p.period;
    const first = s.prevClose === null;
    const hl = bar.h - bar.l;
    const tr = first ? hl : Math.max(hl, Math.abs(bar.h - s.prevClose!), Math.abs(bar.l - s.prevClose!)); // tr(handle_na = true)

    let atr: number | null;
    let rma = s.rma; let seedSum = s.seedSum; let win = s.win;
    if (p.rmaAtr) {
      const count = s.n + 1;
      if (count < N) { seedSum += tr; rma = null; }
      else if (count === N) { rma = (seedSum + tr) / N; }
      else { const alpha = 1 / N; rma = alpha * tr + (1 - alpha) * s.rma!; }
      atr = rma;
    } else {
      if (!first) win = [...win, tr].slice(-N); // `tr` sem handle_na: na na 1.ª vela
      atr = win.length === N ? win.reduce((a, b) => a + b, 0) / N : null;
    }

    const src = sourceOf(bar, p.source);
    const upRaw = atr === null ? null : src - p.multiplier * atr;
    const dnRaw = atr === null ? null : src + p.multiplier * atr;
    const up1 = s.up !== null ? s.up : upRaw; // nz(up[1], up)
    const dn1 = s.dn !== null ? s.dn : dnRaw;
    let up = upRaw; let dn = dnRaw;
    if (up !== null && up1 !== null && s.prevClose !== null && s.prevClose > up1) up = Math.max(up, up1);
    if (dn !== null && dn1 !== null && s.prevClose !== null && s.prevClose < dn1) dn = Math.min(dn, dn1);

    let trend = s.trend;
    if (trend === -1 && dn1 !== null && bar.c > dn1) trend = 1;
    else if (trend === 1 && up1 !== null && bar.c < up1) trend = -1;

    const buy = s.n > 0 && trend === 1 && s.trend === -1;
    const sell = s.n > 0 && trend === -1 && s.trend === 1;
    return {
      state: { n: s.n + 1, prevClose: bar.c, trend, up, dn, rma, seedSum, win },
      out: { up, dn, atr, trend, line: trend === 1 ? up : dn, buy, sell },
    };
  },
};
