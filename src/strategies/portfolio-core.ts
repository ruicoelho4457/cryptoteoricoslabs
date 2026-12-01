/**
 * Carteira genérica: QUALQUER estratégia corre em vários ativos sobre UM saldo comum, com várias posições abertas ao mesmo tempo.
 * A cada dia (ordem dos instantes das velas):
 *  0) `precompute`: o que não depende do saldo (por exemplo o motor do indicador);
 *  1) `openSells` — vendas devidas à abertura (libertam saldo) → 2) `openBuys` — compras à abertura, pela ordem da lista; uma compra sem saldo ou acima dos limites
 *     opcionais é recusada e fica registada → 3) `intrabar` — stops e alvos dentro da vela (cada fase corre em TODOS os ativos antes da seguinte);
 *  4) marca-se a carteira: `equity = saldo livre + posições ao fecho` (o lucro realizado já está no saldo, por isso conta para dimensionar);
 *  5) `close`: o script de cada ativo corre ao fecho, dimensionado pela equity da carteira.
 * Uma carteira de UM ativo dá exatamente o back-test desse ativo (é o teste principal).
 */
import { SharedPool, type PoolMember, type Rejection, type Trade } from './broker.ts';
import { summarize, type Summary } from './summary.ts';
import type { Kline, SeriesNeed } from './types.ts';
import type { ParamSpec } from '../indicators/types.ts';

/** `fees`: taxas (%) de tabela da exchange para este ativo, quando a exchange as dá e o utilizador as escolheu (senão as manuais). */
export interface PortfolioAsset { key: string; ticker: string; bars: Kline[]; tick: number; amountStep: number | null; series?: Record<string, Kline[]>; fees?: { makerPct: number; takerPct: number } }
export interface OpenPosition { entryT: number; entryPrice: number; entryComment: string; qty: number; value: number; unrealized: number }
export interface AssetReport {
  trades: Trade[]; rejections: Rejection[]; commissionsPaid: number; open: OpenPosition[]; pending: Array<{ label: string; qty: number }>;
}
/** O cálculo de UM ativo dentro da carteira, em fases (ver acima). */
export interface AssetEngine {
  precompute?(bar: Kline): void;
  openSells(bar: Kline): void;
  openBuys(bar: Kline): void;
  intrabar(bar: Kline): void;
  /** Fecho de hoje: marca as posições (para a equity da carteira). */
  mark(bar: Kline): void;
  close(bar: Kline): void;
  /** Contadores de sinais por chave (ver `PortfolioStrategy.signalLabels`). */
  signals(): Record<string, number>;
  report(last: Kline | undefined): AssetReport;
  readonly member: PoolMember;
}
/** Liga uma estratégia à carteira. O resto (saldo, ordem das fases, limites, resumo) é comum a todas. */
export interface PortfolioStrategy {
  readonly id: string;
  readonly name: string;
  /** Contadores de sinais mostrados por ativo: [chave, etiqueta]. */
  readonly signalLabels: ReadonlyArray<readonly [string, string]>;
  /** Velas fechadas mínimas por ativo (menos: o ativo é ignorado com aviso). */
  readonly minBars: number;
  /** Motivo legível por comentário de saída. */
  readonly exitReasons: Readonly<Record<string, string>>;
  /** Mensagem de erro se o timeframe não serve (ou null). */
  checkTimeframe(tf: string): string | null;
  /** Instrumento de contexto (p. ex. o BTC) de que o cálculo precisa, no mesmo timeframe. */
  context?(p: Record<string, any>, tf: string): { instrument: string } | null;
  /** Séries de outros timeframes do mesmo ativo (por ativo). Pode lançar `BadRequestError`. */
  prepare?(p: Record<string, any>, tf: string, exchangeTimeframes: readonly string[]): { series: SeriesNeed[]; notes: string[] };
  /** Parâmetros que abrem a janela de datas PRÓPRIA da estratégia (a carteira tem o seu período, igual para todas): o serviço funde-os nos parâmetros. */
  readonly openWindow: Readonly<Record<string, unknown>>;
  /** Traduz os parâmetros comuns da carteira (tamanho da entrada, custos) para os da estratégia. */
  fromCommon(c: Record<string, any>): Record<string, unknown>;
  create(asset: PortfolioAsset, p: Record<string, any>, tf: string, pool: SharedPool, context: Kline[] | null): AssetEngine;
}

