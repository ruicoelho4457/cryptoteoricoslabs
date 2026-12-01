import {
  LineSeries, type IChartApi, type ISeriesApi, type ISeriesPrimitive, type SeriesAttachedParameter, type IPrimitivePaneView, type IPrimitivePaneRenderer,
  type LineData, type Time, type UTCTimestamp, type WhitespaceData,
} from 'lightweight-charts';
import type { IndicatorRun, UtBotOut, UtBotParams } from '../../src/indicators/index.ts';
import { esc, fmtFixed } from './format.ts';
import type { IndicatorView } from './indicators.ts';
import { ui } from './state.ts';

type Run = IndicatorRun<UtBotParams, unknown, UtBotOut>;

// Cores do Pine v4 (color.green / color.red / color.blue): o script define-as assim.
import { UT_BLUE, UT_GREEN, UT_RED, utBarColor } from './bar-colors.ts';
export { UT_BLUE, UT_GREEN, UT_RED };

export interface UtSignal { time: number; side: 'buy' | 'sell'; high: number; low: number }
/** Velas com sinal (Buy por baixo da vela, Sell por cima). Pura: testável sem canvas. */
export function utSignals(run: Run): UtSignal[] {
  const out: UtSignal[] = []; const bars = run.barList;
  run.outputs.forEach((o, i) => { if (o.buy || o.sell) out.push({ time: bars[i]!.t / 1000, side: o.buy ? 'buy' : 'sell', high: bars[i]!.h, low: bars[i]!.l }); });
  return out;
}

/** Etiquetas «Buy»/«Sell» (plotshape labelup/labeldown): caixa colorida com texto branco encostada à vela. */
class ChipPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  signals: readonly UtSignal[] = [];
  private readonly view: IPrimitivePaneView = { zOrder: () => 'top', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  set(signals: readonly UtSignal[]): void { this.signals = signals; this.param?.requestUpdate(); }

  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const p = this.param; if (!p || this.signals.length === 0) return;
    const ts = p.chart.timeScale();
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      ctx.save();
      ctx.font = `600 ${10 * vr}px 'Fira Sans', system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const s of this.signals) {
        const x = ts.timeToCoordinate(s.time as UTCTimestamp);
        const y = p.series.priceToCoordinate(s.side === 'buy' ? s.low : s.high);
        if (x === null || y === null) continue;
        const cx = x * hr; if (cx < -40 || cx > bitmapSize.width + 40) continue;
        const text = s.side === 'buy' ? 'Buy' : 'Sell';
        const w = ctx.measureText(text).width + 12 * hr; const h = 16 * vr; const gap = 5 * vr; const point = 4 * vr;
        const color = s.side === 'buy' ? UT_GREEN : UT_RED;
        const top = s.side === 'buy' ? y * vr + gap + point : y * vr - gap - point - h;
        ctx.fillStyle = color;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') ctx.roundRect(cx - w / 2, top, w, h, 3 * hr); else ctx.rect(cx - w / 2, top, w, h); // roundRect não existe em browsers antigos
        ctx.fill();
        ctx.beginPath();                                    // ponta da etiqueta virada para a vela
        if (s.side === 'buy') { ctx.moveTo(cx - 4 * hr, top); ctx.lineTo(cx + 4 * hr, top); ctx.lineTo(cx, top - point); }
        else { ctx.moveTo(cx - 4 * hr, top + h); ctx.lineTo(cx + 4 * hr, top + h); ctx.lineTo(cx, top + h + point); }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.fillText(text, cx, top + h / 2 + 0.5 * vr);
      }
      ctx.restore();
    });
  }
}

const tm = (t: number) => (t / 1000) as UTCTimestamp;

export class UtBotView implements IndicatorView {
  private readonly chips = new ChipPrimitive();
  private stopLine: ISeriesApi<'Line'> | null = null;
  private lastRun: Run | null = null;

  constructor(private readonly chart: IChartApi, private readonly candles: ISeriesApi<'Candlestick'>, private params: UtBotParams) {
    candles.attachPrimitive(this.chips);
    this.syncStopSeries();
  }
  setParams(p: UtBotParams): void { this.params = p; this.syncStopSeries(); }
  recolor(): void { /* cores fixas do script */ }
  /** As velas só são pintadas quando a opção está ligada (o gráfico pede a cor de cada vela). */
  paintsBars(): boolean { return this.params.colorBars; }
  barColor(run: Run, i: number): string | null {
    const o = run.at(i);
    if (!this.params.colorBars || !o) return null;
    const cb = document.documentElement.dataset.cb === '1';
    return utBarColor(o.barBuy ? 'buy' : o.barSell ? 'sell' : null, cb, (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim());
  }

  /** O stop é um extra (o script original não o desenha): a série só existe se a opção estiver ligada. */
  private syncStopSeries(): void {
    if (this.params.showStop && !this.stopLine) this.stopLine = this.chart.addSeries(LineSeries, { lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, color: UT_BLUE });
    else if (!this.params.showStop && this.stopLine) { this.chart.removeSeries(this.stopLine); this.stopLine = null; }
  }

  render(run: Run, from: number | null): void {
    this.lastRun = run;
    this.chips.set(utSignals(run));
    if (!this.stopLine) return;
    const outs = run.outputs; const bars = run.barList; const n = run.length;
    const pt = (i: number): LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp> => {
      const o = outs[i]!;
      return o.stop === null ? { time: tm(bars[i]!.t) } : { time: tm(bars[i]!.t), value: o.stop, color: o.pos === 1 ? UT_GREEN : o.pos === -1 ? UT_RED : UT_BLUE };
    };
    if (from !== null && from >= n - 1 && from >= 0) for (let i = from; i < n; i++) this.stopLine.update(pt(i));
    else this.stopLine.setData(Array.from({ length: n }, (_, i) => pt(i)));
  }

  legend(run: Run, i: number): string {
    const o = run.at(i);
    const name = `UT Bot (${this.params.keyValue}, ${this.params.atrPeriod}${this.params.heikinAshi ? ', HA' : ''})`;
    if (!o || o.stop === null) return `<span class="lg-i"><i>${esc(name)}</i><b>—</b></span>`;
    const cls = o.barBuy ? 'up' : o.barSell ? 'down' : '';
    const dir = o.pos === 1 ? 'longo' : o.pos === -1 ? 'curto' : 'sem posição';
    return `<span class="lg-i"><i>${esc(name)}</i><b class="${cls}">stop ${fmtFixed(o.stop, ui.pricePrec)}</b> <em class="${cls}">${dir}</em></span>`;
  }

  destroy(): void {
    this.candles.detachPrimitive(this.chips);
    if (this.stopLine) { this.chart.removeSeries(this.stopLine); this.stopLine = null; }
    this.lastRun = null;
  }
}
