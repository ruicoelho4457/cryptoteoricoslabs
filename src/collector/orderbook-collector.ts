import type { AppConfig } from '../config.ts';
import type { BookLevel, ConnectionState, ConnectionStatus, Instrument, MarketType, OrderBookSnapshot } from '../contracts/index.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { PublicExchange, RawBook } from '../connector/public-exchange.ts';
import type { Logger } from '../logger.ts';
import { errMessage } from '../util/async.ts';
import type { Collector } from './candle-collector.ts';
import { ResilientFeed } from './resilient-feed.ts';

/**
 * Parâmetro `limit` de `watchOrderBook` aceite por cada exchange. Valores MEDIDOS no BTC (2026-11-07 e 08): Binance aceita 20 (e 100…), OKX 400 (menos obriga a canais com login), Bybit 200 em
 * derivados (aceita 1, 50, 200…; 500 dá erro; o spot mantém 50 até ser medido); a Kraken só aceita 10, 25, 100, 500 ou 1000.
 */
const BOOK_LIMIT: Record<string, number> = { okx: 400, kraken: 25 };
const DEFAULT_BOOK_LIMIT = 20;
const CROSSED_TOLERANCE = 5;
/** Após (re)subscrever, o CCXT pode entregar um livro ainda incompleto (poucos níveis): só se publica depois deste período ou com níveis suficientes. */
const WARMUP_MS = 3_000;
const WARMUP_MIN_LEVELS = 5;

export function bookLimitFor(exchange: string, marketType?: MarketType): number {
  if (exchange === 'bybit') return marketType === 'swap' || marketType === 'future' ? 200 : 50;
  return BOOK_LIMIT[exchange] ?? DEFAULT_BOOK_LIMIT;
}

export interface OrderBookCollectorDeps {
  cfg: AppConfig;
  inst: Instrument;
  exchange: PublicExchange;
  bus: MarketDataBus;
  log: Logger;
  backoff?: { baseMs: number; maxMs: number };
}

/** Copia os `depth` melhores níveis, garante a ordem (bids ↓, asks ↑) e valida números. Devolve também notas de integridade. */
export function topOfBook(book: RawBook, depth: number): { bids: BookLevel[]; asks: BookLevel[]; notes: string[] } {
  const notes: string[] = [];
  const clean = (side: ReadonlyArray<readonly number[]>): BookLevel[] => {
    const out: BookLevel[] = [];
    // Só um prefixo: o livro do Coinbase tem milhares de níveis e o CCXT já o mantém ordenado.
    const n = Math.min(side.length, depth * 4);
    for (let i = 0; i < n; i++) {
      const lvl = side[i]!;
      const price = lvl[0]; const amount = lvl[1];
      if (typeof price === 'number' && typeof amount === 'number' && Number.isFinite(price) && Number.isFinite(amount) && amount > 0) out.push({ price, amount });
    }
    return out;
  };
  // Só se ordena (e copia) o suficiente: alguns livros (Coinbase) trazem milhares de níveis.
  const sortedDesc = (a: BookLevel[]) => a.every((l, i) => i === 0 || a[i - 1]!.price >= l.price);
  const sortedAsc = (a: BookLevel[]) => a.every((l, i) => i === 0 || a[i - 1]!.price <= l.price);
  let bids = clean(book.bids);
  let asks = clean(book.asks);
  if (!sortedDesc(bids)) { bids.sort((x, y) => y.price - x.price); notes.push('bids-resorted'); }
  if (!sortedAsc(asks)) { asks.sort((x, y) => x.price - y.price); notes.push('asks-resorted'); }
  bids = bids.slice(0, depth);
  asks = asks.slice(0, depth);
  return { bids, asks, notes };
}

/**
 * Livro de ordens L2 (`watchOrderBook`). O CCXT Pro mantém o livro sincronizado (snapshot + incrementais, nonce/checksum quando a
 * exchange os tem); aqui publica-se um instantâneo dos melhores níveis, no máximo a cada `bookIntervalMs`. Validações:
 * ordem dos níveis, livro cruzado (bid ≥ ask → resincroniza), regressão do número de sequência.
 * Os incrementais brutos não são expostos pelo CCXT (ver docs/ARCHITECTURE.md).
 */
export class OrderBookCollector implements Collector {
  readonly kind = 'orderbook' as const;
  readonly instrumentKey: string;
  readonly timeframe = undefined;
  private readonly feed: ResilientFeed;
  private readonly limit: number;
  private lastPublish = 0;
  private trailing?: NodeJS.Timeout;
  private pending: { snap: OrderBookSnapshot; sig: string } | null = null;
  private lastPublishedSig = '';
  private warmupUntil = 0;
  private lastNonce: number | undefined;
  private crossed = 0;
  private lastTop = { bid: NaN, ask: NaN };
  private stopped = false;
  private since = Date.now();
  private statusInfo: { state: ConnectionState; attempt: number; detail?: string } = { state: 'stopped', attempt: 0 };
  updates = 0;
  crossedResyncs = 0;

