import { z } from 'zod';
import type { DerivativesMarketData, MarketLiquidation, MarketTrade, OrderBookSnapshot } from '../../contracts/index.ts';
import { isAggressorSideValidated } from '../../normalizer/normalizer.ts';
import { bookStats, liquidationStats, numericSeriesStats, tradeStats } from '../aggregate.ts';
import { defineTool } from '../registry.ts';
import { watch } from '../watch.ts';
import { instrumentArg } from './discovery.ts';

const seconds = z.number().min(1).max(60).default(10).describe('How long to listen to the live feed (1-60 s).');
const sampleMs = z.number().int().min(200).max(10_000).default(1000).describe('Minimum spacing between returned samples (ms).');

function meta(r: { status: { state: string; method: string; detail?: string | undefined }; elapsedMs: number; early: boolean }) {
  return { collector: { state: r.status.state, method: r.status.method, detail: r.status.detail ?? null }, elapsedMs: r.elapsedMs, endedEarly: r.early };
}

const snapsOf = (events: ReturnType<typeof Array.prototype.slice>) => (events as Array<{ type: string; snapshot?: OrderBookSnapshot }>).flatMap((e) => (e.type === 'orderbook-snapshot' && e.snapshot ? [e.snapshot] : []));

export const snapshotOrderbook = defineTool({
  name: 'snapshot_orderbook',
  title: 'Order book snapshot',
  access: 'read',
  description:
    'Current L2 order book for an instrument (live WebSocket), with derived stats: best bid/ask, mid, spread (bps), bid/ask amounts in the top 10 levels and within 5/10/25/50/100 bps of mid, and how far the book reaches (reachBps — liquidity-within-X figures are only reliable if reachBps covers X). ' +
    'Amounts are in the market unit (see volumeUnit). Depth is limited to the app setting CTL_BOOK_DEPTH (default 20 levels per side). Fails with a clear error where the exchange has no order book feed.',
  input: { instrument: instrumentArg, levels: z.number().int().min(1).max(100).default(10).describe('How many levels per side to return.') },
  async handler({ instrument, levels }, ctx, { signal }) {
    const r = await watch(ctx.svc, 'orderbook', instrument, ['orderbook-snapshot'], 12, signal, { until: (e) => e.length >= 1 });
    const snap = snapsOf(r.events).at(-1);
    if (!snap) throw new Error(`Sem instantâneo do livro em 12 s (estado: ${r.status.state}${r.status.detail ? ' — ' + r.status.detail : ''}).`);
    return { instrument, ts: snap.marketTs ?? snap.receivedTs, sequence: snap.sequence ?? null, bids: snap.bids.slice(0, levels).map((l) => [l.price, l.amount]), asks: snap.asks.slice(0, levels).map((l) => [l.price, l.amount]), stats: bookStats(snap), notes: snap.quality.notes ?? [], ...meta(r) };
  },
});

export const watchOrderbook = defineTool({
  name: 'watch_orderbook',
  title: 'Watch the order book',
  access: 'read',
  description:
    'Listens to the live order book for N seconds and returns a time series of samples [t, mid, spreadBps, bidShareTop10, bidAmountTop10, askAmountTop10] plus first/last snapshots and summary stats (mid range, average spread, average imbalance, update count). ' +
    'Use it to study spread behaviour, imbalance and liquidity changes around events. Max 60 s per call.',
  input: { instrument: instrumentArg, seconds, sample_ms: sampleMs },
  async handler({ instrument, seconds: s, sample_ms }, ctx, { signal }) {
    const r = await watch(ctx.svc, 'orderbook', instrument, ['orderbook-snapshot'], s, signal);
    const snaps = snapsOf(r.events);
    const samples: number[][] = [];
    let last = -Infinity;
    for (const sn of snaps) {
      if (sn.receivedTs - last < sample_ms) continue;
      const st = bookStats(sn); if (!st) continue;
      last = sn.receivedTs;
      samples.push([sn.receivedTs, st.mid, st.spreadBps, st.top10.bidShare ?? NaN, st.top10.bidAmount, st.top10.askAmount]);
    }
    const col = (i: number) => samples.map((x) => x[i]!);
    return {
      instrument, updates: snaps.length, columns: ['t', 'mid', 'spreadBps', 'bidShareTop10', 'bidAmountTop10', 'askAmountTop10'], samples,
      summary: { mid: numericSeriesStats(col(1)), spreadBps: numericSeriesStats(col(2)), bidShareTop10: numericSeriesStats(col(3)) },
      first: snaps[0] ? { ts: snaps[0].receivedTs, stats: bookStats(snaps[0]) } : null,
      last: snaps.at(-1) ? { ts: snaps.at(-1)!.receivedTs, bids: snaps.at(-1)!.bids.slice(0, 10).map((l) => [l.price, l.amount]), asks: snaps.at(-1)!.asks.slice(0, 10).map((l) => [l.price, l.amount]), stats: bookStats(snaps.at(-1)!) } : null,
      ...meta(r),
    };
  },
});

