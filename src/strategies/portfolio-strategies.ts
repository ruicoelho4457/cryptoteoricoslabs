/** Adaptadores das estratégias à carteira genérica (`portfolio-core.ts`). Acrescentar uma estratégia = escrever o seu adaptador aqui. */
import { BadRequestError } from '../errors.ts';
import type { Kline as ObKline } from '../indicators/obfvg/engine.ts';
import { OBFVG_DEFAULTS, type ObFvgParams } from '../indicators/obfvg/params.ts';
import type { Broker, Fill } from './broker.ts';
import { GalaxylevelR24, btcContext } from './galaxylevel-r24/engine.ts';
import { GL_DEFAULTS, type GlParams } from './galaxylevel-r24/params.ts';
import { resolveSymbol } from './galaxylevel-r24/runner.ts';
import { makeFeed, mtfNames, mtfPlan } from './obfvg-saidas/mtf-plan.ts';
import { OBS_EXIT_REASONS, lotToTrade } from './obfvg-saidas/runner.ts';
import type { AssetEngine, AssetReport, PortfolioAsset, PortfolioStrategy } from './portfolio-core.ts';
import type { Kline } from './types.ts';

function brokerReport(b: Broker, last: Kline | undefined): AssetReport {
  const oe = b.openEntry;
  return {
    trades: b.trades, rejections: b.rejections, commissionsPaid: b.commissionsPaid,
    open: oe && last ? [{ entryT: oe.t, entryPrice: oe.price, entryComment: oe.comment, qty: b.positionSize, value: b.positionSize * last.c, unrealized: b.openProfit(last.c) }] : [],
    pending: [...(b.hasPendingEntry ? [{ label: 'BUY', qty: b.pendingEntryQty }] : []), ...(b.hasPendingClose ? [{ label: 'EXIT', qty: b.positionSize }] : [])],
  };
}

/** Ativo cuja estratégia usa o `Broker` do TradingView ligado ao saldo comum (as três fases do broker + o script ao fecho). */
class BrokerAssetEngine implements AssetEngine {
  private fills: Fill[] = [];
  readonly member;
  constructor(private readonly broker: Broker, private readonly script: (bar: Kline, fills: Fill[]) => void, private readonly counts: () => Record<string, number>) { this.member = broker; }
  openSells(bar: Kline): void { this.broker.openSells(bar); }
  openBuys(bar: Kline): void { this.broker.openBuys(bar); }
  intrabar(bar: Kline): void { this.fills = this.broker.intrabar(bar); }
  mark(bar: Kline): void { this.broker.lastMark = bar.c; }
  close(bar: Kline): void { this.script(bar, this.fills); }
  signals(): Record<string, number> { return this.counts(); }
  report(last: Kline | undefined): AssetReport { return brokerReport(this.broker, last); }
}

// ----------------------------------------------------------------------------------------------------- Galaxylevel r24
export const glPortfolio: PortfolioStrategy = {
  id: 'galaxylevel_r24', name: 'Galaxylevel r24 — Backtest',
  minBars: 150, exitReasons: { 'EXIT ★': 'Saída temporal (BUY ★)', 'EXIT ★★': 'Saída temporal (BUY ★★)', 'LIQUIDAÇÃO': 'Liquidação (equity abaixo da margem de manutenção)', VENCIMENTO: 'Vencimento do contrato (liquidado ao último fecho)' },
  signalLabels: [['star', 'BUY ★'], ['rutura', 'BUY ★★']],
  checkTimeframe: (tf) => (tf === '1d' ? null : 'A Galaxylevel r24 só dá sinais no diário (1D).'),
  fromCommon: (c) => ({ tipoStake: c['sizingMode'], pesoEstrela: c['sizingPct'], pesoRutura: c['sizingPct'], stake: c['sizingFixed'], commissionPct: c['takerPct'], slippageTicks: c['slippageMode'] === 'Ticks' ? c['slippageTicks'] : 0, slippagePct: c['slippageMode'] === 'Percentagem' ? c['slippagePct'] : 0 }),
  context: (p) => ({ instrument: resolveSymbol(String(p['btcSym'] ?? GL_DEFAULTS.btcSym)) }),
  openWindow: { inicioEntradas: Date.UTC(1970, 0, 1), fimEntradas: Date.UTC(2099, 11, 31, 23, 59) },
  create(asset, p, tf, pool, context) {
    const gl = { ...GL_DEFAULTS, ...p, ...(asset.fees ? { commissionPct: asset.fees.takerPct } : {}) } as GlParams; const btc = btcContext(context ?? []);
    const eng = new GalaxylevelR24(gl, asset.tick, asset.amountStep, tf, pool); const sig = { star: 0, rutura: 0 };
    return new BrokerAssetEngine(eng.broker, (bar, fills) => {
      eng.setFills(fills); const { rec } = eng.finish(bar, btc.get(bar.t));
      if (rec.sigS === 1) sig.star++; if (rec.r24Breakout === 1) sig.rutura++;
    }, () => ({ ...sig }));
  },
};

