import type { Kline as EngKline } from '../../indicators/obfvg/engine.ts';
import { ST_COLUMNS } from '../../indicators/obfvg/columns.ts';
import type { LotsSim, LotTrade } from '../../indicators/obfvg/lots.ts';
import type { ObFvgParams } from '../../indicators/obfvg/params.ts';
import type { Trade } from '../broker.ts';
import type { BrokerView, ChartBg, ChartLabel, ChartLine, IndicatorValue, PendingOrders, RunInput, RunOutput, StrategyRunner } from '../types.ts';
import { obsDef, splitObsParams } from './def.ts';
import { makeFeed, mtfNames, mtfPlan } from './mtf-plan.ts';

const price = (x: number): number => Number(x.toPrecision(14));
export const OBS_ENTRY = 'SUPER BUY';
/** Operação do relatório a partir de um lote fechado. */
export const lotToTrade = (t: LotTrade, id: number): Trade => ({
  id, entryT: t.entryT, entryPrice: t.entryPrice, entryComment: OBS_ENTRY, entryAlert: '', exitT: t.exitT, exitPrice: t.exitPrice, exitComment: t.exitComment, exitAlert: '',
  qty: t.qty, entryCommission: t.entryCommission, exitCommission: t.exitCommission, gross: t.gross, net: t.net, bars: t.bars,
});

/** Os lotes vistos como um «broker» para o relatório: as operações são os lotes fechados; a posição aberta junta os lotes que ainda estão abertos. */
class LotsBroker implements BrokerView {
  readonly hasStop = false; readonly stopPrice = NaN;
  constructor(private readonly lots: LotsSim, readonly trades: Trade[], private readonly openPnl: number) {}
  get commissionsPaid(): number { return this.lots.paidFees; }
  get positionSize(): number { return this.lots.lots.reduce((a, q) => a + q.qty * q.remain, 0); }
  get openEntry(): { t: number; price: number; comment: string } | null {
    const l = this.lots.lots; if (!l.length) return null;
    const w = l.reduce((a, q) => a + q.qty * q.remain, 0) || 1;
    return { t: Math.min(...l.map((q) => q.entryT)), price: l.reduce((a, q) => a + q.entry * q.qty * q.remain, 0) / w, comment: `${l.length} lote${l.length > 1 ? 's' : ''}` };
  }
  openProfit(): number { return this.openPnl; }
}

const REASONS: Record<string, string> = {
  SL: 'Stop (SL)', 'SL gap': 'Stop com gap (abriu abaixo do stop)', BE: 'Break-even depois do TP', 'BE gap': 'Break-even com gap', EMA: '2.º fecho abaixo da EMA rápida', TP50: 'TP (50 %)', LIQ: 'Liquidação (equity abaixo da margem de manutenção)', VENC: 'Vencimento do contrato (liquidado ao último fecho)',
};
export const OBS_EXIT_REASONS: Readonly<Record<string, string>> = (() => {
  const o: Record<string, string> = {}; for (const [k, v] of Object.entries(REASONS)) { o[k] = v; if (k !== 'TP50') o[`TP50 + ${k}`] = `50 % no TP, depois: ${v}`; } return o;
})();
const CSV: Array<[string, string]> = ST_COLUMNS.map(([name, key]) => [name, key]);

