import {
  createSeriesMarkers, LineSeries, type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type ISeriesPrimitive, type SeriesAttachedParameter,
  type SeriesMarker, type UTCTimestamp, type IPrimitivePaneView, type IPrimitivePaneRenderer, type LineData, type WhitespaceData, type Time,
} from 'lightweight-charts';
import type { IndicatorRun, SupertrendOut, SupertrendParams } from '../../src/indicators/index.ts';
import { esc, fmtFixed } from './format.ts';
import { ui } from './state.ts';
import type { IndicatorView } from './indicators.ts';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
type Run = IndicatorRun<SupertrendParams, unknown, SupertrendOut>;
type Point = LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>;

export interface FillPoint { time: number; mid: number; line: number | null; trend: 1 | -1 }
export interface FillSegment { trend: 1 | -1; from: number; to: number }

/** Troços contínuos (mesma tendência, com linha) onde se pinta o realce entre o preço (ohlc4) e a banda. Pura: testável sem canvas. */
export function fillSegments(points: readonly FillPoint[]): FillSegment[] {
  const out: FillSegment[] = [];
  let cur: FillSegment | null = null;
  points.forEach((p, i) => {
    if (p.line === null) { cur = null; return; }
    if (cur && cur.trend === p.trend) cur.to = i;
    else { cur = { trend: p.trend, from: i, to: i }; out.push(cur); }
  });
  return out;
}

/**
 * Desenha o Supertrend sobre o gráfico: o realce (área entre o ohlc4 e a banda, por baixo das velas) e as linhas das bandas (por cima).
 * As linhas são desenhadas aqui e não com séries de linha porque o Lightweight Charts LIGA os pontos através dos períodos sem valor,
 * o que faria uma diagonal entre o fim de uma tendência de alta e o início da seguinte; no Pine (`plot.style_linebr`) a linha parte-se.
 */
class BandsPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private points: readonly FillPoint[] = [];
  private fillOn = true;
  private colors = { up: '#26a69a', down: '#ef5350' };
  private readonly fillView: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t, 'fill') }) };
  private readonly lineView: IPrimitivePaneView = { zOrder: () => 'normal', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t, 'line') }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.fillView, this.lineView]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  set(points: readonly FillPoint[], colors: { up: string; down: string }, fillOn: boolean): void { this.points = points; this.colors = colors; this.fillOn = fillOn; this.param?.requestUpdate(); }

  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0], layer: 'fill' | 'line'): void {
    const p = this.param; if (!p || !this.points.length || (layer === 'fill' && !this.fillOn)) return;
    const ts = p.chart.timeScale();
    const xs = this.points.map((pt) => ts.timeToCoordinate(pt.time as UTCTimestamp));
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      ctx.save();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, 2 * hr);
      for (const seg of fillSegments(this.points)) {
        const color = seg.trend === 1 ? this.colors.up : this.colors.down;
        const top: Array<[number, number]> = []; const bottom: Array<[number, number]> = [];
        for (let i = seg.from; i <= seg.to; i++) {
          const x = xs[i]; const pt = this.points[i]!;
          const yLine = pt.line === null ? null : p.series.priceToCoordinate(pt.line);
          if (x === null || x === undefined || yLine === null) continue;
          if (x * hr < -40 || x * hr > bitmapSize.width + 40) continue;
          bottom.push([x * hr, yLine * vr]);
          const yMid = p.series.priceToCoordinate(pt.mid);
          top.push([x * hr, (yMid ?? yLine) * vr]);
        }
        if (bottom.length === 0) continue;
        if (layer === 'fill') {
          if (bottom.length < 2) continue;
          ctx.globalAlpha = 0.16; ctx.fillStyle = color;
          ctx.beginPath();
          top.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          for (let k = bottom.length - 1; k >= 0; k--) ctx.lineTo(bottom[k]![0], bottom[k]![1]);
          ctx.closePath(); ctx.fill();
        } else {
          ctx.globalAlpha = 1; ctx.strokeStyle = color;
          ctx.beginPath();
          bottom.forEach(([x, y], k) => (k === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          if (bottom.length === 1) ctx.lineTo(bottom[0]![0] + 0.01, bottom[0]![1]);
          ctx.stroke();
        }
      }
      ctx.restore();
    });
  }
}

const tm = (t: number) => (t / 1000) as UTCTimestamp;

export class SupertrendView implements IndicatorView {
  private readonly upLine: ISeriesApi<'Line'>;
  private readonly dnLine: ISeriesApi<'Line'>;
  private readonly circlesUp: ISeriesMarkersPluginApi<Time>;
  private readonly circlesDn: ISeriesMarkersPluginApi<Time>;
  private readonly labels: ISeriesMarkersPluginApi<Time>;
  private readonly fill = new BandsPrimitive();
  private fillPoints: FillPoint[] = [];
  private markerSig = '';
  private lastRun: Run | null = null;

