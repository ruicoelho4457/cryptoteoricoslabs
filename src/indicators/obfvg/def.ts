/** Definição do OB/FVG v14.7.4-R para o registo de indicadores (calculado no servidor; o browser desenha o resultado). */
import { normalizeParams } from '../params.ts';
import type { Params, RemoteIndicatorDef } from '../types.ts';
import { OBFVG_DEFAULTS, type ObFvgParams } from './params.ts';
import { OBFVG_SPECS } from './params-spec.ts';

export const OBFVG_ID = 'obfvg';
export const OBFVG_VERSION = '14.7.4-R';

/** Parâmetros só de desenho/painel (não alteram o cálculo). */
export interface ObFvgViewParams {
  /** Velas do gráfico a usar no cálculo (só da app, não é um input do Pine): '1000' | '5000' | '20000' | 'max'. */
  history: string;
  cleanMode: boolean; plotOB: boolean; plotFVG: boolean; plotRJB: boolean; plotBOS: boolean;
  showLevels: boolean; levelBars: number; showSigLabel: boolean; xMarksOn: boolean; xPanelOn: boolean; showPanel: boolean; showLegend: boolean;
}
export type ObFvgAllParams = ObFvgParams & ObFvgViewParams & Params;

const VIEW_KEYS = new Set(OBFVG_SPECS.filter((s) => s.view).map((s) => s.key));

export function splitParams(all: Record<string, unknown>): { compute: ObFvgParams; view: ObFvgViewParams } {
  const compute: Record<string, unknown> = {}; const view: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(all)) (VIEW_KEYS.has(k) ? view : compute)[k] = v;
  return { compute: { ...OBFVG_DEFAULTS, ...compute } as ObFvgParams, view: view as unknown as ObFvgViewParams };
}

/** Só a parte que altera o cálculo, ordenada: serve de chave de cache. */
export function computeKey(compute: ObFvgParams): string {
  return JSON.stringify(Object.keys(compute).sort().map((k) => [k, (compute as unknown as Record<string, unknown>)[k]]));
}

export const obfvgDef: RemoteIndicatorDef<ObFvgAllParams> = {
  kind: 'remote',
  id: OBFVG_ID,
  name: 'OB/FVG v14.7.4-R',
  version: OBFVG_VERSION,
  description: 'Zonas OB/FVG, regime, SUPER BUY/SELL com plano E/SL/TP, estatística de eficácia e carteira simulada (calculado no servidor)',
  overlay: true,
  params: OBFVG_SPECS,
  minHistory: 0,
  normalize: (raw, mode = 'strict') => normalizeParams(OBFVG_SPECS, raw, mode) as ObFvgAllParams,
  warmup: () => 0,
};
