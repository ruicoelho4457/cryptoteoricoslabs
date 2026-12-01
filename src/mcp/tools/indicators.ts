import { z } from 'zod';
import { BadRequestError } from '../../errors.ts';
import {
  computeAll, effectiveSettings, emaLines, getIndicator, levelsWanted, listIndicators, ParamError, type AnyIndicator, type Bar, type IndicatorContext, type EmaOut, type EmaParams, type SmcParams, type SmcSnapshot, type SupertrendOut, type UtBotOut, type RsiDivOut,
} from '../../indicators/index.ts';
import type { MarketDataService } from '../../market-data-service.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const ids = () => listIndicators().map((d) => d.id).join(', ');
const round = (n: number | null): number | null => (n === null ? null : Number(n.toPrecision(12)));
const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString());

type Candles = Awaited<ReturnType<MarketDataService['candles']>>;

function supertrendReport(def: AnyIndicator, p: Record<string, any>, r: Candles, bars: Bar[], timeframe: string, rows: number) {
  if (def.kind !== 'step') throw new Error('indicador inesperado');
  const outs = computeAll(def, p, bars) as SupertrendOut[];
  const n = bars.length;
  const lastCandle = r.candles.at(-1);
  let sinceIdx = -1;
  for (let i = n - 1; i >= 0; i--) if (outs[i]!.buy || outs[i]!.sell) { sinceIdx = i; break; }
  const last = outs[n - 1];
  const flips = outs.flatMap((o, i) => (o.buy || o.sell ? [{ ts: bars[i]!.t, side: o.buy ? 'buy' : 'sell', price: round(o.line), candleClosed: r.candles[i]!.state === 'closed' }] : [])).slice(-10);
  const start = Math.max(0, n - rows);
  return {
    indicator: { id: def.id, name: def.name, version: def.version }, params: p,
    instrument: r.instrument.key, timeframe, candlesUsed: n, warmup: def.warmup(p),
    current: last && lastCandle ? {
      ts: bars[n - 1]!.t, close: bars[n - 1]!.c, line: round(last.line), trend: last.trend === 1 ? 'up' : 'down',
      barsSinceFlip: sinceIdx >= 0 ? n - 1 - sinceIdx : null, lastFlipTs: sinceIdx >= 0 ? bars[sinceIdx]!.t : null,
      distanceToLinePct: last.line !== null ? round(((bars[n - 1]!.c - last.line) / last.line) * 100) : null,
      atr: round(last.atr), lastCandleClosed: lastCandle.state === 'closed',
    } : null,
    lastFlips: flips,
    columns: ['ts', 'close', 'line', 'trend', 'up', 'dn', 'atr', 'buy', 'sell'],
    rows: outs.slice(start).map((o, k) => [bars[start + k]!.t, bars[start + k]!.c, round(o.line), o.trend, round(o.up), round(o.dn), round(o.atr), o.buy ? 1 : 0, o.sell ? 1 : 0]),
    note: 'Computed from the exchange candles loaded by the app. Timestamps are candle open times (ms UTC). Matches the chart exactly.',
  };
}

