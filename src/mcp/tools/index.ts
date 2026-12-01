import type { AnyTool } from '../registry.ts';
import { listCollectors, pinCollector, unpinCollector } from './collectors.ts';
import { appOverview, getCapabilities, getDataSemantics, getTickers, searchInstruments } from './discovery.ts';
import { getOrderFlow } from './flow.ts';
import { getObfvg } from './obfvg.ts';
import { simulatePortfolio } from './portfolio.ts';
import { getStrategy } from './strategy.ts';
import { getIndicatorTool } from './indicators.ts';
import { exportDataset, getCandles, getDerivativesHistory, getDerivativesSamples, getStoredTrades } from './history.ts';
import { snapshotOrderbook, watchDerivatives, watchLiquidations, watchOrderbook, watchTrades } from './live.ts';

/** Todas as ferramentas MCP. Funcionalidade nova da app = ferramenta nova aqui (ver registry.ts). */
export const ALL_TOOLS: AnyTool[] = [
  appOverview, getDataSemantics, getCapabilities, searchInstruments, getTickers,
  getCandles, getStoredTrades, getDerivativesHistory, getDerivativesSamples, exportDataset,
  snapshotOrderbook, watchOrderbook, watchTrades, watchDerivatives, watchLiquidations,
  listCollectors, pinCollector, unpinCollector,
  getIndicatorTool, getOrderFlow, getObfvg, getStrategy, simulatePortfolio,
];
