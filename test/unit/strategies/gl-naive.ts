import type { GlParams } from '../../../src/strategies/galaxylevel-r24/params.ts';

export type Bars = Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>;
/** Referência INDEPENDENTE: arrays completos por indicador, estados por laços e listas de pivôs (sem as primitivas incrementais da app). */
const NANS = (n: number): number[] => new Array<number>(n).fill(NaN);
export function ema(a: number[], len: number): number[] { const o = NANS(a.length); const k = 2 / (len + 1); for (let i = 0; i < a.length; i++) { if (i < len - 1) continue; if (i === len - 1) { o[i] = a.slice(0, len).reduce((s, x) => s + x, 0) / len; continue; } o[i] = k * a[i]! + (1 - k) * o[i - 1]!; } return o; }
function rma(a: number[], len: number): number[] { const o = NANS(a.length); for (let i = 0; i < a.length; i++) { if (Number.isNaN(o[i - 1] ?? NaN)) { const w = i + 1 >= len ? a.slice(i + 1 - len, i + 1) : null; o[i] = w && !w.some(Number.isNaN) ? w.reduce((s, x) => s + x, 0) / len : NaN; } else o[i] = (a[i]! + (len - 1) * o[i - 1]!) / len; } return o; }
function atr(H: number[], L: number[], C: number[], len: number): number[] { return rma(H.map((h, i) => (i ? Math.max(h - L[i]!, Math.abs(h - C[i - 1]!), Math.abs(L[i]! - C[i - 1]!)) : h - L[i]!)), len); }
const win = (a: number[], i: number, len: number): number[] | null => (i + 1 < len ? null : a.slice(i + 1 - len, i + 1));
const sma = (a: number[], len: number): number[] => a.map((_, i) => { const w = win(a, i, len); return !w || w.some(Number.isNaN) ? NaN : w.reduce((s, x) => s + x, 0) / len; });
const stdev = (a: number[], len: number): number[] => a.map((_, i) => { const w = win(a, i, len); if (!w || w.some(Number.isNaN)) return NaN; const m = w.reduce((s, x) => s + x, 0) / len; return Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / len); });
const ext = (a: number[], len: number, k: 'max' | 'min'): number[] => a.map((_, i) => { const w = win(a, i, len); if (!w) return NaN; const ok = w.filter((x) => !Number.isNaN(x)); return ok.length ? (k === 'max' ? Math.max(...ok) : Math.min(...ok)) : NaN; });
const shift1 = (a: number[]): number[] => a.map((_, i) => (i ? a[i - 1]! : NaN));
export function rsi(C: number[], len: number): number[] { const up = C.map((c, i) => (i ? Math.max(c - C[i - 1]!, 0) : NaN)); const dn = C.map((c, i) => (i ? Math.max(C[i - 1]! - c, 0) : NaN)); const u = rma(up, len); const d = rma(dn, len); return u.map((x, i) => 100 - 100 / (1 + x / d[i]!)); }
export function linreg(a: number[], len: number): number[] {
  return a.map((_, i) => { const w = win(a, i, len); if (!w || w.some(Number.isNaN)) return NaN; const xm = (len - 1) / 2; const ym = w.reduce((s, x) => s + x, 0) / len; let sxy = 0; let sxx = 0; w.forEach((y, x) => { sxy += (x - xm) * (y - ym); sxx += (x - xm) ** 2; }); const slope = sxy / sxx; return ym + slope * (len - 1 - xm); });
}
function pivots(a: number[], kind: 'h' | 'l'): number[] { // valor do pivô (a[i-5]) na vela i em que se confirma
  return a.map((_, i) => { const c = i - 5; if (c - 5 < 0) return NaN; for (let k = 1; k <= 5; k++) { if (Number.isNaN(a[c - k]!) || Number.isNaN(a[c + k]!)) return NaN; if (!(kind === 'h' ? a[c]! >= a[c - k]! : a[c]! <= a[c - k]!)) return NaN; if (!(kind === 'h' ? a[c]! > a[c + k]! : a[c]! < a[c + k]!)) return NaN; } return a[c]!; });
}