/** `periodFrom` / `periodTo` (ms): período da simulação; sem eles, todo o histórico. */
export interface CommonPortfolioParams {
  initialCapital: number; maxPositions: number; maxInvestedPct: number; periodFrom?: number; periodTo?: number; leverage?: number; financingPctYear?: number;
  /** Exposição máxima por ativo e reserva mínima (% da equity), reinvestimento, margem isolada/cruzada e funding (% por 8 h): ver `PoolOptions`. */
  maxPerAssetPct?: number; reservePct?: number; reinvest?: boolean; marginMode?: string; fundingPct8h?: number;
  /** «Futuros»: no fim da última vela de um contrato (vencimento) as posições abertas liquidam-se ao último fecho. */
  market?: string;
}
/** Taxa de liquidação (% do valor vendido à força) quando a equity cai abaixo da margem de manutenção. */
export const LIQUIDATION_FEE_PCT = 1;
export interface PortfolioTrade extends Trade { asset: string }
export interface PortfolioRejection extends Rejection { asset: string }
export interface AssetResult {
  key: string; ticker: string; bars: number; from: number; to: number; trades: number; wins: number; losses: number; netProfit: number; rejected: number; open: boolean; signals: Record<string, number>;
}
export interface PortfolioOut {
  assets: AssetResult[]; trades: PortfolioTrade[]; rejections: PortfolioRejection[];
  /** Uma entrada por dia da carteira. */
  days: Array<{ t: number; equity: number; cash: number; positions: number; invested: number; debt: number }>;
  open: Array<OpenPosition & { asset: string }>;
  pending: Array<{ asset: string; label: string; qty: number }>;
  summary: Summary; maxPositions: number; avgInvestedPct: number; maxInvestedPct: number; commissionsPaid: number;
  /** Alavancagem: juro acrescentado à dívida e número de liquidações (0 em spot). */
  interestPaid: number; liquidations: number;
  /** A banca rebentou: a equity chegou a zero ou menos neste dia; a simulação terminou aqui (null = não rebentou). */
  ruin: { t: number; equity: number } | null;
}

