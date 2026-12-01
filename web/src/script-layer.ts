/** Desenho do resultado de um script no gráfico: linhas, etiquetas, fundos e operações sobre o preço (o mesmo desenho das estratégias) e as linhas de painel próprio. */
import { LineSeries, LineStyle, type IChartApi, type ISeriesApi, type LineData, type UTCTimestamp, type WhitespaceData } from 'lightweight-charts';
import type { Bar } from '../../src/indicators/index.ts';
import type { ScriptResult } from '../../src/script/run.ts';
import type { StrategyResult } from '../../src/strategies/service.ts';
import { StrategyPrimitive } from './strategies.ts';

export class ScriptLayer {
  private readonly prim = new StrategyPrimitive();
  private series: ISeriesApi<'Line'>[] = []; private attached = false;
  constructor(private readonly chart: IChartApi, private readonly candles: ISeriesApi<'Candlestick'>) {}

  show(sr: StrategyResult, res: ScriptResult, bars: Bar[]): void {
    this.clearSeries();
    if (!this.attached) { this.candles.attachPrimitive(this.prim); this.attached = true; }
    this.prim.bars = new Map(bars.map((b) => [b.t, b])); this.prim.result = sr; this.prim.refresh();
    const sep = res.plots.filter((p) => p.pane === 'separate'); const lines = res.hlines.filter((h) => h.pane === 'separate');
    if (sep.length === 0 && lines.length === 0) return;
    const pane = this.chart.addPane(); const idx = pane.paneIndex();
    sep.forEach((p, i) => {
      const s = this.chart.addSeries(LineSeries, { color: p.color, lineWidth: Math.min(4, p.width) as 1 | 2 | 3 | 4, priceLineVisible: false, lastValueVisible: true, title: p.title, crosshairMarkerVisible: false }, idx);
      const byT = new Map(p.points.map(([t, v], k) => [t, { v, c: p.colors?.[k] }] as const)); const data: Array<LineData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> = bars.map((b) => { const q = byT.get(b.t); const time = (b.t / 1000) as UTCTimestamp; return q === undefined ? { time } : q.c !== undefined ? { time, value: q.v, color: q.c } : { time, value: q.v }; });
      s.setData(data); this.series.push(s); if (i === 0) for (const h of lines) s.createPriceLine({ price: h.price, color: h.color, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: false, title: h.title });
    });
    if (sep.length === 0) { // só linhas horizontais: uma série vazia para as segurar
      const s = this.chart.addSeries(LineSeries, { color: 'transparent', priceLineVisible: false, lastValueVisible: false }, idx);
      for (const h of lines) s.createPriceLine({ price: h.price, color: h.color, lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: true, title: h.title });
      this.series.push(s);
    }
    pane.setHeight(170);
  }
  recolor(): void { this.prim.refresh(); }
  private clearSeries(): void { for (const s of this.series) { try { this.chart.removeSeries(s); } catch { /* já removida */ } } this.series = []; }
  clear(): void { this.clearSeries(); if (this.attached) { this.candles.detachPrimitive(this.prim); this.attached = false; } this.prim.result = null; }
}
