import ccxt from 'ccxt';
import type { MarketType } from '../contracts/index.ts';
import { BadRequestError } from '../errors.ts';
import type { HasMap } from './public-exchange.ts';

export type CapabilityStatus = 'available' | 'emulated' | 'unavailable';

export interface CapabilityEntry {
  /** Método REST do CCXT usado e se a exchange o suporta. */
  rest: { method: string | null; status: CapabilityStatus };
  /** Método WebSocket do CCXT Pro usado e se a exchange o suporta. */
  ws: { method: string | null; status: CapabilityStatus };
  /** Apenas aplicável a mercados de derivados. */
  derivativesOnly: boolean;
  /** `implemented`: coletor implementado; `contract-only`: modelo de dados preparado, sem coletor. */
  implementation: 'implemented' | 'contract-only';
  notes?: string;
}

export interface CapabilityMatrix {
  exchange: string;
  ccxtVersion: string;
  timeframes: string[];
  /** `validated`: testada ao vivo nesta aplicação. As restantes só têm a matriz lida do CCXT (sem recolha). */
  validated: boolean;
  categories: Record<string, CapabilityEntry>;
}

function status(has: HasMap, method: string | null): CapabilityStatus {
  if (!method) return 'unavailable';
  const v = has[method];
  if (v === true) return 'available';
  if (v === 'emulated') return 'emulated';
  return 'unavailable';
}

function cap(has: HasMap, rest: string | null, ws: string | null, derivativesOnly: boolean, implementation: CapabilityEntry['implementation'], notes?: string): CapabilityEntry {
  return {
    rest: { method: rest, status: status(has, rest) },
    ws: { method: ws, status: status(has, ws) },
    derivativesOnly,
    implementation,
    notes,
  };
}

/** Matriz derivada dos flags `has` efetivos do CCXT: nada é assumido igual entre exchanges. */
export function buildCapabilityMatrix(exchange: string, has: HasMap, timeframes: string[], validated = false): CapabilityMatrix {
  return {
    exchange,
    ccxtVersion: ccxt.version,
    timeframes,
    validated,
    categories: {
      candles: cap(has, 'fetchOHLCV', 'watchOHLCV', false, 'implemented'),
      trades: cap(has, 'fetchTrades', 'watchTrades', false, 'implemented', 'Lado agressor só é exposto onde foi validado.'),
      orderBook: cap(has, 'fetchOrderBook', 'watchOrderBook', false, 'implemented', 'Instantâneos L2 (top N) mantidos pelo CCXT Pro; os incrementais brutos não são expostos.'),
      openInterest: cap(has, 'fetchOpenInterest', null, true, 'implemented', 'REST periódico; sem método WebSocket no CCXT (KuCoin Futures traz OI no stream de mark).'),
      fundingRate: cap(has, 'fetchFundingRate', null, true, 'implemented', `Histórico: fetchFundingRateHistory=${status(has, 'fetchFundingRateHistory')}.`),
      markPrice: cap(has, 'fetchMarkPrice', 'watchMarkPrice', true, 'implemented'),
      indexPrice: cap(has, 'fetchIndexOHLCV', null, true, 'contract-only', 'Apenas velas históricas do índice via CCXT unificado.'),
      liquidations: cap(has, 'fetchLiquidations', 'watchLiquidations', true, 'implemented', 'Cobertura pode ser parcial (depende do stream da exchange).'),
    },
  };
}

import { ALL_EXCHANGES, venuesOf } from './venues.ts';

/** Exchanges com recolha ativa e validada ao vivo (ver test/live). */
export const IMPLEMENTED_EXCHANGES: readonly string[] = ALL_EXCHANGES;
export const PLANNED_EXCHANGES: readonly string[] = ALL_EXCHANGES;

const RANK: Record<CapabilityStatus, number> = { unavailable: 0, emulated: 1, available: 2 };

/**
 * Matriz estática (sem rede) lida dos flags `has` do CCXT. Com `marketType`, usa a venue que serve esse tipo;
 * sem ele, funde as venues da exchange (melhor estado por categoria).
 */
export function staticCapabilityMatrix(exchangeId: string, marketType?: MarketType): CapabilityMatrix {
  const specs = venuesOf(exchangeId);
  const chosen = marketType ? specs.filter((s) => s.marketTypes.includes(marketType)) : specs;
  if (!chosen.length) throw new BadRequestError(`${exchangeId} não tem mercados ${marketType}`);
  const ctors = ccxt.pro as unknown as Record<string, new (cfg?: object) => InstanceType<typeof ccxt.pro.binance>>;
  const matrices = chosen.map((spec) => {
    const Ctor = ctors[spec.venue];
    if (typeof Ctor !== 'function') throw new Error(`Exchange desconhecida: ${spec.venue}`);
    const ex = new Ctor({});
    return buildCapabilityMatrix(exchangeId, ex.has as HasMap, Object.keys((ex.timeframes as object | undefined) ?? {}), IMPLEMENTED_EXCHANGES.includes(exchangeId));
  });
  const [first, ...rest] = matrices;
  if (!first) throw new Error('sem venues');
  for (const m of rest) {
    for (const [cat, entry] of Object.entries(m.categories)) {
      const base = first.categories[cat];
      if (!base) { first.categories[cat] = entry; continue; }
      if (RANK[entry.rest.status] > RANK[base.rest.status]) base.rest = entry.rest;
      if (RANK[entry.ws.status] > RANK[base.ws.status]) base.ws = entry.ws;
    }
  }
  return first;
}
