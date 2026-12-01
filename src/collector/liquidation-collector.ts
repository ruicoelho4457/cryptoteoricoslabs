import type { ConnectionState, ConnectionStatus, Instrument, MarketLiquidation } from '../contracts/index.ts';
import type { AppConfig } from '../config.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { PublicExchange } from '../connector/public-exchange.ts';
import type { Logger } from '../logger.ts';
import { normalizeLiquidation } from '../normalizer/normalizer.ts';
import { errMessage } from '../util/async.ts';
import type { Collector } from './candle-collector.ts';
import { ResilientFeed } from './resilient-feed.ts';

export interface LiquidationCollectorDeps {
  cfg: AppConfig;
  inst: Instrument;
  exchange: PublicExchange;
  bus: MarketDataBus;
  log: Logger;
  backoff?: { baseMs: number; maxMs: number };
}

const DEDUP_WINDOW = 2000;

/**
 * Liquidações públicas (`watchLiquidations`: Binance, Bybit; OKX emulado pelo CCXT). A cobertura é PARCIAL por desenho das
 * exchanges (a Binance envia no máximo a última liquidação por segundo e símbolo): nunca se deve somar como total de mercado.
 * `orderSide` é o lado da ORDEM de liquidação (`sell` = posição longa liquidada); a Bybit envia o lado da posição e é invertida na normalização.
 */
export class LiquidationCollector implements Collector {
  readonly kind = 'liquidations' as const;
  readonly instrumentKey: string;
  readonly timeframe = undefined;
  private readonly feed: ResilientFeed;
  private readonly seen = new Set<string>();
  private readonly order: string[] = [];
  private stopped = false;
  private since = Date.now();
  private statusInfo: { state: ConnectionState; attempt: number; detail?: string } = { state: 'stopped', attempt: 0 };

  constructor(private readonly d: LiquidationCollectorDeps) {
    this.instrumentKey = d.inst.key;
    this.feed = new ResilientFeed({
      name: `${d.inst.key}|liquidations`,
      // Silêncio é o normal (pode não haver liquidações durante minutos): não há como o confirmar por REST.
      staleAfterMs: 24 * 3_600_000,
      backoffBaseMs: d.backoff?.baseMs,
      backoffMaxMs: d.backoff?.maxMs,
      log: d.log,
      onState: (state, info) => {
        this.statusInfo = { state, ...info };
        this.since = Date.now();
        d.log.info('estado das liquidações', { instrument: d.inst.key, state, attempt: info.attempt, detail: info.detail });
        d.bus.publish({ type: 'status', status: this.status() });
      },
      hooks: {
        setup: async () => {},
        step: () => this.step(),
        teardown: async () => {
          try { await d.exchange.unWatchLiquidations(d.inst.symbol); } catch (err) { d.log.debug('unWatchLiquidations falhou (ignorado)', { err: errMessage(err) }); }
        },
      },
    });
  }

  start(): void { this.stopped = false; this.feed.start(); }
  async stop(): Promise<void> { this.stopped = true; await this.feed.stop(); }

  status(): ConnectionStatus {
    return {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, kind: 'liquidations',
      state: this.statusInfo.state, method: 'watchLiquidations', since: this.since,
      lastDataTs: this.feed.lastData || undefined, attempt: this.statusInfo.attempt, detail: this.statusInfo.detail,
    };
  }

  private async step(): Promise<void> {
    // `watchLiquidations` só devolve quando há uma liquidação (podem passar minutos): se a subscrição não falhou em 3 s, a ligação
    // está estabelecida e o estado passa a `live` (sem liquidações recebidas ainda).
    const alive = setTimeout(() => { if (!this.stopped) this.feed.markData(); }, 3000);
    let rows;
    try { rows = await this.d.exchange.watchLiquidations(this.d.inst.symbol); } finally { clearTimeout(alive); }
    if (this.stopped) return;
    const now = Date.now();
    this.feed.markData(); // a ligação está viva (mesmo sem liquidações)
    for (const r of rows) {
      const n = normalizeLiquidation(r, this.d.inst);
      if (!n) continue;
      const key = `${this.instrumentKey}#${n.ts}|${n.price}|${n.amount}|${r.side ?? ''}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key); this.order.push(key);
      if (this.order.length > DEDUP_WINDOW) this.seen.delete(this.order.shift()!);
      const liq: MarketLiquidation = {
        exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, ts: n.ts, price: n.price, amount: n.amount, quoteValue: n.quoteValue,
        orderSide: n.orderSide,
        origin: 'websocket', receivedTs: now, dedupKey: key,
        quality: { method: 'watchLiquidations', notes: ['cobertura-parcial'] },
      };
      this.d.bus.publish({ type: 'liquidation', liquidation: liq });
    }
  }
}
