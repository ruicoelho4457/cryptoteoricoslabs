/**
 * Parâmetros da simulação de carteira: os MESMOS para todas as estratégias (mercado, período, capital, entradas, custos, alavancagem), com padrões próprios de cada
 * mercado (Spot, Futuros, Perpétuos). Tudo o que é da estratégia (sinais, filtros, gestão da posição) vem da configuração dela. Sem dependências de cálculo:
 * serve também a interface web.
 */
import type { ParamSpec } from '../indicators/types.ts';
import type { StrategyDef } from './types.ts';

/** Máximo de ativos por simulação (protege as exchanges e o tempo de cálculo). */
export const MAX_ASSETS = 500;
/** Timeframes em que a estratégia faz sentido na carteira (`null` = qualquer um da exchange). */
export const PORTFOLIO_TIMEFRAMES: Readonly<Record<string, readonly string[] | null>> = { galaxylevel_r24: ['1d'], obfvg_saidas: null };
/** Parâmetros próprios de cada estratégia que a carteira substitui pelos comuns (datas, capital, tamanho da entrada e custos): não se herdam da configuração. */
const OWN_KEYS: Readonly<Record<string, readonly string[]>> = {
  galaxylevel_r24: ['initialCapital', 'inicioEntradas', 'fimEntradas', 'tipoStake', 'pesoEstrela', 'pesoRutura', 'stake', 'commissionPct', 'slippageTicks'],
  obfvg_saidas: ['xBank', 'xUseFrom', 'xFrom', 'xBudget', 'xFeePct', 'xSlipTicks'],
};
/** Início e fim por omissão do período (o fim por omissão, 2099, quer dizer «até à última vela»). */
export const PERIOD_DEFAULT_FROM = Date.UTC(2019, 0, 1); export const PERIOD_DEFAULT_TO = Date.UTC(2099, 11, 31, 23, 59);
export const SIZE_PCT = '% da equity'; export const SIZE_CASH = '% do saldo livre'; export const SIZE_FIXED = 'Valor fixo';
export const MARKETS = ['Spot', 'Futuros', 'Perpétuos'] as const;
export type Market = (typeof MARKETS)[number];
/** Tipo de instrumento (`marketType` das chaves `exchange:tipo:símbolo`) de cada mercado. */
export const MARKET_TYPE: Readonly<Record<Market, string>> = { Spot: 'spot', Futuros: 'future', Perpétuos: 'swap' };
export const marketOf = (v: unknown): Market => ((MARKETS as readonly unknown[]).includes(v) ? (v as Market) : 'Spot');

/**
 * Pontos de partida de cada mercado (editáveis; não são configurações de rentabilidade). As taxas são valores HIPOTÉTICOS de partida, não as oficiais de nenhuma exchange:
 * para as da exchange escolhe «Taxas da exchange» (só valem quando a exchange as publica nos metadados do mercado).
 */
export const PRESETS: Readonly<Record<Market, Readonly<Record<string, number>>>> = {
  Spot: { maxPositions: 8, sizingPct: 10, maxInvestedPct: 90, maxPerAssetPct: 20, reservePct: 5, leverage: 1, slippagePct: 0.1, makerPct: 0.1, takerPct: 0.1, fundingPct8h: 0, financingPctYear: 0 },
  Futuros: { maxPositions: 6, sizingPct: 20, maxInvestedPct: 150, maxPerAssetPct: 30, reservePct: 25, leverage: 2, slippagePct: 0.1, makerPct: 0.02, takerPct: 0.05, fundingPct8h: 0, financingPctYear: 0 },
  Perpétuos: { maxPositions: 6, sizingPct: 20, maxInvestedPct: 150, maxPerAssetPct: 30, reservePct: 25, leverage: 2, slippagePct: 0.1, makerPct: 0.02, takerPct: 0.05, fundingPct8h: 0.01, financingPctYear: 0 },
};
/** Onde cada campo aparece na interface: só em certos mercados, só com certo valor de outro campo, ou na secção «Avançado». */
export interface FieldMeta { advanced?: boolean; markets?: readonly Market[]; when?: { key: string; values: readonly string[] } }
const DER: readonly Market[] = ['Futuros', 'Perpétuos'];
export const FIELD_META: Readonly<Record<string, FieldMeta>> = {
  sizingPct: { when: { key: 'sizingMode', values: [SIZE_PCT, SIZE_CASH] } }, sizingFixed: { when: { key: 'sizingMode', values: [SIZE_FIXED] } },
  slippagePct: { when: { key: 'slippageMode', values: ['Percentagem'] } }, slippageTicks: { when: { key: 'slippageMode', values: ['Ticks'] } },
  leverage: { markets: DER }, marginMode: { markets: DER }, fundingPct8h: { markets: ['Perpétuos'] }, financingPctYear: { markets: DER, advanced: true },
  maxPerAssetPct: { advanced: true }, reinvest: { advanced: true }, feeSource: { advanced: true },
};