export const watchTrades = defineTool({
  name: 'watch_trades',
  title: 'Watch trades',
  access: 'read',
  description:
    'Listens to live public trades for N seconds and returns aggregated stats: count, total amount, notional (quote), VWAP, open/close/min/max price, trades per second, the largest trades and amount per second. ' +
    "Aggressor stats (buy/sell amount and delta) are only returned where the taker side is validated (binance, bybit, okx); elsewhere 'aggressor' is null — never guessed. For derivatives on exchanges where volumeUnit is 'unknown' (e.g. KuCoin futures) amounts are contract lots and notional is null. Max 60 s per call.",
  input: { instrument: instrumentArg, seconds, top_n: z.number().int().min(1).max(50).default(10) },
  async handler({ instrument, seconds: s, top_n }, ctx, { signal }) {
    const inst = await ctx.svc.instrument(instrument);
    const r = await watch(ctx.svc, 'trades', instrument, ['trade'], s, signal);
    const trades = (r.events as Array<{ type: string; trade?: MarketTrade }>).flatMap((e) => (e.type === 'trade' && e.trade ? [e.trade] : []));
    return { instrument, volumeUnit: inst.volumeUnit, sideValidated: isAggressorSideValidated(inst.exchange), stats: tradeStats(trades, { sideValidated: isAggressorSideValidated(inst.exchange), topN: top_n, contractAmountsUnknown: inst.volumeUnit === 'unknown' && inst.marketType !== 'spot' }), ...meta(r) };
  },
});

export const watchDerivatives = defineTool({
  name: 'watch_derivatives',
  title: 'Watch derivatives data',
  access: 'read',
  description:
    'Listens to live derivatives data of a perpetual/future for N seconds: samples [t, openInterest, openInterestValue, funding, nextFundingTs, mark, index] (fields the exchange does not provide are null) plus the last state and mark/OI ranges. ' +
    'Mark updates ~1/s on binance/okx/kucoin (WebSocket); other exchanges update every CTL_DERIVATIVES_POLL_MS (default 10 s) by REST. Open interest and funding come by REST on all exchanges. Fails for spot instruments.',
  input: { instrument: instrumentArg, seconds, sample_ms: sampleMs },
  async handler({ instrument, seconds: s, sample_ms }, ctx, { signal }) {
    const r = await watch(ctx.svc, 'derivatives', instrument, ['derivatives'], s, signal);
    const ds = (r.events as Array<{ type: string; data?: DerivativesMarketData }>).flatMap((e) => (e.type === 'derivatives' && e.data ? [e.data] : []));
    const samples: Array<Array<number | null>> = [];
    let last = -Infinity;
    for (const d of ds) {
      if (d.receivedTs - last < sample_ms) continue;
      last = d.receivedTs;
      samples.push([d.receivedTs, d.openInterest ?? null, d.openInterestValue ?? null, d.fundingRate ?? null, d.nextFundingTs ?? null, d.markPrice ?? null, d.indexPrice ?? null]);
    }
    const num = (i: number) => samples.map((x) => x[i]).filter((x): x is number => x !== null);
    const lastD = ds.at(-1);
    return {
      instrument, columns: ['t', 'openInterest', 'openInterestValue', 'funding', 'nextFundingTs', 'mark', 'index'], samples,
      last: lastD ? { openInterest: lastD.openInterest ?? null, openInterestValue: lastD.openInterestValue ?? null, funding: lastD.fundingRate ?? null, nextFundingTs: lastD.nextFundingTs ?? null, mark: lastD.markPrice ?? null, index: lastD.indexPrice ?? null, premiumPct: lastD.markPrice && lastD.indexPrice ? Number(((lastD.markPrice / lastD.indexPrice - 1) * 100).toFixed(5)) : null, methods: lastD.quality.method, notes: lastD.quality.notes ?? [] } : null,
      summary: { mark: numericSeriesStats(num(5)), openInterest: numericSeriesStats(num(1)) }, ...meta(r),
    };
  },
});

export const watchLiquidations = defineTool({
  name: 'watch_liquidations',
  title: 'Watch liquidations',
  access: 'read',
  description:
    'Listens to public liquidation events of a perpetual/future for N seconds (binance, bybit, okx only). Returns the events [t, price, amount, quoteValue, orderSide] and totals by order side. ' +
    "COVERAGE IS PARTIAL by design of the exchanges (e.g. Binance sends at most one per second per symbol): never present the totals as total market liquidations. An empty result is normal in a quiet market. 'orderSide' is the side of the forced liquidation ORDER: 'sell' = a long position was liquidated, 'buy' = a short was liquidated (Bybit's position side is inverted for you). 'amount' is base currency, 'quoteValue' the notional.",
  input: { instrument: instrumentArg, seconds: z.number().min(1).max(60).default(30) },
  async handler({ instrument, seconds: s }, ctx, { signal }) {
    const r = await watch(ctx.svc, 'liquidations', instrument, ['liquidation'], s, signal);
    const liqs = (r.events as Array<{ type: string; liquidation?: MarketLiquidation }>).flatMap((e) => (e.type === 'liquidation' && e.liquidation ? [e.liquidation] : []));
    return { instrument, columns: ['t', 'price', 'amount', 'quoteValue', 'orderSide'], events: liqs.slice(-200).map((l) => [l.ts, l.price, l.amount, l.quoteValue ?? null, l.orderSide ?? null]), stats: liquidationStats(liqs), caveat: 'partial coverage', ...meta(r) };
  },
});
