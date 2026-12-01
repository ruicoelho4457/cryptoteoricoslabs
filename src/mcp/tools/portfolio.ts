import { z } from 'zod';
import { BadRequestError } from '../../errors.ts';
import { ParamError } from '../../indicators/index.ts';
import { MAX_ASSETS } from '../../strategies/portfolio-service.ts';
import { defineTool } from '../registry.ts';

const round = (n: number | null | undefined): number | null => (n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toPrecision(12)));
const iso = (t: number): string => new Date(t).toISOString();

export const simulatePortfolio = defineTool({
  name: 'simulate_portfolio',
  title: 'Portfolio back-test with one shared bank',
  access: 'read',
  description:
    "Back-tests ONE of the user's Pine strategies (galaxylevel_r24 — daily 1D only; obfvg_saidas — OB/FVG v14.7.4-R lots, any timeframe, loads extra lower/higher timeframe candles per asset so the first run is slower), LONG only, on a LIST of instruments sharing ONE bank: several positions can be open at the same time, " +
    'every entry is sized as a percentage of the portfolio equity (free cash + open positions at the close; realised profit goes back to the cash and counts for the next entries), and an entry that finds no cash at the next open is rejected and recorded. ' +
    'Day by day: orders placed at a close fill at the NEXT open (sells first, so they free cash, then buys; each group in list order; BUY ★ and ★★ have the same priority), then the portfolio is marked and the scripts run on every asset. ' +
    'Optional limits: `maxPositions` and `maxInvestedPct` (0 = off). Commission 0.20% per execution, no slippage, no leverage. A portfolio with a single asset gives exactly the single-asset back-test. ' +
    'If the bank blows up (equity ≤ 0) the simulation stops that day and `ruin` says when. Returns the summary (net profit, drawdown, profit factor…), per-asset results, the trades with their asset, rejected entries with the reason, open positions and the exposure statistics. Simulation only: nothing is sent anywhere. ' +
    `Up to ${MAX_ASSETS} instruments; every one needs daily candles; the first run (hundreds of instruments: minutes) loads the full daily history of each (seconds to a minute).`,
  input: {
    strategy: z.enum(['galaxylevel_r24', 'obfvg_saidas']).default('galaxylevel_r24').describe('Which strategy to run on every asset (the same parameters as get_strategy, plus the bank ones).'),
    timeframe: z.string().default('1d').describe('Candle timeframe, e.g. 1d, 4h, 1w (galaxylevel_r24 only accepts 1d).'),
    instruments: z.array(z.string().min(3)).min(1).max(MAX_ASSETS).describe("Instrument keys, e.g. ['binance:spot:BTC/USDT','binance:spot:ETH/USDT'] (search_instruments gives them)."),
    params: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional()    .describe("Same names for every strategy. market: 'Spot' (default) | 'Futuros' | 'Perpétuos' — it loads that market's defaults (Spot: 8 positions, 10 % entries, 90 % global exposure, 20 % per asset, 5 % reserve, 1×; Futuros/Perpétuos: 6, 20 %, 150 %, 30 %, 25 %, 2×) and only instruments of that market are used (spot/future/swap keys). Period: periodFrom / periodTo (YYYY-MM-DD; default 2019-01-01 to the last candle). Capital: initialCapital, maxPositions, maxInvestedPct (global notional exposure, % of equity), maxPerAssetPct, reservePct (minimum free cash, % of equity), reinvest (true). Entries: sizingMode ('% da equity' | '% do saldo livre' | 'Valor fixo'), sizingPct, sizingFixed. Costs: feeSource ('Manual' | 'Exchange' = the exchange's published base-tier fees, falling back to the manual ones with a note), makerPct, takerPct (hypothetical placeholders, not official fees; maker only applies to limit-order exits such as the OB/FVG partial take-profit), slippageMode ('Percentagem' | 'Ticks'), slippagePct, slippageTicks. Derivatives only: leverage (1–10; Spot is always 1×), marginMode ('Cruzada' | 'Isolada'; liquidation is checked at the close, at 0.5/leverage of the exposure), fundingPct8h (perpetuals, a constant manual rate), financingPctYear (extra interest on borrowed capital, default 0); dated futures settle at the last close of the contract. Anything else is the strategy's own configuration (defaults = the Pine)."),
    trades: z.number().int().min(0).max(1000).default(30).describe('How many of the most recent trades to return.'),
  },
  async handler({ strategy, timeframe, instruments, params, trades }, ctx) {
    let r;
    try { r = await ctx.svc.portfolios.compute({ strategy, timeframe, instruments, params }); } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    const cut = <T>(a: T[], n: number): T[] => (n === 0 ? [] : a.slice(-n));
    return {
      ruin: r.ruin ? { date: iso(r.ruin.t), equity: round(r.ruin.equity) } : null, strategy: r.strategy, timeframe: r.timeframe, instruments: r.instruments, params: r.params, range: { from: iso(r.range.from), to: iso(r.range.to), days: r.range.days }, notes: r.notes,
      summary: Object.fromEntries(Object.entries(r.summary).map(([k, v]) => [k, round(v as number | null)])), stats: Object.fromEntries(Object.entries(r.stats).map(([k, v]) => [k, round(v)])),
      assets: r.assets.map((a) => ({ instrument: a.key, bars: a.bars, from: iso(a.from), trades: a.trades, wins: a.wins, losses: a.losses, netProfit: round(a.netProfit), rejectedEntries: a.rejected, openPosition: a.open, signals: a.signals })),
      tradesTotal: r.trades.length,
      trades: cut(r.trades, trades).map((t) => ({ asset: t.asset, entry: iso(t.entryT), entryPrice: t.entryPrice, exit: iso(t.exitT), exitPrice: t.exitPrice, qty: t.qty, signal: t.entryComment, net: round(t.net), bars: t.bars })),
      rejectedEntries: { total: r.rejections.length, byReason: r.rejectionsByReason, last: cut(r.rejections, 20).map((x) => ({ asset: x.asset, date: iso(x.t), qty: x.qty, cost: round(x.cost), reason: x.reason })) },
      openPositions: r.open.map((o) => ({ asset: o.asset, entry: iso(o.entryT), entryPrice: o.entryPrice, signal: o.entryComment, qty: o.qty, value: round(o.value), unrealized: round(o.unrealized) })),
      pendingOrders: r.pending,
      caveat: 'Simulated back-test on daily OHLC candles, not real execution or advice. Nothing is sent to any exchange. The list of assets chosen today carries survivorship bias. Values are exact or null.',
    };
  },
});
