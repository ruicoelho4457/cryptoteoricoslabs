import { LineSeries, type IChartApi, type ISeriesApi, type LineData, type UTCTimestamp } from 'lightweight-charts';
import { emaLines, type EmaOut, type EmaParams, type IndicatorRun } from '../../src/indicators/index.ts';
import { fmtFixed } from './format.ts';
import type { IndicatorView } from './indicators.ts';
import { ui } from './state.ts';

type Run = IndicatorRun<EmaParams, unknown, EmaOut>;
const tm = (t: number) => (t / 1000) as UTCTimestamp;

/** Uma linha por EMA visível (cores do Pine v4). As linhas existem só enquanto estão visíveis. */
export class EmaView implements IndicatorView {
  private readonly lines = new Map<number, ISeriesApi<'Line'>>();

  constructor(private readonly chart: IChartApi, _candles: ISeriesApi<'Candlestick'>, private params: EmaParams) { this.sync(); }

  setParams(p: EmaParams): void { this.params = p; this.sync(); }
  recolor(): void { /* cores fixas do script */ }

  /** Cria as séries das linhas visíveis e remove as escondidas. */
  private sync(): void {
    const visible = new Map(emaLines(this.params).map((l) => [l.slot, l]));
    for (const [slot, series] of this.lines) if (!visible.has(slot)) { this.chart.removeSeries(series); this.lines.delete(slot); }
    for (const [slot, l] of visible) {
      if (!this.lines.has(slot)) this.lines.set(slot, this.chart.addSeries(LineSeries, { lineWidth: 1, color: l.color, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, title: '' }));
    }
  }

  render(run: Run, from: number | null): void {
    const outs = run.outputs; const bars = run.barList; const n = run.length;
    const partial = from !== null && from >= n - 1 && from >= 0;
    for (const [slot, series] of this.lines) {
      const pt = (i: number): LineData<UTCTimestamp> => ({ time: tm(bars[i]!.t), value: outs[i]!.v[slot]! });
      if (partial) for (let i = from!; i < n; i++) series.update(pt(i));
      else series.setData(Array.from({ length: n }, (_, i) => pt(i)));
    }
  }

  legend(run: Run, i: number): string {
    const o = run.at(i); if (!o) return '';
    return emaLines(this.params).map((l) => {
      const v = o.v[l.slot];
      return `<span class="lg-i"><i style="color:${l.color}">EMA ${l.period}</i><b>${v === null || v === undefined ? '—' : fmtFixed(v, ui.pricePrec)}</b></span>`;
    }).join('');
  }

  destroy(): void { for (const s of this.lines.values()) this.chart.removeSeries(s); this.lines.clear(); }
}
