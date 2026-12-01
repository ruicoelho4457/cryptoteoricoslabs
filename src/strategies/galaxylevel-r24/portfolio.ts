/** Carteira da Galaxylevel r24: atalho sobre a carteira genérica (`../portfolio-core.ts`), com o BTC de contexto como argumento. */
import { simulatePortfolioWith, type AssetResult, type PortfolioAsset, type PortfolioOut, type PortfolioRejection, type PortfolioTrade } from '../portfolio-core.ts';
import { glPortfolio } from '../portfolio-strategies.ts';
import type { Kline } from '../types.ts';
import type { GlParams } from './params.ts';

export type { AssetResult, PortfolioAsset, PortfolioOut, PortfolioRejection, PortfolioTrade };
export interface PortfolioParams extends GlParams { maxPositions: number; maxInvestedPct: number }

export function simulatePortfolio(assets: PortfolioAsset[], btcBars: ReadonlyArray<Kline>, p: PortfolioParams): PortfolioOut {
  return simulatePortfolioWith(glPortfolio, assets, [...btcBars], p, '1d');
}