  constructor(private readonly chart: IChartApi, private readonly candles: ISeriesApi<'Candlestick'>, private params: SupertrendParams) {
    // As séries existem para a escala de preços (incluem as bandas) e para ancorar os círculos das viragens; as linhas desenha-as a BandsPrimitive.
    const opts = { lineWidth: 2 as const, lineVisible: false, pointMarkersVisible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    this.upLine = chart.addSeries(LineSeries, { ...opts, color: css('--up') || '#26a69a' });
    this.dnLine = chart.addSeries(LineSeries, { ...opts, color: css('--down') || '#ef5350' });
    this.circlesUp = createSeriesMarkers(this.upLine, []);
    this.circlesDn = createSeriesMarkers(this.dnLine, []);
    this.labels = createSeriesMarkers(candles, []);
    candles.attachPrimitive(this.fill);
  }

  setParams(p: SupertrendParams): void { this.params = p; }

  private colors() { return { up: css('--up') || '#26a69a', down: css('--down') || '#ef5350' }; }

  recolor(): void {
    const c = this.colors();
    this.upLine.applyOptions({ color: c.up }); this.dnLine.applyOptions({ color: c.down });
    this.markerSig = ''; if (this.lastRun) this.render(this.lastRun, null);
  }

  render(run: Run, from: number | null): void {
    this.lastRun = run;
    const n = run.length; const outs = run.outputs; const bars = run.barList;
    const partial = from !== null && from >= n - 1 && from >= 0;
    const upPt = (i: number): Point => { const o = outs[i]!; return o.trend === 1 && o.line !== null ? { time: tm(bars[i]!.t), value: o.line } : { time: tm(bars[i]!.t) }; };
    const dnPt = (i: number): Point => { const o = outs[i]!; return o.trend === -1 && o.line !== null ? { time: tm(bars[i]!.t), value: o.line } : { time: tm(bars[i]!.t) }; };
    const fp = (i: number): FillPoint => ({ time: bars[i]!.t / 1000, mid: (bars[i]!.o + bars[i]!.h + bars[i]!.l + bars[i]!.c) / 4, line: outs[i]!.line, trend: outs[i]!.trend });
    if (partial) {
      for (let i = from!; i < n; i++) { this.upLine.update(upPt(i)); this.dnLine.update(dnPt(i)); }
      this.fillPoints.length = Math.min(this.fillPoints.length, from!);
      for (let i = from!; i < n; i++) this.fillPoints.push(fp(i));
    } else {
      this.upLine.setData(Array.from({ length: n }, (_, i) => upPt(i)));
      this.dnLine.setData(Array.from({ length: n }, (_, i) => dnPt(i)));
      this.fillPoints = Array.from({ length: n }, (_, i) => fp(i));
    }
    const c = this.colors();
    this.fill.set(this.fillPoints, c, this.params.highlighter);
    this.setMarkers(run, c);
  }

  private setMarkers(run: Run, c: { up: string; down: string }): void {
    const outs = run.outputs; const bars = run.barList;
    const circlesUp: SeriesMarker<Time>[] = []; const circlesDn: SeriesMarker<Time>[] = []; const labels: SeriesMarker<Time>[] = [];
    outs.forEach((o, i) => {
      const time = tm(bars[i]!.t);
      if (o.buy) {
        circlesUp.push({ time, position: 'inBar', shape: 'circle', color: c.up, size: 0.7 });
        if (this.params.showSignals) labels.push({ time, position: 'belowBar', shape: 'arrowUp', color: c.up, text: 'Buy', size: 1 });
      }
      if (o.sell) {
        circlesDn.push({ time, position: 'inBar', shape: 'circle', color: c.down, size: 0.7 });
        if (this.params.showSignals) labels.push({ time, position: 'aboveBar', shape: 'arrowDown', color: c.down, text: 'Sell', size: 1 });
      }
    });
    const sig = `${circlesUp.length}/${circlesDn.length}/${labels.length}/${this.params.showSignals}/${c.up}/${c.down}/${labels.at(-1)?.time ?? ''}/${run.length}`;
    if (sig === this.markerSig) return;
    this.markerSig = sig;
    this.circlesUp.setMarkers(circlesUp); this.circlesDn.setMarkers(circlesDn); this.labels.setMarkers(labels);
  }

  legend(run: Run, i: number): string {
    const o = run.at(i);
    const name = `Supertrend (${this.params.period}, ${this.params.multiplier})`;
    if (!o || o.line === null) return `<span class="lg-i"><i>${esc(name)}</i><b>—</b></span>`;
    const cls = o.trend === 1 ? 'up' : 'down';
    return `<span class="lg-i"><i>${esc(name)}</i><b class="${cls}">${fmtFixed(o.line, ui.pricePrec)}</b> <em class="${cls}">${o.trend === 1 ? 'alta' : 'baixa'}</em></span>`;
  }

  destroy(): void {
    this.circlesUp.detach(); this.circlesDn.detach(); this.labels.detach();
    this.candles.detachPrimitive(this.fill);
    this.chart.removeSeries(this.upLine); this.chart.removeSeries(this.dnLine);
    this.lastRun = null;
  }
}
