import type { Bar, EngineIndicatorDef, IndicatorDef, Params } from './types.ts';
import { smc } from './smc.ts';
import { supertrend } from './supertrend.ts';
import { utbot } from './utbot.ts';
import { ema } from './ema.ts';
import { rsidiv } from './rsidiv.ts';

export * from './types.ts';
export { normalizeParams } from './params.ts';
export { IndicatorRun } from './runner.ts';
export { supertrend, type SupertrendOut, type SupertrendParams, type SupertrendState } from './supertrend.ts';
export { rsidiv, sourceValue, type RsiDivOut, type RsiDivParams, type RsiDivState } from './rsidiv.ts';
export { ema, emaLines, EMA_COLORS, EMA_SLOTS, type EmaOut, type EmaParams, type EmaState } from './ema.ts';
export { utbot, type UtBotOut, type UtBotParams, type UtBotState } from './utbot.ts';
export { effectiveSettings, levelsWanted, smc, SmcEngine, SmcRun, tfSeconds, type Fvg, type OrderBlock, type SmcEffective, type SmcEvent, type SmcParams, type SmcSnapshot, type StructureEvent } from './smc.ts';

export type AnyIndicator = IndicatorDef<any, any, any> | EngineIndicatorDef<any, any>;

/** Indicadores disponíveis. Para acrescentar um: novo ficheiro com a definição + uma linha aqui. */
export const INDICATORS: Readonly<Record<string, AnyIndicator>> = { [supertrend.id]: supertrend, [smc.id]: smc, [utbot.id]: utbot, [ema.id]: ema, [rsidiv.id]: rsidiv };

export function getIndicator(id: string): AnyIndicator | undefined { return INDICATORS[id]; }
export const listIndicators = (): AnyIndicator[] => Object.values(INDICATORS);

/** Percorre uma série completa (sem estado partilhado). Só para indicadores por vela. */
export function computeAll<P extends Params, S, O>(def: IndicatorDef<P, S, O>, params: P, bars: readonly Bar[]): O[] {
  let state = def.init(params);
  const out: O[] = [];
  for (const b of bars) { const r = def.step(state, b, params); state = r.state; out.push(r.out); }
  return out;
}
