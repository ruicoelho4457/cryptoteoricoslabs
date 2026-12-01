/**
 * Motor dos scripts do utilizador (estilo Pine, em TypeScript/JavaScript). O script define o que é feito UMA vez (entradas, `strategy({...})`, variáveis) e uma função
 * `onBar()` que corre uma vez por vela FECHADA, por ordem, como o Pine: `close`, `open`, … são séries (`close[1]` = vela anterior; em contas valem o valor atual) e as funções
 * `ta.*` guardam o seu estado por ordem de chamada dentro da vela (por isso têm de ser chamadas em todas as velas, como no Pine). Sem acesso à rede nem ao resto da app:
 * este código corre num Worker isolado no browser (ver `web/src/script-worker.ts`). Só leitura: nunca envia ordens.
 */
import { Atr, Bb, Cross, Ema, Extreme, Rma, Rsi, Sma, Stdev, Stoch, SumWin, na, nz } from '../indicators/obfvg/pine.ts';
import { tfSeconds } from '../indicators/obfvg/mtf.ts';
import { ScriptBroker, type Dir } from './broker.ts';

export interface ScriptBar { t: number; o: number; h: number; l: number; c: number; v: number }
export type InputKind = 'int' | 'float' | 'bool' | 'string';
export interface InputDecl { id: string; kind: InputKind; title: string; def: number | boolean | string; min?: number; max?: number; step?: number; options?: string[] }
export interface PlotOut { id: string; title: string; color: string; width: number; pane: 'price' | 'separate'; points: Array<[number, number]>; /** Cor de cada ponto (só existe se a cor varia: `color = cond ? a : b`). */ colors?: string[] }
export interface LabelOut { t: number; text: string; below: boolean; color: string; textColor: string; /** Preço onde se ancora (label.new); sem ele, ao máximo/mínimo da vela. */ price?: number }
export interface BgOut { t: number; color: string }
export interface HlineOut { price: number; color: string; title: string; pane: 'price' | 'separate' }

/** Série do script: `s[0]` (ou em contas, `s`) = vela atual, `s[1]` = anterior… `NaN` = `na`. */
export type Series = number & { readonly [back: number]: number };

/** Runtime ativo: as séries do gráfico (`close`…) leem sempre do Runtime em execução (o do gráfico, ou o de um `request.security` a avaliar a sua expressão). */
let ACTIVE: Runtime | null = null;
export const activeRuntime = (): Runtime => { if (!ACTIVE) throw new Error('Sem script em execução'); return ACTIVE; };
export const setActiveRuntime = (r: Runtime | null): void => { ACTIVE = r; };
export function dynSeries(key: string): Series {
  const val = (): number | undefined => { const r = ACTIVE!; return r.col(key)[r.bar]; };
  return new Proxy(function series() { /* alvo */ } as unknown as object, {
    get(_t, p) {
      if (p === SER) return true;
      if (p === 'cur') return val();
      if (p === Symbol.toPrimitive || p === 'valueOf') return () => { const v = val(); return v === undefined ? NaN : Number(v); };
      if (p === 'toString') return () => String(val());
      if (typeof p === 'string' && p.length > 0 && p.charCodeAt(0) >= 48 && p.charCodeAt(0) <= 57) { const r = ACTIVE!; const i = r.bar - Number(p); const v = i >= 0 ? r.col(key)[i] : NaN; return v === undefined ? NaN : v; }
      return undefined;
    },
  }) as unknown as Series;
}
class Slot { inp: number[] = []; out: number[] = []; proxy: Series | null = null; state: any = null }
const SER = Symbol.for('ctl.series');
/** Valor bruto de uma série (ou o próprio valor). */
export const unwrap = (v: unknown): any => (typeof v === 'function' && (v as any)[SER] === true ? Number(v) : v);

export const COLORS: Record<string, string> = {
  red: '#f23645', green: '#089981', blue: '#2962ff', orange: '#ff9800', yellow: '#fdd835', purple: '#9c27b0', aqua: '#00bcd4', lime: '#00e676', fuchsia: '#e040fb',
  teal: '#009688', navy: '#311b92', maroon: '#880e4f', olive: '#808000', silver: '#b2b5be', gray: '#787b86', white: '#ffffff', black: '#000000',
};

export class Runtime {
  bar = 0; inSetup = true; private calls = 0; private slots = new Map<number, Slot>(); lastKey = 0;
  /** Sítio fixo da próxima chamada (Pine transpilado) e «moldura» da função de utilizador em curso. */
  site: number | null = null; frame = 0; isSub = false;
  readonly n: number;
  readonly decls = new Map<string, InputDecl>();
  readonly plots = new Map<number, PlotOut>(); readonly labels: LabelOut[] = []; readonly bg: BgOut[] = []; readonly hlines: HlineOut[] = [];
  readonly logs: string[] = []; readonly notes: string[] = [];
  kind: 'indicator' | 'strategy' = 'indicator'; name = 'Script'; overlay = true;
  broker: ScriptBroker | null = null;
  private brokerCfg: Partial<{ initialCapital: number; commissionPct: number; slippageTicks: number; slippagePct: number; qtyType: 'percent_of_equity' | 'cash' | 'fixed'; qtyValue: number }> = {};
  constructor(readonly bars: ScriptBar[], private readonly values: Record<string, unknown>, private readonly tick: number, private readonly amountStep: number | null) { this.n = bars.length; }

