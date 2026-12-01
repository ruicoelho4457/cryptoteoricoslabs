/**
 * Smart Money Concepts (SMC) — porte para TypeScript do indicador Pine v5 «SMC Crypto | Perfis e Correcoes» (derivado do
 * «Smart Money Concepts» da LuxAlgo, licença CC BY-NC-SA 4.0 — uso não comercial, com atribuição e partilha nas mesmas condições;
 * ver docs/INDICATORS.md e docs/THIRD_PARTY.md). Este ficheiro é um derivado adaptado, não o original.
 *
 * Fidelidade ao Pine (ordem das operações em CADA vela fechada):
 *  1. ATR (RMA de tr(handle_na=true)), média cumulativa do true range, filtro de velas de alta volatilidade (parsedHigh/parsedLow);
 *  2. pernas (leg) swing/interno/EQ: high[size] > highest(size) → perna descendente; low[size] < lowest(size) → ascendente;
 *  3. pivôs (getCurrentStructure) swing → interno → EQH/EQL, só em velas confirmadas e com o perfil ativo;
 *  4. cruzamentos do fecho com os pivôs JÁ atualizados (ta.crossover/crossunder com o nível da vela anterior);
 *  5. displayStructure(interno) → displayStructure(swing) → deleteOrderBlocks → FVG → trailing extremes.
 * O estado só muda em velas fechadas (barstate.isconfirmed): a vela em formação nunca altera nada.
 * Diferenças assumidas: sem «Color Candles»; FVG só no timeframe do gráfico; níveis D/W/M vêm de velas superiores da exchange (contexto).
 */
import { normalizeParams } from './params.ts';
import type { Bar, EngineIndicatorDef, EngineRun, IndicatorContext, ParamSpec, Params, PeriodLevel } from './types.ts';

const BULLISH = 1; const BEARISH = -1;
const MAX_BUFFER_BARS = 5000;
const MAX_FVG = 100;
const MAX_OB = 100;
const MAX_OBJECTS = 500;

export interface SmcParams extends Params {
  profile: string; showPanel: boolean; mode: string; style: string;
  internalLength: number; atrLength: number;
  showInternals: boolean; internalBull: string; internalBear: string; confluence: boolean; internalSize: string;
  showStructure: boolean; swingBull: string; swingBear: string; swingSize: string;
  showSwings: boolean; swingsLength: number; showHighLow: boolean;
  showInternalOB: boolean; internalOBCount: number; showSwingOB: boolean; swingOBCount: number; obFilter: string; obMitigation: string;
  showEQ: boolean; eqLength: number; eqThreshold: number; eqSize: string;
  showFVG: boolean; fvgAuto: boolean; fvgExtend: number;
  showDaily: boolean; dailyStyle: string; showWeekly: boolean; weeklyStyle: string; showMonthly: boolean; monthlyStyle: string;
  showPD: boolean;
}

const STRUCT = [{ value: 'All', label: 'Todas' }, { value: 'BOS', label: 'BOS' }, { value: 'CHoCH', label: 'CHoCH' }];
const SIZES = [{ value: 'tiny', label: 'Pequena' }, { value: 'small', label: 'Média' }, { value: 'normal', label: 'Grande' }];
const LSTYLE = [{ value: 'solid', label: 'Contínua' }, { value: 'dashed', label: 'Tracejada' }, { value: 'dotted', label: 'Pontilhada' }];
const P1 = 'Perfil'; const P2 = 'Estrutura interna'; const P3 = 'Estrutura swing'; const P4 = 'Order blocks'; const P5 = 'EQH / EQL'; const P6 = 'Fair value gaps'; const P7 = 'Máximos e mínimos anteriores'; const P8 = 'Premium / Discount';