export interface NRes { score: number[]; sigS: boolean[]; r24: boolean[]; buyRaw: boolean[]; at14: number[]; e21: number[]; trades: Array<{ ei: number; xi: number; ep: number; xp: number; qty: number; net: number; id: string }> }
export function naive(B: Bars, btcBars: Bars, p: GlParams, STEP = 0.00001): NRes {
  const n = B.length; const C = B.map((b) => b.c); const H = B.map((b) => b.h); const L = B.map((b) => b.l); const O = B.map((b) => b.o); const V = B.map((b) => b.v);
  const e21 = ema(C, 21); const e72 = ema(C, 72); const e50 = ema(C, 50); const at14 = atr(H, L, C, 14);
  const slope = e72.map((x, i) => (x - (i ? e72[i - 1]! : NaN)) / Math.max(at14[i]!, 1e-10)); const notHard = slope.map((x) => x > -0.15);
  const basis = sma(C, 20); const dev = stdev(C, 20).map((x) => 2 * x); const kcA = atr(H, L, C, 20);
  const bbU = basis.map((x, i) => x + dev[i]!); const bbL = basis.map((x, i) => x - dev[i]!); const kcU = basis.map((x, i) => x + 1.5 * kcA[i]!); const kcL = basis.map((x, i) => x - 1.5 * kcA[i]!);
  const sqzON = bbL.map((x, i) => x > kcL[i]! && bbU[i]! < kcU[i]!); const sqzOFF = bbL.map((x, i) => x < kcL[i]! && bbU[i]! > kcU[i]!);
  const hh = ext(H, 20, 'max'); const ll = ext(L, 20, 'min'); const mom = linreg(C.map((c, i) => c - ((hh[i]! + ll[i]!) / 2 + basis[i]!) / 2), 20); const momBull = mom.map((x) => x > 0);
  const wpct = bbU.map((x, i) => (x - bbL[i]!) / Math.max(basis[i]!, 1e-10));
  const bbwp = wpct.map((x, i) => { const N = Math.min(252, i - 19); const len = Math.max(N, 1); if (Number.isNaN(x) || N < 50) return NaN; let cnt = 0; for (let j = 1; j <= len; j++) if (wpct[i - j]! <= x) cnt++; return (100 * cnt) / len; });
  // squeeze (estado)
  const sqzBars: number[] = []; const quality: number[] = []; const relStrong: boolean[] = []; const sqzOk: boolean[] = [];
  let sb = 0; let mx = 0; let out = 1000; let armed = false;
  for (let i = 0; i < n; i++) {
    if (sqzON[i]) { sb += 1; mx = armed ? Math.max(mx, sb) : sb; out = 0; armed = true; } else { sb = 0; out += 1; }
    const rel = sqzOFF[i]! && armed && out <= 3; if (!sqzON[i] && (sqzOFF[i] || out >= 3)) armed = false;
    sqzBars.push(sb); quality.push(sb >= 20 ? 3 : sb >= 12 ? 2 : sb >= 6 ? 1 : 0); relStrong.push(rel && mx >= 6); sqzOk.push(sb >= 6 || (rel && mx >= 6));
  }
  // Fisher v6
  const fLo = ext(L, 10, 'min'); const fHi = ext(H, 10, 'max'); const fish: number[] = []; let fx = NaN;
  for (let i = 0; i < n; i++) { const raw = 0.66 * ((C[i]! - fLo[i]!) / Math.max(fHi[i]! - fLo[i]!, 1e-10) - 0.5) + 0.66 * (Number.isNaN(fx) ? 0 : fx); fx = Math.max(Math.min(raw, 0.999), -0.999); fish.push(0.5 * Math.log((1 + fx) / (1 - fx))); }
  // CVD, OBV, RSI
  const cvd: number[] = []; let acc = 0; B.forEach((b) => { const r = b.h - b.l; const bv = r === 0 ? 0 : ((b.c - b.l) / r) * b.v; const sv = r === 0 ? 0 : ((b.h - b.c) / r) * b.v; acc += bv - sv; cvd.push(acc); });
  const obv: number[] = []; let ov = NaN; B.forEach((b, i) => { if (!i) { obv.push(NaN); return; } const s = Math.sign(b.c - B[i - 1]!.c); ov = (Number.isNaN(ov) ? 0 : ov) + s * b.v; obv.push(ov); });
  const rs = rsi(C, 14); const vs20 = sma(V, 20);
  // divergências de alta: lista de pivôs de mínimo detetados
  const pl = pivots(L, 'l'); const det: number[] = []; pl.forEach((x, i) => { if (!Number.isNaN(x)) det.push(i); });
  const div = (i: number, series: number[]): boolean => { const d = det.filter((j) => j <= i); if (d.length < 2) return false; const a = d.at(-1)!; const b = d.at(-2)!; return L[a - 5]! < L[b - 5]! && series[a - 5]! > series[b - 5]! && i - (a - 5) <= 60; };
  const lastDet = (i: number): number => { const d = det.filter((j) => j <= i); return d.length ? d.at(-1)! - 5 : NaN; };
  // SC, spring, CHoCH
  const sc: boolean[] = B.map((b, i) => b.v > 2 * vs20[i]! && b.h - b.l > 1.5 * at14[i]! && b.c > b.l + (b.h - b.l) * 0.5 && b.c < e50[i]! && e21[i]! < e72[i]!);
  const recentSC = (i: number): boolean => { for (let j = i; j >= Math.max(0, i - 100); j--) if (sc[j]) return true; return false; };
  const lo20p = shift1(ext(L, 20, 'min')); const spring = B.map((b, i) => b.l < lo20p[i]! && b.c > lo20p[i]! && b.c > (b.h + b.l) / 2 && b.v > vs20[i]! * 0.7);
  const ph = pivots(H, 'h'); const choch = B.map((b, i) => { let lv = NaN; for (let k = 0; k < 50 && i - k >= 0; k++) if (!Number.isNaN(ph[i - k]!)) { lv = ph[i - k]!; break; } return e21[i]! < e72[i]! && !Number.isNaN(lv) && b.c > lv && (i ? C[i - 1]! : NaN) <= lv; });
  const score = B.map((_, i) => {
    let s = 0; const age = !Number.isNaN(lastDet(i)) ? i - lastDet(i) : 999; const dec = age > 20 ? 0.7 : 1.0;
    s += sqzON[i]! && bbwp[i]! < 20 ? 15 : sqzON[i] ? 8 : 0; s += quality[i]! >= 2 ? 10 : quality[i]! >= 1 ? 5 : 0;
    s += div(i, rs) && rs[i]! < 55 ? 12 * dec : 0; s += div(i, cvd) ? 10 * dec : 0; s += div(i, obv) ? 8 * dec : 0;
    s += recentSC(i) ? 10 : 0; s += spring[i] ? 10 : 0; s += choch[i] ? 5 : 0; s += fish[i]! > 0 ? 8 : 0; s += momBull[i] ? 7 : 0; s += notHard[i] ? 5 : 0; return s;
  });
  const buyRaw = B.map((_, i) => fish[i]! > 0 && momBull[i]! && sqzOk[i]! && notHard[i]! && score[i]! >= 50 && (div(i, cvd) || div(i, obv)));
  // BTC de contexto (mesmo instante)
  const bC = btcBars.map((b) => b.c); const bE = ema(bC, 50); const bR = rsi(bC, 14); const bIdx = new Map(btcBars.map((b, i) => [b.t, i]));
  const vf = sma(V, 20); const vsl = sma(V, 100); const vfp = shift1(vf); const cvdHi = shift1(ext(cvd, 50, 'max')); const obvHi = shift1(ext(obv, 50, 'max')); const brk = shift1(ext(H, 20, 'max'));
  const rHi = ext(H, 100, 'max'); const rLo = ext(L, 100, 'min');
  const sigS: boolean[] = []; const r24: boolean[] = []; let prevQ = false; let lastQ = NaN; let prev24 = false; let last24 = NaN;
  for (let i = 0; i < n; i++) {
    const j = bIdx.get(B[i]!.t); const bc = j === undefined ? NaN : bC[j]!; const be = j === undefined ? NaN : bE[j]!; const br = j === undefined ? NaN : bR[j]!;
    const btcUp = bc > be; const volDry = vf[i]! / vsl[i]! < 0.8; const accHi = cvd[i]! >= cvdHi[i]! || obv[i]! >= obvHi[i]!; const brkHi = C[i]! > brk[i]!;
    const rpos = rHi[i]! > rLo[i]! ? (C[i]! - rLo[i]!) / (rHi[i]! - rLo[i]!) : NaN; const ctx = br >= 70 || rpos <= 0.15;
    const good = btcUp && !(rs[i]! < 55 && C[i]! <= O[i]!);
    const trig = i > 0 && C[i]! > H[i - 1]! && C[i]! > e21[i]! && e21[i]! > e21[i - 1]!;
    const ready = i >= 100 && j !== undefined && !Number.isNaN(bc) && !Number.isNaN(be) && !Number.isNaN(br) && vsl[i]! > 0 && V[i]! > 0 && at14[i]! > 0;
    const q = ready && (((btcUp && volDry && (accHi || brkHi)) && ctx) || (buyRaw[i]! && good && ctx)) && trig;
    const s = q && !prevQ && (Number.isNaN(lastQ) || i - lastQ > 10); prevQ = q; if (s) lastQ = i;
    const rq = ready && trig && btcUp && ctx && !volDry && brkHi && C[i]! > O[i]! && (H[i]! > L[i]! ? (C[i]! - L[i]!) / (H[i]! - L[i]!) : 0) >= 0.7 && V[i]! / vfp[i]! >= 2;
    const r = rq && !prev24 && (Number.isNaN(last24) || i - last24 > 10) && !s; if (s || r) last24 = i; prev24 = rq;
    sigS.push(s); r24.push(r);
  }
  // simulação da estratégia (sem a classe Broker)
  const trades: NRes['trades'] = []; let cash = p.initialCapital; let pos: { ei: number; ep: number; qty: number; id: string; fee: number; atr0: number; hi: number; long: boolean } | null = null;
  let pend: { kind: 'buy'; qty: number; id: string; atr0: number } | { kind: 'sell' } | null = null; let prolong = false;
  const net0 = (): number => trades.reduce((a, t) => a + t.net, 0);
  for (let i = 0; i < n; i++) {
    if (pend?.kind === 'sell' && pos) { const xp = O[i]!; const fee = xp * pos.qty * p.commissionPct / 100; trades.push({ ei: pos.ei, xi: i, ep: pos.ep, xp, qty: pos.qty, net: (xp - pos.ep) * pos.qty - pos.fee - fee, id: pos.id }); pos = null; }
    else if (pend?.kind === 'buy' && !pos) { const ep = O[i]!; const fee = ep * pend.qty * p.commissionPct / 100; pos = { ei: i, ep, qty: pend.qty, id: pend.id, fee, atr0: pend.atr0, hi: -Infinity, long: true }; }
    pend = null;
    const equity: number = p.initialCapital + net0() + (pos ? (C[i]! - pos.ep) * pos.qty - pos.fee : 0);
    if (pos) {
      const velas = i - pos.ei + 1; pos.hi = Math.max(pos.hi, H[i]!);
      if (velas === 20) { prolong = pos.hi >= pos.ep + 3 * pos.atr0 && C[i]! >= pos.ep + 1.5 * pos.atr0 && C[i]! >= e21[i]!; if (!prolong) pend = { kind: 'sell' }; }
      else if (velas === 40 && prolong) pend = { kind: 'sell' };
    } else {
      prolong = false;
      const est = sigS[i]! && p.modoEntradas !== 'Só BUY ★★'; const rut = r24[i]! && p.modoEntradas !== 'Só BUY ★';
      if (B[i]!.t >= p.inicioEntradas && B[i]!.t <= p.fimEntradas && (est || rut) && equity > 0) {
        const val: number = p.tipoStake === 'Valor fixo' ? p.stake : equity * ((est ? p.pesoEstrela : p.pesoRutura) / 100); const qb: number = val / C[i]!; const q: number = STEP > 0 ? Math.floor(qb / STEP) * STEP : qb;
        if (q > 0) pend = { kind: 'buy', qty: q, id: est ? 'BUY ★' : 'BUY ★★', atr0: at14[i]! };
      }
    }
  }
  return { score, sigS, r24, buyRaw, at14, e21, trades };
}

