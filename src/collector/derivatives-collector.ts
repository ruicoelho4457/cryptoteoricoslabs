import type { AppConfig } from '../config.ts';
import type { ConnectionState, ConnectionStatus, DerivativesMarketData, Instrument } from '../contracts/index.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { PublicExchange } from '../connector/public-exchange.ts';
import type { Logger } from '../logger.ts';
import type { MarketStore } from '../store/market-store.ts';
import { errMessage, sleep } from '../util/async.ts';
import type { Collector } from './candle-collector.ts';
import { ResilientFeed } from './resilient-feed.ts';

export interface DerivativesCollectorDeps {
  cfg: AppConfig;
  inst: Instrument;
  exchange: PublicExchange;
  bus: MarketDataBus;
  store: MarketStore;
  log: Logger;
  persist: boolean;
  backoff?: { baseMs: number; maxMs: number };
}

const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const PURGE_EVERY_MS = 30 * 60_000;
const STALE_AFTER_FAILURES = 3;
/** Campos que cada pedido REST alimenta (limpam-se quando o pedido falha de forma persistente). */
const FIELDS_OF: Record<string, Array<'openInterest' | 'openInterestValue' | 'fundingRate' | 'nextFundingTs' | 'markPrice' | 'indexPrice'>> = {
  fetchOpenInterest: ['openInterest', 'openInterestValue'], fetchFundingRate: ['fundingRate', 'nextFundingTs'], fetchMarkPrice: ['markPrice', 'indexPrice'],
};

/**
 * Dados públicos de derivados de um perpétuo/futuro: open interest, funding (e próximo funding), mark e index.
 *  - REST periódico (`fetchOpenInterest`, `fetchFundingRate`, `fetchMarkPrice`), a cada `derivativesPollMs`;
 *  - WebSocket `watchMarkPrice` quando a exchange o tem (Binance, OKX, KuCoin Futures): mark/index quase em tempo real.
 * Cada campo só aparece se a exchange o devolveu; `quality.method` lista os métodos que contribuíram e `notes` os que falharam.
 * Os instantâneos podem ser persistidos (`derivatives_samples`) com retenção configurável para construir histórico próprio.
 */
export class DerivativesCollector implements Collector {
  readonly kind = 'derivatives' as const;
  readonly instrumentKey: string;
  readonly timeframe = undefined;
  private readonly feed: ResilientFeed;
  private readonly abort = new AbortController();
  private readonly wsMark: boolean;
  private cur: Omit<DerivativesMarketData, 'receivedTs' | 'quality' | 'origin'> & { methods: Set<string>; failed: Map<string, string> };
  private lastRest = 0;
  private lastPublish = 0;
  private polling = false;
  /** Falhas seguidas por pedido REST: ao fim de `STALE_AFTER_FAILURES` o campo deixa de mostrar o último valor (passa a desconhecido). */
  private readonly failStreak = new Map<string, number>();
  private purgeTimer?: NodeJS.Timeout;
  private stopped = false;
  private since = Date.now();
  private statusInfo: { state: ConnectionState; attempt: number; detail?: string } = { state: 'stopped', attempt: 0 };

  constructor(private readonly d: DerivativesCollectorDeps) {
    this.instrumentKey = d.inst.key;
    this.wsMark = d.exchange.has['watchMarkPrice'] === true;
    this.cur = { exchange: d.inst.exchange, instrumentKey: d.inst.key, methods: new Set(), failed: new Map() };
    this.feed = new ResilientFeed({
      name: `${d.inst.key}|derivatives`,
      staleAfterMs: Math.max(d.cfg.staleAfterMs, 3 * d.cfg.derivativesPollMs),
      backoffBaseMs: d.backoff?.baseMs,
      backoffMaxMs: d.backoff?.maxMs,
      log: d.log,
      onState: (state, info) => {
        this.statusInfo = { state, ...info };
        this.since = Date.now();
        d.log.info('estado dos derivados', { instrument: d.inst.key, state, attempt: info.attempt, detail: info.detail });
        d.bus.publish({ type: 'status', status: this.status() });
      },
      hooks: {
        setup: async () => { await this.pollRest(); },
        step: () => this.step(),
        teardown: async () => {
          if (this.wsMark) { try { await d.exchange.unWatchMarkPrice(d.inst.symbol); } catch (err) { d.log.debug('unWatchMarkPrice falhou (ignorado)', { err: errMessage(err) }); } }
        },
      },
    });
  }

  start(): void {
    this.stopped = false;
    if (this.d.persist) {
      this.purge();
      this.purgeTimer = setInterval(() => this.purge(), PURGE_EVERY_MS);
      this.purgeTimer.unref();
    }
    this.feed.start();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.abort.abort();
    clearInterval(this.purgeTimer);
    await this.feed.stop();
  }

  status(): ConnectionStatus {
    return {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, kind: 'derivatives',
      state: this.statusInfo.state, method: this.wsMark ? 'fetchOpenInterest+fetchFundingRate+watchMarkPrice' : 'fetchOpenInterest+fetchFundingRate (REST)',
      since: this.since, lastDataTs: this.feed.lastData || undefined, attempt: this.statusInfo.attempt, detail: this.statusInfo.detail,
    };
  }

