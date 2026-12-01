import type { BookLevel, MarketCandle, MarketLiquidation, MarketTrade, OrderBookSnapshot } from '../contracts/index.ts';

/**
 * Agregações puras usadas pelas ferramentas MCP. Só estatística descritiva dos dados recebidos (sem indicadores nem sinais):
 * servem para o agente não ter de receber milhares de linhas brutas no contexto.
 */

const round = (x: number, d = 8): number => (Number.isFinite(x) ? Number(x.toFixed(d)) : NaN);

export function summarizeCandles(candles: readonly MarketCandle[]) {
  if (!candles.length) return null;
  const first = candles[0]!; const last = candles[candles.length - 1]!;
  let high = -Infinity; let low = Infinity; let volume = 0; let rangeSum = 0;
  for (const c of candles) { high = Math.max(high, c.high); low = Math.min(low, c.low); volume += c.volume; rangeSum += c.close ? (c.high - c.low) / c.close : 0; }
  const rets: number[] = [];
  for (let i = 1; i < candles.length; i++) { const a = candles[i - 1]!.close; const b = candles[i]!.close; if (a > 0 && b > 0) rets.push(Math.log(b / a)); }
  const mean = rets.reduce((s, x) => s + x, 0) / Math.max(1, rets.length);
  const sd = Math.sqrt(rets.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, rets.length - 1));
  return {
    count: candles.length, fromTs: first.ts, toTs: last.ts,
    open: first.open, close: last.close, high, low, volume: round(volume),
    changePct: first.open ? round(((last.close - first.open) / first.open) * 100, 4) : null,
    avgRangePct: round((rangeSum / candles.length) * 100, 4),
    /** Desvio-padrão dos retornos logarítmicos de fecho a fecho (por vela, não anualizado). */
    stdevLogReturnPct: rets.length > 1 ? round(sd * 100, 4) : null,
    unconfirmedClosed: candles.filter((c) => c.state === 'closed' && !c.reconciled).length,
    forming: candles.filter((c) => c.state === 'forming').length,
  };
}

const sumAmount = (lv: readonly BookLevel[]) => lv.reduce((s, l) => s + l.amount, 0);

export function bookStats(b: Pick<OrderBookSnapshot, 'bids' | 'asks'>) {
  const bb = b.bids[0]; const ba = b.asks[0];
  if (!bb || !ba) return null;
  const mid = (bb.price + ba.price) / 2;
  const spread = ba.price - bb.price;
  const topN = Math.min(10, b.bids.length, b.asks.length);
  const bidTop = sumAmount(b.bids.slice(0, topN)); const askTop = sumAmount(b.asks.slice(0, topN));
  const within = (bps: number) => {
    const lo = mid * (1 - bps / 10_000); const hi = mid * (1 + bps / 10_000);
    return { bidAmount: round(sumAmount(b.bids.filter((l) => l.price >= lo))), askAmount: round(sumAmount(b.asks.filter((l) => l.price <= hi))) };
  };
  const reachBps = (side: readonly BookLevel[]) => (side.length ? round((Math.abs(side[side.length - 1]!.price - mid) / mid) * 10_000, 2) : 0);
  return {
    bestBid: bb.price, bestAsk: ba.price, mid: round(mid), spread: round(spread), spreadBps: round((spread / mid) * 10_000, 3),
    levels: { bids: b.bids.length, asks: b.asks.length },
    /** Quantidade (unidade do mercado) nos 10 melhores níveis e desequilíbrio bid/(bid+ask). */
    top10: { bidAmount: round(bidTop), askAmount: round(askTop), bidShare: bidTop + askTop > 0 ? round(bidTop / (bidTop + askTop), 4) : null },
    /** Liquidez dentro de X bps do mid; só fiável se o livro chegar tão longe (ver `reachBps`). */
    withinBps: { '5': within(5), '10': within(10), '25': within(25), '50': within(50), '100': within(100) },
    reachBps: { bid: reachBps(b.bids), ask: reachBps(b.asks) },
  };
}

export function tradeStats(trades: readonly MarketTrade[], opts: { sideValidated: boolean; topN: number; contractAmountsUnknown: boolean }) {
  if (!trades.length) return { count: 0 };
  let vol = 0; let notional = 0; let min = Infinity; let max = -Infinity;
  let buyVol = 0; let sellVol = 0; let buyN = 0; let sellN = 0;
  for (const t of trades) {
    vol += t.amount; notional += t.price * t.amount; min = Math.min(min, t.price); max = Math.max(max, t.price);
    if (opts.sideValidated) { if (t.side === 'buy') { buyVol += t.amount; buyN++; } else if (t.side === 'sell') { sellVol += t.amount; sellN++; } }
  }
  const sorted = [...trades].sort((a, b) => a.ts - b.ts);
  const spanMs = Math.max(1, sorted[sorted.length - 1]!.ts - sorted[0]!.ts);
  const buckets = new Map<number, number>();
  for (const t of trades) { const k = Math.floor(t.ts / 1000) * 1000; buckets.set(k, (buckets.get(k) ?? 0) + t.amount); }
  const perSecond = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, round(v)]);
  return {
    count: trades.length, firstTs: sorted[0]!.ts, lastTs: sorted[sorted.length - 1]!.ts,
    amount: round(vol), notionalQuote: opts.contractAmountsUnknown ? null : round(notional, 4), vwap: vol > 0 ? round(notional / vol) : null,
    open: sorted[0]!.price, close: sorted[sorted.length - 1]!.price, min, max,
    tradesPerSecond: round((trades.length / spanMs) * 1000, 3),
    aggressor: opts.sideValidated
      ? { buyAmount: round(buyVol), sellAmount: round(sellVol), buyCount: buyN, sellCount: sellN, deltaAmount: round(buyVol - sellVol) }
      : null,
    largest: [...trades].sort((a, b) => b.amount - a.amount).slice(0, opts.topN).map((t) => ({ t: t.ts, price: t.price, amount: t.amount, side: opts.sideValidated ? (t.side ?? null) : null })),
    perSecondAmount: perSecond,
  };
}

export function liquidationStats(liqs: readonly MarketLiquidation[]) {
  const by = { buy: { count: 0, amount: 0, quote: 0 }, sell: { count: 0, amount: 0, quote: 0 }, unknown: { count: 0, amount: 0, quote: 0 } };
  for (const l of liqs) { const k = by[l.orderSide ?? 'unknown']; k.count++; k.amount += l.amount; k.quote += l.quoteValue ?? l.price * l.amount; }
  const out = (x: { count: number; amount: number; quote: number }) => ({ count: x.count, amount: round(x.amount), quoteValue: round(x.quote, 2) });
  return { count: liqs.length, byOrderSide: { buy: out(by.buy), sell: out(by.sell), unknown: out(by.unknown) } };
}

export function numericSeriesStats(values: readonly number[]) {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return null;
  return { min: Math.min(...v), max: Math.max(...v), first: v[0]!, last: v[v.length - 1]!, avg: round(v.reduce((s, x) => s + x, 0) / v.length) };
}

// ------------------------------------------------------------------ CSV
const csvCell = (x: unknown): string => {
  if (x === null || x === undefined) return '';
  const s = String(x);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function csvLine(cells: readonly unknown[]): string { return cells.map(csvCell).join(',') + '\n'; }
