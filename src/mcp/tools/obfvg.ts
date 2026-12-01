import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { BadRequestError } from '../../errors.ts';
import { ParamError } from '../../indicators/index.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const round = (n: number | null | undefined): number | null => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(12)));
const iso = (t: number): string => new Date(t).toISOString();

export const getObfvg = defineTool({
  name: 'get_obfvg',
  title: 'OB/FVG v14.7.4-R: signals, plan and efficacy statistics',
  access: 'read',
  description:
    "The user's OB/FVG v14.7.4-R Pine indicator, ported to the app and validated bar by bar against TradingView exports (BTCUSDT and ETHUSDT 1D, Pine v14.7.3 and v14.7.4-R). Computed server-side from the exchange's candles over the WHOLE requested history, plus lower-timeframe candles (CVD delta) and higher-timeframe candles (trend filter), like the Pine's request.security. " +
    'Returns: `signals` (every CONT/REV/SUPER signal with entry/SL/TP/R:R, quality 0-100, score and the outcome of the benchmark trial A at `trackTargetR`: W target first, L stop first, U ambiguous, X expired, open); `panel` (the numbers of the Pine panels: regime, efficacy by family CONT/REV/SUPER BUY/SUPER SELL/★ and for the emitted-signal experiments A/B, MAE/MFE, simulated portfolio A/B, and the long-lots portfolio of the "SAÍDAS CONSOLIDADAS" module); `zones` (OB/FVG/RJB/BoS); `marks` (lot management events). ' +
    'Statistics are simulated outcomes from OHLC (barrier hit order is ambiguous inside a candle: shown as U), NOT real execution; scores are not probabilities. ' +
    "Totals depend on how much history is loaded: `history` 'max' reproduces TradingView's full-history state; a limited history starts the engine at the first loaded candle, so totals differ (the result says so in `notes`). Only CLOSED candles are used. " +
    'Set `export` to write the full per-candle table (the ST_*/EX_* columns of the Pine data window) or the signals table to a CSV file in the app export folder.',
  input: {
    instrument: instrumentArg,
    timeframe: z.string().describe("Exchange timeframe, e.g. '15m','1h','4h','1d'. The indicator needs the lower/higher timeframes of its CVD and HTF filter to exist on the exchange."),
    history: z.union([z.literal('max'), z.number().int().min(300).max(1_000_000)]).default(5000).describe("Chart candles to use: an integer ≥ 300 or 'max' (all available; slower the first time)."),
    params: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional().describe('Overrides of the Pine inputs by variable name (e.g. minQuality, trackTargetR, scoreMode). Unknown names are rejected.'),
    signals: z.number().int().min(0).max(1000).default(50).describe('How many of the most recent signals to return.'),
    export: z.enum(['bars_csv', 'signals_csv']).optional().describe('Also write a CSV to the export folder and return its path.'),
  },
  async handler({ instrument, timeframe, history, params, signals, export: exp }, ctx) {
    let r;
    try { r = await ctx.svc.obfvg.compute({ instrument, timeframe, history, params }); } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    let file: string | null = null;
    if (exp) {
      const body = exp === 'bars_csv'
        ? await ctx.svc.obfvg.barsCsv({ instrument, timeframe, history, params })
        : ['time_utc,direction,type,source,star,quality,score,close,entry,sl,tp,rr,plan_ok,has_ref,outcome_A,outcome_B', ...r.signals.map((s) => [iso(s.t), s.dir, s.name, s.source, s.star ? 1 : 0, s.quality, s.score, s.close, s.e, s.sl, s.tp, s.rr, s.planOk ? 1 : 0, s.hasRef ? 1 : 0, s.outcomeA, s.outcomeB ?? ''].join(','))].join('\n') + '\n';
      await mkdir(ctx.cfg.exportDir, { recursive: true });
      file = join(ctx.cfg.exportDir, `obfvg_${instrument.replace(/[^A-Za-z0-9]+/g, '_')}_${timeframe}_${exp}.csv`);
      if (!resolve(file).startsWith(resolve(ctx.cfg.exportDir) + sep)) throw new Error('nome de ficheiro de exportação inválido');
      await writeFile(file, body);
    }
    const cut = <T>(a: T[], n: number): T[] => (n === 0 ? [] : a.slice(-n));
    return {
      indicator: { id: 'obfvg', version: r.version }, instrument: r.instrument, timeframe: r.timeframe, tick: r.tick,
      range: { from: iso(r.range.from), to: iso(r.range.to), bars: r.range.bars, requested: r.range.requested, complete: r.range.complete },
      mtf: r.mtf, notes: r.notes, panel: r.panel,
      signalsTotal: r.signals.length,
      signals: cut(r.signals, signals).map((s) => ({ time: iso(s.t), dir: s.dir === 1 ? 'long' : 'short', type: s.name, source: s.source || null, star: s.star, quality: s.quality, score: s.score, close: s.close, entry: round(s.e), sl: round(s.sl), tp: round(s.tp), rr: round(s.rr), planOk: s.planOk, hasRefinedEntry: s.hasRef, outcomeA: s.outcomeA, outcomeB: s.outcomeB })),
      zones: r.zones.filter((z) => z.touched === null).map((z) => ({ family: z.family, dir: z.dir > 0 ? 'bull' : 'bear', top: round(z.top), bottom: round(z.bottom), since: iso(z.born) })),
      marks: cut(r.marks, 50).map((m) => ({ time: iso(m.t), kind: m.kind, price: round(m.price), detail: m.detail })),
      exportedTo: file,
      caveat: 'Simulated outcomes from OHLC, not real execution. Scores are not probabilities. Values are exact or null.',
    };
  },
});
