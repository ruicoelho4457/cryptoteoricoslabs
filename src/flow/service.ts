import type { ConnectionStatus, Instrument } from '../contracts/index.ts';
import { BadRequestError } from '../errors.ts';
import type { Logger } from '../logger.ts';
import type { Lease, MarketDataService } from '../market-data-service.ts';
import { isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';
import { aggregateMinutes, binanceKlineToFlow, withCvd, type FlowBar, type FlowMinute } from './formulas.ts';
import { FlowRecorder, type TrackSpec } from './recorder.ts';

/** Máximo de velas por pedido e de páginas de klines (1000 velas cada) por pedido. */
export const FLOW_MAX_BARS = 5000;
const MAX_PAGES = 6;
/** Sem pedidos durante este tempo, as recolhas de transações/liquidações lançadas para gravar são largadas. */
const KEEPALIVE_MS = 45_000;
/** Cache da vela em formação da Binance (evita um pedido REST por cada sondagem da interface). */
const FORMING_TTL_MS = 1_500;
const MAX_CACHE = 16;
/**
 * Um kline só é definitivo (e entra na cache) depois de passar este tempo desde o fecho: MEDIDO (2026-11-07) que o REST dos futuros da Binance pode devolver,
 * nos primeiros segundos, um valor desatualizado (1 368 098 aos +2 s; o final, 1 368 704, aos +5 s). Até lá a vela continua a ser pedida de novo.
 */
const KLINE_SETTLE_MS = 15_000;

export type DeltaSource = 'binance-klines' | 'recorded-trades';

export interface FlowSupport {
  delta: DeltaSource | null;
  liquidations: boolean;
  /** Como os valores são convertidos para moeda de cotação. */
  kind: 'quote' | 'inverse';
  /** Moeda em que Volume, Delta e Liq Δ são expressos. */
  unit: string;
  notes: string[];
}

/**
 * O que é possível medir, por exchange, sem estimar:
 *  - Binance: klines nativos trazem o volume de compra agressiva de cada vela → Delta exato e histórico (spot, USDⓈ-M, COIN-M).
 *  - Bybit/OKX: o lado agressor das transações está validado → Delta gravado a partir da data em que a app começou a gravar este instrumento.
 *  - Liquidações: só as três exchanges com canal público, em derivados, e sempre gravadas (não há histórico público).
 *  - Restantes: sem lado agressor validado → sem Delta.
 */
export function flowSupport(inst: Pick<Instrument, 'exchange' | 'marketType' | 'contractType' | 'quote' | 'settle'> & { contractSize?: number }): FlowSupport {
  const derivs = inst.marketType === 'swap' || inst.marketType === 'future';
  const kind = inst.contractType === 'inverse' ? 'inverse' : 'quote';
  const unit = kind === 'inverse' ? 'USD' : inst.quote;
  const notes: string[] = [];
  let delta: DeltaSource | null = null;
  if (inst.exchange === 'binance') delta = 'binance-klines';
  else if ((inst.exchange === 'bybit' || inst.exchange === 'okx') && kind === 'quote') delta = 'recorded-trades';
  else if (inst.exchange === 'bybit' || inst.exchange === 'okx') notes.push('Contratos inversos: Delta ainda não validado nesta exchange.');
  else notes.push('Esta exchange não identifica o lado agressor das transações com rigor: sem Delta/CVD.');
  if (delta === 'recorded-trades') notes.push('Delta gravado em direto: só existe a partir do momento em que a app começou a seguir este instrumento.');
  // Nos derivados da OKX a quantidade das transações vem em contratos: sem o tamanho do contrato não se converte (as transações não se publicam) e não há Delta gravado.
  const unitUnknown = inst.exchange === 'okx' && derivs && !(inst.contractSize !== undefined && inst.contractSize > 0);
  if (unitUnknown) delta = null;
  const liquidations = derivs && ['binance', 'bybit', 'okx'].includes(inst.exchange);
  if (liquidations) notes.push('Liquidações: gravadas em direto e de cobertura parcial por desenho das exchanges (a Binance envia no máximo uma por segundo por símbolo).');
  if (unitUnknown) notes.push('Sem Delta gravado: o tamanho do contrato é desconhecido e a quantidade das transações desta exchange vem em contratos.');
  return { delta, liquidations, kind, unit, notes };
}

/** Última vela ASSENTE (não só fechada): é até aí que a cache vale como definitiva. */
function lastClosedOpen(rows: ReadonlyMap<number, { t: number; settled: boolean }>): number | null {
  let last: number | null = null;
  for (const r of rows.values()) if (r.settled && (last === null || r.t > last)) last = r.t;
  return last;
}

interface KlineRow { t: number; volume: number; buy: number; sell: number; delta: number; closed: boolean; settled: boolean }
interface KlineCache { rows: Map<number, KlineRow>; cFrom: number | null; cTo: number | null; formingAt: number }
interface Watch { leases: Lease[]; timer: NodeJS.Timeout; trades: boolean; liq: boolean }

export interface FlowResult {
  instrument: string;
  timeframe: string;
  unit: string;
  support: FlowSupport;
  /** Ligação do gravador a cada canal neste instante (para a interface dizer desde quando há dados). */
  recording: { trades: boolean; liquidations: boolean };
  columns: string[];
  rows: Array<Array<number | null>>;
}

export const FLOW_COLUMNS = ['t', 'volume', 'buy', 'sell', 'delta', 'cvd', 'liqBuy', 'liqSell', 'liqDelta', 'forming'] as const;

export class FlowService {
  readonly recorder: FlowRecorder;
  private readonly watches = new Map<string, Watch>();
  private readonly klines = new Map<string, KlineCache>();
  private purgeTimer: NodeJS.Timeout | undefined;
  private readonly now: () => number;

  constructor(private readonly svc: MarketDataService, private readonly log: Logger, now: () => number = Date.now) {
    this.now = now;
    this.recorder = new FlowRecorder({ bus: svc.bus, store: svc.store, log, now });
  }

  private started = false;

  /** Idempotente: arranca o gravador e a retenção no primeiro pedido (os testes que não usam o fluxo não criam temporizadores). */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.recorder.start();
    const purge = () => { try { const n = this.svc.store.purgeFlow(this.svc.cfg.flowRetentionDays); if (n) this.log.info('retenção de fluxo aplicada', { removidos: n }); } catch (err) { this.log.error('falha na retenção de fluxo', { err }); } };
    purge();
    this.purgeTimer = setInterval(purge, 6 * 3_600_000);
    this.purgeTimer.unref();
  }

  stop(): void {
    this.started = false;
    if (this.purgeTimer) clearInterval(this.purgeTimer);
    this.recorder.stop();
    for (const w of this.watches.values()) { clearTimeout(w.timer); w.leases.forEach((l) => l.release()); }
    this.watches.clear();
  }

  /**
   * Garante que o instrumento está a ser gravado (recolhas ligadas e registadas no gravador) e renova o prazo de inatividade. Pedidos
   * sucessivos acumulam-se: o que já está ligado não se volta a ligar, o que falta liga-se e o gravador é atualizado.
   */
  private async keepAlive(inst: Instrument, want: { trades: boolean; liq: boolean }): Promise<void> {
    if (!want.trades && !want.liq) return;
    let w = this.watches.get(inst.key);
    if (!w) {
      w = { leases: [], timer: setTimeout(() => {}, 0), trades: false, liq: false };
      clearTimeout(w.timer);
      this.watches.set(inst.key, w);
    }
    const mine = w;
    const needTrades = want.trades && !mine.trades;
    const needLiq = want.liq && !mine.liq;
    if (needTrades) mine.trades = true; // antes dos `await`: um pedido concorrente não volta a ligar
    if (needLiq) mine.liq = true;
    if (needTrades) {
      try { mine.leases.push(await this.svc.acquire('trades', inst.key, undefined, { persist: false })); } catch (err) { mine.trades = false; /* volta a tentar no pedido seguinte */ this.log.warn('Fluxo: não foi possível ligar as transações', { instrument: inst.key, err }); }
    }
    if (needLiq) {
      try { mine.leases.push(await this.svc.acquire('liquidations', inst.key)); } catch (err) { mine.liq = false; this.log.warn('Liq Δ: não foi possível ligar as liquidações', { instrument: inst.key, err }); }
    }
    if (needTrades || needLiq) {
      const spec: TrackSpec = {
        key: inst.key, kind: inst.contractType === 'inverse' ? 'inverse' : 'quote', contractSize: inst.contractSize ?? 1,
        trades: mine.trades, liquidations: mine.liq,
      };
      this.recorder.track(spec, this.svc.collectorStatuses() as ConnectionStatus[]);
    }
    clearTimeout(mine.timer);
    mine.timer = setTimeout(() => this.release(inst.key), KEEPALIVE_MS);
    mine.timer.unref();
  }

  private release(key: string): void {
    const w = this.watches.get(key);
    if (!w) return;
    this.watches.delete(key);
    this.recorder.untrack(key);
    w.leases.forEach((l) => l.release());
  }

  // ------------------------------------------------------------------ Binance (klines nativos)
  private async binanceRows(inst: Instrument, tf: string, from: number, to: number, signal?: AbortSignal): Promise<Map<number, KlineRow>> {
    const ex = this.svc.registry.forInstrument(inst);
    const kind = inst.contractType === 'inverse' ? 'inverse' : inst.marketType === 'spot' ? 'spot' : 'linear';
    const flowKind = inst.contractType === 'inverse' ? 'inverse' : 'quote';
    const cacheKey = `${inst.key}|${tf}`;
    let c = this.klines.get(cacheKey);
    if (!c) { c = { rows: new Map(), cFrom: null, cTo: null, formingAt: 0 }; this.klines.set(cacheKey, c); }
    this.klines.delete(cacheKey); this.klines.set(cacheKey, c); // LRU
    while (this.klines.size > MAX_CACHE) this.klines.delete(this.klines.keys().next().value!);
    const cs = inst.contractSize ?? 1;

    const fetchRange = async (a: number, b: number): Promise<void> => {
      let cursor = a;
      for (let page = 0; page < MAX_PAGES && cursor <= b; page++) {
        if (signal?.aborted) throw new Error('pedido cancelado');
        const raw = await ex.fetchBinanceKlines({ kind, nativeId: inst.nativeId, interval: tf, startTime: cursor, endTime: b, limit: 1000 });
        const now = this.now();
        let last = cursor;
        for (const r of raw) {
          const f = binanceKlineToFlow(r, flowKind, cs);
          const closeTime = Number(r[6]);
          if (!f || !Number.isFinite(closeTime)) continue;
          c!.rows.set(f.t, { ...f, closed: closeTime < now, settled: closeTime + KLINE_SETTLE_MS < now });
          last = Math.max(last, f.t);
        }
        if (raw.length < 1000) break;
        cursor = last + 1;
      }
    };

    // `cFrom..cTo` = intervalo contínuo de velas FECHADAS já pedidas à exchange (ausências nesse intervalo são reais). Só se pede o que falta à
    // esquerda/direita; a vela em formação (aberta depois de `cTo`) refaz-se com TTL curto e nunca entra na cobertura.
    const nowMs = this.now();
    if (c.rows.size > 20_000) { c.rows.clear(); c.cFrom = null; c.cTo = null; }
    // Pedido que começa depois do fim da cobertura (voltou de uma longa pausa): recomeçar em vez de avançar página a página desde a cobertura antiga
    // (com o limite de páginas nunca chegaria à janela pedida e a cobertura ficaria errada).
    if (c.cTo !== null && from > c.cTo + 1) { c.rows.clear(); c.cFrom = null; c.cTo = null; }
    if (c.cFrom === null || c.cTo === null) {
      c.rows.clear(); c.cFrom = null; c.cTo = null;
      await fetchRange(from, to);
      c.formingAt = nowMs;
      const lastClosed = lastClosedOpen(c.rows);
      if (lastClosed !== null) { c.cFrom = from; c.cTo = lastClosed; }
    } else {
      if (from < c.cFrom) { await fetchRange(from, c.cFrom - 1); c.cFrom = from; }
      if (to > c.cTo && (nowMs - c.formingAt > FORMING_TTL_MS || !c.rows.has(to))) {
        await fetchRange(c.cTo + 1, to);
        c.formingAt = nowMs;
        const lastClosed = lastClosedOpen(c.rows);
        if (lastClosed !== null) c.cTo = Math.max(c.cTo, lastClosed);
      }
    }
    const out = new Map<number, KlineRow>();
    for (const r of c.rows.values()) if (r.t >= from && r.t <= to) out.set(r.t, r);
    return out;
  }

  /** Minutos gravados (store) com os ainda abertos em memória por cima: cada canal só sobrepõe o que gravou, nunca apaga o que o outro já gravou. */
  private minutesMap(key: string, from: number, end: number): Map<number, FlowMinute> {
    const minutes = new Map(this.svc.store.getFlowMinutes(key, from, end).map((m) => [m.t, m]));
    for (const [t, m] of this.recorder.pending(key, from, end)) {
      const base = minutes.get(t) ?? { t, buy: 0, sell: 0, liqBuy: 0, liqSell: 0, tradesComplete: false, liqComplete: false };
      minutes.set(t, {
        ...base,
        ...(m.tradesComplete ? { buy: m.buy, sell: m.sell, tradesComplete: true } : {}),
        ...(m.liqComplete ? { liqBuy: m.liqBuy, liqSell: m.liqSell, liqComplete: true } : {}),
      });
    }
    return minutes;
  }

  // ------------------------------------------------------------------ resposta
  async get(key: string, tf: string, from: number, to: number, signal?: AbortSignal): Promise<FlowResult> {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) throw new BadRequestError('from/to inválidos (from ≤ to, ms UTC de abertura da primeira e da última vela)');
    const inst = await this.svc.instrument(key);
    const ex = this.svc.registry.forInstrument(inst);
    if (!ex.timeframes.includes(tf)) throw new BadRequestError(`Timeframe não suportado por ${inst.exchange}: ${tf}`);
    const support = flowSupport(inst);
    const tfMs = timeframeMs(tf);
    const fixed = isFixedTimeframe(tf);
    if (fixed && (to - from) / tfMs + 1 > FLOW_MAX_BARS) throw new BadRequestError(`Máximo de ${FLOW_MAX_BARS} velas por pedido`);
    this.start();
    await this.keepAlive(inst, { trades: support.delta === 'recorded-trades', liq: support.liquidations });

    const now = this.now();
    const bars: FlowBar[] = [];
    const empty = (t: number, forming: boolean): FlowBar => ({ t, volume: null, buy: null, sell: null, delta: null, cvd: null, liqBuy: null, liqSell: null, liqDelta: null, forming });

    // Minutos gravados (só úteis em grelha fixa): store + minutos ainda abertos em memória.
    let minutes: Map<number, FlowMinute> | null = null;
    if ((support.delta === 'recorded-trades' || support.liquidations) && fixed) minutes = this.minutesMap(key, from, to + tfMs);
    const fromMinutes = (t: number, forming: boolean) => (minutes ? aggregateMinutes(minutes, t, t + tfMs, forming ? { until: now } : {}) : null);

    if (support.delta === 'binance-klines') {
      const rows = await this.binanceRows(inst, tf, from, to, signal);
      for (const t of [...rows.keys()].sort((a, b) => a - b)) {
        const r = rows.get(t)!;
        const b = empty(t, !r.closed);
        b.volume = r.volume; b.buy = r.buy; b.sell = r.sell; b.delta = r.delta;
        const m = support.liquidations ? fromMinutes(t, !r.closed) : null;
        if (m) { b.liqBuy = m.liqBuy; b.liqSell = m.liqSell; b.liqDelta = m.liqDelta; }
        bars.push(b);
      }
    } else if (fixed) {
      for (let t = Math.floor(from / tfMs) * tfMs; t <= to; t += tfMs) {
        const forming = t + tfMs > now;
        const b = empty(t, forming);
        const m = fromMinutes(t, forming);
        if (m) {
          if (support.delta === 'recorded-trades') { b.volume = m.volume; b.buy = m.buy; b.sell = m.sell; b.delta = m.delta; }
          if (support.liquidations) { b.liqBuy = m.liqBuy; b.liqSell = m.liqSell; b.liqDelta = m.liqDelta; }
        }
        bars.push(b);
      }
    }

    const info = (k: string) => this.svc.collectorStatuses().some((s) => s.instrumentKey === key && s.kind === k && s.state === 'live');
    return {
      instrument: key, timeframe: tf, unit: support.unit, support,
      recording: { trades: support.delta === 'recorded-trades' && info('trades'), liquidations: support.liquidations && info('liquidations') },
      columns: [...FLOW_COLUMNS],
      rows: withCvd(bars).map((b) => [b.t, b.volume, b.buy, b.sell, b.delta, b.cvd, b.liqBuy, b.liqSell, b.liqDelta, b.forming ? 1 : 0]),
    };
  }
}
