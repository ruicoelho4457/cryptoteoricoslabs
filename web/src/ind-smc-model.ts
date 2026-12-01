import type { Bar, IndicatorContext, SmcParams, SmcSnapshot } from '../../src/indicators/index.ts';
import { tfSeconds } from '../../src/indicators/index.ts';

/** Coordenada horizontal: instante + nº de larguras de vela para lá dele (prolongamentos à direita). `edge` = até ao fim do painel. */
export interface X { t: number; bars?: number; edge?: boolean }
export interface LineShape { kind: 'line'; x0: X; y0: number; x1: X; y1: number; color: string; dash: 'solid' | 'dashed' | 'dotted'; width: number }
export interface BoxShape { kind: 'box'; x0: X; y0: number; x1: X; y1: number; fill: string; border: string | null }
export interface LabelShape { kind: 'label'; x: X; y: number; text: string; color: string; size: number; anchor: 'above' | 'below' | 'right' }
export type Shape = LineShape | BoxShape | LabelShape;

const GREEN = '#089981'; const RED = '#F23645'; const BLUE = '#2157f3'; const GRAY = '#878b94'; const MONO_BULL = '#b2b5be'; const MONO_BEAR = '#5d606b';
const SIZE_PX: Record<string, number> = { tiny: 9, small: 11, normal: 14 };
const rgba = (hex: string, transparency: number): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${(1 - transparency / 100).toFixed(2)})`;
};

export interface Model { boxes: BoxShape[]; lines: LineShape[]; labels: LabelShape[]; status: string }

/**
 * Converte o estado do motor nos desenhos do Pine (linhas, caixas e etiquetas), com as mesmas regras de cor, estilo e posição.
 * Pura: não toca no canvas (testável). O que só existe «na última vela» no Pine (order blocks, extremos, zonas, níveis) desenha-se do estado final.
 */
export function buildModel(snap: SmcSnapshot, bars: readonly Bar[], ctx: IndicatorContext, params: SmcParams): Model {
  const e = snap.eff;
  const m: Model = { boxes: [], lines: [], labels: [], status: e.operational ? e.status : e.status };
  if (!e.operational || bars.length === 0) return m;
  const mono = params.style === 'Monochrome';
  const present = params.mode === 'Present';
  const bull = mono ? MONO_BULL : GREEN; const bear = mono ? MONO_BEAR : RED;
  const lastBar = bars[bars.length - 1]!;
  const lastT = snap.lastTime ?? lastBar.t;
  const timeAt = (idx: number): number => bars[Math.max(0, Math.min(bars.length - 1, idx))]!.t;
  const right = (): X => ({ t: lastT, bars: 20 });

  // ---- estrutura (BOS/CHoCH)
  const structures = snap.events.filter((x): x is Extract<typeof x, { k: 'structure' }> => x.k === 'structure' && x.shown);
  const keep = <T,>(list: T[], key: (x: T) => string): T[] => {
    if (!present) return list.slice(-MAX_PER_KIND);
    const last = new Map<string, T>(); for (const x of list) last.set(key(x), x); return [...last.values()];
  };
  for (const s of keep(structures, (x) => `${x.internal}-${x.bullish}`)) {
    const color = s.bullish ? bull : bear;
    m.lines.push({ kind: 'line', x0: { t: s.t0 }, y0: s.level, x1: { t: s.t1 }, y1: s.level, color, dash: s.internal ? 'dashed' : 'solid', width: 1 });
    m.labels.push({ kind: 'label', x: { t: timeAt(s.labelIdx) }, y: s.level, text: s.tag, color, size: SIZE_PX[s.internal ? params.internalSize : params.swingSize] ?? 11, anchor: s.bullish ? 'above' : 'below' });
  }
  // ---- pontos swing (HH/LH/HL/LL)
  const swings = snap.events.filter((x): x is Extract<typeof x, { k: 'swing' }> => x.k === 'swing');
  for (const s of keep(swings, (x) => (x.kind === 'HH' || x.kind === 'LH' ? 'high' : 'low'))) {
    const high = s.kind === 'HH' || s.kind === 'LH';
    m.labels.push({ kind: 'label', x: { t: s.t }, y: s.level, text: s.kind, color: high ? bear : bull, size: 11, anchor: high ? 'above' : 'below' });
  }
  // ---- EQH / EQL
  const eqs = snap.events.filter((x): x is Extract<typeof x, { k: 'eq' }> => x.k === 'eq');
  for (const q of keep(eqs, (x) => String(x.high))) {
    const color = q.high ? bear : bull;
    m.lines.push({ kind: 'line', x0: { t: q.t0 }, y0: q.p0, x1: { t: q.t1 }, y1: q.p1, color, dash: 'dotted', width: 1 });
    m.labels.push({ kind: 'label', x: { t: timeAt(q.labelIdx) }, y: q.p1, text: q.high ? 'EQH' : 'EQL', color, size: SIZE_PX[params.eqSize] ?? 9, anchor: q.high ? 'above' : 'below' });
  }
  // ---- order blocks (os N mais recentes; estendem-se para a direita)
  const obColor = (internal: boolean, bias: number): string => (mono ? rgba(bias === -1 ? MONO_BEAR : MONO_BULL, 80)
    : internal ? (bias === -1 ? rgba('#f77c80', 80) : rgba('#3179f5', 80)) : (bias === -1 ? rgba('#b22833', 80) : rgba('#1848cc', 80)));
  const pushOB = (list: SmcSnapshot['internalOBs'], count: number, internal: boolean) => {
    for (const b of list.slice(0, count)) {
      const c = obColor(internal, b.bias);
      m.boxes.push({ kind: 'box', x0: { t: b.t }, y0: b.high, x1: { t: lastT, edge: true }, y1: b.low, fill: c, border: internal ? null : c });
    }
  };
  if (e.showInternalOB) pushOB(snap.internalOBs, e.internalOBCount, true);
  if (e.showSwingOB) pushOB(snap.swingOBs, e.swingOBCount, false);
  // ---- fair value gaps (cada um com duas caixas)
  if (e.showFVG) {
    for (const g of snap.fvgs) {
      const c = g.bias === 1 ? (mono ? rgba(MONO_BULL, 70) : rgba('#00ff68', 70)) : (mono ? rgba(MONO_BEAR, 70) : rgba('#ff0008', 70));
      const mid = (g.top + g.bottom) / 2;
      m.boxes.push({ kind: 'box', x0: { t: g.t0 }, y0: g.top, x1: { t: g.tEnd }, y1: mid, fill: c, border: c });
      m.boxes.push({ kind: 'box', x0: { t: g.t0 }, y0: mid, x1: { t: g.tEnd }, y1: g.bottom, fill: c, border: c });
    }
  }
  // ---- Strong/Weak High/Low
  const tr = snap.trailing;
  if (e.showHighLow && tr.top !== null && tr.bottom !== null && tr.lastTopTime !== null && tr.lastBottomTime !== null) {
    m.lines.push({ kind: 'line', x0: { t: tr.lastTopTime }, y0: tr.top, x1: right(), y1: tr.top, color: bear, dash: 'solid', width: 1 });
    m.lines.push({ kind: 'line', x0: { t: tr.lastBottomTime }, y0: tr.bottom, x1: right(), y1: tr.bottom, color: bull, dash: 'solid', width: 1 });
    m.labels.push({ kind: 'label', x: right(), y: tr.top, text: snap.swingBias === -1 ? 'Strong High' : 'Weak High', color: bear, size: 9, anchor: 'above' });
    m.labels.push({ kind: 'label', x: right(), y: tr.bottom, text: snap.swingBias === 1 ? 'Strong Low' : 'Weak Low', color: bull, size: 9, anchor: 'below' });
  }
  // ---- zonas Premium / Equilibrium / Discount
  if (e.showPD && tr.top !== null && tr.bottom !== null && tr.barTime !== null && tr.barIndex !== null) {
    const premiumColor = mono ? MONO_BEAR : RED; const discountColor = mono ? MONO_BULL : GREEN;
    const zone = (top: number, bottom: number, color: string) => m.boxes.push({ kind: 'box', x0: { t: tr.barTime! }, y0: top, x1: { t: lastT }, y1: bottom, fill: rgba(color, 80), border: null });
    const lastIdx = bars.length - 1;
    const mid = Math.round(0.5 * (tr.barIndex + lastIdx));
    zone(tr.top, 0.95 * tr.top + 0.05 * tr.bottom, premiumColor);
    m.labels.push({ kind: 'label', x: { t: timeAt(mid) }, y: tr.top, text: 'Premium', color: premiumColor, size: 11, anchor: 'above' });
    const eqTop = 0.525 * tr.top + 0.475 * tr.bottom; const eqBottom = 0.525 * tr.bottom + 0.475 * tr.top;
    zone(eqTop, eqBottom, GRAY);
    m.labels.push({ kind: 'label', x: { t: lastBar.t }, y: (tr.top + tr.bottom) / 2, text: 'Equilibrium', color: GRAY, size: 11, anchor: 'right' });
    zone(0.95 * tr.bottom + 0.05 * tr.top, tr.bottom, discountColor);
    m.labels.push({ kind: 'label', x: { t: timeAt(mid) }, y: tr.bottom, text: 'Discount', color: discountColor, size: 11, anchor: 'below' });
  }
  // ---- máximos e mínimos do período anterior (D/W/M)
  const secs = tfSeconds(ctx.timeframe);
  const lv = (key: 'D' | 'W' | 'M', on: boolean, tfSec: number, style: string) => {
    const level = ctx.levels?.[key];
    if (!on || !level || secs > tfSec) return; // `not higherTimeframe`: o gráfico não pode ser superior ao nível
    const dash = style === 'dashed' ? 'dashed' : style === 'dotted' ? 'dotted' : 'solid';
    for (const [price, tag] of [[level.high, `P${key}H`], [level.low, `P${key}L`]] as const) {
      m.lines.push({ kind: 'line', x0: { t: level.t }, y0: price, x1: right(), y1: price, color: BLUE, dash, width: 1 });
      m.labels.push({ kind: 'label', x: right(), y: price, text: tag, color: BLUE, size: 11, anchor: 'right' });
    }
  };
  lv('D', e.showDaily, 86_400, params.dailyStyle); lv('W', e.showWeekly, 604_800, params.weeklyStyle); lv('M', e.showMonthly, 2_628_000, params.monthlyStyle);
  return m;
}

/** O Pine mantém no máximo 500 linhas/etiquetas/caixas; as mais antigas desaparecem. */
const MAX_PER_KIND = 250;
