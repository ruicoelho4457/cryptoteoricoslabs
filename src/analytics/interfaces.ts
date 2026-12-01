/**
 * Future Analytics Interface — SÓ CONTRATOS, para módulos que precisam de dados além das velas (fluxo de ordens, profundidade, derivados).
 * Os indicadores sobre velas (Supertrend…) NÃO usam este contrato: vivem em `src/indicators/` (motor puro partilhado pelo gráfico e pelo MCP; ver docs/INDICATORS.md).
 *
 * Um módulo analítico declara os dados de que precisa (`requires`); o host verifica contra a matriz de capacidades da
 * exchange e do instrumento antes de o ativar (`evaluateRequirements`). Indicadores só com OHLCV são triviais de suportar;
 * fluxo de ordens, profundidade e derivados exigem coletores e histórico próprios que ainda NÃO existem.
 */
import type { CandleState, MarketCandle, MarketDataEvent, MarketTrade } from '../contracts/index.ts';
import type { CapabilityMatrix } from '../connector/capabilities.ts';

export type DataRequirement =
  | { kind: 'candles'; timeframe: string; minHistory: number }
  | { kind: 'trades'; persistedHistory?: boolean }
  | { kind: 'orderBook'; depth: number; incremental?: boolean }
  | { kind: 'openInterest' }
  | { kind: 'fundingRate' }
  | { kind: 'markPrice' }
  | { kind: 'indexPrice' }
  | { kind: 'liquidations' };

export interface RequirementResult {
  requirement: DataRequirement;
  /** `ready`: coletor existe e o dado está disponível; `needs-collector`: a exchange tem o dado mas a app ainda não o recolhe; `unavailable`: a exchange não o oferece. */
  status: 'ready' | 'needs-collector' | 'unavailable';
  reason: string;
}

const CATEGORY: Record<DataRequirement['kind'], string> = {
  candles: 'candles', trades: 'trades', orderBook: 'orderBook', openInterest: 'openInterest',
  fundingRate: 'fundingRate', markPrice: 'markPrice', indexPrice: 'indexPrice', liquidations: 'liquidations',
};

/** Avalia, sem prometer compatibilidade, se os dados exigidos por um módulo existem nesta exchange e se já são recolhidos. */
export function evaluateRequirements(requirements: DataRequirement[], matrix: CapabilityMatrix, opts: { isDerivatives: boolean }): RequirementResult[] {
  return requirements.map((requirement) => {
    const entry = matrix.categories[CATEGORY[requirement.kind]];
    if (!entry) return { requirement, status: 'unavailable', reason: 'categoria desconhecida' };
    if (entry.derivativesOnly && !opts.isDerivatives) return { requirement, status: 'unavailable', reason: 'apenas existe em mercados de derivados' };
    if (requirement.kind === 'candles' && !matrix.timeframes.includes(requirement.timeframe)) {
      return { requirement, status: 'unavailable', reason: `timeframe ${requirement.timeframe} não suportado` };
    }
    const hasRest = entry.rest.status !== 'unavailable';
    const hasWs = entry.ws.status !== 'unavailable';
    if (!hasRest && !hasWs) return { requirement, status: 'unavailable', reason: 'a exchange não expõe este dado via CCXT' };
    if (requirement.kind === 'trades' && requirement.persistedHistory) {
      return { requirement, status: 'needs-collector', reason: 'o histórico de transações só existe se a recolha persistente estiver ativa; não há backfill' };
    }
    if (requirement.kind === 'orderBook' && requirement.incremental) {
      return { requirement, status: 'needs-collector', reason: 'atualizações incrementais exigem coletor com validação de sequência (não implementado)' };
    }
    if (entry.implementation === 'implemented') return { requirement, status: 'ready', reason: 'coletor implementado' };
    return { requirement, status: 'needs-collector', reason: 'modelo de dados preparado; coletor ainda não implementado' };
  });
}

/** Acesso ao histórico armazenado, independente do gráfico. */
export interface MarketDataReader {
  getCandles(instrumentKey: string, timeframe: string, opts: { limit: number; before?: number }): MarketCandle[];
  getTrades(instrumentKey: string, opts: { limit: number; before?: number }): MarketTrade[];
}

export interface SeriesPoint {
  /** Início da vela (ms UTC) a que o valor se refere. */
  ts: number;
  /** Valores nomeados (uma linha por chave). `null` = sem valor (período de aquecimento). */
  values: Record<string, number | null>;
  /** Estado da vela de origem: permite ao frontend distinguir pontos provisórios dos definitivos. */
  candleState?: CandleState;
}

export interface SeriesUpdate {
  moduleId: string;
  instrumentKey: string;
  timeframe: string;
  points: SeriesPoint[];
  /** `replace`: recalcular a série (ex.: após reconciliação); `append`: acrescentar/atualizar o último ponto. */
  mode: 'replace' | 'append';
}

export interface AnalyticsContext {
  reader: MarketDataReader;
  /** Subscrição de eventos normalizados (mesmo bus usado pela API). */
  subscribe(filter: { instrumentKey?: string; timeframe?: string }, handler: (ev: MarketDataEvent) => void): () => void;
}

/** Contrato de um módulo analítico (indicador, scanner, vela personalizada). Calcula independentemente do gráfico. */
export interface AnalyticsModule {
  readonly id: string;
  readonly version: string;
  readonly requires: DataRequirement[];
  /** Recebe o histórico necessário. */
  initialize(ctx: AnalyticsContext, instrumentKey: string, timeframe: string): Promise<SeriesUpdate[]>;
  /** Reage a eventos em tempo real e devolve atualizações de séries para o frontend. */
  onEvent(event: MarketDataEvent): SeriesUpdate[];
  dispose(): void;
}

export interface AnalyticsHost {
  register(module: AnalyticsModule): RequirementResult[];
  unregister(moduleId: string): void;
}
