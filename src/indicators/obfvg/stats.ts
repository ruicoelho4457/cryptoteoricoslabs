/**
 * Estatística de eficácia do painel técnico (Pine secções 14.3, 23c «MEASURE_V1462» e simulação A/B): barreiras dos sinais emitidos,
 * resolvidas vela a vela. NÃO são execução real; a legenda de cada número vem do próprio painel do Pine.
 * Estados exclusivos de cada ensaio: 0 aberto · 1 TP · 2 SL · 3 ambíguo · 4 expirado · 5 não preenchido.
 */
import { NA, na } from './pine.ts';

export const mEligible = (born: number, bi: number, validity: number): boolean => bi > born && bi - born <= validity;
export const mTouch = (d: number, e: number, h: number, l: number): boolean => (d === 1 && l <= e) || (d === -1 && h >= e);
export const mAge = (bi: number, fill: number): number => bi - fill + 1;
export const mFillPrice = (d: number, e: number, o: number): number => (d === 1 && o < e ? o : d === -1 && o > e ? o : e);
/** `f_mResolve`: a abertura é observável antes dos extremos; num fill intrabar o TP pode ter precedido a entrada. */
export function mResolve(d: number, s: number, t: number, o: number, h: number, l: number, c: number, intrabarFill: boolean): number {
  const hitS = (d === 1 && l <= s) || (d === -1 && h >= s); const hitT = (d === 1 && h >= t) || (d === -1 && l <= t);
  const openS = (d === 1 && o <= s) || (d === -1 && o >= s); const openT = (d === 1 && o >= t) || (d === -1 && o <= t);
  const closeT = (d === 1 && c >= t) || (d === -1 && c <= t);
  if (!intrabarFill && openS) return 2;
  if (!intrabarFill && openT) return 1;
  if (intrabarFill && hitT && !hitS && closeT) return 1;
  if (hitT && (hitS || intrabarFill)) return 3;
  if (hitS) return 2;
  if (hitT) return 1;
  return 0;
}
export const mGeometry = (d: number, e: number, s: number, t: number): boolean =>
  !na(e) && !na(s) && !na(t) && e > 0 && s > 0 && t > 0 && ((d === 1 && s < e && e < t) || (d === -1 && t < e && e < s));

export interface Trial { id: number; kind: number; d: number; e: number; s: number; t: number; born: number; fill: number; fillPx: number; mae: number; mfe: number; paired: boolean }

export interface MeasureInput {
  barIndex: number; time: number; o: number; h: number; l: number; c: number;
  buyOk: boolean; sellOk: boolean; stopLong: number; stopShort: number;
  sigE: number; sigSL: number; sigPlanOk: boolean; sigHasRef: boolean; sigDir: number;
}
export interface MeasureParams { trackTargetR: number; trackBars: number; fillBars: number }

/** kind 0 A fecho total · 1 stop ×1,5 · 2 stop ×2 · 3 B afinada real · 4 A emparelhada · 5 B emparelhada. */
export class Measure {
  readonly orders: Trial[] = [];
  readonly mN = new Array<number>(6).fill(0); readonly mW = new Array<number>(6).fill(0); readonly mL = new Array<number>(6).fill(0);
  readonly mX = new Array<number>(6).fill(0); readonly mU = new Array<number>(6).fill(0); readonly mNF = new Array<number>(6).fill(0);
  readonly mReject = new Array<number>(6).fill(0); readonly mFilled = new Array<number>(6).fill(0);
  mNoRef = 0; mInvalidRef = 0; mPairExcluded = 0; mEmitted = 0;
  maeWinSum = 0; maeWinN = 0; mfeLosSum = 0; mfeLosN = 0;
  /** Resultado final de cada ensaio por sinal (id = abertura da vela do sinal): `outcomes.get(id)[kind]` = estado 1..5 (0 = ainda aberto). */
  readonly outcomes = new Map<number, number[]>();
  /** Preenchimentos desta vela (id, preço planeado, preço simulado), para marcar no gráfico. */
  fills: Array<{ id: number; planned: number; px: number }> = [];
  constructor(private readonly p: MeasureParams) {}

