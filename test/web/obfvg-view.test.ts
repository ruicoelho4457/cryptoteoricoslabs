import { describe, expect, it } from 'vitest';
import type { ObFvgResult } from '../../src/indicators/obfvg/service.ts';
import type { PanelSnapshot } from '../../src/indicators/obfvg/snapshot.ts';
import { computeQuery, signalLabel } from '../../web/src/ind-obfvg.ts';
import { signalsCsv } from '../../web/src/obfvg-panel.ts';
import { renderLegend, renderPortfolio, renderSignals } from '../../web/src/obfvg-view.ts';

const panel: PanelSnapshot = {
  asOf: 1,
  state: { regime: 1, volExp: 1.31, revBlocked: true, htfTf: '1w', equilibriumPct: 40, signals: { inWindow: 11, window: 300, raw: 12, minQuality: 50 }, last: { type: 'SUPER BUY · clímax', e: 100, sl: 90, tp: 130, rr: 3 }, fuel: { ratio: 0.58, spentFrac: 0.4, spent: false, filter: false } },
  efficacy: {
    trackTargetR: 1.5, trackBars: 20, fillBars: 10, stops: [{ label: 'x1', w: 41, l: 61, pct: 40.2 }, { label: 'x1,5', w: 30, l: 48, pct: 38.5 }, { label: 'x2', w: 25, l: 32, pct: 43.9 }], mae: 0.39, mfe: null,
    families: [{ name: 'CONT', n: 30, w: 8, l: 17, x: 5, u: 0, open: 0, excl: 0, pct: 32 }, { name: 'SUPER BUY', n: 19, w: 10, l: 3, x: 6, u: 0, open: 0, excl: 0, pct: 76.9 }],
    emitted: [{ name: 'A fecho total', n: 132, w: 41, l: 61, x: 30, u: 0, pending: 0, open: 0, nf: 0, excl: 0, pct: 40.2 },
      { name: 'A stop x1,5', n: 132, w: 30, l: 48, x: 54, u: 0, pending: 0, open: 0, nf: 0, excl: 0, pct: 38.5 },
      { name: 'A stop x2', n: 132, w: 25, l: 32, x: 75, u: 0, pending: 0, open: 0, nf: 0, excl: 0, pct: 43.9 },
      { name: 'B afinada real', n: 132, w: 7, l: 9, x: 2, u: 4, pending: 0, open: 0, nf: 18, excl: 91, pct: 43.8 },
      { name: 'A emparelhada B', n: 41, w: 15, l: 14, x: 12, u: 0, pending: 0, open: 0, nf: 0, excl: 0, pct: 51.7 },
      { name: 'B emparelhada A', n: 41, w: 7, l: 9, x: 2, u: 4, pending: 0, open: 0, nf: 18, excl: 0, pct: 43.8 }],
    exclusions: { noRef: 91, invalidRef: 0, pairExcluded: 91, bFills: 22, emitted: 132, auxConflicts: 0 },
  },
  portfolio: {
    sim: { eur: 1000, from: Date.UTC(2025, 0, 1), fee: 0.055, pct: 25, A: { total: 357.4, trades: 5, dir: -1 }, B: { total: -12.1, trades: 5, dir: 0 } },
    lots: { enabled: true, mode: '2 — Sem parcial', bank: 10000, budget: 1000, closed: 19, wins: 12, losses: 7, neutral: 0, winRate: 63.157, equity: 11320.36, pnl: 1320.36, pnlPct: 13.2036, realized: 1320.36, openPnl: 0, openLots: 0, cash: 11320.36, maxDD: 3.79, fees: 78.65, rejected: 0, pending: false },
  },
};
const res = { instrument: 'binance:spot:BTC/USDT', timeframe: '1d', range: { from: 0, to: 1, bars: 3370, requested: 'max', complete: true }, panel, signals: [
  { t: Date.UTC(2026, 1, 1), barIndex: 1, dir: 1, type: 2, name: 'SUPER BUY', source: 'clímax', star: true, quality: 90, score: 4, close: 100, e: 100, sl: 90, tp: 130, rr: 3, planOk: true, hasRef: false, regime: 0, outcomeA: 'W', outcomeB: null },
  { t: Date.UTC(2026, 2, 1), barIndex: 2, dir: -1, type: 2, name: 'SUPER SELL<x>', source: '', star: false, quality: 90, score: 2, close: 100, e: NaN, sl: NaN, tp: NaN, rr: NaN, planOk: false, hasRef: false, regime: 0, outcomeA: 'open', outcomeB: 'NF' },
] } as unknown as ObFvgResult;

describe('OB/FVG · renders do painel', () => {
  it('Carteira: os números do resumo do TradingView', () => {
    const h = renderPortfolio(panel, 'USDT');
    for (const t of ['63,2%', '12 / 7', '10 000,00 / 1000,00 USDT', '11 320,36', '+1320,36', '3,79% / 78,65', 'Modo A', '+357,40', 'short']) expect(h.replace(/[\u00a0\u202f]/g, ' ')).toContain(t);
  });
  it('Sinais: tabela com resultado, valores desconhecidos em «—» e HTML escapado', () => {
    const h = renderSignals(res, 2);
    expect(h).toContain('SUPER BUY'); expect(h).toContain('TP'); expect(h).toContain('não preenchido'); expect(h).toContain('SUPER SELL&lt;x&gt;'); expect(h).not.toContain('<x>'); expect(h).not.toMatch(/NaN/);
  });
  it('CSV dos sinais e legenda', () => {
    const csv = signalsCsv(res); expect(csv.split('\n')[0]).toContain('outcome_A'); expect(csv.trim().split('\n')).toHaveLength(3);
    expect(renderLegend(true)).toContain('1H–4H');
  });
  it('etiquetas das setas e a query só leva o que difere dos valores por omissão', () => {
    expect(signalLabel(res.signals[0]!)).toBe('🚀 SUPER BUY ★'); expect(signalLabel(res.signals[1]!)).toBe('💥 SUPER SELL');
    expect(computeQuery({ minQuality: 50, trackTargetR: 2, plotOB: true, history: 'max' })).toBe('{"trackTargetR":2}');
  });
});
