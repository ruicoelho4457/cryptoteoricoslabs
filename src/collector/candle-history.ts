import type { AppConfig } from '../config.ts';
import type { Instrument, MarketCandle } from '../contracts/index.ts';
import type { MarketDataBus } from '../bus/event-bus.ts';
import type { ExchangeRegistry } from '../connector/registry.ts';
import type { Logger } from '../logger.ts';
import { normalizeOhlcv, REST_SETTLE_MS } from '../normalizer/normalizer.ts';
import type { MarketStore } from '../store/market-store.ts';
import { KeyedMutex } from '../util/async.ts';
import { alignDown, isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';

const MAX_PAGES = 30;
/** Lacunas com pelo menos tantas velas em falta (timeframes fixos) são consultadas de novo à exchange uma vez por execução. */
const HEAL_MIN_GAP = 20;
const HEAL_MAX_PER_CALL = 8;
/** Nenhuma exchange de cripto tem dados anteriores a isto; evita `since` negativo/absurdo em timeframes grandes (1M × 1000 velas ≈ 83 anos). */
const EARLIEST_SINCE = Date.UTC(2009, 0, 3);

export interface CandleWindow {
  candles: MarketCandle[];
  /** Pode existir histórico mais antigo do que o devolvido. */
  hasMore: boolean;
}

/**
 * Histórico REST (`fetchOHLCV`) com paginação, cobertura registada em `sync_state` e recuperação de lacunas.
 * `coveredFrom..coveredTo` = intervalo em que a exchange já foi consultada (períodos sem vela nesse intervalo são ausências
 * reais da exchange, não falhas nossas). Os pedidos passam pelo rate limiter nativo do CCXT.
 */
export class CandleHistory {
  private readonly mutex = new KeyedMutex();
  private readonly healed = new Set<string>();

  constructor(
    private readonly cfg: AppConfig,
    private readonly store: MarketStore,
    private readonly bus: MarketDataBus,
    private readonly registry: ExchangeRegistry,
    private readonly log: Logger,
  ) {}

  /** Velas mais recentes (sincroniza até ao presente antes de responder). */
  async latest(inst: Instrument, tf: string, limit: number): Promise<CandleWindow> {
    await this.syncForward(inst, tf, { window: limit });
    let candles = this.store.getCandles(inst.key, tf, { limit });
    if (await this.healGaps(inst, tf, candles)) candles = this.store.getCandles(inst.key, tf, { limit });
    // Menos velas do que as pedidas: o histórico pode ter acabado. O início real é confirmado com uma consulta única.
    if (candles.length < limit && this.store.getSyncState(inst.key, tf).historyFloor === null) {
      const floor = await this.probeFloor(inst, tf);
      if (floor !== null) this.store.setSyncState(inst.key, tf, { historyFloor: floor });
    }
    return { candles, hasMore: this.hasMoreBefore(inst.key, tf, candles[0]?.ts) };
  }

  /** Até `limit` velas anteriores a `before`, carregando da exchange o que ainda não estiver coberto. */
  async older(inst: Instrument, tf: string, before: number, limit: number): Promise<CandleWindow> {
    await this.ensureBackward(inst, tf, before, limit);
    let candles = this.store.getCandles(inst.key, tf, { limit, before });
    if (await this.healGaps(inst, tf, candles)) candles = this.store.getCandles(inst.key, tf, { limit, before });
    return { candles, hasMore: this.hasMoreBefore(inst.key, tf, candles[0]?.ts) };
  }

  /**
   * Buracos grandes dentro do histórico guardado (ex.: vindos de uma versão que saltava páginas, ou de uma falha parcial) são marcados como
   * «cobertos» e nunca mais se consultariam. Cada um é pedido de novo uma vez por execução; se a exchange não tem dados ali, fica como lacuna real.
   * Só para timeframes fixos. Devolve `true` se entraram velas novas.
   */
  private async healGaps(inst: Instrument, tf: string, window: MarketCandle[]): Promise<boolean> {
    if (!isFixedTimeframe(tf) || window.length < 2) return false;
    const tfMs = timeframeMs(tf);
    const gaps = this.store.findGaps(inst.key, tf, { from: window[0]!.ts, to: window[window.length - 1]!.ts }).filter((g) => g.missing >= HEAL_MIN_GAP);
    let changed = false;
    for (const g of gaps.slice(0, HEAL_MAX_PER_CALL)) {
      const id = `${inst.key}|${tf}|${g.from}`;
      if (this.healed.has(id)) continue;
      this.healed.add(id);
      try {
        const rows = await this.mutex.run(`${inst.key}|${tf}`, () => this.fetchPages(inst, tf, g.from, g.to + tfMs));
        const candles = normalizeOhlcv(rows.filter((r) => r[0] >= g.from && r[0] <= g.to), {
          exchange: inst.exchange, instrumentKey: inst.key, timeframe: tf, origin: 'rest', method: 'fetchOHLCV', receivedTs: Date.now(),
        }).map((c) => ({ ...c, state: 'closed' as const, reconciled: true, quality: { ...c.quality, reconciled: true } }));
        if (candles.length) {
          this.store.upsertCandles(candles);
          this.bus.publish({ type: 'candle-batch', instrumentKey: inst.key, timeframe: tf, candles, reason: 'backfill' });
          changed = true;
          this.log.info('lacuna do histórico preenchida', { instrument: inst.key, tf, from: g.from, missing: g.missing, recebidas: candles.length });
        }
      } catch (err) { this.log.debug('preenchimento de lacuna falhou (ignorado)', { instrument: inst.key, tf, err: String(err).slice(0, 120) }); }
    }
    return changed;
  }

  private hasMoreBefore(key: string, tf: string, oldest: number | undefined): boolean {
    const { historyFloor } = this.store.getSyncState(key, tf);
    if (oldest === undefined) return false;
    return historyFloor === null ? true : oldest > historyFloor;
  }

  /**
   * Sincroniza do último ponto coberto até ao presente. Usado no arranque de uma recolha, ao pedir o histórico e para
   * recuperar lacunas após interrupções (`recovered`).
   */
  syncForward(inst: Instrument, tf: string, opts: { window?: number; recovered?: boolean } = {}): Promise<MarketCandle[]> {
    return this.mutex.run(`${inst.key}|${tf}`, async () => {
      const tfMs = timeframeMs(tf);
      const now = Date.now();
      const windowCandles = Math.max(this.cfg.historyCandles, opts.window ?? 0);
      const wantFrom = Math.max(EARLIEST_SINCE, alignDown(now - windowCandles * tfMs, tf));
      const st = this.store.getSyncState(inst.key, tf);
      const continuous = st.coveredTo !== null && st.coveredFrom !== null && now - st.coveredTo <= windowCandles * tfMs;
      // Se há cobertura, precisa de pelo menos `window` velas para trás (pedido maior que o já coberto).
      const needsMoreBack = continuous && opts.window !== undefined && st.coveredFrom! > wantFrom && (st.historyFloor === null || st.coveredFrom! > st.historyFloor);

      const since = continuous ? st.coveredTo! : wantFrom;
      const rows = await this.fetchPages(inst, tf, since, now);
      const candles = normalizeOhlcv(rows, {
        exchange: inst.exchange, instrumentKey: inst.key, timeframe: tf,
        origin: 'rest', method: 'fetchOHLCV', receivedTs: Date.now(), recovered: opts.recovered,
      });
      if (candles.length) {
        this.store.upsertCandles(candles);
        this.bus.publish({ type: 'candle-batch', instrumentKey: inst.key, timeframe: tf, candles, reason: opts.recovered ? 'backfill' : 'history' });
      }
      const lastTs = candles.length ? candles[candles.length - 1]!.ts : since;
      this.store.setSyncState(inst.key, tf, {
        coveredFrom: continuous ? st.coveredFrom : since,
        coveredTo: Math.max(lastTs, since),
        lastSyncAt: Date.now(),
      });
      this.log.debug('sync forward', { instrument: inst.key, tf, since, fetched: candles.length, recovered: !!opts.recovered });
      if (needsMoreBack) await this.backwardLocked(inst, tf, st.coveredFrom!, Math.ceil((st.coveredFrom! - wantFrom) / tfMs));
      return candles;
    });
  }

  private ensureBackward(inst: Instrument, tf: string, before: number, limit: number): Promise<void> {
    return this.mutex.run(`${inst.key}|${tf}`, () => this.backwardLocked(inst, tf, before, limit));
  }

  private async backwardLocked(inst: Instrument, tf: string, before: number, limit: number): Promise<void> {
    const tfMs = timeframeMs(tf);
    const st = this.store.getSyncState(inst.key, tf);
    const windowStart = Math.max(EARLIEST_SINCE, before - limit * tfMs);
    if (st.coveredFrom !== null && windowStart >= st.coveredFrom) return; // já coberto
    if (st.historyFloor !== null && st.coveredFrom !== null && st.coveredFrom <= st.historyFloor) return; // início do histórico

    // Só períodos já fechados E assentes (REST_SETTLE_MS): com `before` = agora numa chave nova, a vela em formação não pode ser gravada como fechada/confirmada
    // (a regra de não-despromoção bloquearia depois as atualizações ao vivo).
    const settledUpper = Math.floor((Date.now() - REST_SETTLE_MS) / tfMs) * tfMs;
    const upper = Math.min(st.coveredFrom ?? before, settledUpper);
    const from = st.historyFloor !== null ? Math.max(windowStart, st.historyFloor) : windowStart;
    if (upper <= from) return; // nada assente nesta janela (o corte a esvaziou): não é «fim do histórico» e não se grava estado
    const rows = await this.fetchPages(inst, tf, from, upper);
    const candles = normalizeOhlcv(rows.filter((r) => r[0] < upper), {
      exchange: inst.exchange, instrumentKey: inst.key, timeframe: tf,
      origin: 'rest', method: 'fetchOHLCV', receivedTs: Date.now(),
    }).map((c) => ({ ...c, state: 'closed' as const, reconciled: true, quality: { ...c.quality, reconciled: true } }));
    if (candles.length) {
      this.store.upsertCandles(candles);
      this.bus.publish({ type: 'candle-batch', instrumentKey: inst.key, timeframe: tf, candles, reason: 'history' });
    }
    let floor = st.historyFloor;
    const expected = Math.max(0, Math.round((upper - from) / tfMs));
    if (floor === null && candles.length < expected) floor = await this.probeFloor(inst, tf);
    // Nada devolvido e o probe não indicou início: a exchange não serve histórico mais antigo (ex.: KuCoin Futures, limite de profundidade).
    if (floor === null && candles.length === 0 && expected > 0) floor = upper; // (janela que nem devia ter velas — p.ex. esvaziada pelo corte dos períodos assentes — não prova fim do histórico)
    this.store.setSyncState(inst.key, tf, {
      coveredFrom: floor !== null ? Math.max(from, Math.min(floor, upper)) : from,
      historyFloor: floor,
      lastSyncAt: Date.now(),
    });
  }

  /**
   * Primeira vela existente na exchange (para saber quando o histórico acaba). Algumas exchanges recusam `since=0` (Kraken:
   * "Invalid arguments") e outras devolvem só a janela mais recente quando `since` é muito antigo (Kraken: 720 velas): em ambos os
   * casos a primeira linha devolvida é o início efetivamente acessível.
   */
  private async probeFloor(inst: Instrument, tf: string): Promise<number | null> {
    const ex = this.registry.forInstrument(inst);
    for (const since of [0, Date.UTC(2010, 0, 1), Date.now() - 3 * 365 * 86_400_000]) {
      try {
        const rows = await this.withRetry(() => ex.fetchOHLCV(inst.symbol, tf, since, 1));
        if (rows.length) return rows[0]![0];
      } catch (err) {
        this.log.debug('probe do início do histórico: candidato recusado', { instrument: inst.key, tf, since, err: String(err).slice(0, 120) });
      }
    }
    return null;
  }

  /** Repete (com recuo exponencial) quando a exchange responde 429 / limite de pedidos. */
  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); } catch (err) {
        const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
        if (attempt >= 4 || !/RateLimit|DDoS|429|Too Many/i.test(msg)) throw err;
        const wait = 500 * 2 ** attempt;
        this.log.warn('limite de pedidos da exchange: a aguardar', { waitMs: wait, attempt: attempt + 1 });
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  /** Paginação progressiva em [since, until]. Sem duplicados: a próxima página começa 1 ms depois da última vela. */
  private async fetchPages(inst: Instrument, tf: string, since: number, until: number): Promise<Array<[number, number, number, number, number, number]>> {
    const ex = this.registry.forInstrument(inst);
    const out = new Map<number, [number, number, number, number, number, number]>();
    // `since` é exclusivo em algumas exchanges (medido na Bitget: devolve a partir de since+1 período): recuar 1 ms garante
    // que a vela que abre exatamente em `since` não se perde. Nas que são inclusivas não muda nada.
    let cursor = since - 1;
    const tfMs = isFixedTimeframe(tf) ? timeframeMs(tf) : 0;
    let pageLimit = this.cfg.ohlcvPageSize;
    let shrinks = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const rows = await this.withRetry(() => ex.fetchOHLCV(inst.symbol, tf, cursor, pageLimit));
      if (!rows.length) break;
      // Algumas exchanges (medido na Bitget, perpétuos, janelas antigas) limitam a página (200) e, se o pedido cobre mais, devolvem as ÚLTIMAS
      // velas da janela em vez das primeiras: seguir em frente deixaria um buraco silencioso de centenas de velas. Se a página é mais curta do
      // que o pedido e começa muito depois do cursor, o limite pedido é maior do que o real: encolhe-se a página para o que a exchange
      // devolveu (a janela passa a ser contínua) e repete-se este mesmo pedido. Termina porque a página passa a ser igual ao limite.
      if (tfMs > 0 && rows.length < pageLimit && shrinks < 6 && rows[0]![0] - cursor > Math.max(3 * tfMs, rows.length * tfMs)) {
        pageLimit = rows.length; shrinks++; page--; continue;
      }
      for (const r of rows) out.set(r[0], r);
      const last = rows[rows.length - 1]![0];
      if (last <= cursor && page > 0) break; // sem progresso
      if (last >= until || (isFixedTimeframe(tf) && last + timeframeMs(tf) > until)) break;
      cursor = last + 1;
    }
    return [...out.values()].sort((a, b) => a[0] - b[0]);
  }
}
