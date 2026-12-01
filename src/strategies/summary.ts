/** Desempenho (resumo do Strategy Tester) a partir das operações e da equity ao fecho de cada vela. */
import type { Trade } from './broker.ts';

export interface Summary {
  initialCapital: number; netProfit: number; netProfitPct: number; grossProfit: number; grossLoss: number; profitFactor: number | null;
  commissionsPaid: number; totalTrades: number; winners: number; losers: number; percentProfitable: number | null;
  avgTrade: number | null; avgWin: number | null; avgLoss: number | null; ratioAvgWinLoss: number | null; largestWin: number | null; largestLoss: number | null; avgBarsInTrade: number | null;
  maxDrawdown: number; maxDrawdownPct: number; equity: number; openProfit: number; buyAndHoldPct: number | null;
}

/** `equity[i]` = strategy.equity ao fecho da vela `i`. A queda máxima é de fecho a fecho (pico → vale da equity, com o lucro aberto). */
export function summarize(trades: readonly Trade[], equity: readonly number[], initialCapital: number, commissionsPaid: number, openProfit: number, firstOpen: number, lastClose: number): Summary {
  const wins = trades.filter((t) => t.net > 0); const loss = trades.filter((t) => t.net < 0);
  const grossProfit = wins.reduce((a, t) => a + t.net, 0); const grossLoss = loss.reduce((a, t) => a + t.net, 0);
  const netProfit = trades.reduce((a, t) => a + t.net, 0);
  const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const avgWin = mean(wins.map((t) => t.net)); const avgLoss = mean(loss.map((t) => t.net));
  let peak = initialCapital; let maxDD = 0; let maxDDPct = 0;
  for (const e of equity) { peak = Math.max(peak, e); const dd = peak - e; if (dd > maxDD) maxDD = dd; if (peak > 0) maxDDPct = Math.max(maxDDPct, (100 * dd) / peak); }
  return {
    initialCapital, netProfit, netProfitPct: (100 * netProfit) / initialCapital, grossProfit, grossLoss, profitFactor: grossLoss < 0 ? grossProfit / -grossLoss : null,
    commissionsPaid, totalTrades: trades.length, winners: wins.length, losers: loss.length, percentProfitable: trades.length ? (100 * wins.length) / trades.length : null,
    avgTrade: mean(trades.map((t) => t.net)), avgWin, avgLoss, ratioAvgWinLoss: avgWin !== null && avgLoss !== null && avgLoss < 0 ? avgWin / -avgLoss : null,
    largestWin: wins.length ? Math.max(...wins.map((t) => t.net)) : null, largestLoss: loss.length ? Math.min(...loss.map((t) => t.net)) : null,
    avgBarsInTrade: mean(trades.map((t) => t.bars)), maxDrawdown: maxDD, maxDrawdownPct: maxDDPct,
    equity: equity.length ? equity[equity.length - 1]! : initialCapital, openProfit, buyAndHoldPct: firstOpen > 0 ? (100 * (lastClose - firstOpen)) / firstOpen : null,
  };
}