export const obsRunner: StrategyRunner = {
  def: obsDef,
  split: (all) => splitObsParams(all) as unknown as { compute: Record<string, unknown>; view: Record<string, unknown> },
  prepare: (compute, tf, exTfs) => { const plan = mtfPlan(compute as ObFvgParams, tf, exTfs); return { series: plan.series, notes: plan.notes }; },
  run({ bars, params, tick, tf, series }: RunInput): RunOutput {
    const { compute: p } = splitObsParams(params);
    const { htfTf, ltfTf } = mtfNames(p, tf);
    const { eng, feed } = makeFeed(p, tf, tick, bars as EngKline[], (series ?? {}) as Record<string, EngKline[]>, htfTf);
    for (const k of bars) { const f = feed(k); eng.step(k, f.ltf, f.htf); }
    const lots = eng.lots; const last = bars.at(-1)!; const lastRec = eng.recs.at(-1)!;
    const trades = lots.closedLots.map((t, i) => lotToTrade(t, i + 1));
    const equity = eng.recs.map((r) => { const e = r['exEquity']; return e === undefined || Number.isNaN(e) ? p.xBank : e; });
    const openPnl = (equity.at(-1) ?? p.xBank) - p.xBank - trades.reduce((a, t) => a + t.net, 0);

    const labels: ChartLabel[] = [];
    for (const s of eng.signals) {
      if (s.type !== 2) continue;
      labels.push(s.dir === 1
        ? { t: s.t, text: s.star ? 'SUPER BUY ★' : 'SUPER BUY', below: true, color: s.star ? '#FFD700' : '#00FFA3', textColor: '#000000', show: 'showSigLabel' }
        : { t: s.t, text: 'SUPER SELL', below: false, color: '#FF2D95', textColor: '#000000', show: 'showSigLabel' });
    }
    const MARK: Record<string, string> = { 'tp-parcial': 'TP 50%', 'saida-ema': 'SAÍDA EMA', 'saida-sl': 'SAÍDA SL' }; const seen = new Set<string>();
    for (const e of lots.events) {
      const text = MARK[e.kind]; if (!text || seen.has(`${e.t}|${text}`)) continue; seen.add(`${e.t}|${text}`);
      labels.push({ t: e.t, text, below: false, color: '#FF9800', textColor: '#000000', show: 'xMarksOn' });
    }
    const line = (id: string, name: string, color: string, width: number, key: 'emaFast' | 'emaSlow'): ChartLine => ({ id, name, color, width, show: null, points: eng.recs.filter((r) => !Number.isNaN(r[key])).map((r): [number, number] => [r.t, price(r[key])]) });
    const lines: ChartLine[] = [line('emaFast', `EMA ${p.emaFastLength}`, '#26A69A', 1, 'emaFast'), line('emaSlow', `EMA ${p.emaSlowLength}`, '#EF5350', 1.5, 'emaSlow')];
    const background: ChartBg[] = eng.recs.filter((r) => r['regime'] !== 0).map((r): ChartBg => ({ t: r.t, color: r['regime'] === 1 ? 'rgba(0,230,118,0.10)' : 'rgba(255,23,68,0.10)', show: null }));
    const indicators: IndicatorValue[] = [
      { label: 'Lotes abertos', value: lots.lots.length, digits: 0 }, { label: 'Caixa livre', value: lots.cash, digits: 2 }, { label: 'Regime (1 alta · −1 baixa)', value: lastRec['regime'] ?? null, digits: 0 },
      { label: 'Qualidade (compra)', value: lastRec['qualityBuy'] ?? null, digits: 0 }, { label: 'Sinais na janela', value: lastRec['sigCnt'] ?? null, digits: 0 },
    ];
    const queued = lots.lots.filter((q) => q.xQueued).length;
    const pending: PendingOrders = {
      buy: lots.pending ? { label: 'SUPER BUY (novo lote à abertura)', qty: p.xBudget / (last.c * (1 + p.xFeePct / 100)), cash: p.xBudget, message: null } : null,
      sell: queued ? { label: `SAÍDA EMA (${queued} lote${queued > 1 ? 's' : ''} à abertura)`, message: null } : null, stop: null,
    };
    const warnings: string[] = [];
    if (!p.xEnabled) warnings.push('A gestão das saídas long está desligada: não há lotes nem operações.');
    return {
      broker: new LotsBroker(lots, trades, openPnl), equity, initialCapital: p.xBank, labels, lines, background, indicators, pending, warnings, exitReasons: { ...OBS_EXIT_REASONS },
      meta: `HTF ${htfTf ?? 'desligado'} · LTF ${ltfTf ?? 'aprox. geométrica'}`, csvColumns: CSV, rows: eng.recs as unknown as Array<Record<string, number>>,
    };
  },
};
