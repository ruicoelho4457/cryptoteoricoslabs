import type { ParamSpec, Params } from '../indicators/types.ts';
import type { Trade } from './broker.ts';

/** Estratégia (backtest) calculada no SERVIDOR sobre o histórico de velas; o browser desenha o resultado. Só leitura: nunca envia ordens. */
export interface StrategyDef<P extends Params = Params> {
  readonly id: string;
  /** Título do `strategy()` do Pine. */
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly params: readonly (ParamSpec & { view?: boolean })[];
  normalize(raw: unknown, mode?: 'strict' | 'lenient'): P;
}

export interface Kline { t: number; o: number; h: number; l: number; c: number; v: number }

/** Etiqueta do `plotshape` do Pine (labelup/labeldown). `show` = chave do parâmetro de vista que a liga/desliga (null = sempre). */
export interface ChartLabel { t: number; text: string; below: boolean; color: string; textColor: string; show: string | null; /** Só nos scripts: preço onde a etiqueta se ancora (em vez do máximo/mínimo da vela). */ price?: number }
/** Linha do `plot` do Pine: um ponto por vela onde existe valor (os saltos de tempo quebram a linha, como `plot.style_linebr`). */
export interface ChartLine { id: string; name: string; color: string; width: number; show: string | null; points: Array<[number, number]> }
/** Fundo da vela (`bgcolor`). */
export interface ChartBg { t: number; color: string; show: string | null }
export interface IndicatorValue { label: string; value: number | null; digits: number }

export interface PendingOrders {
  buy: { label: string; qty: number; cash: number; message: string | null } | null;
  sell: { label: string; message: string | null } | null;
  stop: number | null;
}

/** O que o serviço precisa de ler do broker para o relatório (um `Broker` do TradingView, ou os lotes de uma gestão própria). */
export interface BrokerView {
  readonly trades: readonly Trade[]; readonly commissionsPaid: number; readonly positionSize: number;
  readonly openEntry: { t: number; price: number; comment: string } | null; readonly hasStop: boolean; readonly stopPrice: number;
  openProfit(c: number): number;
}
/** Velas de outro timeframe do MESMO instrumento que a estratégia pede (p. ex. o timeframe superior do filtro HTF). `all` = todo o histórico; `sinceFirst` = desde a 1.ª vela do gráfico. `optional`: sem elas a estratégia continua (com nota). */
export interface SeriesNeed { key: string; tf: string; mode: 'all' | 'sinceFirst'; optional?: boolean }

export interface RunInput {
  /** Velas FECHADAS do gráfico, em ordem. */
  bars: Kline[];
  /** Todos os parâmetros (cálculo e vista) já validados. */
  params: Record<string, any>;
  tick: number; amountStep: number | null; tf: string; ticker: string;
  /** Velas FECHADAS do instrumento de contexto (só se o executor o pedir). */
  context: Kline[] | null;
  /** Séries de outros timeframes do mesmo instrumento (as de `prepare`), por chave. */
  series?: Record<string, Kline[]>;
}
export interface RunOutput {
  broker: BrokerView;
  /** Capital do relatório, se não for o `initialCapital` dos parâmetros. */
  initialCapital?: number;
  /** Notas do cálculo (p. ex. «sem timeframe inferior»). */
  notes?: string[];
  /** `strategy.equity` ao fecho de cada vela (alinhada com `bars`). */
  equity: number[];
  labels: ChartLabel[]; lines: ChartLine[]; background: ChartBg[];
  indicators: IndicatorValue[];
  /** Texto curto do cabeçalho do painel (ex. «HTF 1w · LTF 1h»). */
  meta: string;
  /** Avisos do Pine (a tabela de avisos): só se mostram com `showWarn`, se a estratégia o tiver. */
  warnings: string[];
  /** Motivo legível por comentário de saída. */
  exitReasons: Record<string, string>;
  pending: PendingOrders;
  /** Séries por vela da janela de dados do Pine (cabeçalho → chave) e as linhas. */
  csvColumns: Array<[string, string]>;
  rows: Array<Record<string, number>>;
}

/** Liga uma definição ao seu cálculo. `context` diz de que outro instrumento (mesmo timeframe) precisa, se precisar. */
export interface StrategyRunner {
  readonly def: StrategyDef<any>;
  split(all: Record<string, unknown>): { compute: Record<string, unknown>; view: Record<string, unknown> };
  context?(compute: Record<string, any>, tf: string): { instrument: string } | null;
  /** Séries de outros timeframes do mesmo instrumento de que o cálculo precisa (o serviço lê-as); pode lançar `BadRequestError`. */
  prepare?(compute: Record<string, any>, tf: string, exchangeTimeframes: readonly string[]): { series: SeriesNeed[]; notes: string[] };
  run(input: RunInput): RunOutput;
}
export type { ParamSpec };