export const BANK_SPECS: readonly ParamSpec[] = [
  { key: 'market', label: 'Mercado', group: 'Mercado', type: 'enum', default: 'Spot', options: MARKETS.map((m) => ({ value: m, label: m })), hint: 'Spot, Futuros (contratos com vencimento) ou Perpétuos. Escolher o mercado carrega os valores predefinidos dele (editáveis), define que campos se aplicam e só entram na simulação os ativos desse tipo.' },
  { key: 'periodFrom', label: 'Início do período', group: 'Período', type: 'date', default: PERIOD_DEFAULT_FROM, hint: 'A banca começa neste dia: não há entradas antes dele (a 1.ª entrada possível é na abertura deste dia). Os indicadores aquecem com o histórico anterior, como no TradingView.' },
  { key: 'periodTo', label: 'Fim do período (2099 = até à última vela)', group: 'Período', type: 'date', default: PERIOD_DEFAULT_TO, endOfDay: true, hint: 'A simulação termina no fecho deste dia: o que estiver aberto fica marcado ao preço de fecho (não se vende). Não conta nada depois.' },
  { key: 'initialCapital', label: 'Capital inicial (USDT)', group: 'Capital', type: 'float', default: 10000, min: 1, step: 100, hint: 'Banca única partilhada por todos os ativos; o lucro realizado volta ao saldo.' },
  { key: 'maxPositions', label: 'Máx. posições em simultâneo (0 = sem limite)', group: 'Capital', type: 'int', default: 8, min: 0, max: 500, hint: 'Uma entrada que passaria este número fica recusada e registada. Nos lotes do OB/FVG conta-se cada lote.' },
  { key: 'maxInvestedPct', label: 'Exposição máx. global (% da equity)', group: 'Capital', type: 'float', default: 90, min: 0, max: 1000, step: 5, hint: 'Valor nocional de todas as posições a dividir pela equity (0 = sem limite). Em spot não passa de 100 %; em futuros e perpétuos com alavancagem pode passar. Uma entrada que o ultrapassasse fica recusada e registada.' },
  { key: 'maxPerAssetPct', label: 'Exposição máx. por ativo (% da equity)', group: 'Capital', type: 'float', default: 20, min: 0, max: 1000, step: 5, hint: 'Limita o nocional de cada ativo (soma dos lotes, no OB/FVG) (0 = sem limite).' },
  { key: 'reservePct', label: 'Reserva mínima de capital (% da equity)', group: 'Capital', type: 'float', default: 5, min: 0, max: 100, step: 1, hint: 'Parte da equity que tem de ficar sempre em saldo livre: uma entrada que o deixasse abaixo desta reserva fica recusada e registada.' },
  { key: 'reinvest', label: 'Reinvestir os resultados automaticamente', group: 'Capital', type: 'bool', default: true, hint: 'Ligado: o tamanho das entradas em % acompanha a equity (ganhos e perdas). Desligado: a base nunca passa do capital inicial (os ganhos acumulam-se sem aumentar as entradas; as perdas continuam a reduzi-las).' },
  { key: 'sizingMode', label: 'Tamanho de cada entrada', group: 'Entradas', type: 'enum', default: SIZE_PCT, options: [{ value: SIZE_PCT, label: '% da equity' }, { value: SIZE_CASH, label: '% do saldo livre' }, { value: SIZE_FIXED, label: 'Valor fixo' }], hint: '«% da equity»: fração da equity da carteira ao fecho do sinal. «% do saldo livre»: fração do saldo livre nesse momento. «Valor fixo»: sempre o mesmo valor. Em futuros e perpétuos a % é o valor nocional (a margem usada é esse valor ÷ alavancagem).' },
  { key: 'sizingPct', label: 'Valor da entrada (%)', group: 'Entradas', type: 'float', default: 10, min: 0.1, max: 500, step: 0.5, hint: 'Percentagem usada nos modos «% da equity» e «% do saldo livre», igual para todos os tipos de sinal.' },
  { key: 'sizingFixed', label: 'Valor da entrada (USDT)', group: 'Entradas', type: 'float', default: 500, min: 1, step: 50, hint: 'Valor fixo por entrada (nocional), comissão incluída nos lotes do OB/FVG.' },
  { key: 'feeSource', label: 'Origem das taxas', group: 'Custos', type: 'enum', default: 'Manual', options: [{ value: 'Manual', label: 'Manual (valores abaixo)' }, { value: 'Exchange', label: 'Taxas da exchange (tabela base)' }], hint: 'Manual: usa os valores abaixo. Taxas da exchange: usa as de tabela (nível base, sem descontos BNB/VIP) que a exchange publica nos metadados de cada mercado; se um ativo não as tiver, usa as manuais e o resultado avisa.' },
  { key: 'makerPct', label: 'Comissão Maker (%)', group: 'Custos', type: 'float', default: 0.1, min: 0, max: 10, step: 0.005, hint: 'Valor hipotético de partida (não é a taxa oficial de nenhuma exchange). Só se aplica a execuções por ordem limite: no simulador, o TP parcial do OB/FVG.' },
  { key: 'takerPct', label: 'Comissão Taker (%)', group: 'Custos', type: 'float', default: 0.1, min: 0, max: 10, step: 0.005, hint: 'Valor hipotético de partida (não é a taxa oficial de nenhuma exchange). Aplica-se a todas as outras execuções (entradas, stops e saídas a mercado), uma vez em cada execução.' },
  { key: 'slippageMode', label: 'Derrapagem em', group: 'Custos', type: 'enum', default: 'Percentagem', options: [{ value: 'Percentagem', label: 'Percentagem' }, { value: 'Ticks', label: 'Ticks' }], hint: 'Pior preço de execução contra ti, em % do preço ou em ticks do ativo.' },
  { key: 'slippagePct', label: 'Derrapagem (%)', group: 'Custos', type: 'float', default: 0.1, min: 0, max: 10, step: 0.01, hint: 'Em cada execução (entrada e saída).' },
  { key: 'slippageTicks', label: 'Derrapagem (ticks)', group: 'Custos', type: 'int', default: 1, min: 0, max: 1000, hint: 'Em cada execução (entrada e saída).' },
  { key: 'leverage', label: 'Alavancagem (×)', group: 'Alavancagem', type: 'float', default: 1, min: 1, max: 10, step: 0.5, hint: 'Cada entrada usa só a margem (nocional ÷ alavancagem) do saldo livre. O poder de compra é alavancagem × equity. Spot é sempre 1×.' },
  { key: 'marginMode', label: 'Modo de margem', group: 'Alavancagem', type: 'enum', default: 'Cruzada', options: [{ value: 'Cruzada', label: 'Cruzada' }, { value: 'Isolada', label: 'Isolada' }], hint: 'Cruzada: a equity toda responde (liquida-se tudo ao fecho se a equity cair abaixo de metade da margem inicial da exposição, com 1 % de taxa). Isolada: cada posição responde só pela sua margem e liquida-se sozinha. Só se verifica ao fecho de cada vela.' },
  { key: 'fundingPct8h', label: 'Funding (% por 8 h, longs pagam)', group: 'Alavancagem', type: 'float', default: 0, min: -1, max: 1, step: 0.005, hint: 'Valor manual constante (não é o funding real histórico): custo sobre o nocional das posições, a cada vela proporcional ao tempo.' },
  { key: 'financingPctYear', label: 'Juro do capital emprestado (% ao ano)', group: 'Alavancagem', type: 'float', default: 0, min: 0, max: 200, step: 1, hint: 'Normalmente 0: em futuros e perpétuos a margem não é um empréstimo com juro (o custo é o funding). Só para quem queira modelar financiamento adicional.' },
];
const BANK_KEYS = new Set(BANK_SPECS.map((b) => b.key));

