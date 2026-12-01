/**
 * Contratos internos de dados de mercado. Os consumidores futuros (indicadores, scanners, velas personalizadas)
 * dependem apenas destes tipos, nunca da estrutura específica de uma exchange ou do CCXT.
 * Todos os campos numéricos são os valores entregues pelo CCXT (IEEE-754 double); ver docs/ARCHITECTURE.md.
 */

export type DataOrigin = 'rest' | 'websocket' | 'derived';

/** Qualidade e integridade, preservadas em todos os eventos. */
export interface DataQuality {
  /** Origem concreta do dado (método CCXT ou derivação). */
  method: string;
  /** Verdadeiro se a vela foi confirmada por consulta REST à fonte oficial depois de fechar. */
  reconciled?: boolean;
  /** Verdadeiro se este elemento foi recuperado após uma interrupção/lacuna. */
  recovered?: boolean;
  /** Notas de integridade em texto livre curto (ex.: `gap-before`). */
  notes?: string[];
}

export interface EventMeta {
  exchange: string;
  instrumentKey: string;
  /** Instante de mercado (ms UTC) tal como a exchange o reporta. */
  marketTs: number;
  /** Instante de receção local (ms UTC). */
  receivedTs: number;
  origin: DataOrigin;
  /** Chave de deduplicação, estável para o mesmo facto de mercado. */
  dedupKey: string;
  quality: DataQuality;
}

export type CandleState = 'forming' | 'closed';

export interface MarketCandle {
  exchange: string;
  instrumentKey: string;
  timeframe: string;
  /** Abertura da vela (ms UTC). */
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  state: CandleState;
  origin: DataOrigin;
  /** Última atualização recebida para esta vela (ms UTC). */
  receivedTs: number;
  /** Verdadeiro quando os valores foram confirmados pela fonte oficial (REST) após o fecho. */
  reconciled: boolean;
  quality: DataQuality;
}

export type TradeSide = 'buy' | 'sell';

export interface MarketTrade {
  exchange: string;
  instrumentKey: string;
  /** Identificador da exchange, quando disponível. */
  tradeId?: string;
  ts: number;
  price: number;
  amount: number;
  /** Lado agressor (taker). Ausente quando a exchange não o identifica com rigor. */
  side?: TradeSide;
  origin: DataOrigin;
  receivedTs: number;
  dedupKey: string;
  quality: DataQuality;
  /** Payload original (apenas se a retenção bruta estiver ativa). */
  raw?: unknown;
}

export interface BookLevel {
  price: number;
  amount: number;
}

/** Contrato reservado (Fase 2+): estado da profundidade num instante identificável. Sem coletor ativo na Fase 1. */
export interface OrderBookSnapshot {
  exchange: string;
  instrumentKey: string;
  marketTs?: number;
  receivedTs: number;
  /** Número de sequência/nonce da exchange, quando existir. */
  sequence?: number;
  bids: BookLevel[];
  asks: BookLevel[];
  depth: number;
  origin: DataOrigin;
  quality: DataQuality;
}

/** Contrato reservado (Fase 2+): atualização incremental com informação de sincronização. */
export interface OrderBookUpdate {
  exchange: string;
  instrumentKey: string;
  marketTs?: number;
  receivedTs: number;
  /** Intervalo de sequência coberto (first..last); consumidor deve validar continuidade. */
  firstSequence?: number;
  lastSequence?: number;
  previousSequence?: number;
  bids: BookLevel[];
  asks: BookLevel[];
  origin: DataOrigin;
  quality: DataQuality;
}

/** Contrato reservado (Fase 2+): dados públicos de derivados. Cada campo é opcional (depende da exchange). */
export interface DerivativesMarketData {
  exchange: string;
  instrumentKey: string;
  marketTs?: number;
  receivedTs: number;
  openInterest?: number;
  openInterestValue?: number;
  fundingRate?: number;
  nextFundingTs?: number;
  markPrice?: number;
  indexPrice?: number;
  origin: DataOrigin;
  quality: DataQuality;
  /** Campos adicionais específicos da exchange, preservados para auditoria. */
  extra?: Record<string, number | string | null>;
}

/**
 * Liquidação pública. A cobertura é PARCIAL por desenho das exchanges (Binance: no máximo 1 por segundo e símbolo): não somar como
 * total de mercado. `orderSide` é o lado da ordem de liquidação (`sell` = posição longa liquidada, `buy` = curta); a Bybit envia o lado da posição e é invertida ao normalizar.
 */
export interface MarketLiquidation {
  exchange: string;
  instrumentKey: string;
  ts: number;
  price: number;
  /** Quantidade em moeda base (ou contratos quando só isso existe). */
  amount: number;
  quoteValue?: number;
  orderSide?: TradeSide;
  origin: DataOrigin;
  receivedTs: number;
  dedupKey: string;
  quality: DataQuality;
}
