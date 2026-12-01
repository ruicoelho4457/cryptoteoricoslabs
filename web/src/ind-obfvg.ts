import type { IChartApi, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, IPrimitivePaneView, IPrimitivePaneRenderer, Time, UTCTimestamp } from 'lightweight-charts';
import type { Bar } from '../../src/indicators/index.ts';
import { OBFVG_SPECS } from '../../src/indicators/obfvg/params-spec.ts';
import type { ObFvgResult, SignalOut, ZoneOut } from '../../src/indicators/obfvg/service.ts';
import { api } from './api.ts';
import { esc, fmtFixed } from './format.ts';
import type { ChartContext, IndicatorView } from './indicators.ts';
import { ui } from './state.ts';

/** Cores do Pine v14.7.4-R. */
export const OB_COL = { buy: '#00FFA3', buyStar: '#FFD700', sell: '#FF2D95', sl: '#FF2D00', tp: '#00E676', entry: '#00E5FF', mark: '#FF9800' };
const ZONE_FILL: Record<ZoneOut['family'], [string, string]> = {
  ob: ['rgba(0,200,83,0.14)', 'rgba(255,23,68,0.14)'], fvg: ['rgba(120,170,255,0.12)', 'rgba(200,200,200,0.12)'],
  rjb: ['rgba(0,200,83,0.10)', 'rgba(255,23,68,0.10)'], bos: ['rgba(0,200,83,0.10)', 'rgba(255,23,68,0.10)'],
};

/** Execução «remota»: o cálculo é do servidor; aqui só se guarda o que o gráfico tem e se avisa quando fecha uma vela nova. */
export class RemoteRun {
  bars: Bar[] = [];
  private lastClosed = 0; fresh = false;
  get length(): number { return this.bars.length; }
  setContext(): void { /* o contexto vem do `resetFor` da vista */ }
  setBars(bars: readonly Bar[]): void { this.bars = [...bars]; this.lastClosed = Math.max(0, ...bars.filter((b) => b.closed !== false).map((b) => b.t)); }
  upsert(bar: Bar): number {
    const n = this.bars.length;
    if (n === 0 || bar.t > this.bars[n - 1]!.t) this.bars.push(bar);
    else { const i = this.bars.findIndex((b) => b.t === bar.t); if (i >= 0) this.bars[i] = bar; }
    if (bar.closed !== false && bar.t > this.lastClosed) { this.lastClosed = bar.t; this.fresh = true; }
    return -1; // o desenho só muda quando chega um resultado novo do servidor
  }
  indexOf(t: number): number { return this.bars.findIndex((b) => b.t === t); }
  get barList(): readonly Bar[] { return this.bars; }
}

/** Texto das etiquetas SUPER (Pine: símbolo + «SUPER BUY/SELL», o ★ leva o motivo). */
export function signalLabel(s: SignalOut): string {
  if (s.dir === -1) return '💥 SUPER SELL';
  return s.star ? '🚀 SUPER BUY ★' : '💥 SUPER BUY';
}

class ObFvgPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  result: ObFvgResult | null = null; bars = new Map<number, Bar>();
  private readonly view: IPrimitivePaneView = { zOrder: () => 'top', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  refresh(): void { this.param?.requestUpdate(); }

  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const p = this.param; const r = this.result; if (!p || !r) return;
    const ts = p.chart.timeScale(); const v = r.view; const series = p.series;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      ctx.save();
      const X = (t: number): number | null => { const x = ts.timeToCoordinate((t / 1000) as UTCTimestamp); return x === null ? null : x * hr; };
      // 1 · zonas (só as famílias com «Plot» ligado; RJB e BoS também exigem o modo limpo desligado, como no Pine)
      const show = { ob: v.plotOB, fvg: v.plotFVG, rjb: v.plotRJB && !v.cleanMode, bos: v.plotBOS && !v.cleanMode };
      for (const z of r.zones as ZoneOut[]) {
        if (!show[z.family]) continue;
        const x1 = X(z.from) ?? 0; const x2 = X(z.to) ?? bitmapSize.width;
        const y1 = series.priceToCoordinate(z.top); const y2 = series.priceToCoordinate(z.bottom);
        if (y1 === null || y2 === null || x2 < 0 || x1 > bitmapSize.width) continue;
        ctx.fillStyle = ZONE_FILL[z.family][z.dir === 1 ? 0 : 1];
        ctx.fillRect(x1, Math.min(y1, y2) * vr, Math.max(1, x2 - x1), Math.max(1, Math.abs(y2 - y1) * vr));
      }
      // 2 · linhas E / SL / TP do último sinal
      const last = r.signals.at(-1);
      if (v.showLevels && last && last.planOk) {
        const x1 = X(last.t); const barMs = r.signals.length > 1 || r.range.bars > 1 ? (r.range.to - r.range.from) / Math.max(1, r.range.bars - 1) : 0;
        const x2 = X(last.t + v.levelBars * barMs) ?? bitmapSize.width;
        if (x1 !== null) for (const [price, col, dash] of [[last.sl, OB_COL.sl, true], [last.tp, OB_COL.tp, true], [last.e, OB_COL.entry, false]] as const) {
          const y = series.priceToCoordinate(price); if (y === null) continue;
          ctx.strokeStyle = col; ctx.lineWidth = 3 * vr; ctx.setLineDash(dash ? [8 * hr, 6 * hr] : []);
          ctx.beginPath(); ctx.moveTo(x1, y * vr); ctx.lineTo(x2, y * vr); ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      // 3 · setas e etiquetas SUPER BUY/SELL
      ctx.font = `600 ${11 * vr}px 'Fira Sans', system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const s of r.signals) {
        if (s.type !== 2) continue;
        const bar = this.bars.get(s.t); const x = X(s.t);
        if (!bar || x === null || x < -60 || x > bitmapSize.width + 60) continue;
        const buy = s.dir === 1; const col = buy ? (s.star ? OB_COL.buyStar : OB_COL.buy) : OB_COL.sell;
        const y = series.priceToCoordinate(buy ? bar.l : bar.h); if (y === null) continue;
        const text = v.showSigLabel ? signalLabel(s) : ''; const h = 18 * vr; const gap = 6 * vr; const ah = 9 * vr;
        const w = text ? ctx.measureText(text).width + 14 * hr : 0;
        // seta fina colada à vela
        ctx.fillStyle = col; ctx.beginPath();
        if (buy) { ctx.moveTo(x, y * vr + gap); ctx.lineTo(x - 5 * hr, y * vr + gap + ah); ctx.lineTo(x + 5 * hr, y * vr + gap + ah); }
        else { ctx.moveTo(x, y * vr - gap); ctx.lineTo(x - 5 * hr, y * vr - gap - ah); ctx.lineTo(x + 5 * hr, y * vr - gap - ah); }
        ctx.closePath(); ctx.fill();
        if (text) {
          const top = buy ? y * vr + gap + ah + 2 * vr : y * vr - gap - ah - 2 * vr - h;
          ctx.beginPath(); if (typeof ctx.roundRect === 'function') ctx.roundRect(x - w / 2, top, w, h, 3 * hr); else ctx.rect(x - w / 2, top, w, h); ctx.fill();
          ctx.fillStyle = '#000'; ctx.fillText(text, x, top + h / 2 + 0.5 * vr);
        }
      }
      // 4 · marcas da gestão de lotes («SAIDA SL», «TP 50%», «SAIDA EMA»)
      if (v.xMarksOn) {
        ctx.font = `600 ${9 * vr}px 'Fira Sans', system-ui, sans-serif`;
        for (const m of r.marks) {
          const text = m.kind === 'saida-sl' ? 'SAIDA SL' : m.kind === 'saida-ema' ? 'SAIDA EMA' : m.kind === 'tp-parcial' ? 'TP 50%' : null;
          const bar = this.bars.get(m.t); const x = X(m.t);
          if (!text || !bar || x === null || x < -60 || x > bitmapSize.width + 60) continue;
          const y = series.priceToCoordinate(bar.h); if (y === null) continue;
          const w = ctx.measureText(text).width + 8 * hr; const h = 13 * vr; const top = y * vr - 20 * vr - h;
          ctx.fillStyle = OB_COL.mark; ctx.fillRect(x - w / 2, top, w, h); ctx.fillStyle = '#000'; ctx.fillText(text, x, top + h / 2 + 0.5 * vr);
        }
      }
      ctx.restore();
    });
  }
}

/** Query do cálculo: só os inputs do Pine que diferem do valor por omissão (os de desenho e o histórico vão à parte). */
export function computeQuery(params: Record<string, unknown>): string {
  const diff: Record<string, unknown> = {};
  for (const s of OBFVG_SPECS) {
    if (s.view) continue;
    const v = params[s.key];
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(s.default)) diff[s.key] = v;
  }
  return JSON.stringify(diff);
}

export class ObFvgView implements IndicatorView {
  private readonly prim = new ObFvgPrimitive();
  private ctx: ChartContext = { key: '', timeframe: '' };
  private result: ObFvgResult | null = null;
  private status: 'idle' | 'loading' | 'ok' | 'error' = 'idle'; private message = '';
  private abort: AbortController | null = null; private seq = 0;
  private lastRun: RemoteRun | null = null;
  /** Quem quiser reagir a um resultado novo (o painel do indicador). */
  static listeners = new Set<(r: ObFvgResult | null, status: string, msg: string) => void>();

  constructor(_chart: IChartApi, private readonly candles: ISeriesApi<'Candlestick'>, private params: Record<string, any>) { candles.attachPrimitive(this.prim); }
  setParams(p: Record<string, any>): void { this.params = p; this.prim.result && (this.prim.result = { ...this.prim.result, view: viewOf(p, this.prim.result) }); this.prim.refresh(); }
  recolor(): void { this.prim.refresh(); }
  resetFor(c: ChartContext): void { if (c.key !== this.ctx.key || c.timeframe !== this.ctx.timeframe) { this.result = null; this.prim.result = null; this.status = 'idle'; } this.ctx = c; }
  render(run: RemoteRun, _from: number | null): void { this.lastRun = run; this.prim.bars = new Map(run.bars.map((b) => [b.t, b])); this.prim.refresh(); }
  needsRefresh(): boolean { const r = this.lastRun; if (r?.fresh) { r.fresh = false; return true; } return false; }

  async refreshLevels(_run: RemoteRun, key: string, tf: string): Promise<void> {
    this.ctx = { key, timeframe: tf };
    this.abort?.abort(); const c = new AbortController(); this.abort = c; const mine = ++this.seq;
    this.status = 'loading'; this.emit();
    try {
      const q = new URLSearchParams({ instrument: key, timeframe: tf, history: String(this.params.history ?? '5000') });
      const cq = computeQuery(this.params); if (cq !== '{}') q.set('params', cq);
      const r = await api<ObFvgResult>(`/api/obfvg?${q}`, c.signal);
      if (mine !== this.seq) return;
      this.result = { ...r, view: viewOf(this.params, r) }; this.prim.result = this.result; this.status = 'ok'; this.message = '';
    } catch (err) {
      if (c.signal.aborted || mine !== this.seq) return;
      this.status = 'error'; this.message = (err as Error).message;
    }
    this.prim.refresh(); this.emit();
  }
  private emit(): void { for (const f of ObFvgView.listeners) f(this.result, this.status, this.message); }

  legend(_run: RemoteRun, _i: number): string {
    const name = 'OB/FVG v14.7.4-R';
    if (this.status === 'loading' && !this.result) return `<span class="lg-i"><i>${esc(name)}</i><b>a calcular…</b></span>`;
    if (this.status === 'error') return `<span class="lg-i"><i>${esc(name)}</i><b class="down">${esc(this.message)}</b></span>`;
    const r = this.result; if (!r) return `<span class="lg-i"><i>${esc(name)}</i><b>—</b></span>`;
    const s = r.signals.at(-1); const reg = r.panel.state.regime;
    const sig = s ? `${esc(s.name)} ${fmtFixed(s.e, ui.pricePrec)}` : 'sem sinais';
    return `<span class="lg-i"><i>${esc(name)}${r.range.complete ? '' : ' · histórico parcial'}</i><b class="${reg === 1 ? 'up' : reg === -1 ? 'down' : ''}">${reg === 1 ? 'expansão alta' : reg === -1 ? 'expansão baixa' : 'intervalo'}</b> <em>${sig}</em></span>`;
  }

  destroy(): void { this.abort?.abort(); this.candles.detachPrimitive(this.prim); this.result = null; ObFvgView.listeners.forEach((f) => f(null, 'idle', '')); }
  get current(): ObFvgResult | null { return this.result; }
}

function viewOf(params: Record<string, any>, r: ObFvgResult): ObFvgResult['view'] { return { ...r.view, ...Object.fromEntries(OBFVG_SPECS.filter((s) => s.view && s.key !== 'history').map((s) => [s.key, params[s.key] ?? s.default])) } as ObFvgResult['view']; }
