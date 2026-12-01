/** Duplo do Lightweight Charts para testes do frontend (sem canvas): respeita a ordenação dos dados e regista tudo o que lhe é entregue. */
export type Pt = { time: number; value?: number; [k: string]: unknown };

export class FakeSeries {
  data: Pt[] = []; options: Record<string, unknown>; setDataCalls = 0; updates: Pt[] = []; removed = false;
  primitives: Array<{ attached?: (p: unknown) => void; detached?: () => void }> = [];
  constructor(readonly kind: string, options: Record<string, unknown> = {}) { this.options = { ...options }; }
  setData(d: Pt[]) {
    for (let i = 1; i < d.length; i++) if (d[i]!.time <= d[i - 1]!.time) throw new Error('Assertion failed: data must be asc ordered by time');
    this.data = [...d]; this.setDataCalls++;
  }
  update(bar: Pt, historical = false) {
    const last = this.data.at(-1)?.time;
    if (last !== undefined && bar.time < last) {
      const i = this.data.findIndex((d) => d.time === bar.time);
      if (!historical || i < 0) throw new Error('Cannot update oldest data');
      this.data[i] = bar; this.updates.push(bar); return;
    }
    if (last === bar.time) this.data[this.data.length - 1] = bar; else this.data.push(bar);
    this.updates.push(bar);
  }
  applyOptions(o: Record<string, unknown>) { Object.assign(this.options, o); }
  priceScale() { return { applyOptions: () => {} }; }
  attachPrimitive(p: { attached?: (x: unknown) => void }) { this.primitives.push(p); p.attached?.({ chart: fakeChart, series: this, requestUpdate: () => {} }); }
  detachPrimitive(p: { detached?: () => void }) { this.primitives = this.primitives.filter((x) => x !== p); p.detached?.(); }
}

export interface FakeMarkers { series: FakeSeries; markers: Array<{ time: number; text?: string; shape: string; position: string }>; sets: number; detached: boolean; setMarkers(m: FakeMarkers['markers']): void; detach(): void }

// Guardado em globalThis: vi.resetModules() recarrega este ficheiro, mas o teste e os módulos da app têm de partilhar o MESMO registo.
const g = globalThis as unknown as { __lwcRegistry?: { series: FakeSeries[]; markers: FakeMarkers[] } };
export const registry = (g.__lwcRegistry ??= { series: [] as FakeSeries[], markers: [] as FakeMarkers[] });

export const fakeChart = {
  addSeries: (type: string, opts?: Record<string, unknown>) => { const s = new FakeSeries(type, opts); registry.series.push(s); return s; },
  removeSeries: (s: FakeSeries) => { s.removed = true; },
  applyOptions: () => {}, subscribeCrosshairMove: () => {}, resize: () => {},
  timeScale: () => ({ timeToCoordinate: () => 0, logicalToCoordinate: () => null, subscribeVisibleLogicalRangeChange: () => {}, setVisibleLogicalRange: () => {}, getVisibleLogicalRange: () => null, scrollPosition: () => 0, scrollToRealTime: () => {} }),
  priceScale: () => ({ applyOptions: () => {} }),
};

export const lwcMock = {
  createChart: () => { registry.series = []; registry.markers = []; return fakeChart; },
  createSeriesMarkers: (series: FakeSeries, markers: FakeMarkers['markers'] = []) => {
    const m: FakeMarkers = { series, markers, sets: 0, detached: false, setMarkers(x) { m.markers = x; m.sets++; }, detach() { m.detached = true; } };
    registry.markers.push(m); return m;
  },
  LineSeries: 'line', CandlestickSeries: 'candles', HistogramSeries: 'hist', ColorType: { Solid: 'solid' }, CrosshairMode: { Normal: 0 },
};