  /** Início de uma vela: as chamadas `ta.*`/`plot` contam-se do zero. */
  begin(i: number): void { this.bar = i; this.calls = 0; }
  private colCache = new Map<string, number[]>();
  /** Coluna de preços/volume (`open`, `high`, `low`, `close`, `volume`, `time`, `bar_index`, `hl2`, `hlc3`, `ohlc4`, `hlcc4`). */
  col(key: string): number[] {
    let c = this.colCache.get(key); if (c) return c; const b = this.bars;
    const f: Record<string, (x: ScriptBar, i: number) => number> = { open: (x) => x.o, high: (x) => x.h, low: (x) => x.l, close: (x) => x.c, volume: (x) => x.v, time: (x) => x.t, bar_index: (_x, i) => i, hl2: (x) => (x.h + x.l) / 2, hlc3: (x) => (x.h + x.l + x.c) / 3, ohlc4: (x) => (x.o + x.h + x.l + x.c) / 4, hlcc4: (x) => (x.h + x.l + 2 * x.c) / 4, time_close: (x, i) => x.t + (b.length > 1 ? (i + 1 < b.length ? b[i + 1]!.t - x.t : x.t - b[i - 1]!.t) : 86_400_000) };
    c = b.map(f[key]!); this.colCache.set(key, c); return c;
  }
  /** Auxiliares (do Pine transpilado) ligados a este Runtime; as funções do ambiente despacham para o Runtime ativo. */
  h!: { b(id: number, name: string, pos: unknown[], named?: Record<string, unknown>): unknown; k(name: string): unknown; cell(id: number): unknown; v(id: number, init: () => unknown): unknown; f(k: number, fn: (...a: unknown[]) => unknown, ...a: unknown[]): unknown; sec(id: number, sym: unknown, tf: unknown, fn: (e: Record<string, unknown>) => unknown): unknown; ltf(id: number, sym: unknown, tf: unknown, fn: (e: Record<string, unknown>) => unknown): unknown };
  get callCount(): number { return this.calls; }
  private slot(): Slot {
    if (this.inSetup) throw new Error('ta.*, plot, series e afins só podem ser chamados dentro de onBar() (o código fora dela corre uma só vez)');
    let key: number; if (this.site !== null) { key = 1_000_000_000 + this.frame * 1_000_000 + this.site; this.site = null; } else key = this.calls++;
    this.lastKey = key; let s = this.slots.get(key); if (!s) { s = new Slot(); this.slots.set(key, s); } return s;
  }
  private slotIndex(): number { return this.lastKey; }

  // ---- séries
  private mk(vals: number[]): Series {
    const rt = this;
    return new Proxy(function series() { /* alvo */ } as unknown as object, {
      get(_t, p) {
        if (p === SER) return true;
        if (p === 'cur') return vals[rt.bar];
        if (p === Symbol.toPrimitive) return () => { const v = vals[rt.bar]; return v === undefined ? NaN : Number(v); };
        if (p === 'valueOf') return () => { const v = vals[rt.bar]; return v === undefined ? NaN : v; };
        if (p === 'toString') return () => String(vals[rt.bar]);
        if (typeof p === 'string' && p.length > 0 && p.charCodeAt(0) >= 48 && p.charCodeAt(0) <= 57) { const i = rt.bar - Number(p); const v = i >= 0 ? vals[i] : NaN; return v === undefined ? NaN : v; }
        return undefined;
      },
    }) as unknown as Series;
  }
  /** Série com a mesma memória em todas as velas (para as séries fixas: `close`, `high`…). */
  fixed(vals: number[]): Series { return this.mk(vals); }
  private result(s: Slot, v: number): Series { s.out[this.bar] = v; return (s.proxy ??= this.mk(s.out)); }
  private feed(s: Slot, x: unknown): number { const v = Number(x); s.inp[this.bar] = v; return v; }
  private win(s: Slot, len: number): number[] | null { const from = this.bar - len + 1; if (from < 0) return null; return s.inp.slice(from, this.bar + 1); }

  /** `series(x)`: guarda `x` para poder ler `x[1]`, `x[2]`… (uma variável normal do JavaScript não tem histórico). */
  series = (x: unknown): Series => { const s = this.slot(); return this.result(s, Number(x)); };

