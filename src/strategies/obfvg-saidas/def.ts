/** «OB/FVG v14.7.4-R · SAÍDAS CONSOLIDADAS» como estratégia: os SUPER BUY do indicador abrem lotes (stake fixa) com stop, TP, break-even e saída pela EMA. */
import { normalizeParams } from '../../indicators/params.ts';
import type { Params } from '../../indicators/types.ts';
import { OBFVG_SPECS } from '../../indicators/obfvg/params-spec.ts';
import { splitParams, type ObFvgViewParams } from '../../indicators/obfvg/def.ts';
import type { ObFvgParams } from '../../indicators/obfvg/params.ts';
import type { StrategyDef } from '../types.ts';

export const OBS_ID = 'obfvg_saidas';
export const OBS_VERSION = '14.7.4-R';
/** Parâmetros de desenho do indicador que uma estratégia não tem onde mostrar (zonas, níveis, painéis do TradingView). */
const HIDDEN = new Set(['cleanMode', 'plotOB', 'plotFVG', 'plotRJB', 'plotBOS', 'showLevels', 'levelBars', 'showPanel', 'showLegend', 'xPanelOn']);
export const OBS_SPECS = OBFVG_SPECS.filter((s) => !HIDDEN.has(s.key));
export type ObsParams = ObFvgParams & Pick<ObFvgViewParams, 'history' | 'showSigLabel' | 'xMarksOn'> & Params;

export const obsDef: StrategyDef<ObsParams> = {
  id: OBS_ID,
  name: 'OB/FVG v14.7.4-R · SAÍDAS CONSOLIDADAS',
  version: OBS_VERSION,
  description: 'Só LONG: cada SUPER BUY confirmado abre um lote (stake fixa, comissão e slippage) na abertura seguinte, com stop, TP (50 % no TP ou sem parcial), break-even depois do TP e saída ao 2.º fecho abaixo da EMA rápida; o SUPER SELL não fecha lotes',
  params: OBS_SPECS,
  normalize: (raw, mode = 'strict') => normalizeParams(OBS_SPECS, raw, mode) as ObsParams,
};
export { splitParams as splitObsParams };