  step(x: MeasureInput): void {
    const { p } = this; this.fills = [];
    const bi = x.barIndex;
    for (let i = this.orders.length - 1; i >= 0; i--) {
      const q = this.orders[i]!;
      const age = bi - q.born; let mState = 0; let justFilled = false;
      if (q.fill < 0) {
        if (mEligible(q.born, bi, p.fillBars) && mTouch(q.d, q.e, x.h, x.l)) {
          q.fill = bi; q.fillPx = mFillPrice(q.d, q.e, x.o); justFilled = true;
          this.mFilled[q.kind]!++; if (q.paired) this.mFilled[5]!++;
          this.fills.push({ id: q.id, planned: q.e, px: q.fillPx });
        } else if (age >= p.fillBars) mState = 5;
      }
      if (q.fill >= 0 && age > 0 && mState === 0) {
        const intrabarFill = justFilled && ((q.d === 1 && x.o > q.e) || (q.d === -1 && x.o < q.e));
        mState = mResolve(q.d, q.s, q.t, x.o, x.h, x.l, x.c, intrabarFill);
        if (q.kind === 0) {
          const rk = Math.abs(q.e - q.s);
          q.mae = Math.max(q.mae, Math.max(0.0, (q.d === 1 ? q.e - x.l : x.h - q.e) / rk));
          q.mfe = Math.max(q.mfe, Math.max(0.0, (q.d === 1 ? x.h - q.e : q.e - x.l) / rk));
        }
        const expired = q.kind === 3 ? mAge(bi, q.fill) >= p.trackBars : age >= p.trackBars;
        if (mState === 0 && expired) mState = 4;
      }
      if (mState !== 0) {
        const bump = (k: number): void => {
          if (mState === 1) this.mW[k]!++; else if (mState === 2) this.mL[k]!++; else if (mState === 3) this.mU[k]!++; else if (mState === 4) this.mX[k]!++; else this.mNF[k]!++;
        };
        if (mState === 1 && q.kind === 0) { this.maeWinSum += q.mae; this.maeWinN++; } else if (mState === 2 && q.kind === 0) { this.mfeLosSum += q.mfe; this.mfeLosN++; }
        bump(q.kind);
        { let a = this.outcomes.get(q.id); if (!a) { a = [0, 0, 0, 0, 0, 0]; this.outcomes.set(q.id, a); } a[q.kind] = mState; }
        if (q.paired) bump(5);
        this.orders.splice(i, 1);
      }
    }
    if (x.buyOk || x.sellOk) {
      this.mEmitted++;
      const d = x.buyOk ? 1 : -1;
      const eA = x.c; const sA = x.buyOk ? x.stopLong : x.stopShort; const rA = Math.abs(eA - sA); const tA = eA + d * p.trackTargetR * rA;
      const okA = mGeometry(d, eA, sA, tA);
      for (let k = 0; k <= 2; k++) {
        this.mN[k]!++;
        const factor = k === 0 ? 1.0 : k === 1 ? 1.5 : 2.0;
        const sk = eA - d * factor * rA; const tk = eA + d * p.trackTargetR * factor * rA;
        if (okA && mGeometry(d, eA, sk, tk)) { this.orders.push({ id: x.time, kind: k, d, e: eA, s: sk, t: tk, born: bi, fill: bi, fillPx: eA, mae: 0, mfe: 0, paired: false }); this.mFilled[k]!++; }
        else this.mReject[k]!++;
      }
      this.mN[3]!++;
      const rB = Math.abs(x.sigE - x.sigSL); const tB = x.sigE + d * p.trackTargetR * rB;
      const okB = x.sigPlanOk && x.sigHasRef && x.sigDir === d && mGeometry(d, x.sigE, x.sigSL, tB);
      if (okB) this.orders.push({ id: x.time, kind: 3, d, e: x.sigE, s: x.sigSL, t: tB, born: bi, fill: -1, fillPx: NA, mae: 0, mfe: 0, paired: okA });
      else { this.mReject[3]!++; if (!x.sigHasRef) this.mNoRef++; else this.mInvalidRef++; }
      if (okA && okB) {
        this.mN[4]!++; this.mN[5]!++; this.mFilled[4]!++;
        this.orders.push({ id: x.time, kind: 4, d, e: eA, s: sA, t: tA, born: bi, fill: bi, fillPx: eA, mae: 0, mfe: 0, paired: false });
      } else this.mPairExcluded++;
    }
  }

