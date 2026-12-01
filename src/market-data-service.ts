import type { AppConfig } from './config.ts';
import { parseInstrumentKey, type CollectorKind, type ConnectionStatus, type Instrument, type MarketCandle, type MarketType } from './contracts/index.ts';
import { MarketDataBus } from './bus/event-bus.ts';
import { CandleCollector, type Collector } from './collector/candle-collector.ts';
import { CandleHistory } from './collector/candle-history.ts';
import { TradeCollector } from './collector/trade-collector.ts';
import { OrderBookCollector } from './collector/orderbook-collector.ts';
import { DerivativesCollector } from './collector/derivatives-collector.ts';
import { LiquidationCollector } from './collector/liquidation-collector.ts';
import { IMPLEMENTED_EXCHANGES, PLANNED_EXCHANGES, staticCapabilityMatrix, type CapabilityMatrix } from './connector/capabilities.ts';
import type { PublicExchange } from './connector/public-exchange.ts';
import { ExchangeRegistry } from './connector/registry.ts';
import { BadRequestError, NotFoundError } from './errors.ts';
import type { Logger } from './logger.ts';
import { FlowService } from './flow/service.ts';
import { ObFvgService } from './indicators/obfvg/service.ts';
import { PortfolioService } from './strategies/portfolio-service.ts';
import { ScriptBarsService } from './script/bars-service.ts';
import { StrategyService } from './strategies/service.ts';
import type { CandleGap, MarketStore } from './store/market-store.ts';