  private async step(): Promise<void> {
    if (this.wsMark) {
      const m = await this.d.exchange.watchMarkPrice(this.d.inst.symbol);
      if (this.stopped) return;
      const mark = num(m.markPrice); const index = num(m.indexPrice);
      if (mark !== undefined) this.cur.markPrice = mark;
      if (index !== undefined) this.cur.indexPrice = index;
      if (mark !== undefined || index !== undefined) { this.cur.methods.add('watchMarkPrice'); this.cur.marketTs = num(m.timestamp) ?? this.cur.marketTs; }
      const oi = num((m.info as Record<string, unknown> | undefined)?.['oi']);
      if (oi !== undefined && this.cur.openInterest === undefined) this.cur.openInterest = oi;
      this.feed.markData();
      if (Date.now() - this.lastRest >= this.d.cfg.derivativesPollMs) void this.pollRest().catch((err) => this.d.log.debug('ciclo REST de derivados falhou (o WebSocket continua)', { err: errMessage(err) }));
      this.publish(500);
    } else {
      await sleep(this.d.cfg.derivativesPollMs, this.abort.signal);
      if (this.stopped) return;
      await this.pollRest();
      this.feed.markData();
    }
  }

  /** Um ciclo REST. Cada pedido falha de forma independente (uma exchange pode não ter funding nem mark, por exemplo). */
  private async pollRest(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const { exchange, inst } = this.d;
      const has = exchange.has;
      const jobs: Array<Promise<void>> = [];
      let succeeded = 0;
      const job = (name: string, enabled: boolean, fn: () => Promise<void>) => {
        if (!enabled) return;
        jobs.push(fn().then(() => { succeeded++; this.failStreak.delete(name); this.cur.methods.add(name); this.cur.failed.delete(name); }).catch((err) => {
          this.cur.failed.set(name, errMessage(err).slice(0, 80));
          const n = (this.failStreak.get(name) ?? 0) + 1;
          this.failStreak.set(name, n);
          // Sem este pedido há ciclos: o último valor já não é «o valor atual» — fica desconhecido em vez de repetido com carimbo novo.
          if (n >= STALE_AFTER_FAILURES) {
            for (const f of FIELDS_OF[name] ?? []) delete this.cur[f];
            // Sem `fetchMarkPrice` nem WebSocket (Bybit, Hyperliquid) o mark/index só vêm do funding: ficam desconhecidos com ele.
            if (name === 'fetchFundingRate' && !this.wsMark && has['fetchMarkPrice'] !== true) { delete this.cur.markPrice; delete this.cur.indexPrice; }
          }
        }));
      };
      job('fetchOpenInterest', has['fetchOpenInterest'] === true, async () => {
        const r = await exchange.fetchOpenInterest(inst.symbol);
        const amount = num(r.openInterestAmount); const value = num(r.openInterestValue);
        if (amount !== undefined) this.cur.openInterest = amount;
        if (value !== undefined) this.cur.openInterestValue = value;
        if (amount === undefined && value === undefined) throw new Error('sem valor de open interest');
      });
      job('fetchFundingRate', has['fetchFundingRate'] === true || has['fetchFundingRate'] === 'emulated', async () => {
        const r = await exchange.fetchFundingRate(inst.symbol);
        const fr = num(r.fundingRate);
        if (fr !== undefined) this.cur.fundingRate = fr;
        const next = num(r.nextFundingTimestamp) ?? num(r.fundingTimestamp);
        if (next !== undefined) this.cur.nextFundingTs = next;
        // Alguns CCXT trazem mark/index no funding; o WebSocket (se existir) tem prioridade e já os terá preenchido.
        if (!this.wsMark) {
          const mk = num(r.markPrice); const ix = num(r.indexPrice);
          if (mk !== undefined) this.cur.markPrice = mk;
          if (ix !== undefined) this.cur.indexPrice = ix;
        }
        if (fr === undefined) throw new Error('sem funding rate');
      });
      job('fetchMarkPrice', !this.wsMark && has['fetchMarkPrice'] === true, async () => {
        const r = await exchange.fetchMarkPrice(inst.symbol);
        const mk = num(r.markPrice); const ix = num(r.indexPrice);
        if (mk !== undefined) this.cur.markPrice = mk;
        if (ix !== undefined) this.cur.indexPrice = ix;
        if (mk === undefined) throw new Error('sem mark price');
      });
      await Promise.all(jobs);
      this.lastRest = Date.now(); // hora da tentativa (também quando falha: sem isto o modo WebSocket repetia o REST a cada mensagem)
      // Todos os pedidos falharam: nada novo foi observado. Não se publica nem se grava (seria um histórico plano fabricado) e o ciclo falha, para o coletor recuar.
      if (jobs.length > 0 && succeeded === 0) throw new Error(`todos os pedidos REST de derivados falharam: ${[...this.cur.failed.values()].join('; ')}`);
      this.publish(0, true);
    } finally {
      this.polling = false;
    }
  }

  /** Publica o estado atual (no máximo 1 por `minGapMs`, exceto após REST). */
  private publish(minGapMs: number, persist = false): void {
    const now = Date.now();
    if (this.stopped || now - this.lastPublish < minGapMs) return;
    this.lastPublish = now;
    const { methods, failed, ...fields } = this.cur;
    const notes = [...failed.entries()].map(([k, v]) => `${k}-falhou: ${v}`);
    const data: DerivativesMarketData = {
      ...fields,
      marketTs: fields.marketTs ?? now,
      receivedTs: now,
      origin: this.wsMark ? 'websocket' : 'rest',
      quality: { method: [...methods].sort().join('+') || 'n/d', notes: notes.length ? notes : undefined },
    };
    this.d.bus.publish({ type: 'derivatives', data });
    if (persist && this.d.persist) {
      try { this.d.store.insertDerivativesSample(data); } catch (err) { this.d.log.error('falha ao persistir derivados', { err }); }
    }
  }

  private purge(): void {
    try {
      const n = this.d.store.purgeDerivatives(this.d.cfg.derivativesRetentionDays);
      if (n) this.d.log.info('retenção de derivados aplicada', { removed: n });
    } catch (err) { this.d.log.error('falha na retenção de derivados', { err }); }
  }
}
