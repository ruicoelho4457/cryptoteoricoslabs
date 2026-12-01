import ccxt from 'ccxt';
import type { Instrument } from '../contracts/index.ts';
import { normalizeMarket, type CcxtMarketLike } from '../normalizer/normalizer.ts';
import type { Logger } from '../logger.ts';

/**
 * Fachada SÓ DE LEITURA sobre uma instância CCXT Pro. É a única forma de aceder ao CCXT no resto da aplicação:
 *  - nunca recebe chaves/credenciais;
 *  - expõe apenas métodos públicos de dados de mercado (lista fechada);
 *  - não devolve a instância CCXT subjacente.
 * Acrescentar qualquer método de conta/ordens exige alterar este ficheiro e passa pela auditoria `npm run audit:readonly`.
 */

type ProExchange = InstanceType<typeof ccxt.pro.binance>;

export type RawOhlcv = [number, number, number, number, number, number];

export interface RawTrade {
  id?: string;
  timestamp?: number;
  price?: number;
  amount?: number;
  side?: string;
  info?: unknown;
}

export interface RawBook { bids: ReadonlyArray<readonly number[]>; asks: ReadonlyArray<readonly number[]>; nonce?: number; timestamp?: number }
export interface RawMark { markPrice?: number; indexPrice?: number; timestamp?: number; info?: unknown }
export interface RawOpenInterest { openInterestAmount?: number; openInterestValue?: number; timestamp?: number; info?: unknown }
export interface RawFunding { fundingRate?: number; nextFundingTimestamp?: number; fundingTimestamp?: number; markPrice?: number; indexPrice?: number; timestamp?: number; info?: unknown }
export interface RawLiquidation { timestamp?: number; price?: number; baseValue?: number; contracts?: number; quoteValue?: number; side?: string; info?: unknown }
export interface RawTicker { symbol?: string; last?: number; previousClose?: number; bid?: number; ask?: number; high?: number; low?: number; open?: number; percentage?: number; baseVolume?: number; quoteVolume?: number; timestamp?: number }
export type RawHistoryPoint = Record<string, unknown>;

export type HasMap = Readonly<Record<string, boolean | string | undefined>>;

export interface PublicExchangeOptions {
  /** Exchange lógica (usada nas chaves dos instrumentos). */
  exchangeId: string;
  /** Identificador CCXT Pro da instância (pode diferir: kucoin → kucoinfutures). */
  venue: string;
  /** Só estes tipos de mercado entram no catálogo desta venue. */
  marketTypes: string[];
  /** Domínio alternativo de dados públicos (ex.: OKX EEA `eea.okx.com`). */
  hostname?: string;
  /** `false` desativa builder fees nas exchanges que o suportam (opção `builderFee`). Não remove identificadores de broker. */
  builderFee: boolean;
  log: Logger;
  /** Só para testes: instância CCXT já construída (substitui a criação a partir de `venue`). */
  exchange?: object;
}

