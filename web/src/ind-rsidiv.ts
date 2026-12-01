import {
  LineSeries, LineStyle, type IChartApi, type ISeriesApi, type ISeriesPrimitive, type SeriesAttachedParameter, type IPrimitivePaneView, type IPrimitivePaneRenderer,
  type LineData, type Time, type UTCTimestamp, type WhitespaceData,
} from 'lightweight-charts';
import type { IndicatorRun, RsiDivOut, RsiDivParams } from '../../src/indicators/index.ts';
import { esc } from './format.ts';
import type { IndicatorView } from './indicators.ts';

type Run = IndicatorRun<RsiDivParams, unknown, RsiDivOut>;

/** Cores do Pine v6: `color.red`, `color.green`, azul do RSI, cinzento das linhas, e as ocultas a 80 % de transparência. */
export const RD = { rsi: '#2962FF', grid: '#787B86', bull: '#4CAF50', bear: '#F23645', hiddenBull: 'rgba(76,175,80,0.2)', hiddenBear: 'rgba(242,54,69,0.2)', none: 'rgba(255,255,255,0)', fill: 'rgba(33,150,243,0.10)', text: '#FFFFFF' };
const tm = (t: number): UTCTimestamp => (t / 1000) as UTCTimestamp;

export type DivKind = 'bull' | 'hiddenBull' | 'bear' | 'hiddenBear';
export interface DivPoint { t: number; value: number; kind: DivKind; on: boolean }
export interface DivLabel { t: number; value: number; kind: DivKind }
const LABEL: Record<DivKind, { text: string; up: boolean; color: string }> = {
  bull: { text: ' Bull ', up: true, color: RD.bull }, hiddenBull: { text: ' H Bull ', up: true, color: RD.bull },
  bear: { text: ' Bear ', up: false, color: RD.bear }, hiddenBear: { text: ' H Bear ', up: false, color: RD.bear },
};
const FLAG: Record<DivKind, keyof RsiDivParams> = { bull: 'plotBull', hiddenBull: 'plotHiddenBull', bear: 'plotBear', hiddenBear: 'plotHiddenBear' };

/**
 * Pontos de cada série `plot(plFound ? osc[lbR] : na, offset=-lbR)`: um por pivô, na vela do pivô (`lbR` atrás), com o valor do RSI nesse pivô;
 * a linha liga cada pivô ao anterior e o segmento tem a cor do pivô atual (visível só se a divergência existe e o interruptor está ligado).
 * As etiquetas (`plotshape` labelup/labeldown) ficam no pivô das divergências ligadas. Pura: testável sem canvas.
 */
export function divergences(run: Run, p: RsiDivParams): { points: Record<DivKind, DivPoint[]>; labels: DivLabel[] } {
  const outs = run.outputs; const bars = run.barList; const R = p.lbR;
  const points: Record<DivKind, DivPoint[]> = { bull: [], hiddenBull: [], bear: [], hiddenBear: [] }; const labels: DivLabel[] = [];
  outs.forEach((o, i) => {
    if (i - R < 0 || o.pivotOsc === null) return;
    const t = bars[i - R]!.t;
    const add = (kind: DivKind, found: boolean, cond: boolean): void => {
      if (!found) return;
      const on = cond && p[FLAG[kind]] === true;
      points[kind].push({ t, value: o.pivotOsc!, kind, on });
      if (on) labels.push({ t, value: o.pivotOsc!, kind });
    };
    add('bull', o.pl, o.bull); add('hiddenBull', o.pl, o.hiddenBull); add('bear', o.ph, o.bear); add('hiddenBear', o.ph, o.hiddenBear);
  });
  return { points, labels };
}

/** Faixa 30–70 do RSI (`fill(obLevel, osLevel)`), por baixo das linhas. */
class BandPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private readonly view: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const p = this.param; if (!p) return;
    const y1 = p.series.priceToCoordinate(70); const y2 = p.series.priceToCoordinate(30); if (y1 === null || y2 === null) return;
    target.useBitmapCoordinateSpace(({ context: ctx, verticalPixelRatio: vr, bitmapSize }) => { ctx.fillStyle = RD.fill; ctx.fillRect(0, Math.min(y1, y2) * vr, bitmapSize.width, Math.abs(y2 - y1) * vr); });
  }
}

