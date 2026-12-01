import type { AppConfig } from '../config.ts';
import type { ConnectionState, ConnectionStatus, Instrument, MarketTrade } from '../contracts/index.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { PublicExchange } from '../connector/public-exchange.ts';
import type { Logger } from '../logger.ts';
import { normalizeTrade, tradeUnitOf } from '../normalizer/normalizer.ts';
import type { MarketStore } from '../store/market-store.ts';
import { errMessage } from '../util/async.ts';
import type { Collector } from './candle-collector.ts';
import { ResilientFeed } from './resilient-feed.ts';

export interface TradeCollectorDeps {
  cfg: AppConfig;
  inst: Instrument;
  exchange: PublicExchange;
  store: MarketStore;
  bus: MarketDataBus;
  log: Logger;
  /** Persistir as transações (sujeito às políticas de retenção de `cfg.trades`). */
  persist: boolean;
  backoff?: { baseMs: number; maxMs: number };
}

const DEDUP_WINDOW = 20_000;
const PERSIST_EVERY_MS = 500;
const PURGE_EVERY_MS = 10 * 60_000;

/**
 * Recolha de transações individuais (`watchTrades`). Deduplica por id (ou hash do conteúdo), publica no bus e, se ativado,
 * persiste em lotes com retenção por idade e por número de linhas. Não há recuperação histórica de transações na Fase 1:
 * após uma interrupção, as transações do intervalo em falta não são recuperadas (documentado).
 */
export class TradeCollector implements Collector {
  readonly kind = 'trades' as const;
  readonly instrumentKey: string;
  readonly timeframe = undefined;
  private readonly feed: ResilientFeed;
  private readonly seen = new Set<string>();
  private readonly seenOrder: string[] = [];
  private buffer: MarketTrade[] = [];
  private timers: NodeJS.Timeout[] = [];
  private since = Date.now();
  private statusInfo: { state: ConnectionState; attempt: number; detail?: string } = { state: 'stopped', attempt: 0 };
  private stopped = false;
  private lastTradeTs = 0;
  duplicatesDropped = 0;
  tradesPublished = 0;

  constructor(private readonly d: TradeCollectorDeps) {
    this.instrumentKey = d.inst.key;
    this.feed = new ResilientFeed({
      name: `${d.inst.key}|trades`,
      staleAfterMs: Math.max(d.cfg.staleAfterMs, 60_000), // mercados pouco líquidos podem ter minutos sem negócios
      backoffBaseMs: d.backoff?.baseMs,
      backoffMaxMs: d.backoff?.maxMs,
      log: d.log,
      verifyQuiet: async () => {
        const rows = await d.exchange.fetchTrades(d.inst.symbol, undefined, 1);
        const newest = rows[rows.length - 1]?.timestamp;
        return newest === undefined || newest <= this.lastTradeTs;
      },
      onState: (state, info) => {
        this.statusInfo = { state, ...info };
        this.since = Date.now();
        d.log.info('estado da recolha de transações', { instrument: d.inst.key, state, attempt: info.attempt, detail: info.detail });
        d.bus.publish({ type: 'status', status: this.status() });
      },
      hooks: {
        setup: async () => {},
        step: () => this.step(),
        teardown: async () => {
          try { await d.exchange.unWatchTrades(d.inst.symbol); } catch (err) { d.log.debug('unWatchTrades falhou (ignorado)', { err: errMessage(err) }); }
        },
      },
    });
  }

  start(): void {
    if (this.d.persist) {
      this.timers.push(setInterval(() => this.flush(), PERSIST_EVERY_MS));
      this.timers.push(setInterval(() => this.purge(), PURGE_EVERY_MS));
      this.purge();
    }
    this.timers.forEach((t) => t.unref());
    this.feed.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    this.timers = [];
    await this.feed.stop();
    this.flush();
  }

  status(): ConnectionStatus {
    return {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, kind: 'trades',
      state: this.statusInfo.state, method: 'watchTrades', since: this.since,
      lastDataTs: this.feed.lastData || undefined, attempt: this.statusInfo.attempt, detail: this.statusInfo.detail,
    };
  }

  private async step(): Promise<void> {
    const raw = await this.d.exchange.watchTrades(this.d.inst.symbol);
    if (this.stopped) return;
    const now = Date.now();
    for (const t of raw) {
      const trade = normalizeTrade(t, {
        exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, origin: 'websocket', method: 'watchTrades',
        receivedTs: now, keepRaw: this.d.persist && this.d.cfg.trades.keepRaw, unit: tradeUnitOf(this.d.inst),
      });
      if (!trade) continue;
      if (this.seen.has(trade.dedupKey)) { this.duplicatesDropped++; continue; }
      this.seen.add(trade.dedupKey);
      this.seenOrder.push(trade.dedupKey);
      if (this.seenOrder.length > DEDUP_WINDOW) this.seen.delete(this.seenOrder.shift()!);
      this.tradesPublished++;
      if (trade.ts > this.lastTradeTs) this.lastTradeTs = trade.ts;
      if (this.d.persist) this.buffer.push(trade);
      this.d.bus.publish({ type: 'trade', trade });
    }
    this.feed.markData();
  }

  private flush(): void {
    if (!this.buffer.length) return;
    const batch = this.buffer;
    this.buffer = [];
    try { this.d.store.insertTrades(batch); } catch (err) { this.d.log.error('falha ao persistir transações', { err }); }
  }

  private purge(): void {
    try {
      const r = this.d.store.purgeTrades({ retentionHours: this.d.cfg.trades.retentionHours, maxRows: this.d.cfg.trades.maxRows, maxRawRows: this.d.cfg.trades.maxRawRows });
      if (r.aged || r.overflow || r.rawCleared) this.d.log.info('retenção de transações aplicada', { ...r });
    } catch (err) { this.d.log.error('falha na retenção de transações', { err }); }
  }
}