function utbotReport(def: AnyIndicator, p: Record<string, any>, r: Candles, bars: Bar[], timeframe: string, rows: number) {
  if (def.kind !== 'step') throw new Error('indicador inesperado');
  const outs = computeAll(def, p, bars) as UtBotOut[];
  const n = bars.length;
  const lastCandle = r.candles.at(-1);
  let sinceIdx = -1;
  for (let i = n - 1; i >= 0; i--) if (outs[i]!.buy || outs[i]!.sell) { sinceIdx = i; break; }
  const last = outs[n - 1];
  const signals = outs.flatMap((o, i) => (o.buy || o.sell ? [{ ts: bars[i]!.t, side: o.buy ? 'buy' : 'sell', close: bars[i]!.c, candleClosed: r.candles[i]!.state === 'closed' }] : [])).slice(-10);
  const start = Math.max(0, n - rows);
  return {
    indicator: { id: def.id, name: def.name, version: def.version }, params: p,
    instrument: r.instrument.key, timeframe, candlesUsed: n, warmup: def.warmup(p),
    current: last && lastCandle ? {
      ts: bars[n - 1]!.t, close: bars[n - 1]!.c, source: round(last.src), stop: round(last.stop), position: last.pos === 1 ? 'long' : last.pos === -1 ? 'short' : 'none',
      priceVsStop: last.stop === null ? null : last.barBuy ? 'above' : last.barSell ? 'below' : 'equal',
      distanceToStopPct: last.stop !== null && last.stop !== 0 ? round(((last.src - last.stop) / last.stop) * 100) : null,
      barsSinceSignal: sinceIdx >= 0 ? n - 1 - sinceIdx : null, lastSignal: sinceIdx >= 0 ? { ts: bars[sinceIdx]!.t, side: outs[sinceIdx]!.buy ? 'buy' : 'sell' } : null,
      atr: round(last.atr), lastCandleClosed: lastCandle.state === 'closed',
    } : null,
    lastSignals: signals,
    columns: ['ts', 'close', 'source', 'stop', 'pos', 'atr', 'buy', 'sell'],
    rows: outs.slice(start).map((o, k) => [bars[start + k]!.t, bars[start + k]!.c, round(o.src), round(o.stop), o.pos, round(o.atr), o.buy ? 1 : 0, o.sell ? 1 : 0]),
    note: 'Computed from the exchange candles loaded by the app, same engine as the chart. Buy/Sell = the source crossed the ATR trailing stop on that candle; on the still-forming last candle they are provisional.',
  };
}

function rsidivReport(def: AnyIndicator, p: Record<string, any>, r: Candles, bars: Bar[], timeframe: string, rows: number) {
  if (def.kind !== 'step') throw new Error('indicador inesperado');
  const outs = computeAll(def, p, bars) as RsiDivOut[]; const n = bars.length; const R = p['lbR'] as number;
  const lastCandle = r.candles.at(-1); const last = outs[n - 1];
  const kinds = [['bull', 'regular bullish', 'plotBull'], ['hiddenBull', 'hidden bullish', 'plotHiddenBull'], ['bear', 'regular bearish', 'plotBear'], ['hiddenBear', 'hidden bearish', 'plotHiddenBear']] as const;
  const divs = outs.flatMap((o, i) => kinds.flatMap(([k, name]) => (o[k] && i - R >= 0 ? [{ type: name, detectedTs: bars[i]!.t, pivotTs: bars[i - R]!.t, pivotRsi: round(o.pivotOsc), pivotPrice: round(k === 'bull' || k === 'hiddenBull' ? o.pivotLow : o.pivotHigh), candleClosed: r.candles[i]!.state === 'closed' }] : []))).slice(-20);
  const start = Math.max(0, n - rows);
  return {
    indicator: { id: def.id, name: def.name, version: def.version }, params: p,
    instrument: r.instrument.key, timeframe, candlesUsed: n, warmup: def.warmup(p),
    current: last && lastCandle ? { ts: bars[n - 1]!.t, close: bars[n - 1]!.c, rsi: round(last.osc), zone: last.osc === null ? null : last.osc >= 70 ? 'overbought' : last.osc <= 30 ? 'oversold' : 'neutral', lastCandleClosed: lastCandle.state === 'closed' } : null,
    lastDivergences: divs,
    columns: ['ts', 'close', 'rsi', 'pivotLow(0/1)', 'pivotHigh(0/1)', 'bull', 'hiddenBull', 'bear', 'hiddenBear'],
    rows: outs.slice(start).map((o, k) => [bars[start + k]!.t, bars[start + k]!.c, round(o.osc), o.pl ? 1 : 0, o.ph ? 1 : 0, o.bull ? 1 : 0, o.hiddenBull ? 1 : 0, o.bear ? 1 : 0, o.hiddenBear ? 1 : 0]),
    note: `A divergence is detected \`lbR\` (= ${R}) candles AFTER its pivot: \`pivotTs\` is the pivot candle, \`detectedTs\` the candle where the indicator reports it (alertcondition). The bull/bear/hidden flags ignore the plot* switches (those only decide the drawing). Results on the last, still forming candle are provisional. Pivots tie rule: left inclusive, right strict.`,
  };
}

