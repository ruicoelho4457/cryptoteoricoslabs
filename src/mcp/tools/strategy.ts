import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { BadRequestError } from '../../errors.ts';
import { ParamError } from '../../indicators/index.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const round = (n: number | null | undefined): number | null => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(12)));
const iso = (t: number): string => new Date(t).toISOString();

export const getStrategy = defineTool({
  name: 'get_strategy',
  title: 'Strategy back-test (user Pine strategies)',
  access: 'read',
  description:
    "The user's Pine strategies, ported to the app and back-tested server-side on the exchange's closed candles. LONG only. Available: `galaxylevel_r24` («Galaxylevel r24 — Backtest», daily 1D only, BTC as context, time-based exits after 20/40 candles) and `obfvg_saidas` («OB/FVG v14.7.4-R · SAÍDAS CONSOLIDADAS», any timeframe, SUPER BUY lots with stop/TP/break-even/EMA exits). " +
    'It emulates the TradingView broker: orders are placed at the close of a candle and filled at the NEXT open (market orders ± slippage ticks; stop fills at the stop, or at the open on a gap, minus slippage; percent commission on both sides). The stop only exists from the candle after the entry. Nothing is ever sent: alert messages are computed and returned as text only. ' +
    'Returns: `summary` (net profit, profit factor, % profitable, drawdown…), `trades` (entry/exit time, price, qty, commissions, net P&L, reason, alert JSON), `open` position, `pending` orders for the next open, the latest indicator values (`last`). ' +
    "`history` 'max' reproduces TradingView's full-history state; a limited history starts the strategy at the first loaded candle and the result says so in `notes`. " +
    'Set `export` to write the per-candle Pine data-window series (indicator values, signals, equity…) or the trades list to a CSV in the app export folder.',
  input: {
    strategy: z.enum(['galaxylevel_r24', 'obfvg_saidas']).default('galaxylevel_r24').describe('Strategy id.'),
    instrument: instrumentArg,
    timeframe: z.string().describe("Exchange timeframe, e.g. '15m','1h','4h','1d'."),
    history: z.union([z.literal('max'), z.number().int().min(300).max(1_000_000)]).default(20000).describe("Chart candles to use: an integer ≥ 300 or 'max' (all available; slower the first time)."),
    params: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional().describe('Overrides of the Pine inputs by variable name (e.g. initialCapital, commissionPct, slippageTicks, pesoEstrela, xMode, xBudget). Unknown names are rejected.'),
    trades: z.number().int().min(0).max(1000).default(30).describe('How many of the most recent trades to return.'),
    export: z.enum(['bars_csv', 'trades_csv']).optional().describe('Also write a CSV to the export folder and return its path.'),
  },
  async handler({ strategy, instrument, timeframe, history, params, trades, export: exp }, ctx) {
    const q = { strategy, instrument, timeframe, history, params };
    let r;
    try { r = await ctx.svc.strategies.compute(q); } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    let file: string | null = null;
    if (exp) {
      const body = exp === 'bars_csv'
        ? await ctx.svc.strategies.barsCsv(q)
        : ['id,entry_utc,entry_price,exit_utc,exit_price,qty,entry_commission,exit_commission,gross,net,bars,exit_reason', ...r.trades.map((t) => [t.id, iso(t.entryT), t.entryPrice, iso(t.exitT), t.exitPrice, t.qty, t.entryCommission, t.exitCommission, t.gross, t.net, t.bars, t.exitComment].join(','))].join('\n') + '\n';
      await mkdir(ctx.cfg.exportDir, { recursive: true });
      file = join(ctx.cfg.exportDir, `strategy_${strategy}_${instrument.replace(/[^A-Za-z0-9]+/g, '_')}_${timeframe}_${exp}.csv`);
      if (!resolve(file).startsWith(resolve(ctx.cfg.exportDir) + sep)) throw new Error('nome de ficheiro de exportação inválido');
      await writeFile(file, body);
    }
    const cut = <T>(a: T[], n: number): T[] => (n === 0 ? [] : a.slice(-n));
    return {
      strategy: r.strategy, instrument: r.instrument, timeframe: r.timeframe, ticker: r.ticker, tick: r.tick, meta: r.meta,
      range: { from: iso(r.range.from), to: iso(r.range.to), bars: r.range.bars, requested: r.range.requested, complete: r.range.complete },
      notes: r.notes, summary: Object.fromEntries(Object.entries(r.summary).map(([k, v]) => [k, round(v as number | null)])),
      tradesTotal: r.trades.length,
      trades: cut(r.trades, trades).map((t) => ({ id: t.id, entry: iso(t.entryT), entryPrice: t.entryPrice, exit: iso(t.exitT), exitPrice: t.exitPrice, qty: t.qty, entryCommission: round(t.entryCommission), exitCommission: round(t.exitCommission), net: round(t.net), bars: t.bars, exitReason: t.exitComment, entryAlert: t.entryAlert, exitAlert: t.exitAlert })),
      open: r.open ? { entry: iso(r.open.entryT), entryPrice: r.open.entryPrice, qty: r.open.qty, unrealized: round(r.open.unrealized), stop: round(r.open.stop) } : null,
      pending: r.pending, last: { time: iso(r.last.t), position: r.last.position, indicators: Object.fromEntries(r.indicators.map((x) => [x.label, round(x.value)])) }, warnings: r.warnings,
      exportedTo: file,
      caveat: 'Simulated back-test on OHLC candles, not real execution or advice. Nothing is sent to any exchange or webhook. Values are exact or null.',
    };
  },
});
