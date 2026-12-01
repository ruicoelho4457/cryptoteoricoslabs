/** Modelo de dados do painel do indicador (os números das três tabelas do Pine, sem formatação): serve a interface e o MCP. */
import type { ObFvgEngine } from './engine.ts';
import { na } from './pine.ts';

export interface Pct { w: number; l: number; pct: number | null }
const pctOf = (w: number, l: number): number | null => (w + l > 0 ? (100 * w) / (w + l) : null);

export interface FamilyRow extends Pct { name: string; n: number; x: number; u: number; open: number; excl: number }
export interface EmittedRow extends Pct { name: string; n: number; x: number; u: number; pending: number; open: number; nf: number; excl: number }

export interface PanelSnapshot {
  asOf: number;
  state: {
    regime: 1 | -1 | 0; volExp: number; revBlocked: boolean; htfTf: string; equilibriumPct: number;
    signals: { inWindow: number; window: number; raw: number; minQuality: number };
    last: { type: string; e: number | null; sl: number | null; tp: number | null; rr: number | null } | null;
    fuel: { ratio: number | null; spentFrac: number; spent: boolean | null; filter: boolean };
  };
  efficacy: {
    trackTargetR: number; trackBars: number; fillBars: number;
    stops: Array<Pct & { label: string }>; mae: number | null; mfe: number | null;
    families: FamilyRow[]; emitted: EmittedRow[];
    exclusions: { noRef: number; invalidRef: number; pairExcluded: number; bFills: number; emitted: number; auxConflicts: number };
  };
  portfolio: {
    sim: { eur: number; from: number | null; fee: number; pct: number; A: { total: number; trades: number; dir: number }; B: { total: number; trades: number; dir: number } };
    lots: {
      enabled: boolean; mode: string; bank: number; budget: number; closed: number; wins: number; losses: number; neutral: number; winRate: number | null;
      equity: number; pnl: number; pnlPct: number; realized: number; openPnl: number; openLots: number; cash: number; maxDD: number; fees: number; rejected: number; pending: boolean;
    };
  };
}

export function panelSnapshot(e: ObFvgEngine, htfTf: string): PanelSnapshot {
  const p = e.p; const last = e.recs.at(-1)!; const m = e.measure;
  const fam = (name: string, qb: number): FamilyRow => {
    const open = e.pQueue.filter((q) => q.qb === qb || (qb === 2 && q.qb === 4)).length;
    return { name, n: e.qbN[qb]!, w: e.qbW[qb]!, l: e.qbL[qb]!, x: e.qbX[qb]!, u: e.qbU[qb]!, open, excl: e.qbReject[qb]!, pct: pctOf(e.qbW[qb]!, e.qbL[qb]!) };
  };
  const emit = (name: string, k: number): EmittedRow => ({ name, n: m.mN[k]!, w: m.mW[k]!, l: m.mL[k]!, x: m.mX[k]!, u: m.mU[k]!, pending: m.pending(k, true), open: m.pending(k, false), nf: m.mNF[k]!, excl: m.mReject[k]!, pct: pctOf(m.mW[k]!, m.mL[k]!) });
  const x = e.lots; const fuelRatio = last['fuelRatio']!;
  const val = x.valuation(e.hc.at(0)); const equity = x.cash + val.value;
  const regime = last['regime'] as 1 | -1 | 0;
  return {
    asOf: last.t,
    state: {
      regime, volExp: last['volExp']!, revBlocked: p.blockRevTrend && regime !== 0, htfTf, equilibriumPct: 100 / (1 + p.trackTargetR),
      signals: { inWindow: last['sigCnt']!, window: p.cntBars, raw: last['rawCnt']!, minQuality: p.minQuality },
      last: e.signals.length ? { type: e.lastTy, e: na(e.lastE) ? null : e.lastE, sl: na(e.lastSL) ? null : e.lastSL, tp: na(e.lastTP) ? null : e.lastTP, rr: na(e.lastRR) ? null : e.lastRR } : null,
      fuel: { ratio: na(fuelRatio) ? null : fuelRatio, spentFrac: p.liqSpentFrac, spent: na(fuelRatio) ? null : fuelRatio <= p.liqSpentFrac, filter: p.useLiqTop },
    },
    efficacy: {
      trackTargetR: p.trackTargetR, trackBars: p.trackBars, fillBars: p.fillBars,
      stops: [['x1', 0], ['x1,5', 1], ['x2', 2]].map(([label, k]) => ({ label: label as string, w: m.mW[k as number]!, l: m.mL[k as number]!, pct: pctOf(m.mW[k as number]!, m.mL[k as number]!) })),
      mae: m.maeWinN > 0 ? m.maeWinSum / m.maeWinN : null, mfe: m.mfeLosN > 0 ? m.mfeLosSum / m.mfeLosN : null,
      families: [fam('CONT', 0), fam('REV', 1), fam('SUPER BUY', 2), fam('SUPER SELL', 3), fam('★ SB', 4)],
      emitted: [emit('A fecho total', 0), emit('A stop x1,5', 1), emit('A stop x2', 2), emit('B afinada real', 3), emit('A emparelhada B', 4), emit('B emparelhada A', 5)],
      exclusions: { noRef: m.mNoRef, invalidRef: m.mInvalidRef, pairExcluded: m.mPairExcluded, bFills: m.mFilled[3]!, emitted: m.mEmitted, auxConflicts: e.pAuxConflicts },
    },
    portfolio: {
      sim: {
        eur: p.simEur, from: na(e.sim.simHistoryStart) ? null : e.sim.simHistoryStart, fee: p.simFee, pct: p.simPct,
        A: { total: last['simA']!, trades: e.sim.aTrades + (e.sim.aDir !== 0 ? 1 : 0), dir: e.sim.aDir }, B: { total: last['simB']!, trades: e.sim.bTrades + (e.sim.bDir !== 0 ? 1 : 0), dir: e.sim.bDir },
      },
      lots: {
        enabled: p.xEnabled, mode: p.xMode, bank: p.xBank, budget: p.xBudget, closed: x.closed, wins: x.wins, losses: x.losses, neutral: x.closed - x.wins - x.losses,
        winRate: x.closed > 0 ? (100 * x.wins) / x.closed : null, equity, pnl: equity - p.xBank, pnlPct: (100 * (equity - p.xBank)) / p.xBank,
        realized: x.realized, openPnl: val.value - val.basis, openLots: x.lots.length, cash: x.cash, maxDD: x.maxDD, fees: x.paidFees, rejected: x.rejected, pending: x.pending,
      },
    },
  };
}