function emaReport(def: AnyIndicator, p: Record<string, any>, r: Candles, bars: Bar[], timeframe: string, rows: number) {
  if (def.kind !== 'step') throw new Error('indicador inesperado');
  const outs = computeAll(def, p, bars) as EmaOut[];
  const lines = emaLines(p as EmaParams);
  const n = bars.length;
  const lastCandle = r.candles.at(-1);
  const last = outs[n - 1]; const close = bars[n - 1]?.c ?? null;
  const val = (i: number, slot: number) => outs[i]!.v[slot]!;
  // cruzamentos entre linhas vizinhas (ordenadas por período): a mais rápida cruza a mais lenta
  const sorted = [...lines].sort((a, b) => a.period - b.period);
  const crosses: Array<{ ts: number; fast: number; slow: number; direction: string; barsAgo: number }> = [];
  for (let k = 0; k + 1 < sorted.length; k++) {
    const f = sorted[k]!; const sl = sorted[k + 1]!;
    if (f.period === sl.period) continue;
    for (let i = 1; i < n; i++) {
      const up = val(i, f.slot) > val(i, sl.slot) && val(i - 1, f.slot) <= val(i - 1, sl.slot);
      const down = val(i, f.slot) < val(i, sl.slot) && val(i - 1, f.slot) >= val(i - 1, sl.slot);
      if (up || down) crosses.push({ ts: bars[i]!.t, fast: f.period, slow: sl.period, direction: up ? 'bullish' : 'bearish', barsAgo: n - 1 - i });
    }
  }
  crosses.sort((a, b) => a.ts - b.ts);
  const values = last && close !== null ? sorted.map((l) => ({ period: l.period, value: round(last.v[l.slot]!), closeVs: close > last.v[l.slot]! ? 'above' : close < last.v[l.slot]! ? 'below' : 'equal', distancePct: round(((close - last.v[l.slot]!) / last.v[l.slot]!) * 100) })) : [];
  const stacked = values.length >= 2 && values.every((x, i) => i === 0 || x.value! <= values[i - 1]!.value!) ? 'descending (short above long: bullish stack)' : values.length >= 2 && values.every((x, i) => i === 0 || x.value! >= values[i - 1]!.value!) ? 'ascending (short below long: bearish stack)' : 'mixed';
  const start = Math.max(0, n - rows);
  return {
    indicator: { id: def.id, name: def.name, version: def.version }, params: p,
    instrument: r.instrument.key, timeframe, candlesUsed: n,
    lines: lines.map((l) => ({ period: l.period, color: l.color })),
    current: last && lastCandle ? { ts: bars[n - 1]!.t, close, lastCandleClosed: lastCandle.state === 'closed', emas: values, order: stacked } : null,
    lastCrosses: crosses.slice(-10),
    columns: ['ts', 'close', ...lines.map((l) => `ema${l.period}`)],
    rows: outs.slice(start).map((o, k) => [bars[start + k]!.t, bars[start + k]!.c, ...lines.map((l) => round(o.v[l.slot]!))]),
    note: 'EMA = alpha*close + (1-alpha)*previous, alpha = 2/(period+1), seeded with the first close (as Pine ema()). Same engine as the chart. The last candle may be still forming.',
  };
}

/** Níveis do período anterior (D/W/M): velas superiores da exchange, como o `request.security` do Pine. Se a exchange não as tem, omite-se. */
async function loadLevels(svc: MarketDataService, instrument: string, wanted: Array<'D' | 'W' | 'M'>): Promise<NonNullable<IndicatorContext['levels']>> {
  const tfOf = { D: '1d', W: '1w', M: '1M' } as const;
  const levels: NonNullable<IndicatorContext['levels']> = {};
  await Promise.all(wanted.map(async (k) => {
    try {
      const c = (await svc.candles(instrument, tfOf[k], { limit: 3 })).candles;
      const prev = c.at(-2);
      if (prev) levels[k] = { t: prev.ts, high: prev.high, low: prev.low };
    } catch { /* timeframe não suportado */ }
  }));
  return levels;
}

