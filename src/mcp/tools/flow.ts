import { z } from 'zod';
import { roundSig } from '../../flow/formulas.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const round = (n: number | null | undefined): number | null => roundSig(n);

export const getOrderFlow = defineTool({
  name: 'get_order_flow',
  title: 'Order flow: Volume, Delta, CVD, Liq Δ',
  access: 'read',
  description:
    'Order-flow table the app shows under the chart, per candle, with exactly the same numbers. ALL values are in the quote currency (USDT/USDC/USD; COIN-M contracts are converted to USD) — see `unit`. ' +
    'volume = traded notional; buy = aggressive (taker) buy volume; sell = volume − buy; delta = buy − sell; cvd = running sum of delta over the returned window (relative to its first candle; a candle without delta restarts it); ' +
    'liqBuy = forced BUY liquidations (shorts liquidated), liqSell = forced SELL liquidations (longs liquidated), liqDelta = liqBuy − liqSell (positive = forced buying). ' +
    'null means UNKNOWN, never zero: nothing is estimated. Sources: Binance (spot, USDⓈ-M, COIN-M) = native klines with taker-buy volume, exact and historical; Bybit/OKX linear+spot = trades recorded live by the app, available only from when it started following that instrument and only for minutes it was connected for the whole minute (the call itself starts recording); ' +
    'liquidations (Binance/Bybit/OKX derivatives) = recorded live, PARTIAL coverage by exchange design (Binance sends at most one per second per symbol) — never present them as total market liquidations. Other exchanges have no validated aggressor side: delta/cvd are null. The last candle may be still forming (forming=1).',
  input: {
    instrument: instrumentArg,
    timeframe: z.string().describe("Exchange timeframe, e.g. '1m','5m','1h','4h','1d'."),
    candles: z.number().int().min(1).max(1000).default(100).describe('How many of the latest candles to return.'),
  },
  async handler({ instrument, timeframe, candles }, ctx) {
    const r = await ctx.svc.candles(instrument, timeframe, { limit: candles });
    const first = r.candles[0]?.ts; const last = r.candles.at(-1)?.ts;
    if (first === undefined || last === undefined) return { instrument, timeframe, rows: [], note: 'no candles' };
    const f = await ctx.svc.flow.get(instrument, timeframe, first, last);
    const byT = new Map(f.rows.map((row) => [row[0] as number, row]));
    const rows = r.candles.map((c) => {
      const x = byT.get(c.ts);
      return [c.ts, ...(x ? x.slice(1).map((v) => round(v)) : [null, null, null, null, null, null, null, null, 0])];
    });
    const known = rows.filter((x) => x[4] !== null);
    return {
      instrument, timeframe, unit: f.unit, source: { delta: f.support.delta, liquidations: f.support.liquidations }, recording: f.recording, notes: f.support.notes,
      coverage: { candles: rows.length, withDelta: known.length, withLiquidations: rows.filter((x) => x[8] !== null).length },
      columns: f.columns, rows,
    };
  },
});
