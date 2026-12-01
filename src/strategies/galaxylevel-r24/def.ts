import { normalizeParams } from '../../indicators/params.ts';
import type { Params } from '../../indicators/types.ts';
import type { StrategyDef } from '../types.ts';
import { GL_DEFAULTS, type GlParams } from './params.ts';
import { GL_SPECS } from './params-spec.ts';

export const GL_ID = 'galaxylevel_r24';
export const GL_VERSION = 'r24';
export interface GlViewParams { history: string; showEmas: boolean; showBuy: boolean; showWarn: boolean }
const VIEW_KEYS = new Set(GL_SPECS.filter((s) => s.view).map((s) => s.key));

export function splitGlParams(all: Record<string, unknown>): { compute: GlParams; view: GlViewParams } {
  const compute: Record<string, unknown> = {}; const view: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(all)) (VIEW_KEYS.has(k) ? view : compute)[k] = v;
  return { compute: { ...GL_DEFAULTS, ...compute } as GlParams, view: view as unknown as GlViewParams };
}

export const glDef: StrategyDef<GlParams & GlViewParams & Params> = {
  id: GL_ID,
  name: 'Galaxylevel r24 — Backtest',
  version: GL_VERSION,
  description: 'Só LONG no diário: BUY ★ (acumulação ou rutura com contexto do BTC) e BUY ★★ (rutura com expansão de volume); saída às 20 velas, ou às 40 se a posição se prolongou',
  params: GL_SPECS,
  normalize: (raw, mode = 'strict') => normalizeParams(GL_SPECS, raw, mode) as GlParams & GlViewParams & Params,
};