/** Etiquetas « Bull » / « H Bull » (por baixo do ponto, seta para cima) e « Bear » / « H Bear » (por cima, seta para baixo): texto branco em caixa colorida. */
class LabelPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null; labels: readonly DivLabel[] = [];
  private readonly view: IPrimitivePaneView = { zOrder: () => 'top', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  set(labels: readonly DivLabel[]): void { this.labels = labels; this.param?.requestUpdate(); }
  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const p = this.param; if (!p || this.labels.length === 0) return;
    const ts = p.chart.timeScale();
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      ctx.save(); ctx.font = `600 ${10 * vr}px 'Fira Sans', system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const l of this.labels) {
        const x = ts.timeToCoordinate(tm(l.t)); const y = p.series.priceToCoordinate(l.value); if (x === null || y === null) continue;
        const cx = x * hr; if (cx < -60 || cx > bitmapSize.width + 60) continue;
        const spec = LABEL[l.kind]; const w = ctx.measureText(spec.text).width + 8 * hr; const h = 16 * vr; const gap = 4 * vr; const point = 4 * vr; const py = y * vr;
        const top = spec.up ? py + gap + point : py - gap - point - h;
        ctx.fillStyle = spec.color; ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(cx - w / 2, top, w, h, 3 * hr); else ctx.rect(cx - w / 2, top, w, h);
        ctx.fill(); ctx.beginPath();
        if (spec.up) { ctx.moveTo(cx - 4 * hr, top); ctx.lineTo(cx + 4 * hr, top); ctx.lineTo(cx, top - point); } else { ctx.moveTo(cx - 4 * hr, top + h); ctx.lineTo(cx + 4 * hr, top + h); ctx.lineTo(cx, top + h + point); }
        ctx.closePath(); ctx.fill(); ctx.fillStyle = RD.text; ctx.fillText(spec.text, cx, top + h / 2 + 0.5 * vr);
      }
      ctx.restore();
    });
  }
}

const KINDS: DivKind[] = ['bull', 'hiddenBull', 'bear', 'hiddenBear'];
const COLOR_ON: Record<DivKind, string> = { bull: RD.bull, hiddenBull: RD.hiddenBull, bear: RD.bear, hiddenBear: RD.hiddenBear };

export class RsiDivView implements IndicatorView {
  private readonly rsi: ISeriesApi<'Line'>;
  private readonly band = new BandPrimitive(); private readonly labels = new LabelPrimitive();
  private readonly div: Partial<Record<DivKind, ISeriesApi<'Line'>>> = {};
  private readonly sig: Partial<Record<DivKind, string>> = {};
  private lastRun: Run | null = null; private labelSig = '';

  constructor(private readonly chart: IChartApi, _candles: ISeriesApi<'Candlestick'>, private params: RsiDivParams) {
    const pane = chart.addPane(); const idx = pane.paneIndex();
    // a escala inclui sempre 30–70 (as linhas e a faixa do Pine)
    this.rsi = chart.addSeries(LineSeries, {
      color: RD.rsi, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: true,
      autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number }; margins?: { above: number; below: number } } | null) => { const b = base(); return b ? { ...b, priceRange: { minValue: Math.min(b.priceRange.minValue, 30), maxValue: Math.max(b.priceRange.maxValue, 70) } } : { priceRange: { minValue: 30, maxValue: 70 } }; },
    }, idx);
    for (const price of [70, 50, 30]) this.rsi.createPriceLine({ price, color: RD.grid, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: '' }); // Overbought, Middle Line, Oversold
    this.rsi.attachPrimitive(this.band); this.rsi.attachPrimitive(this.labels);
    pane.setHeight(170);
    this.syncSeries();
  }

  /** As séries de divergência só existem para os tipos ligados (o Pine pinta a transparente os desligados). */
  private syncSeries(): void {
    const idx = this.rsi.getPane().paneIndex();
    for (const k of KINDS) {
      const on = this.params[FLAG[k]] === true;
      if (on && !this.div[k]) this.div[k] = this.chart.addSeries(LineSeries, { color: RD.none, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, idx);
      else if (!on && this.div[k]) { this.chart.removeSeries(this.div[k]!); delete this.div[k]; delete this.sig[k]; }
    }
  }
  setParams(p: RsiDivParams): void { this.params = p; this.syncSeries(); this.sig.bull = this.sig.bear = this.sig.hiddenBull = this.sig.hiddenBear = undefined; this.labelSig = ''; }
  recolor(): void { /* cores fixas do script */ }

  render(run: Run, from: number | null): void {
    this.lastRun = run; const outs = run.outputs; const bars = run.barList; const n = run.length;
    const pt = (i: number): LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp> => { const v = outs[i]!.osc; return v === null ? { time: tm(bars[i]!.t) } : { time: tm(bars[i]!.t), value: v }; };
    if (from !== null && from >= n - 1 && from >= 0) for (let i = from; i < n; i++) this.rsi.update(pt(i));
    else this.rsi.setData(Array.from({ length: n }, (_, i) => pt(i)));
    const { points, labels } = divergences(run, this.params);
    for (const k of KINDS) {
      const s = this.div[k]; if (!s) continue;
      const data: LineData<UTCTimestamp>[] = points[k].map((q) => ({ time: tm(q.t), value: q.value, color: q.on ? COLOR_ON[k] : RD.none }));
      const sig = `${data.length}|${data.at(-1)?.time}|${data.at(-1)?.value}|${data.at(-1)?.color}|${data.filter((d) => d.color !== RD.none).length}`;
      if (sig !== this.sig[k]) { s.setData(data); this.sig[k] = sig; }
    }
    const ls = `${labels.length}|${labels.at(-1)?.t}|${labels.at(-1)?.kind}`;
    if (ls !== this.labelSig) { this.labels.set(labels); this.labelSig = ls; }
  }

  legend(run: Run, i: number): string {
    const p = this.params; const name = `RSI divergence (${p.len}, ${p.src})`;
    const o = run.at(i);
    if (!o || o.osc === null) return `<span class="lg-i"><i>${esc(name)}</i><b>—</b></span>`;
    const ev = o.bull ? 'divergência alta' : o.bear ? 'divergência baixa' : o.hiddenBull ? 'oculta alta' : o.hiddenBear ? 'oculta baixa' : '';
    const cls = o.bull || o.hiddenBull ? 'up' : o.bear || o.hiddenBear ? 'down' : '';
    return `<span class="lg-i"><i>${esc(name)}</i><b>${o.osc.toFixed(2).replace('.', ',')}</b>${ev ? ` <em class="${cls}">${ev}</em>` : ''}</span>`;
  }

  destroy(): void {
    this.rsi.detachPrimitive(this.band); this.rsi.detachPrimitive(this.labels);
    for (const k of KINDS) if (this.div[k]) { this.chart.removeSeries(this.div[k]!); delete this.div[k]; }
    this.chart.removeSeries(this.rsi); this.lastRun = null;
  }
}