export function simulatePortfolioWith(strategy: PortfolioStrategy, assets: PortfolioAsset[], context: Kline[] | null, p: Record<string, any> & CommonPortfolioParams, tf: string): PortfolioOut {
  const from = p.periodFrom ?? -Infinity; const to = p.periodTo ?? Infinity;
  const pool = new SharedPool(p.initialCapital, p.maxPositions, p.maxInvestedPct, from, p.leverage ?? 1, p.financingPctYear ?? 0,
    { maxPerAssetPct: p.maxPerAssetPct, reservePct: p.reservePct, reinvest: p.reinvest, marginMode: p.marginMode, fundingPct8h: p.fundingPct8h });
  const engines = assets.map((a) => strategy.create(a, p, tf, pool, context));
  const next = assets.map(() => 0);
  // os indicadores correm desde a 1.ª vela (aquecimento); a banca só opera de `from` a `to` e a simulação pára no fecho de `to`
  const times = [...new Set(assets.flatMap((a) => a.bars.map((b) => b.t)))].filter((t) => t <= to).sort((x, y) => x - y);
  const days: PortfolioOut['days'] = [];
  const lastBar: Array<Kline | undefined> = assets.map(() => undefined); let sigBase: Array<Record<string, number>> | null = null;
  let prevT: number | undefined; let ruin: PortfolioOut['ruin'] = null;
  const lastT = assets.map((a) => a.bars.at(-1)?.t ?? -Infinity); const settled = assets.map(() => false); const endT = times.at(-1) ?? -Infinity;
  for (const t of times) {
    pool.accrue(prevT === undefined ? 0 : t - prevT); prevT = t;   // juro da dívida (só com alavancagem) desde a vela anterior
    if (p.market === 'Futuros') {   // vencimento: o contrato deixou de ter velas, as posições liquidam-se ao último fecho dele
      assets.forEach((_a, k) => { if (!settled[k] && lastT[k]! < t && lastT[k]! < endT) { settled[k] = true; if (engines[k]!.member.openCount() > 0) engines[k]!.member.liquidate(lastT[k]!, 0, 'VENCIMENTO'); } });
    }
    if (sigBase === null && t >= from) sigBase = engines.map((e) => ({ ...e.signals() }));   // só se contam os sinais do período
    const present: number[] = [];
    assets.forEach((a, k) => { if (a.bars[next[k]!]?.t === t) present.push(k); });
    const bar = (k: number): Kline => assets[k]!.bars[next[k]!]!;
    for (const k of present) engines[k]!.precompute?.(bar(k));
    for (const k of present) engines[k]!.openSells(bar(k));
    for (const k of present) engines[k]!.openBuys(bar(k));
    for (const k of present) engines[k]!.intrabar(bar(k));
    // marca a carteira (as posições dos ativos sem vela hoje ficam no último fecho)
    for (const k of present) engines[k]!.mark(bar(k));
    pool.mark();
    if (pool.needsLiquidation()) { pool.liquidateAll(t, LIQUIDATION_FEE_PCT); pool.mark(); }
    else if (pool.liquidateIsolated(t, LIQUIDATION_FEE_PCT) > 0) pool.mark();   // margem isolada: cada posição responde só pela sua margem   // equity abaixo da margem de manutenção: vende-se tudo ao fecho
    if (pool.equityAtClose <= 0) {   // a banca rebentou: vende-se o que resta, regista-se o dia e a simulação termina aqui
      if (pool.openCount() > 0) { pool.liquidateAll(t, LIQUIDATION_FEE_PCT); pool.mark(); }
      ruin = { t, equity: pool.equityAtClose }; for (const k of present) lastBar[k] = bar(k);
      if (t >= from) days.push({ t, equity: pool.equityAtClose, cash: pool.cash, positions: pool.openCount(), invested: pool.invested(), debt: pool.debt() });
      break;
    }
    for (const k of present) { engines[k]!.close(bar(k)); lastBar[k] = bar(k); next[k]!++; }
    if (t >= from) days.push({ t, equity: pool.equityAtClose, cash: pool.cash, positions: pool.openCount(), invested: pool.invested(), debt: pool.debt() });
  }
  const trades: PortfolioTrade[] = []; const rejections: PortfolioRejection[] = []; const results: AssetResult[] = [];
  const open: PortfolioOut['open'] = []; const pending: PortfolioOut['pending'] = []; let commissionsPaid = 0;
  assets.forEach((a, k) => {
    const last = lastBar[k]; const rep = engines[k]!.report(last);   // a última vela PROCESSADA (a do fim do período, se o há)
    const base = sigBase?.[k] ?? {}; const sigs = engines[k]!.signals(); const inPeriod: Record<string, number> = {}; for (const key of Object.keys(sigs)) inPeriod[key] = sigs[key]! - (base[key] ?? 0);
    for (const tr of rep.trades) trades.push({ ...tr, asset: a.key });
    for (const r of rep.rejections) rejections.push({ ...r, asset: a.key });
    for (const o of rep.open) open.push({ ...o, asset: a.key });
    for (const q of rep.pending) pending.push({ asset: a.key, ...q });
    commissionsPaid += rep.commissionsPaid;
    results.push({
      key: a.key, ticker: a.ticker, bars: a.bars.length, from: a.bars[0]?.t ?? NaN, to: last?.t ?? NaN, trades: rep.trades.length, wins: rep.trades.filter((x) => x.net > 0).length, losses: rep.trades.filter((x) => x.net < 0).length,
      netProfit: rep.trades.reduce((s, x) => s + x.net, 0), rejected: rep.rejections.length, open: rep.open.length > 0, signals: inPeriod,
    });
  });
  trades.sort((x, y) => x.exitT - y.exitT || x.entryT - y.entryT || (x.asset < y.asset ? -1 : 1));
  rejections.sort((x, y) => x.t - y.t);
  const openProfit = open.reduce((s, x) => s + x.unrealized, 0);
  const summary = summarize(trades, days.map((d) => d.equity), p.initialCapital, commissionsPaid, openProfit, 0, 0);
  const frac = days.filter((d) => d.equity > 0).map((d) => (100 * d.invested) / d.equity);
  return { assets: results, trades, rejections, days, open, pending, summary, maxPositions: Math.max(0, ...days.map((d) => d.positions)), avgInvestedPct: frac.length ? frac.reduce((a, b) => a + b, 0) / frac.length : 0, maxInvestedPct: Math.max(0, ...frac), commissionsPaid, interestPaid: pool.interestTotal, liquidations: pool.liquidations, ruin };
}
export type { ParamSpec };