const PARAMS: readonly ParamSpec[] = [
  { key: 'profile', group: P1, label: 'Perfil', type: 'enum', default: 'Auto', hint: 'Auto acompanha o timeframe do gráfico. Um perfil explícito só opera nesse timeframe. «Manual» usa os campos abaixo; nos perfis só o aspeto, tamanhos e modo se mantêm.', options: ['Auto', 'Manual', '5m', '15m', '1h', '4h', '1D', '1W', '1M'].map((v) => ({ value: v, label: v })) },
  { key: 'showPanel', group: P1, label: 'Mostrar configuração efetiva', type: 'bool', default: true },
  { key: 'mode', group: P1, label: 'Modo', type: 'enum', default: 'Historical', options: [{ value: 'Historical', label: 'Histórico' }, { value: 'Present', label: 'Só o mais recente' }] },
  { key: 'style', group: P1, label: 'Estilo', type: 'enum', default: 'Colored', options: [{ value: 'Colored', label: 'Cores' }, { value: 'Monochrome', label: 'Monocromático' }] },
  { key: 'internalLength', group: P1, label: 'Manual · comprimento interno', type: 'int', default: 5, min: 1, max: 100 },
  { key: 'atrLength', group: P1, label: 'Manual · comprimento do ATR', type: 'int', default: 200, min: 2, max: 500 },
  { key: 'showInternals', group: P2, label: 'Manual · estrutura interna', type: 'bool', default: true },
  { key: 'internalBull', group: P2, label: 'Manual · alta', type: 'enum', default: 'All', options: STRUCT },
  { key: 'internalBear', group: P2, label: 'Manual · baixa', type: 'enum', default: 'All', options: STRUCT },
  { key: 'confluence', group: P2, label: 'Manual · filtro de confluência', type: 'bool', default: false },
  { key: 'internalSize', group: P2, label: 'Tamanho das etiquetas', type: 'enum', default: 'tiny', options: SIZES },
  { key: 'showStructure', group: P3, label: 'Manual · estrutura swing', type: 'bool', default: true },
  { key: 'swingBull', group: P3, label: 'Manual · alta', type: 'enum', default: 'All', options: STRUCT },
  { key: 'swingBear', group: P3, label: 'Manual · baixa', type: 'enum', default: 'All', options: STRUCT },
  { key: 'swingSize', group: P3, label: 'Tamanho das etiquetas', type: 'enum', default: 'small', options: SIZES },
  { key: 'showSwings', group: P3, label: 'Manual · pontos swing (HH/HL/LH/LL)', type: 'bool', default: false },
  { key: 'swingsLength', group: P3, label: 'Manual · comprimento swing', type: 'int', default: 50, min: 10, max: 500 },
  { key: 'showHighLow', group: P3, label: 'Manual · Strong/Weak High/Low', type: 'bool', default: true },
  { key: 'showInternalOB', group: P4, label: 'Manual · OB internos', type: 'bool', default: true },
  { key: 'internalOBCount', group: P4, label: 'Manual · nº de OB internos', type: 'int', default: 5, min: 1, max: 20 },
  { key: 'showSwingOB', group: P4, label: 'Manual · OB swing', type: 'bool', default: false },
  { key: 'swingOBCount', group: P4, label: 'Manual · nº de OB swing', type: 'int', default: 5, min: 1, max: 20 },
  { key: 'obFilter', group: P4, label: 'Manual · filtro de volatilidade', type: 'enum', default: 'Atr', options: [{ value: 'Atr', label: 'ATR' }, { value: 'Range', label: 'Amplitude média acumulada' }] },
  { key: 'obMitigation', group: P4, label: 'Manual · invalidação', type: 'enum', default: 'HighLow', options: [{ value: 'Close', label: 'Fecho' }, { value: 'HighLow', label: 'Máximo/Mínimo' }] },
  { key: 'showEQ', group: P5, label: 'Manual · EQH/EQL', type: 'bool', default: true },
  { key: 'eqLength', group: P5, label: 'Manual · velas de confirmação', type: 'int', default: 3, min: 1, max: 100 },
  { key: 'eqThreshold', group: P5, label: 'Manual · limiar (× ATR)', type: 'float', default: 0.1, min: 0.01, max: 0.5, step: 0.01 },
  { key: 'eqSize', group: P5, label: 'Tamanho das etiquetas', type: 'enum', default: 'tiny', options: SIZES },
  { key: 'showFVG', group: P6, label: 'Manual · fair value gaps', type: 'bool', default: false },
  { key: 'fvgAuto', group: P6, label: 'Manual · limiar automático', type: 'bool', default: true },
  { key: 'fvgExtend', group: P6, label: 'Manual · prolongar (velas)', type: 'int', default: 1, min: 0, max: 500 },
  { key: 'showDaily', group: P7, label: 'Manual · diário', type: 'bool', default: false },
  { key: 'dailyStyle', group: P7, label: 'Linha diário', type: 'enum', default: 'solid', options: LSTYLE },
  { key: 'showWeekly', group: P7, label: 'Manual · semanal', type: 'bool', default: false },
  { key: 'weeklyStyle', group: P7, label: 'Linha semanal', type: 'enum', default: 'solid', options: LSTYLE },
  { key: 'showMonthly', group: P7, label: 'Manual · mensal', type: 'bool', default: false },
  { key: 'monthlyStyle', group: P7, label: 'Linha mensal', type: 'enum', default: 'solid', options: LSTYLE },
  { key: 'showPD', group: P8, label: 'Manual · zonas Premium/Discount', type: 'bool', default: false },
];

