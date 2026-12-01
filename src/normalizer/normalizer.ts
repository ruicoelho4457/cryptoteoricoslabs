import { createHash } from 'node:crypto';
import type { ContractType, DataOrigin, Instrument, MarketCandle, MarketTrade, MarketType, TradeSide, VolumeUnit } from '../contracts/index.ts';
import { instrumentKey } from '../contracts/index.ts';
import { isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';

/** Subconjunto dos campos de um mercado CCXT de que a aplicação precisa (evita acoplar o resto do código ao CCXT). */
export interface CcxtMarketLike {
  id: string;
  symbol: string;
  base: string;
  quote: string;
  settle?: string;
  type: string;
  spot?: boolean;
  swap?: boolean;
  future?: boolean;
  option?: boolean;
  linear?: boolean;
  inverse?: boolean;
  active?: boolean;
  contractSize?: number;
  expiry?: number;
}

/**
 * Unidade do volume das velas por exchange e `tipo:contrato`. Só consta o que foi MEDIDO contra a API crua da exchange
 * (2026-11-02): o CCXT converte para moeda base em todos os casos medidos (p.ex. OKX swap: 4104,54 contratos → 41,0454 BTC;
 * Binance inverso: 3119 contratos → 4,0132 BTC). O resto fica `unknown` em vez de se assumir.
 */
const BASE_MEASURED = { 'spot:spot': 'base', 'swap:linear': 'base' } as const;
const VOLUME_UNITS: Record<string, Partial<Record<string, VolumeUnit>>> = {
  binance: { ...BASE_MEASURED, 'swap:inverse': 'base', 'future:linear': 'base' },
  bybit: { ...BASE_MEASURED },
  okx: { ...BASE_MEASURED },
  hyperliquid: { ...BASE_MEASURED },
  bitget: { ...BASE_MEASURED },
  coinbase: { 'spot:spot': 'base' },
  kraken: { 'spot:spot': 'base' },
  kucoin: { 'spot:spot': 'base' }, // kucoinfutures: lotes de contratos, não medido → unknown
};

/**
 * Exchanges em que o `side` das transações públicas é o lado agressor (taker). Medido ao vivo (30 s, preço do negócio vs meio do
 * livro anterior): Bybit ≥0,99, OKX ≥0,91, Binance 0,98/0,77 (atraso do livro). Bitget (0,83/0,91, poucas amostras), Coinbase,
 * Kraken, KuCoin e Hyperliquid ficaram inconclusivos ou incoerentes e NÃO se declaram: o lado fica ausente.
 */
const AGGRESSOR_SIDE_VALIDATED = new Set(['binance', 'bybit', 'okx']);

export function isAggressorSideValidated(exchange: string): boolean {
  return AGGRESSOR_SIDE_VALIDATED.has(exchange);
}

function marketType(m: CcxtMarketLike): MarketType | null {
  if (m.spot) return 'spot';
  if (m.swap) return 'swap';
  if (m.future) return 'future';
  if (m.option) return 'option';
  return null;
}

export function normalizeMarket(exchange: string, m: CcxtMarketLike): Instrument | null {
  const type = marketType(m);
  if (!type) return null;
  const contractType: ContractType = type === 'spot' ? 'spot' : type === 'option' ? 'option' : m.inverse ? 'inverse' : 'linear';
  return {
    key: instrumentKey(exchange, type, m.symbol),
    exchange,
    marketType: type,
    contractType,
    symbol: m.symbol,
    nativeId: m.id,
    base: m.base,
    quote: m.quote,
    settle: m.settle || undefined,
    contractSize: m.contractSize,
    expiry: m.expiry || undefined,
    active: m.active !== false,
    volumeUnit: VOLUME_UNITS[exchange]?.[`${type}:${contractType}`] ?? 'unknown',
  };
}

/**
 * Tempo após o fecho para uma vela lida por REST ser considerada definitiva. Medido (KuCoin Futures): 1,5 s depois do fecho o REST ainda
 * devolve volume e máximo parciais; antes disto a vela fica fechada mas NÃO confirmada, e é revista pelo coletor.
 */
export const REST_SETTLE_MS = 30_000;

export type OhlcvRow = [number, number, number, number, number, number];

export interface CandleContext {
  exchange: string;
  instrumentKey: string;
  timeframe: string;
  origin: DataOrigin;
  method: string;
  receivedTs: number;
  recovered?: boolean;
  /** Substitui `REST_SETTLE_MS` (testes). */
  settleMs?: number;
}

function validRow(row: unknown): row is OhlcvRow {
  return Array.isArray(row) && row.length >= 6 && row.slice(0, 6).every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Converte linhas OHLCV do CCXT em `MarketCandle`. Linhas inválidas são descartadas (nunca se fabricam valores).
 * Estado: todas as velas exceto a última do lote são `closed`; a última só é `closed` se o seu período já terminou
 * (timeframes fixos). Para semanal/mensal a última é tratada como em formação.
 */
export function normalizeOhlcv(rows: readonly unknown[], ctx: CandleContext): MarketCandle[] {
  const out: MarketCandle[] = [];
  const valid = rows.filter(validRow);
  const fixed = isFixedTimeframe(ctx.timeframe);
  const tfMs = timeframeMs(ctx.timeframe);
  valid.forEach((row, i) => {
    const [ts, open, high, low, close, volume] = row;
    const last = i === valid.length - 1;
    const closed = !last || (fixed && ts + tfMs <= ctx.receivedTs);
    // Confirmada = fechada, vinda de REST e já "assente" (passou `settleMs` desde o fecho).
    const settled = closed && ctx.origin === 'rest' && (!fixed || ctx.receivedTs - (ts + tfMs) >= (ctx.settleMs ?? REST_SETTLE_MS));
    const notes: string[] = [];
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) notes.push('ohlc-inconsistent');
    if (volume < 0) notes.push('negative-volume');
    if (ctx.recovered) notes.push('recovered');
    out.push({
      exchange: ctx.exchange,
      instrumentKey: ctx.instrumentKey,
      timeframe: ctx.timeframe,
      ts, open, high, low, close, volume,
      state: closed ? 'closed' : 'forming',
      origin: ctx.origin,
      receivedTs: ctx.receivedTs,
      // Vela fechada obtida por REST = confirmada pela fonte oficial.
      reconciled: settled,
      quality: { method: ctx.method, reconciled: settled ? true : undefined, recovered: ctx.recovered || undefined, notes: notes.length ? notes : undefined },
    });
  });
  return out;
}

export interface TradeLike {
  id?: string;
  timestamp?: number;
  price?: number;
  amount?: number;
  side?: string;
  info?: unknown;
}

/** Liquidação como o CCXT a entrega (`contracts` na unidade do payload da exchange; `side` tal como a exchange o envia). */
export interface RawLiquidationLike { timestamp?: number; price?: number; contracts?: number; baseValue?: number; quoteValue?: number; side?: string }
export interface NormalizedLiquidation {
  ts: number; price: number;
  /** Quantidade em moeda base. */
  amount: number;
  /** Valor nocional em moeda de cotação (em contratos inversos, o valor em USD = contratos × tamanho do contrato). */
  quoteValue: number;
  /** Lado da ORDEM de liquidação: `sell` = posição longa liquidada (venda forçada), `buy` = posição curta liquidada (compra forçada). */
  orderSide?: TradeSide;
}

/**
 * Normaliza uma liquidação pública. Convenções medidas ao vivo (XRP/USDT, mesmo segundo, descida de preço): Binance `S: SELL` (lado da ordem),
 * OKX `side: sell, posSide: long` (lado da ordem) e Bybit `S: Buy` — que na Bybit é o lado da POSIÇÃO (long liquidada): por isso a Bybit
 * inverte-se para obter o lado da ordem. Quantidades: Binance/Bybit em moeda base; OKX em contratos (× tamanho do contrato do catálogo);
 * contratos inversos: valor em USD = contratos × tamanho do contrato. Devolve null se faltar algo essencial (nunca se inventa).
 */
export function normalizeLiquidation(raw: RawLiquidationLike, inst: { exchange: string; contractType: string; contractSize?: number }): NormalizedLiquidation | null {
  const { timestamp: ts, price } = raw;
  if (typeof ts !== 'number' || typeof price !== 'number' || !Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) return null;
  const rawSide = raw.side === 'buy' || raw.side === 'sell' ? raw.side : undefined;
  const orderSide: TradeSide | undefined = rawSide === undefined ? undefined : inst.exchange === 'bybit' ? (rawSide === 'buy' ? 'sell' : 'buy') : rawSide;
  const cs = typeof inst.contractSize === 'number' && inst.contractSize > 0 ? inst.contractSize : 1;
  if (typeof raw.baseValue === 'number' && Number.isFinite(raw.baseValue) && raw.baseValue > 0) {
    return { ts, price, amount: raw.baseValue, quoteValue: typeof raw.quoteValue === 'number' && raw.quoteValue > 0 ? raw.quoteValue : raw.baseValue * price, orderSide };
  }
  const contracts = raw.contracts;
  if (typeof contracts !== 'number' || !Number.isFinite(contracts) || contracts <= 0) return null;
  if (inst.contractType === 'inverse') { const usd = contracts * cs; return { ts, price, amount: usd / price, quoteValue: usd, orderSide }; }
  return { ts, price, amount: contracts * cs, quoteValue: contracts * cs * price, orderSide };
}

/** O que é preciso saber do instrumento para converter a quantidade de uma transação para moeda base. */
export interface TradeUnit { marketType: string; contractType?: string; contractSize?: number }

export interface TradeContext {
  exchange: string;
  instrumentKey: string;
  origin: DataOrigin;
  method: string;
  receivedTs: number;
  keepRaw?: boolean;
  /** Se existir, a quantidade é convertida para MOEDA BASE (ver `tradeAmountToBase`); sem ela a quantidade passa tal como vem. */
  unit?: TradeUnit;
}

/**
 * Quantidade de uma transação em MOEDA BASE. O CCXT devolve a quantidade «crua» da exchange: na OKX derivados são CONTRATOS (BTC-USDT-SWAP: 0,01 BTC cada;
 * medido: 300 contratos = 3 BTC) e nos inversos (COIN-M…) contratos de `contractSize` USD (→ USD ÷ preço). Binance/Bybit lineares e todos os spot vêm em
 * moeda base. `null` = unidade conhecida como contratos mas sem tamanho de contrato: não se adivinha (a transação não se publica como se fosse base).
 * Esta é a ÚNICA regra de conversão das transações; quem consome o bus (fita, gravador de fluxo, exportações, MCP) recebe sempre moeda base.
 */
export function tradeAmountToBase(exchange: string, unit: TradeUnit, amount: number, price: number): number | null {
  const cs = unit.contractSize;
  if (unit.contractType === 'inverse') return cs !== undefined && cs > 0 && price > 0 ? (amount * cs) / price : null;
  // Exchanges cujo CCXT entrega CONTRATOS nos derivados lineares (OKX; KuCoin Futures: `parseContractTrade` → `amount = size`, tamanho = `multiplier`).
  if ((exchange === 'okx' || exchange === 'kucoin') && unit.marketType !== 'spot') return cs !== undefined && cs > 0 ? amount * cs : null;
  return amount;
}

export const tradeUnitOf = (inst: { marketType: string; contractType?: string; contractSize?: number }): TradeUnit => ({ marketType: inst.marketType, contractType: inst.contractType, contractSize: inst.contractSize });

export function tradeDedupKey(instrumentKeyValue: string, t: { id?: string; timestamp?: number; price?: number; amount?: number; side?: string }): string {
  if (t.id !== undefined && t.id !== null && t.id !== '') return `${instrumentKeyValue}#${t.id}`;
  const h = createHash('sha1').update(`${t.timestamp}|${t.price}|${t.amount}|${t.side ?? ''}`).digest('hex').slice(0, 16);
  return `${instrumentKeyValue}#h:${h}`;
}

export function normalizeTrade(t: TradeLike, ctx: TradeContext): MarketTrade | null {
  if (typeof t.timestamp !== 'number' || typeof t.price !== 'number' || typeof t.amount !== 'number') return null;
  if (!Number.isFinite(t.timestamp) || !Number.isFinite(t.price) || !Number.isFinite(t.amount)) return null;
  // «Fantasmas» (medido na Binance futuros: preço 0 e quantidade 0) e valores negativos não são negociações.
  if (!(t.price > 0) || !(t.amount > 0)) return null;
  const amount = ctx.unit ? tradeAmountToBase(ctx.exchange, ctx.unit, t.amount, t.price) : t.amount;
  if (amount === null) return null;
  const sideKnown = AGGRESSOR_SIDE_VALIDATED.has(ctx.exchange) && (t.side === 'buy' || t.side === 'sell');
  const side: TradeSide | undefined = sideKnown ? (t.side as TradeSide) : undefined;
  return {
    exchange: ctx.exchange,
    instrumentKey: ctx.instrumentKey,
    tradeId: t.id !== undefined && t.id !== '' ? String(t.id) : undefined,
    ts: t.timestamp,
    price: t.price,
    amount,
    side,
    origin: ctx.origin,
    receivedTs: ctx.receivedTs,
    dedupKey: tradeDedupKey(ctx.instrumentKey, t),
    quality: { method: ctx.method },
    raw: ctx.keepRaw ? t.info : undefined,
  };
}