  constructor(private readonly d: OrderBookCollectorDeps) {
    this.instrumentKey = d.inst.key;
    this.limit = bookLimitFor(d.inst.exchange, d.inst.marketType);
    this.feed = new ResilientFeed({
      name: `${d.inst.key}|book`,
      staleAfterMs: Math.max(d.cfg.staleAfterMs, 30_000),
      backoffBaseMs: d.backoff?.baseMs,
      backoffMaxMs: d.backoff?.maxMs,
      log: d.log,
      // Livro parado ≠ falha: confirma por REST se o melhor bid/ask continua igual.
      verifyQuiet: async () => {
        const b = await d.exchange.fetchOrderBook(d.inst.symbol, 5);
        const t = topOfBook(b, 1);
        return t.bids[0]?.price === this.lastTop.bid && t.asks[0]?.price === this.lastTop.ask;
      },
      onState: (state, info) => {
        this.statusInfo = { state, ...info };
        this.since = Date.now();
        d.log.info('estado do livro de ordens', { instrument: d.inst.key, state, attempt: info.attempt, detail: info.detail });
        d.bus.publish({ type: 'status', status: this.status() });
      },
      hooks: {
        setup: async () => { this.lastNonce = undefined; this.crossed = 0; this.warmupUntil = Date.now() + WARMUP_MS; },
        step: () => this.step(),
        teardown: async () => {
          try { await d.exchange.unWatchOrderBook(d.inst.symbol); } catch (err) { d.log.debug('unWatchOrderBook falhou (ignorado)', { err: errMessage(err) }); }
        },
      },
    });
  }

  start(): void { this.stopped = false; this.feed.start(); }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.trailing);
    await this.feed.stop();
  }

  status(): ConnectionStatus {
    return {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, kind: 'orderbook',
      state: this.statusInfo.state, method: 'watchOrderBook', since: this.since,
      lastDataTs: this.feed.lastData || undefined, attempt: this.statusInfo.attempt, detail: this.statusInfo.detail,
    };
  }

  private async step(): Promise<void> {
    const book = await this.d.exchange.watchOrderBook(this.d.inst.symbol, this.limit);
    if (this.stopped) return;
    const receivedTs = Date.now();
    const { bids, asks, notes } = topOfBook(book, this.d.cfg.bookDepth);
    if (!bids.length || !asks.length) return;
    this.updates++;
    this.feed.markData();

    if (bids[0]!.price >= asks[0]!.price) {
      // Livro cruzado = estado inconsistente: não se publica; se persistir, força nova subscrição (snapshot novo).
      if (++this.crossed > CROSSED_TOLERANCE) {
        this.crossed = 0; this.crossedResyncs++;
        throw new Error('livro de ordens cruzado de forma persistente');
      }
      return;
    }
    this.crossed = 0;
    if (typeof book.nonce === 'number') {
      if (this.lastNonce !== undefined && book.nonce < this.lastNonce) notes.push('sequence-regression');
      this.lastNonce = book.nonce;
    }
    this.lastTop = { bid: bids[0]!.price, ask: asks[0]!.price };
    if (Date.now() < this.warmupUntil && Math.min(bids.length, asks.length) < Math.min(this.d.cfg.bookDepth, WARMUP_MIN_LEVELS)) return; // livro ainda incompleto
    const sig = `${bids.map((l) => `${l.price}:${l.amount}`).join(',')}|${asks.map((l) => `${l.price}:${l.amount}`).join(',')}`;
    const snap: OrderBookSnapshot = {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey,
      marketTs: typeof book.timestamp === 'number' ? book.timestamp : undefined, receivedTs,
      sequence: typeof book.nonce === 'number' ? book.nonce : undefined,
      bids, asks, depth: Math.min(bids.length, asks.length), origin: 'websocket',
      quality: { method: 'watchOrderBook', notes: notes.length ? notes : undefined },
    };
    this.emit(snap, sig);
  }

  /**
   * No máximo 1 instantâneo por `bookIntervalMs`, nunca o mesmo livro duas vezes seguidas (comparado com o último PUBLICADO, não com o
   * último recebido) e o último estado nunca se perde. Há um único temporizador de envio diferido; ao disparar volta a verificar o
   * intervalo (uma publicação imediata entretanto feita não pode ser seguida por outra 1 ms depois).
   */
  private emit(snap: OrderBookSnapshot, sig: string): void {
    this.pending = { snap, sig };
    this.flush();
  }

  private flush(): void {
    if (!this.pending || this.stopped) return;
    const wait = this.d.cfg.bookIntervalMs - (Date.now() - this.lastPublish);
    if (wait > 0) {
      if (!this.trailing) {
        this.trailing = setTimeout(() => { this.trailing = undefined; this.flush(); }, wait);
        this.trailing.unref();
      }
      return;
    }
    const { snap, sig } = this.pending;
    this.pending = null;
    if (sig === this.lastPublishedSig) return;
    this.lastPublishedSig = sig;
    this.lastPublish = Date.now();
    this.d.bus.publish({ type: 'orderbook-snapshot', snapshot: snap });
  }
}