// ------------------------------------------------------------------------------ perfis (configuração efetiva)
const TF_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800, M: 2_628_000 };
export function tfSeconds(tf: string): number {
  const m = /^(\d+)([smhdwM])$/.exec(tf);
  return m ? Number(m[1]) * TF_SECONDS[m[2]!]! : 0;
}
const PROFILE_TF: Record<string, string> = { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1D': '1d', '1W': '1w', '1M': '1M' };
const AUTO_PROFILE: Record<string, string> = { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h', '1d': '1D', '1w': '1W', '1M': '1M' };
const PRESET_SWING: Record<string, number> = { '5m': 50, '15m': 40, '1h': 30, '4h': 25, '1D': 20, '1W': 10, '1M': 10 };

export interface SmcEffective {
  profile: string; manual: boolean; operational: boolean; status: string;
  swingLen: number; internalLen: number; atrLen: number;
  showInternals: boolean; internalBull: string; internalBear: string; confluence: boolean;
  showStructure: boolean; swingBull: string; swingBear: string; showSwings: boolean; showHighLow: boolean;
  showInternalOB: boolean; internalOBCount: number; showSwingOB: boolean; swingOBCount: number; obFilter: string; obMitigation: string;
  showEQ: boolean; eqLen: number; eqThreshold: number; showFVG: boolean; fvgAuto: boolean; fvgExtend: number;
  showDaily: boolean; showWeekly: boolean; showMonthly: boolean; showPD: boolean;
}

export function effectiveSettings(p: SmcParams, timeframe: string): SmcEffective {
  const active = p.profile === 'Auto' ? (AUTO_PROFILE[timeframe] ?? 'Manual') : p.profile;
  const manual = active === 'Manual';
  const profileTf = PROFILE_TF[active];
  const matches = manual || (profileTf !== undefined && tfSeconds(profileTf) === tfSeconds(timeframe));
  const slow = active === '1W' || active === '1M';
  const intraday = tfSeconds(timeframe) < 86_400;
  const m = <T>(manualValue: T, preset: T): T => (manual ? manualValue : preset);
  return {
    profile: active, manual, operational: matches,
    status: matches ? 'Ativo | sinais só no fecho' : `SUSPENSO: mudar o gráfico para ${profileTf ?? active}`,
    swingLen: manual ? p.swingsLength : (PRESET_SWING[active] ?? 20), internalLen: manual ? p.internalLength : 5, atrLen: manual ? p.atrLength : 200,
    showInternals: m(p.showInternals, !slow), internalBull: m(p.internalBull, 'CHoCH'), internalBear: m(p.internalBear, 'CHoCH'), confluence: m(p.confluence, false),
    showStructure: m(p.showStructure, true), swingBull: m(p.swingBull, 'All'), swingBear: m(p.swingBear, 'All'), showSwings: m(p.showSwings, false), showHighLow: m(p.showHighLow, true),
    showInternalOB: m(p.showInternalOB, false), internalOBCount: m(p.internalOBCount, 3), showSwingOB: m(p.showSwingOB, true), swingOBCount: m(p.swingOBCount, 3),
    obFilter: manual ? p.obFilter : slow ? 'Range' : 'Atr', obMitigation: m(p.obMitigation, 'Close'),
    showEQ: m(p.showEQ, !slow), eqLen: m(p.eqLength, 3), eqThreshold: m(p.eqThreshold, 0.1),
    showFVG: m(p.showFVG, false), fvgAuto: m(p.fvgAuto, true), fvgExtend: m(p.fvgExtend, 5),
    showDaily: m(p.showDaily, intraday), showWeekly: m(p.showWeekly, !slow), showMonthly: m(p.showMonthly, active === '1D' || active === '1W'), showPD: m(p.showPD, false),
  };
}

/** Períodos anteriores (D/W/M) que o perfil pede e que o timeframe do gráfico permite (`not higherTimeframe`). */
export function levelsWanted(e: SmcEffective, timeframe: string): Array<'D' | 'W' | 'M'> {
  if (!e.operational) return [];
  const secs = tfSeconds(timeframe);
  const out: Array<'D' | 'W' | 'M'> = [];
  if (e.showDaily && secs <= 86_400) out.push('D');
  if (e.showWeekly && secs <= 604_800) out.push('W');
  if (e.showMonthly && secs <= 2_628_000) out.push('M');
  return out;
}

// ----------------------------------------------------------------------------------------------- tipos de saída
export type StructureTag = 'BOS' | 'CHoCH';
export interface StructureEvent { k: 'structure'; internal: boolean; bullish: boolean; tag: StructureTag; t0: number; level: number; t1: number; idx0: number; idx1: number; labelIdx: number; shown: boolean }
export interface SwingPointEvent { k: 'swing'; kind: 'HH' | 'LH' | 'HL' | 'LL'; t: number; level: number }
export interface EqualEvent { k: 'eq'; high: boolean; t0: number; p0: number; t1: number; p1: number; labelIdx: number }
export type SmcEvent = StructureEvent | SwingPointEvent | EqualEvent;
export interface OrderBlock { high: number; low: number; t: number; bias: 1 | -1 }
export interface Fvg { top: number; bottom: number; bias: 1 | -1; t0: number; t1: number; tEnd: number }
export interface Trailing { top: number | null; bottom: number | null; barTime: number | null; barIndex: number | null; lastTopTime: number | null; lastBottomTime: number | null }
export interface SmcSnapshot {
  eff: SmcEffective;
  events: SmcEvent[];
  internalOBs: OrderBlock[]; swingOBs: OrderBlock[];
  fvgs: Fvg[];
  trailing: Trailing;
  swingBias: number; internalBias: number;
  processed: number;
  lastTime: number | null;
  barMs: number;
}

interface Pivot { cur: number | null; last: number | null; crossed: boolean; t: number; idx: number }
const newPivot = (): Pivot => ({ cur: null, last: null, crossed: false, t: 0, idx: 0 });

/** Motor mutável: recebe velas FECHADAS por ordem. */
export class SmcEngine {
  readonly T: number[] = []; readonly O: number[] = []; readonly H: number[] = []; readonly L: number[] = []; readonly C: number[] = [];
  private cumTr = 0; private rma: number | null = null; private seedSum = 0;
  private cumBody = 0;
  private readonly leg = { swing: 0, internal: 0, equal: 0 };
  private readonly swingHigh = newPivot(); private readonly swingLow = newPivot();
  private readonly internalHigh = newPivot(); private readonly internalLow = newPivot();
  private readonly equalHigh = newPivot(); private readonly equalLow = newPivot();
  private swingBias = 0; private internalBias = 0;
  private trailing: Trailing = { top: null, bottom: null, barTime: null, barIndex: null, lastTopTime: null, lastBottomTime: null };
  private ph: Array<number | null> = []; private pl: Array<number | null> = []; private pt: number[] = [];
  private swingOBs: OrderBlock[] = []; private internalOBs: OrderBlock[] = [];
  private fvgs: Fvg[] = [];
  private events: SmcEvent[] = [];
  /** Níveis (fim da vela anterior) dos pivôs, para ta.crossover/crossunder. */
  private prev = { ih: null as number | null, il: null as number | null, sh: null as number | null, sl: null as number | null };

  constructor(readonly eff: SmcEffective, readonly timeframe: string) {}

  get processed(): number { return this.T.length; }

  push(bar: Bar): void {
    const n = this.T.length;
    const e = this.eff;
    const pc = n > 0 ? this.C[n - 1]! : null;
    this.T.push(bar.t); this.O.push(bar.o); this.H.push(bar.h); this.L.push(bar.l); this.C.push(bar.c);
    const hl = bar.h - bar.l;
    const tr = pc === null ? hl : Math.max(hl, Math.abs(bar.h - pc), Math.abs(bar.l - pc));
    this.cumTr += tr;
    const cmr = this.cumTr / (n + 1);
    // ta.atr(atrLength) = rma(tr(true))
    const N = e.atrLen;
    if (n + 1 < N) { this.seedSum += tr; this.rma = null; } else if (n + 1 === N) { this.rma = (this.seedSum + tr) / N; } else { const a = 1 / N; this.rma = a * tr + (1 - a) * this.rma!; }
    const atr = this.rma;
    const vol = e.obFilter === 'Atr' ? (atr ?? cmr) : cmr;
    const highVol = hl >= 2 * vol;
    this.ph.push(highVol ? null : bar.h); this.pl.push(highVol ? null : bar.l); this.pt.push(bar.t);
    if (this.ph.length > MAX_BUFFER_BARS) { this.ph.shift(); this.pl.shift(); this.pt.shift(); }

    const bodyPct = bar.o !== 0 ? ((bar.c - bar.o) / bar.o) * 100 : 0;
    const meanBodyPrev = n > 0 ? this.cumBody / n : null; // fvgMeanAbsBody[1]
    this.cumBody += Math.abs(bodyPct);

    // pernas e variações
    const legs = { swing: this.nextLeg(e.swingLen, this.leg.swing), internal: this.nextLeg(e.internalLen, this.leg.internal), equal: this.nextLeg(e.eqLen, this.leg.equal) };
    const chg = n === 0 ? null : { swing: legs.swing - this.leg.swing, internal: legs.internal - this.leg.internal, equal: legs.equal - this.leg.equal };
    this.leg.swing = legs.swing; this.leg.internal = legs.internal; this.leg.equal = legs.equal;

    if (e.operational) {
      this.currentStructure(e.swingLen, chg?.swing ?? null, false, false, atr);
      this.currentStructure(e.internalLen, chg?.internal ?? null, false, true, atr);
      if (e.showEQ) this.currentStructure(e.eqLen, chg?.equal ?? null, true, false, atr);
    }
    // cruzamentos com os pivôs JÁ atualizados; o nível da vela anterior vem de `prev`
    const c = bar.c;
    const cross = (level: number | null, prevLevel: number | null, up: boolean): boolean => {
      if (level === null || pc === null || prevLevel === null) return false;
      return up ? c > level && pc <= prevLevel : c < level && pc >= prevLevel;
    };
    const ihC = cross(this.internalHigh.cur, this.prev.ih, true); const ilC = cross(this.internalLow.cur, this.prev.il, false);
    const shC = cross(this.swingHigh.cur, this.prev.sh, true); const slC = cross(this.swingLow.cur, this.prev.sl, false);

    if (e.operational) {
      if (e.showInternals || e.showInternalOB) this.displayStructure(true, ihC, ilC, bar, n);
      if (e.showStructure || e.showSwingOB || e.showHighLow || e.showPD) this.displayStructure(false, shC, slC, bar, n);
      if (e.showInternalOB) this.deleteOrderBlocks(true, bar);
      if (e.showSwingOB) this.deleteOrderBlocks(false, bar);
      if (e.showFVG) { this.deleteFvgs(bar); this.drawFvgs(bar, n, meanBodyPrev); }
      if (e.showHighLow || e.showPD) this.updateTrailing(bar);
    }
    this.prev = { ih: this.internalHigh.cur, il: this.internalLow.cur, sh: this.swingHigh.cur, sl: this.swingLow.cur };
  }

  /** leg(size): 0 = perna descendente (BEARISH_LEG), 1 = ascendente. Sem histórico suficiente mantém o valor. */
  private nextLeg(size: number, current: number): number {
    const n = this.T.length - 1; // índice da vela atual (já inserida)
    if (n - size < 0) return current;
    let hi = -Infinity; let lo = Infinity;
    for (let i = n - size + 1; i <= n; i++) { if (this.H[i]! > hi) hi = this.H[i]!; if (this.L[i]! < lo) lo = this.L[i]!; }
    if (this.H[n - size]! > hi) return 0;
    if (this.L[n - size]! < lo) return 1;
    return current;
  }

  private currentStructure(size: number, change: number | null, equal: boolean, internal: boolean, atr: number | null): void {
    if (change === null || change === 0) return;
    const n = this.T.length - 1;
    const i = n - size; // vela do pivô
    const pivotLow = change > 0;
    const e = this.eff;
    if (pivotLow) {
      const p = equal ? this.equalLow : internal ? this.internalLow : this.swingLow;
      if (equal && atr !== null && p.cur !== null && Math.abs(p.cur - this.L[i]!) < e.eqThreshold * atr) {
        this.events.push({ k: 'eq', high: false, t0: p.t, p0: p.cur, t1: this.T[i]!, p1: this.L[i]!, labelIdx: Math.round(0.5 * (p.idx + i)) });
      }
      p.last = p.cur; p.cur = this.L[i]!; p.crossed = false; p.t = this.T[i]!; p.idx = i;
      if (!equal && !internal) { this.trailing.bottom = p.cur; this.trailing.barTime = p.t; this.trailing.barIndex = p.idx; this.trailing.lastBottomTime = p.t; }
      if (e.showSwings && !internal && !equal) this.events.push({ k: 'swing', kind: p.last !== null && p.cur < p.last ? 'LL' : 'HL', t: p.t, level: p.cur });
    } else {
      const p = equal ? this.equalHigh : internal ? this.internalHigh : this.swingHigh;
      if (equal && atr !== null && p.cur !== null && Math.abs(p.cur - this.H[i]!) < e.eqThreshold * atr) {
        this.events.push({ k: 'eq', high: true, t0: p.t, p0: p.cur, t1: this.T[i]!, p1: this.H[i]!, labelIdx: Math.round(0.5 * (p.idx + i)) });
      }
      p.last = p.cur; p.cur = this.H[i]!; p.crossed = false; p.t = this.T[i]!; p.idx = i;
      if (!equal && !internal) { this.trailing.top = p.cur; this.trailing.barTime = p.t; this.trailing.barIndex = p.idx; this.trailing.lastTopTime = p.t; }
      if (e.showSwings && !internal && !equal) this.events.push({ k: 'swing', kind: p.last !== null && p.cur > p.last ? 'HH' : 'LH', t: p.t, level: p.cur });
    }
    if (this.events.length > MAX_OBJECTS * 3) this.events.splice(0, this.events.length - MAX_OBJECTS * 3);
  }

  private displayStructure(internal: boolean, bullCross: boolean, bearCross: boolean, bar: Bar, n: number): void {
    const e = this.eff;
    const upperWick = bar.h - Math.max(bar.c, bar.o); const lowerWick = Math.min(bar.c, bar.o) - bar.l;
    const bullishBar = !e.confluence || upperWick > lowerWick;
    const bearishBar = !e.confluence || upperWick < lowerWick;
    const neq = (a: number | null, b: number | null) => (a === null || b === null ? true : a !== b); // na != x é verdadeiro (NaN)
    const bullFilter = internal ? e.internalBull : e.swingBull; const bearFilter = internal ? e.internalBear : e.swingBear;
    const showStruct = internal ? e.showInternals : e.showStructure;
    const wantOB = internal ? e.showInternalOB : e.showSwingOB;

    let p = internal ? this.internalHigh : this.swingHigh;
    const extraBull = internal ? neq(this.internalHigh.cur, this.swingHigh.cur) && bullishBar : true;
    if (bullCross && !p.crossed && extraBull) {
      const tag: StructureTag = this.trendBias(internal) === BEARISH ? 'CHoCH' : 'BOS';
      p.crossed = true; this.setBias(internal, BULLISH);
      const shown = showStruct && (bullFilter === 'All' || (bullFilter === 'BOS' && tag !== 'CHoCH') || (bullFilter === 'CHoCH' && tag === 'CHoCH'));
      this.events.push({ k: 'structure', internal, bullish: true, tag, t0: p.t, level: p.cur!, t1: bar.t, idx0: p.idx, idx1: n, labelIdx: Math.round(0.5 * (p.idx + n)), shown });
      if (wantOB) this.storeOrderBlock(p, internal, BULLISH);
    }
    p = internal ? this.internalLow : this.swingLow;
    const extraBear = internal ? neq(this.internalLow.cur, this.swingLow.cur) && bearishBar : true;
    if (bearCross && !p.crossed && extraBear) {
      const tag: StructureTag = this.trendBias(internal) === BULLISH ? 'CHoCH' : 'BOS';
      p.crossed = true; this.setBias(internal, BEARISH);
      const shown = showStruct && (bearFilter === 'All' || (bearFilter === 'BOS' && tag !== 'CHoCH') || (bearFilter === 'CHoCH' && tag === 'CHoCH'));
      this.events.push({ k: 'structure', internal, bullish: false, tag, t0: p.t, level: p.cur!, t1: bar.t, idx0: p.idx, idx1: n, labelIdx: Math.round(0.5 * (p.idx + n)), shown });
      if (wantOB) this.storeOrderBlock(p, internal, BEARISH);
    }
  }
  private trendBias(internal: boolean): number { return internal ? this.internalBias : this.swingBias; }
  private setBias(internal: boolean, v: number): void { if (internal) this.internalBias = v; else this.swingBias = v; }

  private storeOrderBlock(p: Pivot, internal: boolean, bias: 1 | -1): void {
    const size = this.ph.length;
    const bufferStart = this.T.length - 1 - size + 1;
    const startIndex = p.idx - bufferStart;
    const endIndex = size - 2;
    if (startIndex < 0 || startIndex > endIndex) return;
    let extreme: number | null = null; let at = -1;
    for (let i = startIndex; i <= endIndex; i++) {
      const cand = bias === BEARISH ? this.ph[i]! : this.pl[i]!;
      if (cand === null) continue;
      if (extreme === null || (bias === BEARISH ? cand > extreme : cand < extreme)) { extreme = cand; at = i; }
    }
    if (at < 0) return;
    const list = internal ? this.internalOBs : this.swingOBs;
    if (list.length >= MAX_OB) list.pop();
    list.unshift({ high: this.ph[at]!, low: this.pl[at]!, t: this.pt[at]!, bias });
  }

  private deleteOrderBlocks(internal: boolean, bar: Bar): void {
    const list = internal ? this.internalOBs : this.swingOBs;
    const bearSrc = this.eff.obMitigation === 'Close' ? bar.c : bar.h;
    const bullSrc = this.eff.obMitigation === 'Close' ? bar.c : bar.l;
    for (let i = list.length - 1; i >= 0; i--) {
      const b = list[i]!;
      if ((b.bias === BEARISH && bearSrc > b.high) || (b.bias === BULLISH && bullSrc < b.low)) list.splice(i, 1);
    }
  }

  private deleteFvgs(bar: Bar): void {
    for (let i = this.fvgs.length - 1; i >= 0; i--) {
      const g = this.fvgs[i]!;
      if (g.bias === BULLISH ? bar.l <= g.bottom : bar.h >= g.top) this.fvgs.splice(i, 1);
    }
  }

  private drawFvgs(bar: Bar, n: number, meanBodyPrev: number | null): void {
    if (n < 2 || meanBodyPrev === null) return; // precisa de 3 velas e da média anterior
    const midClose = this.C[n - 1]!; const midOpen = this.O[n - 1]!;
    const oldHigh = this.H[n - 2]!; const oldLow = this.L[n - 2]!;
    const delta = midOpen !== 0 ? ((midClose - midOpen) / midOpen) * 100 : 0;
    const threshold = this.eff.fvgAuto ? meanBodyPrev * 2 : 0;
    const bull = bar.l > oldHigh && midClose > oldHigh && delta > threshold;
    const bear = bar.h < oldLow && midClose < oldLow && -delta > threshold;
    const activeBull = bull && bar.l > oldHigh; const activeBear = bear && bar.h < oldLow;
    if (!activeBull && !activeBear) return;
    const a = activeBull ? bar.l : oldLow; const b = activeBull ? oldHigh : bar.h;
    const dt = this.T[n]! - this.T[n - 1]!;
    this.fvgs.unshift({ top: Math.max(a, b), bottom: Math.min(a, b), bias: activeBull ? BULLISH : BEARISH, t0: this.T[n - 1]!, t1: bar.t, tEnd: bar.t + this.eff.fvgExtend * dt });
    if (this.fvgs.length > MAX_FVG) this.fvgs.pop();
  }

  private updateTrailing(bar: Bar): void {
    const t = this.trailing;
    t.top = t.top === null ? null : Math.max(bar.h, t.top);
    t.lastTopTime = t.top !== null && t.top === bar.h ? bar.t : t.lastTopTime;
    t.bottom = t.bottom === null ? null : Math.min(bar.l, t.bottom);
    t.lastBottomTime = t.bottom !== null && t.bottom === bar.l ? bar.t : t.lastBottomTime;
  }

  snapshot(): SmcSnapshot {
    const n = this.T.length;
    return {
      eff: this.eff, events: [...this.events], internalOBs: this.internalOBs.map((b) => ({ ...b })), swingOBs: this.swingOBs.map((b) => ({ ...b })),
      fvgs: this.fvgs.map((g) => ({ ...g })), trailing: { ...this.trailing }, swingBias: this.swingBias, internalBias: this.internalBias,
      processed: n, lastTime: n ? this.T[n - 1]! : null, barMs: n > 1 ? this.T[n - 1]! - this.T[n - 2]! : tfSeconds(this.timeframe) * 1000,
    };
  }
}

const sameBar = (a: Bar, b: Bar) => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c;

/** Mantém o motor sincronizado com as velas do gráfico (a vela em formação nunca altera o estado). */
export class SmcRun implements EngineRun<SmcSnapshot> {
  private bars: Bar[] = [];
  private engine: SmcEngine;
  private eff: SmcEffective;

  constructor(readonly params: SmcParams, private ctx: IndicatorContext) {
    this.eff = effectiveSettings(params, ctx.timeframe);
    this.engine = new SmcEngine(this.eff, ctx.timeframe);
  }
  get length(): number { return this.bars.length; }
  get context(): IndicatorContext { return this.ctx; }
  get barList(): readonly Bar[] { return this.bars; }
  get effective(): SmcEffective { return this.eff; }
  setContext(ctx: IndicatorContext): void {
    const tfChanged = ctx.timeframe !== this.ctx.timeframe;
    this.ctx = ctx;
    if (tfChanged) { this.eff = effectiveSettings(this.params, ctx.timeframe); this.rebuild(); }
  }
  setBars(bars: readonly Bar[]): void { this.bars = [...bars]; this.rebuild(); }

  /** Velas já confirmadas: todas menos a última, que só conta se estiver fechada. */
  private confirmedCount(): number {
    const n = this.bars.length;
    return n > 0 && this.bars[n - 1]!.closed === false ? n - 1 : n;
  }
  private rebuild(): void {
    this.engine = new SmcEngine(this.eff, this.ctx.timeframe);
    const k = this.confirmedCount();
    for (let i = 0; i < k; i++) this.engine.push(this.bars[i]!);
  }
  private absorb(): boolean {
    const k = this.confirmedCount(); let any = false;
    while (this.engine.processed < k) { this.engine.push(this.bars[this.engine.processed]!); any = true; }
    return any;
  }

  upsert(bar: Bar): number {
    const n = this.bars.length;
    if (n === 0 || bar.t > this.bars[n - 1]!.t) { this.bars.push(bar); return this.absorb() ? this.engine.processed - 1 : -1; }
    let i = -1;
    for (let k = n - 1; k >= 0 && this.bars[k]!.t >= bar.t; k--) if (this.bars[k]!.t === bar.t) { i = k; break; }
    if (i >= 0) {
      const old = this.bars[i]!;
      this.bars[i] = bar;
      if (i >= this.engine.processed) return this.absorb() ? this.engine.processed - 1 : -1; // a vela ainda não tinha sido absorvida (em formação → fechada)
      if (sameBar(old, bar)) return -1;
      this.rebuild(); return 0; // vela confirmada corrigida (reconciliação): recomeça
    }
    let at = 0; while (at < n && this.bars[at]!.t < bar.t) at++;
    if (at === 0) return -1;
    this.bars.splice(at, 0, bar);
    this.rebuild(); return 0;
  }
  snapshot(): SmcSnapshot { return this.engine.snapshot(); }
}

export const smc: EngineIndicatorDef<SmcParams, SmcSnapshot> = {
  kind: 'engine',
  id: 'smc',
  name: 'SMC (Smart Money Concepts)',
  version: '1.0.0',
  description: 'Estrutura de mercado (BOS/CHoCH), order blocks, EQH/EQL, fair value gaps, máximos e mínimos anteriores e zonas premium/discount, com perfis por timeframe. Sinais só no fecho da vela.',
  overlay: true,
  // Os order blocks e a estrutura dependem do histórico: um OB ainda não invalidado pode ter milhares de velas. Medido: com 1000 velas faltavam OB antigos em mercados lentos.
  minHistory: 3000,
  params: PARAMS,
  normalize: (raw, mode = 'strict') => normalizeParams(PARAMS, raw, mode) as SmcParams,
  createRun: (p, ctx) => new SmcRun(p, ctx),
  warmup: (p) => Math.max(p.swingsLength, p.internalLength),
};
export type { PeriodLevel };
