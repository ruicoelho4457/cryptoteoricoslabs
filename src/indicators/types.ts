/**
 * Motor de indicadores: funções PURAS sobre velas (sem Node, sem DOM, sem rede), partilhadas pelo browser e pelo MCP.
 * Cada indicador é um módulo versionado com o seu esquema de parâmetros; para acrescentar um indicador basta um ficheiro + registo.
 */
export interface Bar {
  t: number; o: number; h: number; l: number; c: number; v: number;
  /** `false` = vela ainda em formação (não confirmada). Ausente = fechada. Indicadores de estrutura só confirmam estado em velas fechadas. */
  closed?: boolean;
}

/** Máximo/mínimo de um período superior JÁ FECHADO (dia/semana/mês) para os níveis "anteriores". */
export interface PeriodLevel { t: number; high: number; low: number }
/** Contexto do gráfico onde o indicador corre (não é um parâmetro do utilizador). */
export interface IndicatorContext {
  /** Timeframe do gráfico no formato das exchanges: 5m, 1h, 1d, 1w, 1M… */
  timeframe: string;
  /** Níveis do período anterior (D/W/M) obtidos de velas superiores da exchange; ausentes = não disponíveis. */
  levels?: Partial<Record<'D' | 'W' | 'M', PeriodLevel>>;
}

export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

export interface ParamSpec {
  key: string;
  label: string;
  /** Título da secção no painel de parâmetros. */
  group?: string;
  type: 'int' | 'float' | 'bool' | 'enum' | 'date' | 'string';
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  hint?: string;
  /** `date`: um dia («AAAA-MM-DD») vale até às 23:59 UTC desse dia (datas finais, como a «Data final» do Pine, que tem hora). */
  endOfDay?: boolean;
}

/** Resultado de um passo: o estado novo (imutável) e o valor do indicador nessa vela. */
export interface StepResult<S, O> { state: S; out: O }

/** Campos comuns a todos os indicadores. */
export interface IndicatorBase {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly overlay: boolean;
  readonly params: readonly ParamSpec[];
  normalize(raw: unknown, mode?: 'strict' | 'lenient'): Params;
}

/** Indicador com estado por vela (puro): ver IndicatorRun. */
export interface IndicatorDef<P extends Params, S, O> {
  readonly kind: 'step';
  /** Velas a carregar para o resultado recente não depender do início do histórico (número, ou função dos parâmetros). */
  readonly minHistory?: number | ((p: P) => number);
  readonly id: string;
  readonly name: string;
  /** Sobe quando o cálculo muda (a versão aparece nas respostas do MCP para se saber com que regras foi calculado). */
  readonly version: string;
  readonly description: string;
  /** `true`: desenha-se sobre o gráfico de preços. */
  readonly overlay: boolean;
  readonly params: readonly ParamSpec[];
  normalize(raw: unknown, mode?: 'strict' | 'lenient'): P;
  init(p: P): S;
  step(state: S, bar: Bar, p: P): StepResult<S, O>;
  /** Nº de velas até o indicador ter valores completos. */
  warmup(p: P): number;
}

/** Execução de um indicador "motor" (com estado próprio e desenhos): recebe as velas e mantém-se atualizado. */
export interface EngineRun<Snap> {
  readonly length: number;
  setBars(bars: readonly Bar[]): void;
  /** Devolve o índice do primeiro ponto cujo resultado mudou, ou -1 se nada mudou (ex.: vela em formação). */
  upsert(bar: Bar): number;
  setContext(ctx: IndicatorContext): void;
  snapshot(): Snap;
}

/** Indicador de estrutura de mercado: não tem um valor por vela mas eventos e objetos (linhas, caixas, etiquetas). */
export interface EngineIndicatorDef<P extends Params, Snap> {
  readonly kind: 'engine';
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly overlay: boolean;
  /** Velas que convém carregar para o resultado recente não depender do início do histórico (mínimo desejado). */
  /** Velas a carregar para o resultado recente não depender do início do histórico (número, ou função dos parâmetros). */
  readonly minHistory?: number | ((p: P) => number);
  readonly params: readonly ParamSpec[];
  normalize(raw: unknown, mode?: 'strict' | 'lenient'): P;
  createRun(p: P, ctx: IndicatorContext): EngineRun<Snap>;
  warmup(p: P): number;
}

/** Indicador calculado no SERVIDOR (precisa de histórico completo e de outros timeframes): o browser só desenha o resultado. */
export interface RemoteIndicatorDef<P extends Params> {
  readonly kind: 'remote';
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly overlay: boolean;
  readonly minHistory?: number | ((p: P) => number);
  readonly params: readonly ParamSpec[];
  normalize(raw: unknown, mode?: 'strict' | 'lenient'): P;
  warmup(p: P): number;
}

export class ParamError extends Error {
  override readonly name = 'ParamError';
}