const MAJORS = ['BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'TRX', 'AVAX', 'LINK', 'DOT', 'LTC', 'BCH', 'TON', 'SUI', 'HYPE', 'NEAR', 'APT', 'ARB', 'OP', 'PEPE', 'SHIB', 'UNI', 'AAVE', 'ATOM', 'ETC', 'FIL', 'INJ', 'WLD', 'TAO'];

export interface CandlesResult {
  instrument: Instrument;
  timeframe: string;
  candles: MarketCandle[];
  hasMore: boolean;
  gaps: CandleGap[];
  /** Descrição honesta da origem dos dados devolvidos. */
  source: { exchange: string; history: string; live: string; marketsSource: 'rest' | 'cache' };
}

export interface TickerRow {
  key: string; symbol: string; base: string; quote: string; marketType: string;
  last: number | null; changePct: number | null; high: number | null; low: number | null; bid: number | null; ask: number | null;
  baseVolume: number | null; quoteVolume: number | null;
  /** Volume 24h aproximado em USD (só quando a moeda de cotação é um stable/USD ou há par para a converter): serve para ordenar. */
  volumeUsd: number | null; ts: number | null;
}

const STABLES = new Set(['USDT', 'USDC', 'USD', 'BUSD', 'FDUSD', 'DAI', 'TUSD', 'USDE', 'USDD']);

export interface TickerFilter { q?: string; quote?: string; sort?: 'volume' | 'change' | 'name'; symbols?: string[] }

const QUOTE_FIRST = ['USDT', 'USDC', 'USD', 'EUR', 'BTC', 'ETH'];

/** Moedas de cotação presentes (com contagem) calculadas sobre TODOS os mercados, para os filtros não mudarem ao filtrar. As habituais vêm primeiro; as restantes por nº de mercados. */
export function quoteSummary(rows: readonly TickerRow[]): Array<{ quote: string; count: number }> {
  const n = new Map<string, number>();
  for (const r of rows) n.set(r.quote, (n.get(r.quote) ?? 0) + 1);
  const rank = (q: string) => { const i = QUOTE_FIRST.indexOf(q); return i < 0 ? QUOTE_FIRST.length : i; };
  return [...n.entries()].map(([quote, count]) => ({ quote, count })).sort((a, b) => rank(a.quote) - rank(b.quote) || b.count - a.count || a.quote.localeCompare(b.quote));
}

export function filterTickerRows(rows: readonly TickerRow[], opts: TickerFilter): TickerRow[] {
  let out = [...rows];
  const q = opts.q?.trim().toUpperCase();
  if (q) out = out.filter((r) => r.symbol.toUpperCase().includes(q));
  const quote = opts.quote?.trim().toUpperCase();
  if (quote) out = out.filter((r) => r.quote.toUpperCase() === quote);
  if (opts.symbols) { const want = new Set(opts.symbols); out = out.filter((r) => want.has(r.key)); }
  const sort = opts.sort ?? 'volume';
  return out.sort(sort === 'name' ? (a, b) => a.symbol.localeCompare(b.symbol)
    : sort === 'change' ? (a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity)
    // Pares stable/stable (USDC/USDT...) vão para o fim: dominam o volume mas não interessam num ranking de mercado.
    : (a, b) => Number(STABLES.has(a.base)) - Number(STABLES.has(b.base)) || (b.volumeUsd ?? -1) - (a.volumeUsd ?? -1));
}

export type AcquirableKind = 'candles' | 'trades' | 'orderbook' | 'derivatives' | 'liquidations';

export interface Lease {
  readonly collector: Collector;
  release(): void;
}

interface Entry {
  collector: Collector;
  refs: number;
  pinned: boolean;
  exchange: PublicExchange;
  linger?: NodeJS.Timeout;
}

export interface ServiceOverrides {
  backoff?: { baseMs: number; maxMs: number };
  reconcileDelayMs?: number;
}

/**
 * Núcleo da aplicação (Market Data API interna): catálogo de instrumentos, histórico, coletores com contagem de referências
 * e acesso ao bus de eventos. A API HTTP/WebSocket e os futuros módulos analíticos consomem apenas esta classe.
 */
/** Identificador de um coletor: só as velas distinguem o timeframe (pin, acquire e unpin têm de usar SEMPRE a mesma regra). */
export function collectorId(kind: CollectorKind, instrumentKey: string, timeframe?: string): string {
  return `${kind}|${instrumentKey}|${kind === 'candles' ? timeframe ?? '' : ''}`;
}

export class MarketDataService {
  readonly bus: MarketDataBus;
  readonly registry: ExchangeRegistry;
  readonly history: CandleHistory;
  /** Painel de fluxo (Volume, Delta, CVD, Liq Δ): ver src/flow. */
  readonly flow: FlowService;
  readonly obfvg: ObFvgService;
  readonly strategies: StrategyService;
  readonly portfolios: PortfolioService;
  readonly scriptBars: ScriptBarsService;
  private readonly entries = new Map<string, Entry>();
  /** Paragens em curso: o `shutdown` espera por elas antes de fechar as ligações (evita enviar unWatch a um socket a fechar). */
  private readonly stopping = new Set<Promise<void>>();
  private stoppingAll = false;

  constructor(
    readonly cfg: AppConfig,
    readonly store: MarketStore,
    private readonly log: Logger,
    private readonly overrides: ServiceOverrides = {},
  ) {
    this.bus = new MarketDataBus(log);
    this.registry = new ExchangeRegistry(cfg, store, log);
    this.history = new CandleHistory(cfg, store, this.bus, this.registry, log);
    this.flow = new FlowService(this, log);
    this.obfvg = new ObFvgService(this);
    this.strategies = new StrategyService(this);
    this.portfolios = new PortfolioService(this);
    this.scriptBars = new ScriptBarsService(this);
  }

  // ---------------------------------------------------------------- exchanges
  listExchanges(): Array<{ id: string; name: string; enabled: boolean; validated: boolean }> {
    return PLANNED_EXCHANGES.map((id) => ({
      id,
      name: id[0]!.toUpperCase() + id.slice(1),
      enabled: this.registry.isEnabled(id),
      validated: IMPLEMENTED_EXCHANGES.includes(id),
    }));
  }

  capabilities(exchangeId: string, marketType?: MarketType): CapabilityMatrix {
    return staticCapabilityMatrix(exchangeId, marketType);
  }

  async instruments(exchangeId: string, filter: { marketType?: MarketType; q?: string; limit?: number; activeOnly?: boolean } = {}) {
    const cat = await this.registry.catalog(exchangeId);
    const q = filter.q?.trim().toUpperCase();
    let list = cat.instruments.filter((i) => i.marketType !== 'option');
    if (filter.marketType) list = list.filter((i) => i.marketType === filter.marketType);
    if (filter.activeOnly !== false) list = list.filter((i) => i.active);
    if (q) {
      list = list.filter((i) => i.symbol.toUpperCase().includes(q) || i.nativeId.toUpperCase().includes(q));
      // Correspondência exata/prefixo da base primeiro.
      const quoteRank = (i: Instrument) => { const r = ['USDT', 'USDC', 'USD', 'BTC'].indexOf(i.quote); return r < 0 ? 9 : r; };
      list.sort((a, b) => Number(b.base === q) - Number(a.base === q) || Number(b.base.startsWith(q)) - Number(a.base.startsWith(q)) || quoteRank(a) - quoteRank(b) || a.symbol.length - b.symbol.length);
    } else {
      // Sem pesquisa: os ativos grandes primeiro, depois por moeda de cotação e nome (ordem estável e previsível).
      const quoteRank = (i: Instrument) => { const r = ['USDT', 'USDC', 'USD'].indexOf(i.quote); return r < 0 ? 9 : r; };
      const majorRank = (i: Instrument) => { const r = MAJORS.indexOf(i.base); return r < 0 ? 999 : r; };
      // Pares com cotação em USDT/USDC/USD primeiro: evita que as dezenas de variantes do BTC (EUR, GBP, ...) encham o topo da lista.
      const preferred = (i: Instrument) => (quoteRank(i) < 9 ? 0 : 1);
      list = [...list].sort((a, b) => preferred(a) - preferred(b) || majorRank(a) - majorRank(b) || quoteRank(a) - quoteRank(b) || a.symbol.localeCompare(b.symbol));
    }
    const total = list.length;
    return { total, source: cat.source, instruments: list.slice(0, filter.limit ?? 100) };
  }

  /** Nº de mercados ativos por tipo (para a interface só oferecer o que a exchange tem). */
  async marketTypes(exchangeId: string): Promise<{ source: 'rest' | 'cache'; counts: Record<string, number> }> {
    const cat = await this.registry.catalog(exchangeId);
    const counts: Record<string, number> = { spot: 0, swap: 0, future: 0 };
    for (const i of cat.instruments) if (i.active && i.marketType in counts) counts[i.marketType] = (counts[i.marketType] ?? 0) + 1;
    return { source: cat.source, counts };
  }

  private readonly tickerCache = new Map<string, { at: number; rows: Promise<TickerRow[]>; good?: TickerRow[] }>();

  /**
   * Estatísticas 24h de todos os mercados de um tipo (REST `fetchTickers`, em cache 10 s, um pedido de cada vez por exchange/tipo).
   * Ordenação por volume 24h em USD (aproximado); nos pares cotados noutra moeda converte-se com o par `<moeda>/USDT` se existir.
   */
  async tickers(exchangeId: string, marketType: MarketType, opts: TickerFilter & { limit?: number } = {}) {
    const cacheKey = `${exchangeId}|${marketType}`;
    let hit = this.tickerCache.get(cacheKey);
    if (!hit || Date.now() - hit.at > 10_000) {
      // Stale-while-revalidate: a Hyperliquid demora ~15 s a responder; com dados antigos (< 5 min) devolve-se já o último bom e atualiza-se em segundo plano.
      const previous = hit?.good;
      const entry: { at: number; rows: Promise<TickerRow[]>; good?: TickerRow[] } = { at: Date.now(), rows: this.loadTickers(exchangeId, marketType), good: previous };
      entry.rows.then((r) => { entry.good = r; }, () => { if (this.tickerCache.get(cacheKey) === entry && !entry.good) this.tickerCache.delete(cacheKey); });
      this.tickerCache.set(cacheKey, entry);
      hit = entry;
    }
    let rows: TickerRow[];
    if (hit.good && Date.now() - hit.at > 0 && hit.good !== undefined && !(await Promise.race([hit.rows.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), 4_000))]))) rows = hit.good;
    else rows = await hit.rows.catch((err) => { if (hit!.good) return hit!.good; throw err; });
    const quotes = quoteSummary(rows);
    rows = filterTickerRows(rows, opts);
    return { exchange: exchangeId, marketType, ts: Date.now(), quotes, total: rows.length, rows: rows.slice(0, Math.min(opts.limit ?? 200, 1000)) };
  }

  private async loadTickers(exchangeId: string, marketType: MarketType): Promise<TickerRow[]> {
    const cat = await this.registry.catalog(exchangeId);
    const insts = cat.instruments.filter((i) => i.marketType === marketType && i.active);
    if (!insts.length) return [];
    const ex = this.registry.get(exchangeId, marketType);
    if (ex.has['fetchTickers'] !== true) throw new BadRequestError(`${exchangeId} não expõe estatísticas 24h em lote`);
    // O CCXT recusa misturar contratos lineares e inversos num só pedido (Binance), e a Coinbase devolve {} para listas muito grandes:
    // pede-se por grupo de tipo de contrato e, se vier vazio, tenta-se sem lista (e filtra-se depois).
    const groups = new Map<string, string[]>();
    for (const i of insts) { const g = groups.get(i.contractType) ?? []; g.push(i.symbol); groups.set(i.contractType, g); }
    const raw: Record<string, import('./connector/public-exchange.ts').RawTicker> = {};
    const errors: string[] = [];
    await Promise.all([...groups.values()].map(async (syms) => {
      let r: Record<string, import('./connector/public-exchange.ts').RawTicker> = {};
      try { r = await ex.fetchTickers(syms); } catch (err) { errors.push(String(err).slice(0, 100)); }
      if (!Object.keys(r).length) { try { r = await ex.fetchTickers(); } catch (err) { errors.push(String(err).slice(0, 100)); } }
      Object.assign(raw, r);
    }));
    if (!Object.keys(raw).length) throw new BadRequestError(`${exchangeId} (${marketType}): estatísticas 24h indisponíveis${errors[0] ? ` — ${errors[0]}` : ''}`);
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const usd = new Map<string, number>();
    for (const [sym, t] of Object.entries(raw)) { const m = /^([A-Z0-9]+)\/USDT?(?::|$)/.exec(sym); if (m && num(t.last) !== null && !usd.has(m[1]!)) usd.set(m[1]!, t.last!); }
    const rows: TickerRow[] = [];
    for (const i of insts) {
      const t = raw[i.symbol];
      if (!t) continue;
      const last = num(t.last); const ref = num(t.open) ?? num(t.previousClose);
      const changePct = num(t.percentage) ?? (last !== null && ref ? ((last - ref) / ref) * 100 : null);
      const bv = num(t.baseVolume);
      // Alguns CCXT não trazem volume em moeda de cotação (OKX perpétuos): aproxima-se por volume base × último preço.
      // (OKX: o volume base dos perpétuos vem em contratos → multiplica-se pelo tamanho do contrato; nos inversos o resultado já é em USD.)
      const cs = i.contractSize ?? 1;
      const qv = num(t.quoteVolume) && num(t.quoteVolume)! > 0 ? num(t.quoteVolume)
        : last !== null && bv !== null ? (i.contractType === 'inverse' ? bv * cs : bv * (i.marketType === 'spot' ? 1 : cs) * last) : null;
      const conv = STABLES.has(i.quote) ? 1 : usd.get(i.quote) ?? null;
      rows.push({
        key: i.key, symbol: i.symbol, base: i.base, quote: i.quote, marketType: i.marketType, last, changePct: changePct === null ? null : Number(changePct.toFixed(3)),
        high: num(t.high), low: num(t.low), bid: num(t.bid), ask: num(t.ask), baseVolume: bv, quoteVolume: qv,
        volumeUsd: qv !== null && conv !== null ? qv * conv : null, ts: num(t.timestamp),
      });
    }
    return rows;
  }

  /** Pesquisa de instrumentos em todas as exchanges ativas (para a paleta de comandos e comparações). */
  async searchAll(q: string, limit = 40, marketType?: MarketType) {
    const out: Array<Instrument & { exchangeRank: number }> = [];
    const ids = this.listExchanges().filter((e) => e.enabled).map((e) => e.id);
    const results = await Promise.allSettled(ids.map((id) => this.instruments(id, { q, marketType, limit })));
    results.forEach((r, idx) => { if (r.status === 'fulfilled') for (const i of r.value.instruments) out.push({ ...i, exchangeRank: idx }); });
    const Q = q.trim().toUpperCase();
    out.sort((a, b) => Number(b.base === Q) - Number(a.base === Q) || Number(a.marketType === 'spot') - Number(b.marketType === 'spot') || a.exchangeRank - b.exchangeRank);
    return out.slice(0, limit);
  }

  /** Histórico de métricas de derivados lido da exchange (REST do CCXT): open interest, funding ou rácio long/short. */
  async derivativesHistory(key: string, metric: string, opts: { timeframe?: string; limit?: number; since?: number }) {
    const inst = await this.instrument(key);
    if (inst.marketType !== 'swap' && inst.marketType !== 'future') throw new BadRequestError('Só existe em perpétuos e futuros');
    const ex = this.registry.forInstrument(inst);
    const limit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
    const tf = opts.timeframe ?? '1h';
    const pick = (r: Record<string, unknown>, ...ks: string[]) => { for (const k of ks) { const v = r[k]; if (typeof v === 'number' && Number.isFinite(v)) return v; } return null; };
    const miss = (m: string) => new BadRequestError(`${m} indisponível em ${inst.exchange} (${inst.marketType})`);
    let rows: Array<Record<string, unknown>>;
    if (metric === 'openInterest') {
      if (ex.has['fetchOpenInterestHistory'] !== true) throw miss('Histórico de open interest');
      rows = await ex.fetchOpenInterestHistory(inst.symbol, tf, opts.since, limit);
      return { metric, timeframe: tf, points: rows.map((r) => ({ t: pick(r, 'timestamp'), amount: pick(r, 'openInterestAmount'), value: pick(r, 'openInterestValue') })).filter((p) => p.t !== null) };
    }
    if (metric === 'funding') {
      if (ex.has['fetchFundingRateHistory'] !== true) throw miss('Histórico de funding');
      rows = await ex.fetchFundingRateHistory(inst.symbol, opts.since, limit);
      return { metric, points: rows.map((r) => ({ t: pick(r, 'timestamp'), rate: pick(r, 'fundingRate') })).filter((p) => p.t !== null) };
    }
    if (metric === 'longShort') {
      if (ex.has['fetchLongShortRatioHistory'] !== true) throw miss('Histórico do rácio long/short');
      rows = await ex.fetchLongShortRatioHistory(inst.symbol, tf, opts.since, limit);
      return { metric, timeframe: tf, points: rows.map((r) => ({ t: pick(r, 'timestamp'), ratio: pick(r, 'longShortRatio'), long: pick(r, 'longAccount'), short: pick(r, 'shortAccount') })).filter((p) => p.t !== null) };
    }
    throw new BadRequestError('metric deve ser openInterest, funding ou longShort');
  }

  /** Pré-carrega em segundo plano o catálogo de mercados das exchanges ativas (a Hyperliquid demora ~9 s). */
  warmCatalogs(): void {
    for (const id of this.cfg.exchanges) {
      if (!this.registry.isEnabled(id)) continue;
      const t0 = Date.now();
      this.registry.catalog(id)
        .then((c) => this.log.info('catálogo de mercados carregado', { exchange: id, instruments: c.instruments.length, ms: Date.now() - t0, source: c.source }))
        .catch((err) => this.log.warn('catálogo de mercados indisponível', { exchange: id, err }));
    }
  }

  async instrument(key: string): Promise<Instrument> {
    if (!parseInstrumentKey(key)) throw new BadRequestError(`Chave de instrumento inválida: ${key} (formato exchange:spot|swap|future:símbolo)`);
    const inst = await this.registry.instrument(key);
    if (!inst) throw new NotFoundError(`Instrumento desconhecido: ${key}`);
    return inst;
  }

  // ------------------------------------------------------------------- velas
  async candles(key: string, timeframe: string, opts: { limit?: number; before?: number } = {}): Promise<CandlesResult> {
    const inst = await this.instrument(key);
    const ex = this.registry.forInstrument(inst);
    if (!ex.timeframes.includes(timeframe)) throw new BadRequestError(`Timeframe não suportado por ${inst.exchange}: ${timeframe}`);
    if (ex.has['fetchOHLCV'] !== true) throw new BadRequestError(`${inst.exchange} não suporta fetchOHLCV`);
    const limit = Math.min(Math.max(opts.limit ?? this.cfg.historyCandles, 1), 5000);
    const win = opts.before !== undefined ? await this.history.older(inst, timeframe, opts.before, limit) : await this.history.latest(inst, timeframe, limit);
    const first = win.candles[0]?.ts;
    const last = win.candles[win.candles.length - 1]?.ts;
    const gaps = first !== undefined && last !== undefined ? this.store.findGaps(inst.key, timeframe, { from: first, to: last }) : [];
    const cat = await this.registry.catalog(inst.exchange);
    return {
      instrument: inst, timeframe, candles: win.candles, hasMore: win.hasMore, gaps,
      source: { exchange: ex.name, history: 'REST fetchOHLCV (CCXT)', live: this.liveDescription(ex.has), marketsSource: cat.source },
    };
  }

  private liveDescription(has: Readonly<Record<string, boolean | string | undefined>>): string {
    const mode = this.cfg.liveMode === 'auto' ? (has['watchOHLCV'] === true ? 'watchOHLCV' : has['watchTrades'] === true ? 'watchTrades' : 'poll') : this.cfg.liveMode;
    return mode === 'watchOHLCV' ? 'WebSocket watchOHLCV (CCXT Pro)' : mode === 'watchTrades' ? 'WebSocket watchTrades → velas' : 'REST fetchOHLCV (sondagem)';
  }

  // ----------------------------------------------------------------- coletores

  /** Verifica, antes de criar o coletor, que a exchange e o instrumento suportam este tipo de dados (erro claro em vez de falha obscura). */
  private assertSupported(kind: AcquirableKind, inst: Instrument, has: Readonly<Record<string, boolean | string | undefined>>): void {
    const derivs = inst.marketType === 'swap' || inst.marketType === 'future';
    const fail = (msg: string) => { throw new BadRequestError(`${msg} (${inst.exchange}, ${inst.marketType})`); };
    if (kind === 'orderbook' && has['watchOrderBook'] !== true) fail('Livro de ordens por WebSocket indisponível');
    if (kind === 'trades' && has['watchTrades'] !== true) fail('Transações por WebSocket indisponíveis');
    if (kind === 'derivatives') {
      if (!derivs) fail('Dados de derivados só existem em perpétuos e futuros');
      if (has['fetchOpenInterest'] !== true && has['fetchFundingRate'] !== true && has['fetchFundingRate'] !== 'emulated' && has['watchMarkPrice'] !== true) fail('Esta exchange não expõe dados de derivados via CCXT');
    }
    if (kind === 'liquidations') {
      if (!derivs) fail('Liquidações só existem em perpétuos e futuros');
      if (has['watchLiquidations'] !== true && has['watchLiquidations'] !== 'emulated') fail('Liquidações públicas por WebSocket indisponíveis');
    }
  }

  async acquire(kind: AcquirableKind, instrumentKey: string, timeframe?: string, opts: { pinned?: boolean; persist?: boolean } = {}): Promise<Lease> {
    const inst = await this.instrument(instrumentKey);
    if (kind === 'candles' && !timeframe) throw new BadRequestError('Timeframe obrigatório para velas');
    const k = collectorId(kind, inst.key, timeframe);
    let entry = this.entries.get(k);
    if (!entry) {
      if (this.entries.size >= this.cfg.maxCollectors) throw new BadRequestError(`Limite de coletores atingido (${this.cfg.maxCollectors})`);
      const exchange = this.registry.forInstrument(inst);
      this.assertSupported(kind, inst, exchange.has);
      const log = this.log.child({ instrument: inst.key, kind });
      const base = { cfg: this.cfg, inst, exchange, bus: this.bus, log, backoff: this.overrides.backoff };
      let collector: Collector;
      switch (kind) {
        case 'candles': collector = new CandleCollector({ ...base, timeframe: timeframe!, history: this.history, store: this.store, reconcileDelayMs: this.overrides.reconcileDelayMs }); break;
        case 'trades': collector = new TradeCollector({ ...base, store: this.store, persist: opts.persist ?? this.cfg.trades.persist }); break;
        case 'orderbook': collector = new OrderBookCollector(base); break;
        case 'derivatives': collector = new DerivativesCollector({ ...base, store: this.store, persist: opts.persist ?? false }); break;
        case 'liquidations': collector = new LiquidationCollector(base); break;
      }
      entry = { collector, refs: 0, pinned: false, exchange };
      this.entries.set(k, entry);
      collector.start();
    }
    if (entry.linger) { clearTimeout(entry.linger); entry.linger = undefined; }
    if (opts.pinned) entry.pinned = true;
    entry.refs += 1;
    const e = entry;
    let released = false;
    return {
      collector: e.collector,
      release: () => {
        if (released) return;
        released = true;
        e.refs -= 1;
        this.scheduleStop(k, e);
      },
    };
  }

  private scheduleStop(k: string, e: Entry): void {
    if (e.refs > 0 || e.pinned) return;
    e.linger = setTimeout(() => {
      if (e.refs > 0 || e.pinned || this.entries.get(k) !== e) return;
      this.entries.delete(k);
      const p: Promise<void> = e.collector.stop().catch(() => undefined).then(() => this.releaseIdle(e.exchange)).finally(() => { this.stopping.delete(p); });
      this.stopping.add(p);
    }, this.cfg.lingerMs);
    e.linger.unref();
  }

  /** Se já não há nenhuma recolha ativa nesta instância, larga os livros que o CCXT não sabe largar (ver PublicExchange.releaseOrphans). */
  private async releaseIdle(exchange: PublicExchange): Promise<void> {
    if (this.stoppingAll || exchange.orphanedBooks === 0) return;
    for (const other of this.entries.values()) if (other.exchange === exchange) return;
    try {
      const n = await exchange.releaseOrphans();
      if (n > 0) this.log.info('subscrições de livro largadas (a exchange não tem unWatchOrderBook)', { exchange: exchange.id, livros: n });
    } catch (err) { this.log.debug('releaseOrphans falhou (ignorado)', { err }); }
  }

  collectorStatuses(): Array<ConnectionStatus & { refs: number; pinned: boolean }> {
    return [...this.entries.values()].map((e) => ({ ...e.collector.status(), refs: e.refs, pinned: e.pinned }));
  }

  /** Recolha persistente (configurada) — sobrevive ao fecho do browser e é retomada no arranque. */
  async pin(kind: AcquirableKind, instrumentKey: string, timeframe?: string, persist = false): Promise<string> {
    const inst = await this.instrument(instrumentKey);
    const id = collectorId(kind, inst.key, timeframe);
    // A referência fica retida enquanto a recolha estiver fixada (uma só, mesmo que se fixe duas vezes).
    if (!this.entries.get(id)?.pinned) await this.acquire(kind, inst.key, timeframe, { pinned: true, persist });
    this.store.saveCollectorConfig({ id, kind, instrument: inst.key, timeframe: timeframe ?? null, enabled: true, persist, createdAt: Date.now() });
    return id;
  }

  async unpin(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    const existed = this.store.deleteCollectorConfig(id);
    if (entry) {
      entry.pinned = false;
      entry.refs = Math.max(0, entry.refs - 1);
      this.scheduleStop(id, entry);
    }
    return existed || !!entry;
  }

  /** Retoma as recolhas configuradas (falhas isoladas não impedem o arranque). */
  async resumePinned(): Promise<void> {
    for (const row of this.store.listCollectorConfigs()) {
      if (!row.enabled || !['candles', 'trades', 'orderbook', 'derivatives', 'liquidations'].includes(row.kind)) continue;
      try {
        await this.acquire(row.kind as AcquirableKind, row.instrument, row.timeframe ?? undefined, { pinned: true, persist: row.persist });
      } catch (err) {
        this.log.warn('não foi possível retomar recolha configurada', { id: row.id, err });
      }
    }
  }

  async shutdown(): Promise<void> {
    this.stoppingAll = true;
    this.flow.stop();
    for (const e of this.entries.values()) if (e.linger) clearTimeout(e.linger);
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all([...entries.map((e) => e.collector.stop()), ...this.stopping]);
    await this.registry.closeAll();
  }
}

export { BadRequestError, NotFoundError } from './errors.ts';