// ------------------------------------------------------------------------------------ OB/FVG v14.7.4-R · SAÍDAS CONSOLIDADAS
class LotsAssetEngine implements AssetEngine {
  readonly member;
  constructor(private readonly eng: ReturnType<typeof makeFeed>['eng'], private readonly feed: ReturnType<typeof makeFeed>['feed'], private readonly p: ObFvgParams) { this.member = eng.lots; }
  precompute(bar: Kline): void { const f = this.feed(bar); this.eng.step(bar, f.ltf, f.htf); }
  openSells(bar: Kline): void { this.eng.lots.openSells(bar); }
  openBuys(bar: Kline): void { this.eng.lots.openBuys(bar); }
  intrabar(): void { this.eng.finishLots(); }
  mark(): void { /* a marca ao fecho já foi feita em `finishLots` */ }
  close(): void { /* o tamanho do lote é fixo (stake): nada depende da equity da carteira */ }
  signals(): Record<string, number> { return { buy: this.eng.signals.filter((s) => s.type === 2 && s.dir === 1).length, sell: this.eng.signals.filter((s) => s.type === 2 && s.dir === -1).length }; }
  report(last: Kline | undefined): AssetReport {
    const lots = this.eng.lots;
    return {
      trades: lots.closedLots.map((t, i) => lotToTrade(t, i + 1)), rejections: lots.rejections, commissionsPaid: lots.paidFees,
      open: last ? lots.openLotsAt(last.c).map((o) => ({ entryT: o.entryT, entryPrice: o.entry, entryComment: 'SUPER BUY', qty: o.qty, value: o.value, unrealized: o.unrealized })) : [],
      pending: lots.pending ? [{ label: 'SUPER BUY', qty: this.p.xBudget }] : [],
    };
  }
}
export const obsPortfolio: PortfolioStrategy = {
  id: 'obfvg_saidas', name: 'OB/FVG v14.7.4-R · SAÍDAS CONSOLIDADAS',
  minBars: 100, exitReasons: OBS_EXIT_REASONS,
  signalLabels: [['buy', 'SUPER BUY'], ['sell', 'SUPER SELL']],
  checkTimeframe: () => null,
  prepare: (p, tf, exTfs) => { const plan = mtfPlan({ ...OBFVG_DEFAULTS, ...p } as ObFvgParams, tf, exTfs); return { series: plan.series, notes: plan.notes }; },
  openWindow: { xUseFrom: false },
  fromCommon: (c) => ({ xStakePct: c['sizingMode'] === 'Valor fixo' ? 0 : c['sizingPct'], xStakeBase: c['sizingMode'] === '% do saldo livre' ? 'cash' : 'equity', xBudget: c['sizingFixed'], xFeePct: c['takerPct'], xMakerPct: c['makerPct'], xSlipTicks: c['slippageMode'] === 'Ticks' ? c['slippageTicks'] : 0, xSlipPct: c['slippageMode'] === 'Percentagem' ? c['slippagePct'] : 0 }),
  create(asset: PortfolioAsset, p, tf, pool) {
    const op = { ...OBFVG_DEFAULTS, ...p, xBank: p['initialCapital'], ...(asset.fees ? { xFeePct: asset.fees.takerPct, xMakerPct: asset.fees.makerPct } : {}) } as ObFvgParams;
    const { htfTf } = mtfNames(op, tf);
    const { eng, feed } = makeFeed(op, tf, asset.tick, asset.bars as ObKline[], (asset.series ?? {}) as Record<string, ObKline[]>, htfTf, pool);
    pool.register(eng.lots);
    return new LotsAssetEngine(eng, feed, op);
  },
};

export const PORTFOLIO_STRATEGIES: Readonly<Record<string, PortfolioStrategy>> = { [glPortfolio.id]: glPortfolio, [obsPortfolio.id]: obsPortfolio };
export const getPortfolioStrategy = (id: string): PortfolioStrategy => {
  const s = PORTFOLIO_STRATEGIES[id]; if (!s) throw new BadRequestError(`Estratégia desconhecida: ${id} (disponíveis: ${Object.keys(PORTFOLIO_STRATEGIES).join(', ')})`);
  return s;
};
