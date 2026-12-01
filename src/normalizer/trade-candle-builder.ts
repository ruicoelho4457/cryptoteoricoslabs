import type { MarketCandle, MarketTrade } from '../contracts/index.ts';
import { alignDown, isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';

export interface BuilderOutput {
  /** Vela atualizada (em formação). Ausente se a transação foi ignorada. */
  candle?: MarketCandle;
  /** Velas que acabaram de fechar por mudança de período. */
  closed: MarketCandle[];
  ignored?: 'duplicate' | 'late' | 'invalid';
}

/**
 * Reconstrói velas a partir de transações (fallback quando a exchange não tem `watchOHLCV`).
 * Só para timeframes fixos. A primeira vela construída pode ser parcial (a recolha pode ter começado a meio do período):
 * fica marcada com a nota `partial-bar-from-trades` até ser reconciliada com a fonte oficial via REST.
 * Volume = soma das quantidades das transações (unidade base reportada pela exchange).
 */
export class TradeCandleBuilder {
  private cur: MarketCandle | null = null;
  private openTradeTs = 0;
  private closeTradeTs = 0;
  private lastClosedTs = -Infinity;
  private readonly seen = new Set<string>();
  private readonly seenOrder: string[] = [];
  private firstBar = true;
  private readonly tfMs: number;

  constructor(
    private readonly exchange: string,
    private readonly instrumentKey: string,
    private readonly timeframe: string,
    private readonly maxSeen = 10_000,
  ) {
    if (!isFixedTimeframe(timeframe)) throw new Error(`TradeCandleBuilder só suporta timeframes fixos (≤1d): ${timeframe}`);
    this.tfMs = timeframeMs(timeframe);
  }

  ingest(trade: MarketTrade): BuilderOutput {
    if (!(trade.price > 0) || !(trade.amount >= 0)) return { closed: [], ignored: 'invalid' };
    if (this.seen.has(trade.dedupKey)) return { closed: [], ignored: 'duplicate' };
    this.remember(trade.dedupKey);

    const barTs = alignDown(trade.ts, this.timeframe);
    const closed: MarketCandle[] = [];
    if ((this.cur && barTs < this.cur.ts) || barTs <= this.lastClosedTs) return { closed, ignored: 'late' };

    if (!this.cur || barTs > this.cur.ts) {
      if (this.cur) {
        closed.push({ ...this.cur, state: 'closed' });
        this.lastClosedTs = this.cur.ts;
      }
      const partial = this.firstBar;
      this.firstBar = false;
      this.cur = {
        exchange: this.exchange,
        instrumentKey: this.instrumentKey,
        timeframe: this.timeframe,
        ts: barTs,
        open: trade.price, high: trade.price, low: trade.price, close: trade.price,
        volume: trade.amount,
        state: 'forming',
        origin: 'derived',
        receivedTs: trade.receivedTs,
        reconciled: false,
        quality: { method: 'watchTrades→candle', notes: partial ? ['partial-bar-from-trades'] : undefined },
      };
      this.openTradeTs = trade.ts;
      this.closeTradeTs = trade.ts;
    } else {
      const c = this.cur;
      // Transações podem chegar fora de ordem dentro do período: o open/close seguem o instante de mercado.
      c.high = Math.max(c.high, trade.price);
      c.low = Math.min(c.low, trade.price);
      if (trade.ts >= this.closeTradeTs) { c.close = trade.price; this.closeTradeTs = trade.ts; }
      if (trade.ts < this.openTradeTs) { c.open = trade.price; this.openTradeTs = trade.ts; }
      c.volume += trade.amount;
      c.receivedTs = trade.receivedTs;
    }
    return { candle: { ...this.cur }, closed };
  }

  /** Fecha por tempo uma vela cujo período terminou sem nova transação. */
  closeIfElapsed(now: number): MarketCandle | null {
    if (this.cur && this.cur.ts + this.tfMs <= now) {
      const done = { ...this.cur, state: 'closed' as const };
      this.lastClosedTs = this.cur.ts;
      this.cur = null;
      return done;
    }
    return null;
  }

  private remember(key: string): void {
    this.seen.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > this.maxSeen) this.seen.delete(this.seenOrder.shift()!);
  }
}