async function smcReport(def: AnyIndicator, p: Record<string, any>, svc: MarketDataService, instrument: string, timeframe: string, r: Candles, bars: Bar[], maxEvents: number) {
  if (def.kind !== 'engine') throw new Error('indicador inesperado');
  const levels = await loadLevels(svc, instrument, levelsWanted(effectiveSettings(p as SmcParams, timeframe), timeframe));
  const run = def.createRun(p, { timeframe, levels });
  run.setBars(bars);
  const s: SmcSnapshot = run.snapshot();
  const e = s.eff;
  const bias = (v: number) => (v === 1 ? 'bullish' : v === -1 ? 'bearish' : 'none');
  const structures = s.events.filter((x) => x.k === 'structure');
  const lastCandle = r.candles.at(-1);
  const ob = (list: typeof s.internalOBs, n: number) => list.slice(0, n).map((b) => ({ type: b.bias === 1 ? 'bullish' : 'bearish', top: b.high, bottom: b.low, since: iso(b.t) }));
  const tr = s.trailing;
  const close = bars.at(-1)?.c ?? null;
  return {
    indicator: { id: def.id, name: def.name, version: def.version }, params: p,
    instrument: r.instrument.key, timeframe, candlesUsed: bars.length,
    effective: { profile: e.profile, active: e.operational, status: e.status, swingLength: e.swingLen, internalLength: e.internalLen, atrLength: e.atrLen, orderBlockFilter: e.obFilter, orderBlockMitigation: e.obMitigation, equalHighsLows: e.showEQ, fairValueGaps: e.showFVG, premiumDiscount: e.showPD },
    state: {
      swingTrend: bias(s.swingBias), internalTrend: bias(s.internalBias), lastCandleClosed: lastCandle?.state === 'closed', closeOfLastConfirmedBar: close,
      strongWeak: tr.top !== null && tr.bottom !== null ? { high: { price: tr.top, kind: s.swingBias === -1 ? 'strong' : 'weak' }, low: { price: tr.bottom, kind: s.swingBias === 1 ? 'strong' : 'weak' } } : null,
      premiumDiscount: e.showPD && tr.top !== null && tr.bottom !== null ? { top: tr.top, bottom: tr.bottom, equilibrium: (tr.top + tr.bottom) / 2, zone: close === null ? null : close > (tr.top + tr.bottom) / 2 ? 'premium' : 'discount' } : null,
    },
    lastStructureBreaks: structures.slice(-maxEvents).map((x) => (x.k === 'structure' ? { scope: x.internal ? 'internal' : 'swing', direction: x.bullish ? 'bullish' : 'bearish', tag: x.tag, level: x.level, pivotTime: iso(x.t0), brokenAt: iso(x.t1), shownOnChart: x.shown } : null)),
    equalHighsLows: s.events.filter((x) => x.k === 'eq').slice(-maxEvents).map((x) => (x.k === 'eq' ? { type: x.high ? 'EQH' : 'EQL', level: x.p1, previousLevel: x.p0, at: iso(x.t1) } : null)),
    swingPoints: s.events.filter((x) => x.k === 'swing').slice(-maxEvents),
    orderBlocks: { internal: e.showInternalOB ? ob(s.internalOBs, e.internalOBCount) : [], swing: e.showSwingOB ? ob(s.swingOBs, e.swingOBCount) : [] },
    fairValueGaps: e.showFVG ? s.fvgs.slice(0, 20).map((g) => ({ type: g.bias === 1 ? 'bullish' : 'bearish', top: g.top, bottom: g.bottom, since: iso(g.t0) })) : [],
    previousPeriodLevels: Object.fromEntries(Object.entries(levels).flatMap(([k, v]) => [[`P${k}H`, v.high], [`P${k}L`, v.low]])),
    note: 'Structure state updates only on CLOSED candles (the last candle may still be forming and is ignored). Same engine as the chart. Order blocks listed are those still active (not mitigated). Derived from LuxAlgo SMC (CC BY-NC-SA 4.0): non-commercial use.',
  };
}