  // ---- ta.*
  private stateful<T>(s: Slot, make: () => T): T { return (s.state ??= make()) as T; }
  private len(l: unknown, name: string): number { const n = Math.trunc(Number(l)); if (!(n >= 1)) throw new Error(`${name}: o comprimento tem de ser um inteiro ≥ 1`); return n; }
  readonly ta = {
    sma: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Sma(this.len(len, 'ta.sma'))).update(x)); },
    ema: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Ema(this.len(len, 'ta.ema'))).update(x)); },
    rma: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Rma(this.len(len, 'ta.rma'))).update(x)); },
    wma: (src: unknown, len: number): Series => {
      const s = this.slot(); const x = this.feed(s, src); const L = this.len(len, 'ta.wma'); const w = this.win(s, L);
      let v = NaN; if (w) { let num = 0; for (let i = 0; i < L; i++) num += w[i]! * (i + 1); v = num / ((L * (L + 1)) / 2); }
      void x; return this.result(s, v);
    },
    rsi: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Rsi(this.len(len, 'ta.rsi'))).update(x)); },
    stdev: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Stdev(this.len(len, 'ta.stdev'))).update(x)); },
    highest: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Extreme(this.len(len, 'ta.highest'), 'max')).update(x)); },
    lowest: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new Extreme(this.len(len, 'ta.lowest'), 'min')).update(x)); },
    sum: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); return this.result(s, this.stateful(s, () => new SumWin(this.len(len, 'ta.sum'))).update(x)); },
    atr: (len: number): Series => { const s = this.slot(); const b = this.bars[this.bar]!; return this.result(s, this.stateful(s, () => new Atr(this.len(len, 'ta.atr'))).update(b.h, b.l, b.c)); },
    tr: (): Series => { const s = this.slot(); const b = this.bars[this.bar]!; const pc = this.bar > 0 ? this.bars[this.bar - 1]!.c : NaN; return this.result(s, Number.isNaN(pc) ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc))); },
    change: (src: unknown, len = 1): Series => { const s = this.slot(); const x = this.feed(s, src); const L = this.len(len, 'ta.change'); const p = this.bar >= L ? s.inp[this.bar - L]! : NaN; return this.result(s, x - p); },
    crossover: (a: unknown, b: unknown): boolean => { const s = this.slot(); this.feed(s, 0); return this.stateful(s, () => new Cross()).update(Number(a), Number(b)).over; },
    crossunder: (a: unknown, b: unknown): boolean => { const s = this.slot(); this.feed(s, 0); return this.stateful(s, () => new Cross()).update(Number(a), Number(b)).under; },
    stoch: (src: unknown, high: unknown, low: unknown, len: number): Series => { const s = this.slot(); this.feed(s, src); return this.result(s, this.stateful(s, () => new Stoch(this.len(len, 'ta.stoch'))).update(Number(src), Number(high), Number(low))); },
    bb: (src: unknown, len: number, mult: number): [Series, Series, Series] => {
      const s = this.slot(); this.feed(s, src); const st = this.stateful(s, () => ({ bb: new Bb(this.len(len, 'ta.bb'), Number(mult)), out: [[], [], []] as number[][], px: [null, null, null] as Array<Series | null> }));
      const [m, u, l] = st.bb.update(Number(src)); st.out[0]![this.bar] = m; st.out[1]![this.bar] = u; st.out[2]![this.bar] = l;
      return [0, 1, 2].map((i) => (st.px[i] ??= this.mk(st.out[i]!))) as [Series, Series, Series];
    },
    macd: (src: unknown, fast: number, slow: number, signal: number): [Series, Series, Series] => {
      const s = this.slot(); this.feed(s, src); const st = this.stateful(s, () => ({ f: new Ema(this.len(fast, 'ta.macd')), s: new Ema(this.len(slow, 'ta.macd')), g: new Ema(this.len(signal, 'ta.macd')), out: [[], [], []] as number[][], px: [null, null, null] as Array<Series | null> }));
      const x = Number(src); const m = st.f.update(x) - st.s.update(x); const g = st.g.update(m);
      st.out[0]![this.bar] = m; st.out[1]![this.bar] = g; st.out[2]![this.bar] = m - g;
      return [0, 1, 2].map((i) => (st.px[i] ??= this.mk(st.out[i]!))) as [Series, Series, Series];
    },
    cci: (src: unknown, len: number): Series => {
      const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.cci'); const w = this.win(s, L);
      let v = NaN; if (w) { const m = w.reduce((a, b) => a + b, 0) / L; const dev = w.reduce((a, b) => a + Math.abs(b - m), 0) / L; v = (w[L - 1]! - m) / (0.015 * dev); }
      return this.result(s, v);
    },
    mom: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); const L = this.len(len, 'ta.mom'); return this.result(s, this.bar >= L ? x - s.inp[this.bar - L]! : NaN); },
    roc: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); const L = this.len(len, 'ta.roc'); const p = this.bar >= L ? s.inp[this.bar - L]! : NaN; return this.result(s, (100 * (x - p)) / p); },
    cross: (a: unknown, b: unknown): boolean => { const s = this.slot(); this.feed(s, 0); const c = this.stateful(s, () => new Cross()).update(Number(a), Number(b)); return c.over || c.under; },
    fixnan: (src: unknown): Series => { const s = this.slot(); const x = this.feed(s, src); const st = this.stateful(s, () => ({ last: NaN })); if (!Number.isNaN(x)) st.last = x; return this.result(s, st.last); },
    cum: (src: unknown): Series => { const s = this.slot(); const x = this.feed(s, src); const prev = this.bar > 0 ? (s.out[this.bar - 1] ?? 0) : 0; return this.result(s, (Number.isNaN(prev) ? 0 : prev) + (Number.isNaN(x) ? 0 : x)); },
    vwma: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); const v = this.bars[this.bar]!.v; const L = this.len(len, 'ta.vwma'); const st = this.stateful(s, () => ({ a: new Sma(L), b: new Sma(L) })); return this.result(s, st.a.update(x * v) / st.b.update(v)); },
    rising: (src: unknown, len: number): boolean => { const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.rising'); if (this.bar < L) return false; for (let i = 0; i < L; i++) if (!(s.inp[this.bar - i]! > s.inp[this.bar - i - 1]!)) return false; return true; },
    falling: (src: unknown, len: number): boolean => { const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.falling'); if (this.bar < L) return false; for (let i = 0; i < L; i++) if (!(s.inp[this.bar - i]! < s.inp[this.bar - i - 1]!)) return false; return true; },
    correlation: (a: unknown, b: unknown, len: number): Series => {
      const s = this.slot(); const x = this.feed(s, a); const st = this.stateful(s, () => ({ b: [] as number[] })); st.b[this.bar] = Number(b); void x; const L = this.len(len, 'ta.correlation'); const w = this.win(s, L);
      let v = NaN; if (w) { const y = st.b.slice(this.bar - L + 1, this.bar + 1); const mx = w.reduce((p, q) => p + q, 0) / L; const my = y.reduce((p, q) => p + q, 0) / L; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < L; i++) { sxy += (w[i]! - mx) * (y[i]! - my); sxx += (w[i]! - mx) ** 2; syy += (y[i]! - my) ** 2; } v = sxy / Math.sqrt(sxx * syy); }
      return this.result(s, v);
    },
    linreg: (src: unknown, len: number, offset = 0): Series => {
      const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.linreg'); const w = this.win(s, L); let v = NaN;
      if (w) { let sx = 0, sy = 0, sxy = 0, sxx = 0; for (let i = 0; i < L; i++) { sx += i; sy += w[i]!; sxy += i * w[i]!; sxx += i * i; } const slope = (L * sxy - sx * sy) / (L * sxx - sx * sx); const icpt = (sy - slope * sx) / L; v = icpt + slope * (L - 1 - Number(offset)); }
      return this.result(s, v);
    },
    percentrank: (src: unknown, len: number): Series => { const s = this.slot(); const x = this.feed(s, src); const L = this.len(len, 'ta.percentrank'); let v = NaN; if (this.bar >= L) { let c = 0; for (let i = 1; i <= L; i++) if (s.inp[this.bar - i]! <= x) c++; v = (100 * c) / L; } return this.result(s, v); },
    obv: (): Series => { const s = this.slot(); const b = this.bars[this.bar]!; const pc = this.bar > 0 ? this.bars[this.bar - 1]!.c : NaN; const prev = this.bar > 0 ? (s.out[this.bar - 1] ?? 0) : 0; return this.result(s, prev + (Number.isNaN(pc) ? 0 : Math.sign(b.c - pc) * b.v)); },
    valuewhen: (cond: unknown, src: unknown, occ = 0): Series => { const s = this.slot(); const st = this.stateful(s, () => ({ hist: [] as number[] })); if (cond) st.hist.push(Number(src)); const k = st.hist.length - 1 - Number(occ); return this.result(s, k >= 0 ? st.hist[k]! : NaN); },
    pivothigh: (src: unknown, left: number, right: number): Series => this.pivot(src, left, right, true),
    pivotlow: (src: unknown, left: number, right: number): Series => this.pivot(src, left, right, false),
    supertrend: (factor: number, period: number): [Series, Series] => {
      const s = this.slot(); const b = this.bars[this.bar]!; const st = this.stateful(s, () => ({ atr: new Atr(this.len(period, 'ta.supertrend')), lo: NaN, up: NaN, stv: NaN, prevAtr: NaN, out: [[], []] as number[][], px: [null, null] as Array<Series | null> }));
      const atr = st.atr.update(b.h, b.l, b.c); const src = (b.h + b.l) / 2; let upper = src + factor * atr; let lower = src - factor * atr;
      const pl = Number.isNaN(st.lo) ? 0 : st.lo; const pu = Number.isNaN(st.up) ? 0 : st.up; const pc = this.bar > 0 ? this.bars[this.bar - 1]!.c : NaN;
      lower = lower > pl || pc < pl ? lower : pl; upper = upper < pu || pc > pu ? upper : pu;
      let dir: number; if (Number.isNaN(st.prevAtr)) dir = 1; else if (st.stv === pu) dir = b.c > upper ? -1 : 1; else dir = b.c < lower ? 1 : -1;
      const v = Number.isNaN(atr) ? NaN : dir === -1 ? lower : upper; st.lo = lower; st.up = upper; st.stv = v; st.prevAtr = atr; st.out[0]![this.bar] = v; st.out[1]![this.bar] = dir;
      return [0, 1].map((i) => (st.px[i] ??= this.mk(st.out[i]!))) as [Series, Series];
    },
    dmi: (diLen: number, adxLen: number): [Series, Series, Series] => {
      const s = this.slot(); const b = this.bars[this.bar]!; const L = this.len(diLen, 'ta.dmi'); const A = this.len(adxLen, 'ta.dmi');
      const st = this.stateful(s, () => ({ tr: new Rma(L), p: new Rma(L), m: new Rma(L), adx: new Rma(A), lp: NaN, lm: NaN, out: [[], [], []] as number[][], px: [null, null, null] as Array<Series | null> }));
      const prev = this.bar > 0 ? this.bars[this.bar - 1]! : null; const up = prev ? b.h - prev.h : NaN; const down = prev ? -(b.l - prev.l) : NaN;
      const pdm = Number.isNaN(up) ? NaN : up > down && up > 0 ? up : 0; const mdm = Number.isNaN(down) ? NaN : down > up && down > 0 ? down : 0;
      const pc = prev ? prev.c : NaN; const tr = Number.isNaN(pc) ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
      const trur = st.tr.update(tr); let plus = (100 * st.p.update(pdm)) / trur; let minus = (100 * st.m.update(mdm)) / trur;
      if (Number.isNaN(plus)) plus = st.lp; else st.lp = plus; if (Number.isNaN(minus)) minus = st.lm; else st.lm = minus;   // fixnan
      const sum = plus + minus; const adx = 100 * st.adx.update(Math.abs(plus - minus) / (sum === 0 ? 1 : sum));
      st.out[0]![this.bar] = plus; st.out[1]![this.bar] = minus; st.out[2]![this.bar] = adx;
      return [0, 1, 2].map((i) => (st.px[i] ??= this.mk(st.out[i]!))) as [Series, Series, Series];
    },
    kc: (src: unknown, len: number, mult: number, useTr = true): [Series, Series, Series] => {
      const s = this.slot(); const b = this.bars[this.bar]!; const L = this.len(len, 'ta.kc'); const st = this.stateful(s, () => ({ e: new Ema(L), r: new Rma(L), out: [[], [], []] as number[][], px: [null, null, null] as Array<Series | null> }));
      const pc = this.bar > 0 ? this.bars[this.bar - 1]!.c : NaN; const tr = useTr ? (Number.isNaN(pc) ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc))) : b.h - b.l;
      const mid = st.e.update(Number(src)); const r = st.r.update(tr) * Number(mult); st.out[0]![this.bar] = mid; st.out[1]![this.bar] = mid + r; st.out[2]![this.bar] = mid - r;
      return [0, 1, 2].map((i) => (st.px[i] ??= this.mk(st.out[i]!))) as [Series, Series, Series];
    },
    highestbars: (src: unknown, len: number): Series => { const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.highestbars'); const w = this.win(s, L); let v = NaN; if (w) { let k = 0; for (let i = 1; i < L; i++) if (w[i]! >= w[k]!) k = i; v = -(L - 1 - k); } return this.result(s, v); },
    lowestbars: (src: unknown, len: number): Series => { const s = this.slot(); this.feed(s, src); const L = this.len(len, 'ta.lowestbars'); const w = this.win(s, L); let v = NaN; if (w) { let k = 0; for (let i = 1; i < L; i++) if (w[i]! <= w[k]!) k = i; v = -(L - 1 - k); } return this.result(s, v); },
    /** Velas desde a última vez que `cond` foi verdadeira (`na` se nunca). */
    barssince: (cond: unknown): number => { const s = this.slot(); const st = this.stateful(s, () => ({ last: -1 })); if (cond) st.last = this.bar; return st.last < 0 ? NaN : this.bar - st.last; },
  };

  private pivot(src: unknown, left: number, right: number, high: boolean): Series {
    const s = this.slot(); this.feed(s, src); const l = this.len(left, 'ta.pivot'); const r = this.len(right, 'ta.pivot'); const c = this.bar - r; let v = NaN;
    if (c - l >= 0) {
      const x = s.inp[c]!; let ok = !Number.isNaN(x);
      for (let i = c - l; ok && i < c; i++) { const y = s.inp[i]!; if (high ? !(x > y) : !(x < y)) ok = false; }
      for (let i = c + 1; ok && i <= this.bar; i++) { const y = s.inp[i]!; if (high ? !(x >= y) : !(x <= y)) ok = false; }
      if (ok) v = x;
    }
    return this.result(s, v);
  }

  // ---- variáveis do Pine transpilado: cada variável é uma série com histórico (`x.cur` = valor atual, `x[1]` = anterior)
  private mkCell(vals: unknown[]): any {
    const rt = this;
    return new Proxy(function cell() { /* alvo */ } as unknown as object, {
      get(_t, p) {
        if (p === 'cur') { const v = vals[rt.bar]; return v === undefined ? NaN : v; }   // sem valor = na
        if (p === 'set') return (v: unknown) => { vals[rt.bar] = unwrap(v); return v; };
        if (p === SER) return true;
        if (p === Symbol.toPrimitive || p === 'valueOf') return () => { const v = vals[rt.bar]; return v === undefined ? NaN : Number(v); };
        if (typeof p === 'string' && p.length > 0 && p.charCodeAt(0) >= 48 && p.charCodeAt(0) <= 57) { const i = rt.bar - Number(p); const v = i >= 0 ? vals[i] : undefined; return v === undefined ? NaN : v; }   // antes do início = na
        return undefined;
      },
    });
  }
  /** Variável normal (`x = ...`): uma série nova por sítio, valor por vela. */
  cell = (): any => { const s = this.slot(); return (s.state ??= this.mkCell([])); };
  /** `var x = init`: inicia-se uma só vez; nas velas seguintes mantém o valor anterior até ser reatribuída. */
  varCell = (init: () => unknown): any => {
    const s = this.slot(); const st = (s.state ??= { vals: [] as unknown[], cell: null as any, inited: false });
    if (!st.cell) st.cell = this.mkCell(st.vals);
    if (!st.inited) { st.vals[this.bar] = unwrap(init()); st.inited = true; } else if (st.vals[this.bar] === undefined) st.vals[this.bar] = st.vals[this.bar - 1];
    return st.cell;
  };

  // ---- outros timeframes/ativos (`request.security`): corre a expressão sobre as velas do outro timeframe, sem repintar (usa a última vela já FECHADA)
  /** Fornece as velas de (símbolo, timeframe): `null` = ainda não há (o executor regista a necessidade e o painel volta a correr com elas). */
  provider: ((symbol: string | null, tf: string) => ScriptBar[] | null) | null = null;
  readonly needs: Array<{ symbol: string | null; tf: string }> = [];
  /** Constrói o ambiente (nomes visíveis ao código) para um Runtime; definido pelo executor. */
  mkEnv: ((rt: Runtime) => Record<string, unknown>) | null = null;
  /** Dados do instrumento do gráfico (para `syminfo.*` e `timeframe.*` do Pine). */
  meta = { ticker: 'SCRIPT', tickerId: '', tf: '1d', mintick: 0.01 };
  security = (symbol: string | null, tf: string, fn: (env: Record<string, unknown>) => unknown): any => {
    const s = this.slot(); const st = (s.state ??= { out: null as number[][] | null, tuple: false, px: [] as Array<Series | null> });
    if (st.out === null) {
      const chartMs = this.bars.length > 1 ? this.bars[1]!.t - this.bars[0]!.t : tfSeconds(tf) * 1000; const htfMs = tfSeconds(tf) * 1000;
      if (!Number.isFinite(htfMs) || htfMs <= 0) throw new Error(`request.security: timeframe desconhecido (${tf})`);
      if (htfMs < chartMs - 1) { if (!this.notes.some((n) => n.includes('inferior'))) this.notes.push(`request.security com timeframe inferior ao do gráfico (${tf}) não é suportado: devolve na.`); st.out = [this.bars.map(() => NaN)]; }
      else {
        const hb = this.provider ? this.provider(symbol, tf) : null;
        if (!hb) { if (!this.needs.some((x) => x.symbol === symbol && x.tf === tf)) this.needs.push({ symbol, tf }); return this.result(s, NaN); }
        const sub = new Runtime(hb, this.values, this.tick, this.amountStep); sub.inSetup = false; sub.isSub = true; sub.meta = this.meta; sub.mkEnv = this.mkEnv; if (!this.mkEnv) throw new Error('request.security: ambiente indisponível'); const env = this.mkEnv(sub);
        const prev = ACTIVE; ACTIVE = sub; let raw: unknown[];
        try { raw = hb.map((_, i) => { sub.begin(i); return unwrap(fn(env)); }); } finally { ACTIVE = prev; }
        st.tuple = raw.length > 0 && Array.isArray(raw[0]); const width = st.tuple ? (raw[0] as unknown[]).length : 1;
        const num = (v: unknown): number => { const x = unwrap(v); return typeof x === 'boolean' ? (x ? 1 : 0) : Number(x); };
        const out: number[][] = Array.from({ length: width }, () => []); let j = -1;
        for (let b = 0; b < this.bars.length; b++) {
          const close = b + 1 < this.bars.length ? this.bars[b + 1]!.t : this.bars[b]!.t + chartMs;   // fecho da vela do gráfico = abertura da seguinte (os meses não têm a mesma duração)
          while (j + 1 < hb.length && (j + 2 < hb.length ? hb[j + 2]!.t : hb[j + 1]!.t + htfMs) <= close) j++;
          for (let c = 0; c < width; c++) out[c]!.push(j >= 0 ? num(st.tuple ? (raw[j] as unknown[])[c] : raw[j]) : NaN);
        }
        st.out = out; for (const n of sub.notes) if (!this.notes.includes(n)) this.notes.push(n);
      }
    }
    if (st.tuple) { return st.out.map((o: number[], c: number) => { o[this.bar] = o[this.bar] ?? NaN; return (st.px[c] ??= this.mk(o)); }); }
    return this.result(s, st.out[0]![this.bar] ?? NaN);
  };

  /** `request.security_lower_tf`: para cada vela do gráfico, a lista dos valores da expressão nas velas do timeframe inferior que a compõem. */
  securityLtf = (symbol: string | null, tf: string, fn: (env: Record<string, unknown>) => unknown): unknown[] => {
    const s = this.slot(); const st = (s.state ??= { out: null as unknown[][] | null });
    if (st.out === null) {
      const chartMs = this.bars.length > 1 ? this.bars[1]!.t - this.bars[0]!.t : 0; const ltfMs = tfSeconds(tf) * 1000;
      if (!Number.isFinite(ltfMs) || ltfMs <= 0) throw new Error(`request.security_lower_tf: timeframe desconhecido (${tf})`);
      if (ltfMs > chartMs + 1) { this.notes.push(`request.security_lower_tf com timeframe (${tf}) superior ao do gráfico: devolve listas vazias.`); st.out = this.bars.map(() => []); }
      else {
        const hb = this.provider ? this.provider(symbol, tf) : null;
        if (!hb) { if (!this.needs.some((x) => x.symbol === symbol && x.tf === tf)) this.needs.push({ symbol, tf }); return []; }
        const sub = new Runtime(hb, this.values, this.tick, this.amountStep); sub.inSetup = false; sub.isSub = true; sub.meta = this.meta; sub.mkEnv = this.mkEnv; if (!this.mkEnv) throw new Error('request.security_lower_tf: ambiente indisponível'); const env = this.mkEnv(sub);
        const prev = ACTIVE; ACTIVE = sub; let vals: unknown[];
        try { vals = hb.map((_, i) => { sub.begin(i); return unwrap(fn(env)); }); } finally { ACTIVE = prev; }
        if (hb.length > 0 && hb[0]!.t > this.bars[0]!.t + chartMs) { const n = `request.security_lower_tf (${tf}): só há velas desde ${new Date(hb[0]!.t).toISOString().slice(0, 10)}; as velas do gráfico anteriores ficam com listas vazias.`; if (!this.notes.includes(n)) this.notes.push(n); }
        const out: unknown[][] = []; let j = 0;
        for (let b = 0; b < this.bars.length; b++) { const t0 = this.bars[b]!.t; const t1 = b + 1 < this.bars.length ? this.bars[b + 1]!.t : t0 + chartMs; while (j < hb.length && hb[j]!.t < t0) j++; const arr: unknown[] = []; let k = j; while (k < hb.length && hb[k]!.t < t1) arr.push(vals[k++]); out.push(arr); }
        // expressão em tuplo ([open, close, volume]): devolve uma lista por componente
        const tuple = vals.length > 0 && Array.isArray(vals[0]); if (tuple) { const w = (vals[0] as unknown[]).length; for (let b = 0; b < out.length; b++) out[b] = Array.from({ length: w }, (_, c) => out[b]!.map((x) => (x as unknown[])[c])); }
        st.out = out; for (const n of sub.notes) if (!this.notes.includes(n)) this.notes.push(n);
      }
    }
    return st.out[this.bar] ?? [];
  };

  // ---- entradas
  private input(kind: InputKind, title: string, def: number | boolean | string, o: { min?: number; max?: number; step?: number; options?: string[] } = {}): number | boolean | string {
    const id = String(title);
    if (!this.decls.has(id)) {
      // o código do utilizador (ou de um .pine de terceiros) escolhe estes valores e a interface mostra-os: só entram números finitos, texto e booleanos
      const fin = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
      const d: InputDecl = { id, kind, title: id, def: kind === 'bool' ? Boolean(def) : kind === 'string' ? String(def) : (fin(Number(def)) ?? 0) };
      const mn = fin(o.min), mx = fin(o.max), sp = fin(o.step); if (mn !== undefined) d.min = mn; if (mx !== undefined) d.max = mx; if (sp !== undefined) d.step = sp;
      if (Array.isArray(o.options)) d.options = o.options.slice(0, 100).map((x) => String(x).slice(0, 80));
      this.decls.set(id, d);
    }
    const raw = this.values[id]; let v: number | boolean | string = def;
    if (raw !== undefined) {
      if (kind === 'bool') v = raw === true || raw === 'true';
      else if (kind === 'string') v = String(raw);
      else { const x = Number(raw); if (Number.isFinite(x)) v = kind === 'int' ? Math.trunc(x) : x; }
    }
    if (typeof v === 'number') { if (typeof o.min === 'number' && Number.isFinite(o.min)) v = Math.max(o.min, v); if (typeof o.max === 'number' && Number.isFinite(o.max)) v = Math.min(o.max, v); }
    return v;
  }
  readonly inputApi = {
    int: (title: string, def: number, o?: { min?: number; max?: number; step?: number }): number => this.input('int', title, def, o) as number,
    float: (title: string, def: number, o?: { min?: number; max?: number; step?: number }): number => this.input('float', title, def, o) as number,
    bool: (title: string, def: boolean): boolean => this.input('bool', title, def) as boolean,
    string: (title: string, def: string, o?: { options?: string[] }): string => this.input('string', title, def, o) as string,
  };

  // ---- saídas visuais
  readonly colorApi = { ...COLORS, new: (c: string, alpha: number): string => { const m = /^#([0-9a-f]{6})$/i.exec(c); if (!m) return c; const a = Math.round(Math.max(0, Math.min(1, 1 - alpha / 100)) * 255); return `#${m[1]}${a.toString(16).padStart(2, '0')}`; } };
  plot = (value: unknown, o: { title?: string; color?: string; width?: number; pane?: 'price' | 'separate' } = {}): void => {
    const s = this.slot(); const idx = this.slotIndex(); void s;
    let p = this.plots.get(idx);
    if (!p) { p = { id: `p${idx}`, title: o.title ?? `Plot ${this.plots.size + 1}`, color: o.color ?? COLORS['blue']!, width: Math.max(1, Math.min(6, o.width ?? 2)), pane: o.pane ?? (this.overlay ? 'price' : 'separate'), points: [] }; this.plots.set(idx, p); }
    const v = Number(value); if (Number.isFinite(v)) { p.points.push([this.bars[this.bar]!.t, v]); (p.colors ??= []).push(o.color ?? p.color); }
  };
  plotshape = (cond: unknown, o: { text?: string; location?: 'above' | 'below'; color?: string; textColor?: string } = {}): void => {
    this.slot(); if (cond) this.labels.push({ t: this.bars[this.bar]!.t, text: o.text ?? '', below: o.location === 'below', color: o.color ?? COLORS['blue']!, textColor: o.textColor ?? '#ffffff' });
  };
  bgcolor = (color: string, cond: unknown = true): void => { this.slot(); if (cond) this.bg.push({ t: this.bars[this.bar]!.t, color }); };
  hline = (price: number, o: { color?: string; title?: string; pane?: 'price' | 'separate' } = {}): void => {
    this.slot(); if (this.bar === 0) this.hlines.push({ price: Number(price), color: o.color ?? COLORS['gray']!, title: o.title ?? '', pane: o.pane ?? (this.overlay ? 'price' : 'separate') });
  };
  log = (...a: unknown[]): void => { if (this.logs.length < 500) this.logs.push(`[vela ${this.bar}] ` + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };

  // ---- declarações
  indicator = (o: { name?: string; overlay?: boolean } = {}): void => { this.kind = 'indicator'; this.name = o.name ?? this.name; this.overlay = o.overlay !== false; };
  declareStrategy = (o: { name?: string; overlay?: boolean; initialCapital?: number; commissionPct?: number; slippageTicks?: number; slippagePct?: number; qtyType?: 'percent_of_equity' | 'cash' | 'fixed'; qtyValue?: number } = {}): void => {
    this.kind = 'strategy'; this.name = o.name ?? this.name; this.overlay = o.overlay !== false;
    this.brokerCfg = { initialCapital: o.initialCapital, commissionPct: o.commissionPct, slippageTicks: o.slippageTicks, slippagePct: o.slippagePct, qtyType: o.qtyType, qtyValue: o.qtyValue };
  };
  /** Cria o emulador depois de o código inicial correr (com a configuração do `strategy({...})`). */
  makeBroker(): void {
    if (this.kind !== 'strategy') return;
    const c = this.brokerCfg; const cap = Number(c.initialCapital ?? 10000);
    if (!(cap > 0)) throw new Error('strategy: initialCapital tem de ser > 0');
    this.broker = new ScriptBroker({ initialCapital: cap, commissionPct: Math.max(0, Number(c.commissionPct ?? 0.1)), slippageTicks: Math.max(0, Number(c.slippageTicks ?? 0)), slippagePct: Math.max(0, Number(c.slippagePct ?? 0)), tick: this.tick, amountStep: this.amountStep, qtyType: c.qtyType ?? 'percent_of_equity', qtyValue: Number(c.qtyValue ?? 100) });
  }
  private needBroker(): ScriptBroker { if (!this.broker) throw new Error('Falta declarar strategy({ ... }) no início do script para usar strategy.*'); return this.broker; }
  readonly strategyApi = {
    entry: (id: string, dir: Dir, o: { qty?: number; comment?: string } = {}): void => { if (dir !== 'long' && dir !== 'short') throw new Error("strategy.entry: a direção tem de ser 'long' ou 'short'"); this.needBroker().placeEntry(String(id), dir, o.qty === undefined ? null : Number(o.qty), o.comment ?? String(id)); },
    close: (id: string, o: { comment?: string } = {}): void => this.needBroker().placeClose(String(id), o.comment ?? `close ${id}`),
    close_all: (o: { comment?: string } = {}): void => this.needBroker().placeClose(null, o.comment ?? 'close'),
    exit: (id: string, o: { from?: string; stop?: number; limit?: number; comment?: string } = {}): void => {
      const st = o.stop === undefined || Number.isNaN(Number(o.stop)) ? null : Number(o.stop); const li = o.limit === undefined || Number.isNaN(Number(o.limit)) ? null : Number(o.limit);
      if (st === null && li === null) return;   // sem preços válidos (na): nada a colocar
      this.needBroker().placeExit(String(id), o.from === undefined ? null : String(o.from), st, li, o.comment ?? String(id));
    },
    cancel_all: (): void => this.needBroker().cancelAll(),
  };
  /** O mesmo objeto com os campos de leitura ligados ao emulador. */
  strategyObject(): Record<string, unknown> {
    const rt = this; const api = this.strategyApi;
    return Object.defineProperties({ entry: api.entry, close: api.close, close_all: api.close_all, exit: api.exit, cancel_all: api.cancel_all } as Record<string, unknown>, {
      position_size: { get: () => rt.broker?.positionSize ?? 0 }, position_avg_price: { get: () => rt.broker?.avgPrice ?? NaN },
      equity: { get: () => (rt.broker ? rt.broker.equity(rt.bars[rt.bar]!.c) : NaN) }, netprofit: { get: () => rt.broker?.netProfit ?? 0 }, closedtrades: { get: () => rt.broker?.trades.length ?? 0 },
    });
  }
}

export { na, nz };