/** Pedidos de libertação/fecho nunca podem bloquear o encerramento (alguns WebSockets não respondem a unWatch). */
const RELEASE_TIMEOUT_MS = 5_000;
async function bounded(fn: () => Promise<unknown>, ms = RELEASE_TIMEOUT_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([fn(), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally { clearTimeout(timer); }
}

/**
 * O CCXT não cancela um unWatch: se for emitido com a ligação em baixo fica pendente e, quando a ligação volta, o UNSUBSCRIBE chega
 * depois de um watch novo da mesma subscrição e o CCXT rejeita esse watch com UnsubscribeError. Por isso cada watch espera
 * (no máximo isto) pelo unWatch pendente da MESMA subscrição; passado o limite avança e o ResilientFeed trata o cancelamento.
 */
const UNWATCH_SETTLE_MS = 15_000;

const CREDENTIAL_FIELDS = ['apiKey', 'secret', 'password', 'uid', 'login', 'privateKey', 'walletAddress', 'token'] as const;

export function listCcxtProExchangeIds(): string[] {
  return Object.keys(ccxt.pro).filter((k) => typeof (ccxt.pro as Record<string, unknown>)[k] === 'function' && k === k.toLowerCase());
}

export class PublicExchange {
  readonly id: string;
  readonly venue: string;
  private readonly ex: ProExchange;
  private marketsLoaded = false;
  /** unWatch ainda em curso no CCXT, por subscrição (ex.: `trades:BTC/USDT`). */
  private readonly unwatching = new Map<string, Promise<unknown>>();
  /** Livros que o CCXT não sabe largar (sem `unWatchOrderBook`: Coinbase, Kraken, Bitget) e que continuam subscritos sem ninguém a ler. */
  private readonly orphanBooks = new Set<string>();

  constructor(private readonly opts: PublicExchangeOptions) {
    const Ctor = (ccxt.pro as unknown as Record<string, new (cfg?: object) => ProExchange>)[opts.venue];
    if (!opts.exchange && typeof Ctor !== 'function') throw new Error(`Exchange desconhecida no CCXT Pro: ${opts.venue}`);
    this.id = opts.exchangeId;
    this.venue = opts.venue;
    this.ex = (opts.exchange as ProExchange | undefined) ?? new Ctor!({ enableRateLimit: true, ...(opts.hostname ? { hostname: opts.hostname } : {}) });
    // A Coinbase devolve 429 com rajadas de pedidos públicos: espaça-os (≈7 pedidos/s).
    if (opts.venue === 'coinbase') this.ex.rateLimit = Math.max(Number(this.ex.rateLimit) || 0, 150);
    for (const f of CREDENTIAL_FIELDS) {
      const v = (this.ex as unknown as Record<string, unknown>)[f];
      if (v) throw new Error(`Credencial "${f}" presente na instância ${this.id}: a Fase 1 é exclusivamente de dados públicos.`);
    }
    // Opção nativa do CCXT (existe p.ex. na Hyperliquid). Só é aplicada quando a exchange a declara.
    if (!opts.builderFee && 'builderFee' in this.ex.options) {
      this.ex.options['builderFee'] = false;
    }
  }

  get name(): string { return this.ex.name ?? this.id; }
  get has(): HasMap { return this.ex.has as HasMap; }
  get timeframes(): string[] { return Object.keys((this.ex.timeframes as object | undefined) ?? {}); }
  get builderFeeOptionPresent(): boolean { return 'builderFee' in this.ex.options; }
  get builderFeeValue(): unknown { return this.ex.options['builderFee']; }
  get hasLoadedMarkets(): boolean { return this.marketsLoaded; }

  async loadMarkets(): Promise<Instrument[]> {
    await this.ex.loadMarkets();
    this.marketsLoaded = true;
    const out: Instrument[] = [];
    for (const m of Object.values((this.ex.markets as object | undefined) ?? {})) {
      const inst = normalizeMarket(this.id, m as unknown as CcxtMarketLike);
      if (inst && this.opts.marketTypes.includes(inst.marketType)) out.push(inst);
    }
    return out;
  }

  /**
   * Tick de preço do mercado (`precision.price` do CCXT), só quando a exchange usa o modo TICK_SIZE (então o valor é o próprio tick, ex. 0.01 = `syminfo.mintick` do Pine).
   * Noutros modos o valor é o nº de casas decimais e não serve como tick: devolve `null` (nunca um tick adivinhado).
   */
  priceTick(symbol: string): number | null {
    if (this.ex.precisionMode !== ccxt.TICK_SIZE) return null;
    const p = (this.ex.markets as Record<string, { precision?: { price?: unknown } } | undefined> | undefined)?.[symbol]?.precision?.price;
    return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
  }

  /**
   * Incremento mínimo da quantidade (`precision.amount` do CCXT, modo TICK_SIZE: ex. 0.00001 para BTC/USDT na Binance), o equivalente a `syminfo.mincontract`
   * do Pine para arredondar ordens. `null` quando a exchange não o dá nesse modo (nunca um valor adivinhado).
   */
  amountStep(symbol: string): number | null {
    if (this.ex.precisionMode !== ccxt.TICK_SIZE) return null;
    const p = (this.ex.markets as Record<string, { precision?: { amount?: unknown } } | undefined> | undefined)?.[symbol]?.precision?.amount;
    return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
  }

  /**
   * Taxas de tabela (nível base, sem descontos) que a exchange publica nos metadados do mercado (`maker` / `taker` do CCXT, frações): `%` por execução, ou `null`
   * quando o mercado não as traz como números válidos (nunca um valor adivinhado).
   */
  feeRates(symbol: string): { makerPct: number; takerPct: number } | null {
    const m = (this.ex.markets as Record<string, { maker?: unknown; taker?: unknown } | undefined> | undefined)?.[symbol];
    const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 0.1;
    if (!m || !ok(m.maker) || !ok(m.taker)) return null;
    return { makerPct: Number((m.maker * 100).toPrecision(8)), takerPct: Number((m.taker * 100).toPrecision(8)) };
  }

  fetchOHLCV(symbol: string, timeframe: string, since?: number, limit?: number): Promise<RawOhlcv[]> {
    return this.ex.fetchOHLCV(symbol, timeframe, since, limit) as Promise<RawOhlcv[]>;
  }

  /**
   * Klines NATIVOS da Binance (spot `/api/v3/klines`, USDⓈ-M `/fapi/v1/klines`, COIN-M `/dapi/v1/klines`): ao contrário do `fetchOHLCV` unificado do CCXT,
   * devolvem também o volume de compra agressiva (taker buy) de cada vela — base do Delta histórico exato. Dados públicos, só leitura.
   * Devolve as linhas tal como a API as entrega (ver `binanceKlineToFlow`). Só existe para a venue `binance`.
   */
  async fetchBinanceKlines(args: { kind: 'spot' | 'linear' | 'inverse'; nativeId: string; interval: string; startTime?: number; endTime?: number; limit?: number }): Promise<Array<Array<string | number>>> {
    if (this.venue !== 'binance') throw new Error(`fetchBinanceKlines só existe na venue binance (não ${this.venue})`);
    const api = this.ex as unknown as Record<string, ((p: Record<string, unknown>) => Promise<unknown>) | undefined>;
    const method = args.kind === 'spot' ? 'publicGetKlines' : args.kind === 'linear' ? 'fapiPublicGetKlines' : 'dapiPublicGetKlines';
    const fn = api[method];
    if (typeof fn !== 'function') throw new Error(`CCXT sem o método ${method}`);
    const params: Record<string, unknown> = { symbol: args.nativeId, interval: args.interval, limit: args.limit ?? 1000 };
    if (args.startTime !== undefined) params['startTime'] = args.startTime;
    if (args.endTime !== undefined) params['endTime'] = args.endTime;
    const rows = await fn.call(this.ex, params);
    if (!Array.isArray(rows)) throw new Error(`Resposta inesperada de ${method}`);
    return rows as Array<Array<string | number>>;
  }

  fetchTrades(symbol: string, since?: number, limit?: number): Promise<RawTrade[]> {
    return this.ex.fetchTrades(symbol, since, limit) as unknown as Promise<RawTrade[]>;
  }

  /** Antes de um watch: espera (até ao limite) pelo unWatch pendente da mesma subscrição. */
  private async afterUnwatch(key: string): Promise<void> {
    const pending = this.unwatching.get(key);
    if (!pending) return;
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([pending.catch(() => undefined), new Promise<void>((r) => { timer = setTimeout(r, UNWATCH_SETTLE_MS); })]); }
    finally { clearTimeout(timer); }
  }

  /** unWatch com registo da operação real (o `bounded` só limita a espera de quem chama, não o que o CCXT continua a fazer). */
  private async unwatch(key: string, fn: () => Promise<unknown>): Promise<void> {
    const op = fn();
    const tracked = op.catch(() => undefined).finally(() => { if (this.unwatching.get(key) === tracked) this.unwatching.delete(key); });
    this.unwatching.set(key, tracked);
    await bounded(() => op);
  }

  async watchOHLCV(symbol: string, timeframe: string): Promise<RawOhlcv[]> {
    await this.afterUnwatch(`ohlcv:${symbol}:${timeframe}`);
    return (await this.ex.watchOHLCV(symbol, timeframe)) as RawOhlcv[];
  }

  async watchTrades(symbol: string): Promise<RawTrade[]> {
    await this.afterUnwatch(`trades:${symbol}`);
    return (await this.ex.watchTrades(symbol)) as unknown as RawTrade[];
  }

  async unWatchOHLCV(symbol: string, timeframe: string): Promise<void> {
    if (this.has['unWatchOHLCV']) await this.unwatch(`ohlcv:${symbol}:${timeframe}`, () => this.ex.unWatchOHLCV(symbol, timeframe));
  }

  async unWatchTrades(symbol: string): Promise<void> {
    if (this.has['unWatchTrades']) await this.unwatch(`trades:${symbol}`, () => this.ex.unWatchTrades(symbol));
  }

  /** Estatísticas 24h. `symbols` (do mesmo tipo de mercado) diz ao CCXT qual a família de mercados a pedir (spot, linear, ...). */
  async fetchTickers(symbols?: string[]): Promise<Record<string, RawTicker>> {
    return (await this.ex.fetchTickers(symbols)) as unknown as Record<string, RawTicker>;
  }

  // ------------------------------------------------------------ livro de ordens
  async fetchOrderBook(symbol: string, limit?: number): Promise<RawBook> {
    return (await this.ex.fetchOrderBook(symbol, limit)) as unknown as RawBook;
  }
  async watchOrderBook(symbol: string, limit?: number): Promise<RawBook> {
    this.orphanBooks.delete(symbol);
    await this.afterUnwatch(`book:${symbol}`);
    return (await this.ex.watchOrderBook(symbol, limit)) as unknown as RawBook;
  }
  async unWatchOrderBook(symbol: string): Promise<void> {
    if (this.has['unWatchOrderBook']) await this.unwatch(`book:${symbol}`, () => this.ex.unWatchOrderBook(symbol));
    else this.orphanBooks.add(symbol);
  }

  /** Nº de livros subscritos que ninguém lê e que o CCXT não consegue largar. */
  get orphanedBooks(): number { return this.orphanBooks.size; }

  /**
   * Chamar quando NENHUMA recolha desta instância está ativa: fecha as ligações (que levam as subscrições de livro órfãs) e limpa a cache
   * dos livros. A instância continua utilizável (uma recolha nova volta a ligar). Devolve quantos livros órfãos foram largados.
   */
  async releaseOrphans(): Promise<number> {
    const n = this.orphanBooks.size;
    if (n === 0) return 0;
    const books = [...this.orphanBooks];
    this.orphanBooks.clear();
    await this.close();
    const cache = (this.ex as unknown as { orderbooks?: Record<string, unknown> }).orderbooks;
    if (cache) for (const s of books) delete cache[s];
    return n;
  }

  // ----------------------------------------------------------------- derivados
  async fetchOpenInterest(symbol: string): Promise<RawOpenInterest> {
    return (await this.ex.fetchOpenInterest(symbol)) as unknown as RawOpenInterest;
  }
  async fetchFundingRate(symbol: string): Promise<RawFunding> {
    return (await this.ex.fetchFundingRate(symbol)) as unknown as RawFunding;
  }
  async fetchMarkPrice(symbol: string): Promise<RawMark> {
    return (await this.ex.fetchMarkPrice(symbol)) as unknown as RawMark;
  }
  async watchMarkPrice(symbol: string): Promise<RawMark> {
    await this.afterUnwatch(`mark:${symbol}`);
    return (await this.ex.watchMarkPrice(symbol)) as unknown as RawMark;
  }
  async unWatchMarkPrice(symbol: string): Promise<void> {
    if (this.has['unWatchMarkPrice']) await this.unwatch(`mark:${symbol}`, () => this.ex.unWatchMarkPrice(symbol));
  }
  async watchLiquidations(symbol: string): Promise<RawLiquidation[]> {
    await this.afterUnwatch(`liq:${symbol}`);
    return (await this.ex.watchLiquidations(symbol)) as unknown as RawLiquidation[];
  }
  async unWatchLiquidations(symbol: string): Promise<void> {
    if (this.has['unWatchLiquidations']) await this.unwatch(`liq:${symbol}`, () => (this.ex as unknown as { unWatchLiquidations(s: string): Promise<void> }).unWatchLiquidations(symbol));
  }
  fetchOpenInterestHistory(symbol: string, timeframe: string, since?: number, limit?: number): Promise<RawHistoryPoint[]> {
    return this.ex.fetchOpenInterestHistory(symbol, timeframe, since, limit) as unknown as Promise<RawHistoryPoint[]>;
  }
  fetchFundingRateHistory(symbol: string, since?: number, limit?: number): Promise<RawHistoryPoint[]> {
    return this.ex.fetchFundingRateHistory(symbol, since, limit) as unknown as Promise<RawHistoryPoint[]>;
  }
  fetchLongShortRatioHistory(symbol: string, timeframe?: string, since?: number, limit?: number): Promise<RawHistoryPoint[]> {
    return (this.ex as unknown as { fetchLongShortRatioHistory(s: string, tf?: string, since?: number, limit?: number): Promise<RawHistoryPoint[]> }).fetchLongShortRatioHistory(symbol, timeframe, since, limit);
  }

  /**
   * Diagnóstico/testes: fecha de forma abrupta os WebSockets reais desta instância (sem os remover do CCXT),
   * para exercitar a deteção e recuperação de falhas contra a exchange real.
   */
  async dropConnectionsForDiagnostics(): Promise<number> {
    const clients = Object.values((this.ex as unknown as { clients: Record<string, { close: (code?: number) => unknown }> }).clients ?? {});
    for (const c of clients) {
      try { await c.close(); } catch (err) { this.opts.log.debug('close de cliente WS falhou', { err }); }
    }
    return clients.length;
  }

  /** Número de ligações WebSocket abertas pelo CCXT nesta instância. */
  get openSockets(): number {
    return Object.keys((this.ex as unknown as { clients: Record<string, unknown> }).clients ?? {}).length;
  }

  async close(): Promise<void> {
    try { await bounded(() => this.ex.close(), 8_000); } catch (err) { this.opts.log.warn('close da exchange falhou', { id: this.id, err }); }
  }
}