/** Os parâmetros da carteira de uma estratégia para um mercado: os comuns (com os padrões desse mercado) + os da estratégia que não são de desenho nem foram substituídos. */
export function portfolioSpecs(def: Pick<StrategyDef<any>, 'id' | 'params'>, market: Market = 'Spot'): ParamSpec[] {
  const own = new Set(OWN_KEYS[def.id] ?? []); const pre = PRESETS[market];
  const bank = BANK_SPECS.map((s) => (s.key in pre ? { ...s, default: pre[s.key]! } : s));
  return [...bank, ...def.params.filter((s) => !s.view && !own.has(s.key) && !BANK_KEYS.has(s.key)).map((s): ParamSpec => { const { view: _v, ...rest } = s as ParamSpec & { view?: boolean }; return rest as ParamSpec; })];
}
/** Separa os parâmetros em «principais» (os comuns, iguais em todas as estratégias) e «herdados» da configuração da estratégia (não se mostram na carteira). */
export function portfolioSpecSplit(_id: string, def: Pick<StrategyDef<any>, 'id' | 'params'>, market: Market = 'Spot'): { main: ParamSpec[]; advanced: ParamSpec[] } {
  const all = portfolioSpecs(def, market);
  return { main: all.filter((x) => BANK_KEYS.has(x.key)), advanced: all.filter((x) => !BANK_KEYS.has(x.key)) };
}
/** Pedidos anteriores à comissão Maker/Taker e à derrapagem em % ou ticks: `commissionPct` vale para as duas comissões e `slippageTicks` sozinho escolhe a derrapagem em ticks. */
export function adaptLegacyParams(raw: Record<string, unknown>): Record<string, unknown> {
  const o = { ...raw };
  if ('commissionPct' in o) { if (!('takerPct' in o)) o['takerPct'] = o['commissionPct']; if (!('makerPct' in o)) o['makerPct'] = o['commissionPct']; delete o['commissionPct']; }
  if ('slippageTicks' in o && !('slippageMode' in o)) o['slippageMode'] = 'Ticks';
  return o;
}
