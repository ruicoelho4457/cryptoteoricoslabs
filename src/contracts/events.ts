import type { DerivativesMarketData, MarketCandle, MarketLiquidation, MarketTrade, OrderBookSnapshot, OrderBookUpdate } from './market-data.ts';

export type ConnectionState = 'connecting' | 'live' | 'recovering' | 'stale' | 'down' | 'stopped';

/** Estado de uma recolha (por instrumento + tipo de dado + timeframe). */
export interface ConnectionStatus {
  exchange: string;
  instrumentKey: string;
  timeframe?: string;
  kind: CollectorKind;
  state: ConnectionState;
  /** Método concreto em uso (`watchOHLCV`, `watchTrades`, `fetchOHLCV-poll`). */
  method: string;
  since: number;
  lastDataTs?: number;
  attempt: number;
  detail?: string;
}

export type CollectorKind = 'candles' | 'trades' | 'orderbook' | 'derivatives' | 'liquidations';

export type MarketDataEvent =
  | { type: 'candle'; candle: MarketCandle; isNewBar: boolean }
  | { type: 'candle-batch'; instrumentKey: string; timeframe: string; candles: MarketCandle[]; reason: 'history' | 'backfill' | 'reconcile' }
  | { type: 'trade'; trade: MarketTrade }
  | { type: 'orderbook-snapshot'; snapshot: OrderBookSnapshot }
  | { type: 'orderbook-update'; update: OrderBookUpdate }
  | { type: 'derivatives'; data: DerivativesMarketData }
  | { type: 'liquidation'; liquidation: MarketLiquidation }
  | { type: 'status'; status: ConnectionStatus };

export type MarketDataEventType = MarketDataEvent['type'];

/** Filtro de subscrição. Campos omitidos significam "qualquer". */
export interface EventFilter {
  types?: MarketDataEventType[];
  exchange?: string;
  instrumentKey?: string;
  timeframe?: string;
}

export function eventInstrumentKey(ev: MarketDataEvent): string {
  switch (ev.type) {
    case 'candle': return ev.candle.instrumentKey;
    case 'candle-batch': return ev.instrumentKey;
    case 'trade': return ev.trade.instrumentKey;
    case 'orderbook-snapshot': return ev.snapshot.instrumentKey;
    case 'orderbook-update': return ev.update.instrumentKey;
    case 'derivatives': return ev.data.instrumentKey;
    case 'liquidation': return ev.liquidation.instrumentKey;
    case 'status': return ev.status.instrumentKey;
  }
}

export function eventTimeframe(ev: MarketDataEvent): string | undefined {
  switch (ev.type) {
    case 'candle': return ev.candle.timeframe;
    case 'candle-batch': return ev.timeframe;
    case 'status': return ev.status.timeframe;
    default: return undefined;
  }
}
