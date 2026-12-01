import type { AppConfig, LiveMode } from '../config.ts';
import type { CollectorKind, ConnectionState, ConnectionStatus, Instrument, MarketCandle } from '../contracts/index.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { PublicExchange } from '../connector/public-exchange.ts';
import type { Logger } from '../logger.ts';
import { normalizeOhlcv, normalizeTrade, tradeUnitOf } from '../normalizer/normalizer.ts';
import { TradeCandleBuilder } from '../normalizer/trade-candle-builder.ts';
import type { MarketStore } from '../store/market-store.ts';
import { errMessage, sleep } from '../util/async.ts';
import { isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';
import type { CandleHistory } from './candle-history.ts';
import { ResilientFeed } from './resilient-feed.ts';

export interface Collector {
  readonly kind: CollectorKind;
  readonly instrumentKey: string;
  readonly timeframe?: string;
  start(): void;
  stop(): Promise<void>;
  status(): ConnectionStatus;
}

export type ResolvedLiveMode = Exclude<LiveMode, 'auto'>;

/** Escolhe o método em tempo real: `watchOHLCV` > velas construídas de `watchTrades` > sondagem REST. */
export function resolveLiveMode(mode: LiveMode, has: Readonly<Record<string, boolean | string | undefined>>, timeframe: string): ResolvedLiveMode {
  if (mode !== 'auto') return mode;
  if (has['watchOHLCV'] === true) return 'watchOHLCV';
  if (has['watchTrades'] === true && isFixedTimeframe(timeframe)) return 'watchTrades';
  return 'poll';
}

export interface CandleCollectorDeps {
  cfg: AppConfig;
  inst: Instrument;
  timeframe: string;
  exchange: PublicExchange;
  history: CandleHistory;
  store: MarketStore;
  bus: MarketDataBus;
  log: Logger;
  backoff?: { baseMs: number; maxMs: number };
  reconcileDelayMs?: number;
  /** Recuos (ms) das repetições de uma recuperação REST que falhou; por omissão 2 s, 10 s e 30 s. */
  backfillRetryMs?: number[];
}

const PERSIST_FORMING_EVERY_MS = 2_000;
const KNOWN_KEEP = 16;

/**
 * Recolha de velas de um instrumento/timeframe:
 *  1. sincronização REST até ao presente (preenche lacunas);
 *  2. atualizações em tempo real (watchOHLCV, ou velas construídas de watchTrades, ou sondagem REST);
 *  3. fecho de cada vela detetado por mudança de período e reconciliado com a fonte oficial (REST);
 *  4. falha → backoff, nova sincronização REST (recuperação) e retoma.
 */
const BACKFILL_RETRY_MS = [2_000, 10_000, 30_000];

export class CandleCollector implements Collector {
  readonly kind = 'candles' as const;
  readonly instrumentKey: string;
  readonly timeframe: string;
  readonly mode: ResolvedLiveMode;
  private readonly tfMs: number;
  private readonly feed: ResilientFeed;
  private readonly known = new Map<number, string>();
  private latest: MarketCandle | null = null;
  private dirty: MarketCandle | null = null;
  private lastPersist = 0;
  private flushTimer?: NodeJS.Timeout;
  private builder?: TradeCandleBuilder;
  private backfilling = false;
  /** Há um buraco por preencher: enquanto durar, a gravação periódica não move `coveredTo` para além dele (senão a repetição partiria de depois do buraco). */
  private gapOpen = false;
  private backfillAgain = false;
  private lastTradeTs = 0;
  private stopped = false;
  private since = Date.now();
  private statusInfo: { state: ConnectionState; attempt: number; detail?: string } = { state: 'stopped', attempt: 0 };
  private readonly pendingReconcile = new Set<number>();
  private readonly officialSigs = new Map<number, string>();
  private readonly abort = new AbortController();

  constructor(private readonly d: CandleCollectorDeps) {
    this.instrumentKey = d.inst.key;
    this.timeframe = d.timeframe;
    this.tfMs = timeframeMs(d.timeframe);
    this.mode = resolveLiveMode(d.cfg.liveMode, d.exchange.has, d.timeframe);
    if (this.mode === 'watchTrades') this.builder = new TradeCandleBuilder(d.inst.exchange, d.inst.key, d.timeframe);
    this.feed = new ResilientFeed({
      name: `${d.inst.key}|${d.timeframe}`,
      staleAfterMs: d.cfg.staleAfterMs,
      backoffBaseMs: d.backoff?.baseMs,
      backoffMaxMs: d.backoff?.maxMs,
      log: d.log,
      onState: (state, info) => this.onState(state, info),
      verifyQuiet: () => this.verifyQuiet(),
      hooks: {
        setup: (recovering) => this.setup(recovering),
        step: () => this.step(),
        teardown: () => this.teardown(),
      },
    });
  }

  get methodName(): string {
    return this.mode === 'poll' ? 'fetchOHLCV-poll' : this.mode === 'watchTrades' ? 'watchTrades→candle' : 'watchOHLCV';
  }

  start(): void {
    this.stopped = false;
    this.flushTimer = setInterval(() => this.flush(), PERSIST_FORMING_EVERY_MS);
    this.flushTimer.unref();
    this.feed.start();
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.abort.abort();
    clearInterval(this.flushTimer);
    await this.feed.stop();
    this.flush();
  }

  status(): ConnectionStatus {
    return {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, timeframe: this.timeframe, kind: 'candles',
      state: this.statusInfo.state, method: this.methodName, since: this.since,
      lastDataTs: this.feed.lastData || undefined, attempt: this.statusInfo.attempt, detail: this.statusInfo.detail,
    };
  }

  private onState(state: ConnectionState, info: { attempt: number; detail?: string }): void {
    this.statusInfo = { state, ...info };
    this.since = Date.now();
    this.d.log.info('estado da recolha de velas', { instrument: this.instrumentKey, tf: this.timeframe, state, attempt: info.attempt, detail: info.detail });
    this.d.bus.publish({ type: 'status', status: this.status() });
  }

  // -------------------------------------------------------------------- ciclo
  private async setup(recovering: boolean): Promise<void> {
    // Preenche o período em falta por REST antes de (re)ligar o tempo real.
    const candles = await this.d.history.syncForward(this.d.inst, this.timeframe, { recovered: recovering });
    const last = candles[candles.length - 1] ?? this.d.store.getCandles(this.instrumentKey, this.timeframe, { limit: 1 })[0];
    if (last) this.adoptLatest(last);
    // Velas que fecharam há pouco ainda não estão confirmadas (o REST pode estar parcial): são revistas.
    for (const c of candles.slice(-3)) if (c.state === 'closed' && !c.reconciled) this.scheduleReconcile(c.ts);
  }

  private adoptLatest(c: MarketCandle): void {
    if (!this.latest || c.ts >= this.latest.ts) {
      this.latest = c;
      this.remember(c);
    }
  }

  private async step(): Promise<void> {
    const ex = this.d.exchange;
    if (this.mode === 'watchOHLCV') {
      const rows = await ex.watchOHLCV(this.d.inst.symbol, this.timeframe);
      this.ingestRows(rows, 'websocket', 'watchOHLCV');
    } else if (this.mode === 'watchTrades') {
      const raw = await ex.watchTrades(this.d.inst.symbol);
      const now = Date.now();
      for (const t of raw) {
        if (typeof t.timestamp === 'number' && t.timestamp > this.lastTradeTs) this.lastTradeTs = t.timestamp;
        const trade = normalizeTrade(t, { exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, origin: 'websocket', method: 'watchTrades', receivedTs: now, unit: tradeUnitOf(this.d.inst) });
        if (!trade) continue;
        // O construtor trabalha sobre timestamps de transações de qualquer exchange (aqui sem filtro de lado agressor).
        const out = this.builder!.ingest(trade);
        for (const closed of out.closed) this.ingestCandle(closed);
        if (out.candle) this.ingestCandle(out.candle);
      }
      const elapsed = this.builder!.closeIfElapsed(Date.now());
      if (elapsed) this.ingestCandle(elapsed);
      this.feed.markData();
    } else {
      await sleep(this.d.cfg.pollIntervalMs, this.abort.signal);
      if (this.stopped) return;
      const rows = await ex.fetchOHLCV(this.d.inst.symbol, this.timeframe, Date.now() - 3 * this.tfMs, 4);
      this.ingestRows(rows, 'rest', 'fetchOHLCV-poll');
    }
  }

  private async teardown(): Promise<void> {
    const ex = this.d.exchange;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 5_000).unref());
    try {
      if (this.mode === 'watchOHLCV') await Promise.race([ex.unWatchOHLCV(this.d.inst.symbol, this.timeframe), timeout]);
      else if (this.mode === 'watchTrades') await Promise.race([ex.unWatchTrades(this.d.inst.symbol), timeout]);
    } catch (err) {
      this.d.log.debug('unWatch falhou (ignorado)', { instrument: this.instrumentKey, err: errMessage(err) });
    }
  }

  // ------------------------------------------------------------ processamento
  private ingestRows(rows: readonly unknown[], origin: 'websocket' | 'rest', method: string): void {
    if (this.stopped || !rows.length) return; // um watch em curso pode devolver depois do stop
    const candles = normalizeOhlcv(rows, {
      exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, timeframe: this.timeframe,
      origin, method, receivedTs: Date.now(),
    });
    if (!candles.length) return;
    // Alguns CCXT Pro devolvem na 1.ª chamada o cache inteiro (ex.: Bitget, 500 velas): só as 2 mais recentes são "tempo real";
    // as anteriores já vêm do histórico REST e reprocessá-las geraria centenas de eventos e reconciliações.
    if (origin === 'websocket' && candles.length > 2) {
      candles.sort((a, b) => a.ts - b.ts);
      this.d.log.debug('snapshot de cache WS reduzido às 2 velas mais recentes', { instrument: this.instrumentKey, received: candles.length });
      candles.splice(0, candles.length - 2);
    }
    // Em tempo real o CCXT devolve só a(s) vela(s) atualizada(s): a última do lote não pode assumir-se fechada pela posição.
    for (const c of candles) this.ingestCandle(c);
    this.feed.markData();
  }

  /** Silêncio no WebSocket: confirma por REST se a exchange tem mesmo algo de novo (senão é só mercado parado). */
  private async verifyQuiet(): Promise<boolean> {
    if (this.mode === 'watchTrades') {
      // Par pouco líquido (ex.: Coinbase BTC/USDT): sem negócios não há velas novas. Se o REST não tem negócios mais recentes que os
      // já vistos, é mercado parado e não falha.
      const rows = await this.d.exchange.fetchTrades(this.d.inst.symbol, undefined, 1);
      const newest = rows[rows.length - 1]?.timestamp;
      return newest === undefined || newest <= this.lastTradeTs;
    }
    if (this.mode !== 'watchOHLCV' || !this.latest) return false;
    const known = this.latest;
    // `since` explícito: sem ele algumas exchanges (KuCoin Futures) devolvem velas de horas atrás em vez das mais recentes.
    const rows = await this.d.exchange.fetchOHLCV(this.d.inst.symbol, this.timeframe, known.ts - this.tfMs, 3);
    const newest = rows[rows.length - 1];
    if (!newest) return false;
    if (newest[0] < known.ts) return true; // a exchange ainda nem tem a nossa vela mais recente
    if (newest[0] === known.ts) return newest[4] === known.close && newest[5] === known.volume;
    return newest[5] === 0; // período novo sem negócios
  }

  private sig(c: MarketCandle): string {
    return `${c.open}|${c.high}|${c.low}|${c.close}|${c.volume}|${c.state}|${c.reconciled}`;
  }

  private remember(c: MarketCandle): void {
    this.known.set(c.ts, this.sig(c));
    if (this.known.size > KNOWN_KEEP) {
      const oldest = [...this.known.keys()].sort((a, b) => a - b).slice(0, this.known.size - KNOWN_KEEP);
      for (const k of oldest) this.known.delete(k);
    }
  }

  /** Aplica uma vela recebida: deteta duplicados, fecho da vela anterior, lacunas, persiste e publica. */
  private ingestCandle(c: MarketCandle): void {
    if (this.stopped) return;
    const prev = this.latest;
    let isNewBar = false;

    if (prev && c.ts > prev.ts) {
      isNewBar = true;
      if (prev.state === 'forming') {
        const closed: MarketCandle = { ...prev, state: 'closed', receivedTs: c.receivedTs };
        this.persistNow([closed]);
        this.known.set(closed.ts, this.sig(closed));
        this.d.bus.publish({ type: 'candle', candle: closed, isNewBar: false });
        this.scheduleReconcile(closed.ts);
      }
      if (isFixedTimeframe(this.timeframe) && c.ts - prev.ts > this.tfMs) {
        this.d.log.warn('salto de períodos detetado: a recuperar por REST', { instrument: this.instrumentKey, tf: this.timeframe, from: prev.ts, to: c.ts });
        this.requestBackfill();
      }
    }
    if (!prev) isNewBar = true;

    const signature = this.sig(c);
    if (this.known.get(c.ts) === signature) return; // duplicado exato: sem evento
    if (this.known.has(c.ts) && prev && c.ts === prev.ts && prev.state === 'closed' && c.state === 'forming') return; // não regressa
    this.remember(c);
    if (!prev || c.ts >= prev.ts) this.latest = c;

    if (c.state === 'closed') {
      this.persistNow([c]);
      if (!c.reconciled) this.scheduleReconcile(c.ts);
    } else {
      this.dirty = c;
    }
    this.d.bus.publish({ type: 'candle', candle: c, isNewBar });
  }

  private persistNow(candles: MarketCandle[]): void {
    try {
      this.d.store.upsertCandles(candles);
      const newest = Math.max(...candles.map((x) => x.ts));
      const st = this.d.store.getSyncState(this.instrumentKey, this.timeframe);
      if (!this.gapOpen && (st.coveredTo === null || newest > st.coveredTo)) this.d.store.setSyncState(this.instrumentKey, this.timeframe, { coveredTo: newest });
    } catch (err) {
      this.d.log.error('falha ao persistir velas', { instrument: this.instrumentKey, err });
    }
  }

  private flush(): void {
    if (this.dirty && Date.now() - this.lastPersist >= PERSIST_FORMING_EVERY_MS - 50) {
      this.persistNow([this.dirty]);
      this.dirty = null;
      this.lastPersist = Date.now();
    }
  }

  /**
   * Recuperação REST depois de um salto de períodos. Nada pode perder-se em silêncio (um buraco que `coveredTo` ultrapassa passa a ser descrito como «lacuna real da
   * exchange» e nunca mais é pedido): um pedido que chega com outro em curso fica em fila e corre a seguir (o em curso pode já ter lido a exchange antes do 2.º salto);
   * uma recuperação que falha é repetida com recuo (`backfillRetryMs`).
   */
  private requestBackfill(attempt = 0): void {
    if (this.stopped) return;
    if (this.backfilling) { this.backfillAgain = true; return; }
    this.backfilling = true;
    this.backfillAgain = false;
    this.gapOpen = true;
    void this.d.history.syncForward(this.d.inst, this.timeframe, { recovered: true })
      .then(() => { this.backfilling = false; if (this.backfillAgain) this.requestBackfill(); else this.gapOpen = false; })
      .catch((err) => {
        this.backfilling = false;
        const delays = this.d.backfillRetryMs ?? BACKFILL_RETRY_MS;
        const wait = delays[attempt];
        this.d.log.warn('backfill falhou', { instrument: this.instrumentKey, err: errMessage(err), retry: wait !== undefined });
        if (wait === undefined || this.stopped) { if (this.backfillAgain) this.requestBackfill(); return; }
        const t = setTimeout(() => this.requestBackfill(attempt + 1), wait);
        t.unref();
      });
  }

  /**
   * Confirma uma vela já fechada com a fonte oficial (REST). O REST pode devolver valores ainda parciais logo após o fecho
   * (medido no KuCoin Futures), por isso a vela só fica `reconciled` quando duas leituras consecutivas coincidem (atrasos
   * 1×, 4×, 10× e 27× `reconcileDelayMs`); se continuar a mudar, a última leitura é guardada com a nota `rest-unstable`.
   */
  private scheduleReconcile(ts: number, attempt = 0): void {
    if (this.stopped || (attempt === 0 && this.pendingReconcile.has(ts))) return;
    this.pendingReconcile.add(ts);
    const base = this.d.reconcileDelayMs ?? 1_500;
    const delay = base * [1, 4, 10, 27][Math.min(attempt, 3)]!;
    const timer = setTimeout(() => {
      void this.reconcile(ts, attempt).then((done) => {
        if (!done && attempt < 3 && !this.stopped) this.scheduleReconcile(ts, attempt + 1);
        else { this.pendingReconcile.delete(ts); this.officialSigs.delete(ts); }
      });
    }, delay);
    timer.unref();
  }

  /** Devolve `true` quando a vela ficou definitiva (confirmada ou última tentativa). */
  private async reconcile(ts: number, attempt: number): Promise<boolean> {
    try {
      const rows = await this.d.exchange.fetchOHLCV(this.d.inst.symbol, this.timeframe, ts - 1, 3);
      const official = normalizeOhlcv(rows, {
        exchange: this.d.inst.exchange, instrumentKey: this.instrumentKey, timeframe: this.timeframe,
        origin: 'rest', method: 'fetchOHLCV', receivedTs: Date.now(), settleMs: Number.POSITIVE_INFINITY, // a estabilidade decide, não o relógio
      }).find((c) => c.ts === ts);
      if (!official || official.state !== 'closed') return false;
      const sig = `${official.open}|${official.high}|${official.low}|${official.close}|${official.volume}`;
      const stable = this.officialSigs.get(ts) === sig;
      this.officialSigs.set(ts, sig);
      const final = stable || attempt >= 3;
      const candle: MarketCandle = {
        ...official, reconciled: final,
        quality: { ...official.quality, reconciled: final ? true : undefined, notes: final && !stable ? ['rest-unstable'] : undefined },
      };
      this.persistNow([candle]);
      const before = this.known.get(ts);
      this.known.set(ts, this.sig(candle));
      if (this.latest && this.latest.ts === ts) this.latest = candle;
      if (before !== this.sig(candle)) {
        this.d.bus.publish({ type: 'candle-batch', instrumentKey: this.instrumentKey, timeframe: this.timeframe, candles: [candle], reason: 'reconcile' });
      }
      return final;
    } catch (err) {
      this.d.log.warn('reconciliação falhou', { instrument: this.instrumentKey, ts, err: errMessage(err) });
      return false;
    }
  }
}