  /** Pendentes por tipo: não preenchidos (P) ou abertos (O); `kind === 5` conta também as emparelhadas. */
  pending(kind: number, unfilled: boolean): number {
    let n = 0;
    for (const q of this.orders) if ((q.kind === kind || (kind === 5 && q.paired)) && (q.fill < 0) === unfilled) n++;
    return n;
  }
}

export interface SimParams { simOn: boolean; simFrom: number; simEur: number; simPct: number; simFee: number }

/** Simulação de carteira A (sempre no mercado, inverte no sinal contrário) e B (sai a +simPct % e espera o sinal seguinte). Em moeda de cotação, com comissão. */
export class SimAB {
  aDir = 0; aEnt = NA; aPnl = 0; aTrades = 0;
  bDir = 0; bEnt = NA; bPnl = 0; bTrades = 0;
  simHistoryStart = NA;
  constructor(private readonly p: SimParams) {}
  private pnl(dir: number, ent: number, px: number): number {
    const qty = ent > 0 ? this.p.simEur / ent : 0.0;
    const gross = dir === 1 ? (px - ent) * qty : (ent - px) * qty;
    const fees = ((this.p.simEur + qty * px) * this.p.simFee) / 100.0;
    return gross - fees;
  }
  step(time: number, h: number, l: number, c: number, sbSig: boolean, ssSig: boolean): { aTotal: number; bTotal: number } {
    const p = this.p;
    if (p.simOn && time >= p.simFrom && na(this.simHistoryStart)) this.simHistoryStart = time;
    const inSim = p.simOn && time >= p.simFrom;
    if (inSim && (sbSig || ssSig)) {
      const nd = sbSig ? 1 : -1;
      if (this.aDir !== 0 && this.aDir !== nd) { this.aPnl += this.pnl(this.aDir, this.aEnt, c); this.aTrades++; }
      if (this.aDir !== nd) { this.aDir = nd; this.aEnt = c; }
    }
    if (inSim && this.bDir !== 0) {
      const tgt = this.bDir === 1 ? this.bEnt * (1.0 + p.simPct / 100.0) : this.bEnt * (1.0 - p.simPct / 100.0);
      const hit = this.bDir === 1 ? h >= tgt : l <= tgt;
      if (hit) { this.bPnl += this.pnl(this.bDir, this.bEnt, tgt); this.bTrades++; this.bDir = 0; this.bEnt = NA; }
    }
    if (inSim && (sbSig || ssSig)) {
      const nd = sbSig ? 1 : -1;
      if (this.bDir !== 0 && this.bDir !== nd) { this.bPnl += this.pnl(this.bDir, this.bEnt, c); this.bTrades++; this.bDir = 0; }
      if (this.bDir === 0) { this.bDir = nd; this.bEnt = c; }
    }
    return { aTotal: this.aPnl + (this.aDir !== 0 ? this.pnl(this.aDir, this.aEnt, c) : 0.0), bTotal: this.bPnl + (this.bDir !== 0 ? this.pnl(this.bDir, this.bEnt, c) : 0.0) };
  }
}