export const getIndicatorTool = defineTool({
  name: 'get_indicator',
  title: 'Technical indicator values',
  access: 'read',
  description:
    'Computes a technical indicator over the candles of any instrument/timeframe, with EXACTLY the same engine and parameters the chart in the app uses (so what you read is what the user sees). ' +
    `Available: ${listIndicators().map((d) => `${d.id} (v${d.version})`).join(', ')}. Use list_indicators=true to see every indicator with its parameter schema and defaults. ` +
    'supertrend: ATR band follower; rows [ts, close, line, trend(1 up/-1 down), up_band, dn_band, atr, buy(0/1), sell(0/1)]; buy/sell mark the candle where the trend flips; the last candle may be still forming (current.lastCandleClosed=false) and then its values are provisional. ' +
    "rsidiv (RSI divergence): RSI with regular and hidden bullish/bearish divergences between price and RSI pivots (params len, src, lbR, lbL, rangeUpper, rangeLower, plot*); rows [ts, close, rsi, pivotLow, pivotHigh, bull, hiddenBull, bear, hiddenBear]; a divergence is reported lbR candles after its pivot (lastDivergences gives pivot and detection times). " +
    'utbot (UT Bot Alerts): ATR trailing stop; rows [ts, close, source, stop, pos(1 long/-1 short/0), atr, buy(0/1), sell(0/1)]; buy/sell mark the candle where the source crosses the stop (params: keyValue, atrPeriod, heikinAshi); the last candle may be still forming and then it is provisional. ' +
    "ema: up to 6 exponential moving averages of the close (params p1..p6 = periods, s1..s6 = visible; defaults 20/50/100/200); rows [ts, close, ema<period>...]; also the close-vs-EMA position, the order of the EMAs and the last crosses between neighbouring EMAs (history requested grows with the largest period, ~5x). " +
    "smc (Smart Money Concepts): market structure on the CHART timeframe — swing/internal trend, BOS/CHoCH breaks, active order blocks, equal highs/lows, fair value gaps, strong/weak high/low, premium/discount and previous day/week/month high/low. " +
    "smc uses timeframe profiles (params.profile 'Auto' picks the preset for 5m/15m/1h/4h/1d/1w/1M; other timeframes fall back to 'Manual' with the explicit params); 'effective' in the result shows what was really applied; its state only changes on closed candles. " +
    'The first `warmup` candles have no value and results are path dependent: use enough history (default 1000 candles, 3000 for smc; max 5000).',
  input: {
    indicator: z.string().default('supertrend').describe(`Indicator id: ${ids()}.`),
    instrument: instrumentArg.optional(),
    timeframe: z.string().optional().describe("Exchange timeframe, e.g. '15m','1h','4h','1d'."),
    params: z.record(z.string(), z.unknown()).optional().describe('Indicator parameters (see list_indicators); omitted ones use the defaults of the original script.'),
    candles: z.number().int().min(50).max(5000).optional().describe('How many candles to compute over (more history = more accurate warm-up). Default: 1000 for supertrend, 3000 for smc (an unmitigated order block can be thousands of candles old).'),
    rows: z.number().int().min(1).max(1000).default(100).describe('supertrend: how many of the latest rows to return. smc: how many of the latest events of each kind to return.'),
    list_indicators: z.boolean().default(false).describe('Return the catalogue of indicators and parameter schemas instead of values.'),
  },
  async handler({ indicator, instrument, timeframe, params, candles, rows, list_indicators }, ctx) {
    if (list_indicators) {
      return { indicators: listIndicators().map((d) => ({ id: d.id, name: d.name, version: d.version, description: d.description, overlay: d.overlay, kind: d.kind === 'engine' ? 'market-structure (events and zones)' : 'per-candle values', params: d.params })) };
    }
    const def = getIndicator(indicator);
    if (!def) throw new BadRequestError(`Indicador desconhecido: ${indicator} (disponíveis: ${ids()})`);
    if (!instrument || !timeframe) throw new BadRequestError('instrument e timeframe são obrigatórios');
    let p: Record<string, any>;
    try { p = def.normalize(params ?? {}, 'strict'); } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    const r = await ctx.svc.candles(instrument, timeframe, { limit: candles ?? (typeof def.minHistory === 'function' ? def.minHistory(p) : def.minHistory) ?? 1000 });
    const bars: Bar[] = r.candles.map((c) => ({ t: c.ts, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume, closed: c.state === 'closed' }));
    if (def.kind === 'engine') return smcReport(def, p, ctx.svc, instrument, timeframe, r, bars, rows);
    if (def.id === 'utbot') return utbotReport(def, p, r, bars, timeframe, rows);
    if (def.id === 'ema') return emaReport(def, p, r, bars, timeframe, rows);
    if (def.id === 'rsidiv') return rsidivReport(def, p, r, bars, timeframe, rows);
    return supertrendReport(def, p, r, bars, timeframe, rows);
  },
});
