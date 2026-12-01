import { glDef } from './galaxylevel-r24/def.ts';
import { obsDef } from './obfvg-saidas/def.ts';
import type { StrategyDef } from './types.ts';

export * from './types.ts';
/** Estratégias disponíveis. Para acrescentar uma: nova pasta com a definição e o motor + uma linha aqui e no serviço. */
export const STRATEGIES: Readonly<Record<string, StrategyDef<any>>> = { [glDef.id]: glDef, [obsDef.id]: obsDef };
export const getStrategy = (id: string): StrategyDef<any> | undefined => STRATEGIES[id];
export const listStrategies = (): StrategyDef<any>[] => Object.values(STRATEGIES);
