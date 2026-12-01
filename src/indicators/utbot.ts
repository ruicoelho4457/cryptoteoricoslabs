/**
 * UT Bot Alerts — porte do script Pine v4 «UT Bot Alerts» (Key Value 1, ATR Period 10, sinais opcionais com Heikin Ashi).
 * Origem: publicação da comunidade do TradingView; o script colado não indica autor nem licença (uso pessoal; ver docs/THIRD_PARTY.md).
 *
 * Equivalência com o Pine (incluindo `na`):
 *  - `atr(c)` = RMA de tr(handle_na=true): 1.ª vela com máx − mín; semente = SMA das primeiras c; valor a partir da vela c.
 *  - `src` = fecho, ou (com Heikin Ashi) o fecho da vela Heikin Ashi, que é (abertura+máx+mín+fecho)/4 da vela normal. O ATR é sempre o da vela normal.
 *  - O trailing stop encadeia os `iff` do script com `nz(stop[1], 0)`; enquanto o ATR não existe (nLoss = na) o stop é `na`, e `max/min` com `na` dão `na`.
 *  - `pos` usa o stop da vela ANTERIOR; `ema(src, 1)` é igual a `src`; `crossover(a, b)` = a > b e a[1] <= b[1] (comparações com `na` são falsas).
 *  - Na vela em formação o resultado é provisório (o script não usa barstate.isconfirmed).
 */
import { normalizeParams } from './params.ts';
import type { IndicatorDef, ParamSpec, Params } from './types.ts';

export interface UtBotParams extends Params { keyValue: number; atrPeriod: number; heikinAshi: boolean; colorBars: boolean; showStop: boolean }
export interface UtBotOut {
  src: number; atr: number | null;
  /** Trailing stop (null enquanto o ATR não existe). */
  stop: number | null;
  /** 1 = longo, -1 = curto, 0 = ainda sem posição. */
  pos: 1 | -1 | 0;
  buy: boolean; sell: boolean;
  /** `src > stop` / `src < stop`: o script pinta as velas de verde / vermelho. */
  barBuy: boolean; barSell: boolean;
}
export interface UtBotState {
  n: number; prevClose: number | null; prevSrc: number | null; prevStop: number | null; pos: 1 | -1 | 0;
  rma: number | null; seedSum: number;
}

const PARAMS: readonly ParamSpec[] = [
  { key: 'keyValue', label: 'Key Value (sensibilidade)', type: 'int', default: 1, min: 1, max: 100, step: 1, hint: 'Multiplicador do ATR: maior = stop mais afastado, menos sinais' },
  { key: 'atrPeriod', label: 'Período do ATR', type: 'int', default: 10, min: 1, max: 500, step: 1 },
  { key: 'heikinAshi', label: 'Sinais com velas Heikin Ashi', type: 'bool', default: false },
  { key: 'colorBars', label: 'Colorir as velas (verde/vermelho)', type: 'bool', default: true, hint: 'Como o script: verde acima do stop, vermelho abaixo' },
  { key: 'showStop', label: 'Mostrar o trailing stop (extra)', type: 'bool', default: false, hint: 'O script original não o desenha' },
];

export const utbot: IndicatorDef<UtBotParams, UtBotState, UtBotOut> = {
  kind: 'step',
  id: 'utbot',
  name: 'UT Bot Alerts',
  version: '1.0.0',
  description: 'Trailing stop baseado no ATR: Buy quando o preço cruza para cima do stop, Sell quando cruza para baixo; as velas ficam verdes acima do stop e vermelhas abaixo.',
  overlay: true,
  params: PARAMS,
  normalize: (raw, mode = 'strict') => normalizeParams(PARAMS, raw, mode) as UtBotParams,
  init: () => ({ n: 0, prevClose: null, prevSrc: null, prevStop: null, pos: 0, rma: null, seedSum: 0 }),
  warmup: (p) => p.atrPeriod,

  step(s, bar, p) {
    const N = p.atrPeriod;
    const first = s.prevClose === null;
    const hl = bar.h - bar.l;
    const tr = first ? hl : Math.max(hl, Math.abs(bar.h - s.prevClose!), Math.abs(bar.l - s.prevClose!));
    let rma = s.rma; let seedSum = s.seedSum;
    const count = s.n + 1;
    if (count < N) { seedSum += tr; rma = null; } else if (count === N) { rma = (seedSum + tr) / N; } else { const a = 1 / N; rma = a * tr + (1 - a) * s.rma!; }
    const atr = rma;
    const nLoss = atr === null ? null : p.keyValue * atr;
    const src = p.heikinAshi ? (bar.o + bar.h + bar.l + bar.c) / 4 : bar.c;

    const prev = s.prevStop ?? 0;                 // nz(xATRTrailingStop[1], 0)
    const prevSrc = s.prevSrc;                    // src[1] (na na 1.ª vela: comparações falsas)
    let stop: number | null;
    if (src > prev && prevSrc !== null && prevSrc > prev) stop = nLoss === null ? null : Math.max(s.prevStop ?? 0, src - nLoss);
    else if (src < prev && prevSrc !== null && prevSrc < prev) stop = nLoss === null ? null : Math.min(s.prevStop ?? 0, src + nLoss);
    else if (src > prev) stop = nLoss === null ? null : src - nLoss;
    else stop = nLoss === null ? null : src + nLoss;

    let pos = s.pos;
    if (prevSrc !== null && prevSrc < prev && src > prev) pos = 1;
    else if (prevSrc !== null && prevSrc > prev && src < prev) pos = -1;

    const ema = src; const prevEma = prevSrc;     // ema(src, 1) = src
    const above = stop !== null && s.prevStop !== null && prevEma !== null && ema > stop && prevEma <= s.prevStop;   // crossover(ema, stop)
    const below = stop !== null && s.prevStop !== null && prevEma !== null && stop > ema && s.prevStop <= prevEma;   // crossover(stop, ema)
    const buy = stop !== null && src > stop && above;
    const sell = stop !== null && src < stop && below;
    return {
      state: { n: count, prevClose: bar.c, prevSrc: src, prevStop: stop, pos, rma, seedSum },
      out: { src, atr, stop, pos, buy, sell, barBuy: stop !== null && src > stop, barSell: stop !== null && src < stop },
    };
  },
};
