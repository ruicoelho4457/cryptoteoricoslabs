import {
  type IChartApi, type ISeriesApi, type ISeriesPrimitive, type SeriesAttachedParameter, type IPrimitivePaneView, type IPrimitivePaneRenderer, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import type { IndicatorContext, PeriodLevel, SmcParams, SmcRun } from '../../src/indicators/index.ts';
import { levelsWanted } from '../../src/indicators/index.ts';
import { api, type CandlesResponse } from './api.ts';
import { esc } from './format.ts';
import type { IndicatorView } from './indicators.ts';
import { buildModel, type Model, type X } from './ind-smc-model.ts';

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

/** Desenha o modelo (linhas, caixas, etiquetas) sobre o gráfico: caixas por baixo das velas, linhas e texto por cima. */
class SmcPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  model: Model = { boxes: [], lines: [], labels: [], status: '' };
  private firstT = 0; private lastT = 0; private barMs = 60_000;
  private readonly boxView: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t, 'boxes') }) };
  private readonly topView: IPrimitivePaneView = { zOrder: () => 'normal', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t, 'top') }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.boxView, this.topView]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  set(model: Model, first: number, last: number, barMs: number): void { this.model = model; this.firstT = first; this.lastT = last; this.barMs = barMs; this.param?.requestUpdate(); }

  /** x em pixéis (de ecrã) de um instante; antes do histórico carregado → borda esquerda; depois da última vela → extrapola pela largura da vela. */
  private xOf(ts: ReturnType<IChartApi['timeScale']>, x: X, width: number, barW: number): number | null {
    if (x.edge) return width;
    const t = x.t;
    if (t > this.lastT) { const base = ts.timeToCoordinate((this.lastT / 1000) as UTCTimestamp); return base === null ? null : base + ((t - this.lastT) / this.barMs) * barW + (x.bars ?? 0) * barW; }
    if (t < this.firstT) return -1e6;
    const c = ts.timeToCoordinate((t / 1000) as UTCTimestamp);
    return c === null ? null : c + (x.bars ?? 0) * barW;
  }

  private draw(target: Target, layer: 'boxes' | 'top'): void {
    const p = this.param; if (!p) return;
    const { boxes, lines, labels } = this.model;
    if (layer === 'boxes' ? boxes.length === 0 : lines.length + labels.length === 0) return;
    const ts = p.chart.timeScale();
    const a = ts.timeToCoordinate((this.lastT / 1000) as UTCTimestamp); const b = ts.timeToCoordinate(((this.lastT - this.barMs) / 1000) as UTCTimestamp);
    const barW = a !== null && b !== null && a > b ? a - b : 8;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      const width = bitmapSize.width / hr;
      ctx.save();
      if (layer === 'boxes') {
        for (const bx of boxes) {
          const x0 = this.xOf(ts, bx.x0, width, barW); const x1 = this.xOf(ts, bx.x1, width, barW);
          const y0 = p.series.priceToCoordinate(bx.y0); const y1 = p.series.priceToCoordinate(bx.y1);
          if (x0 === null || x1 === null || y0 === null || y1 === null) continue;
          const left = Math.min(x0, x1) * hr; const w = Math.abs(x1 - x0) * hr; const top = Math.min(y0, y1) * vr; const h = Math.max(1, Math.abs(y1 - y0) * vr);
          ctx.fillStyle = bx.fill; ctx.fillRect(left, top, w, h);
          if (bx.border) { ctx.strokeStyle = bx.border; ctx.lineWidth = Math.max(1, hr); ctx.strokeRect(left, top, w, h); }
        }
      } else {
        for (const l of lines) {
          const x0 = this.xOf(ts, l.x0, width, barW); const x1 = this.xOf(ts, l.x1, width, barW);
          const y0 = p.series.priceToCoordinate(l.y0); const y1 = p.series.priceToCoordinate(l.y1);
          if (x0 === null || x1 === null || y0 === null || y1 === null) continue;
          ctx.strokeStyle = l.color; ctx.lineWidth = Math.max(1, l.width * hr);
          ctx.setLineDash(l.dash === 'dashed' ? [6 * hr, 4 * hr] : l.dash === 'dotted' ? [2 * hr, 3 * hr] : []);
          ctx.beginPath(); ctx.moveTo(x0 * hr, y0 * vr); ctx.lineTo(x1 * hr, y1 * vr); ctx.stroke();
        }
        ctx.setLineDash([]);
        for (const t of labels) {
          const x = this.xOf(ts, t.x, width, barW); const y = p.series.priceToCoordinate(t.y);
          if (x === null || y === null) continue;
          ctx.font = `${t.size * vr}px 'Fira Sans', system-ui, sans-serif`;
          ctx.fillStyle = t.color;
          const w = ctx.measureText(t.text).width / hr;
          // O texto fica sempre dentro do painel (os prolongamentos à direita ultrapassam a última vela): encosta à margem, por cima da linha.
          const overflow = t.anchor === 'right' ? x + 4 + w > width - 2 : x + w / 2 > width - 2;
          if (overflow) {
            ctx.textAlign = 'right'; ctx.textBaseline = t.anchor === 'below' ? 'top' : 'bottom';
            ctx.fillText(t.text, (width - 3) * hr, (t.anchor === 'below' ? y + 3 : y - 2) * vr);
          } else {
            ctx.textAlign = t.anchor === 'right' ? 'left' : 'center';
            ctx.textBaseline = t.anchor === 'above' ? 'bottom' : t.anchor === 'below' ? 'top' : 'middle';
            ctx.fillText(t.text, (t.anchor === 'right' ? x + 4 : x) * hr, (t.anchor === 'above' ? y - 3 : t.anchor === 'below' ? y + 3 : y) * vr);
          }
        }
      }
      ctx.restore();
    });
  }
}

const PERIODS: Array<{ key: 'D' | 'W' | 'M'; tf: string; ms: number; sec: number }> = [
  { key: 'D', tf: '1d', ms: 86_400_000, sec: 86_400 }, { key: 'W', tf: '1w', ms: 604_800_000, sec: 604_800 }, { key: 'M', tf: '1M', ms: 0, sec: 2_628_000 },
];
const nextMonth = (t: number): number => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };

export class SmcView implements IndicatorView {
  private readonly prim = new SmcPrimitive();
  private lastRun: SmcRun | null = null;
  private levels: IndicatorContext['levels'] = {};
  private expiry = Infinity;
  private fetchSeq = 0;
  private levelsFor = '';

  constructor(private readonly chart: IChartApi, private readonly candles: ISeriesApi<'Candlestick'>, private params: SmcParams) {
    candles.attachPrimitive(this.prim);
  }
  setParams(p: SmcParams): void { this.params = p; }
  recolor(): void { /* as cores do SMC são as do script (tema próprio) */ }

  render(run: SmcRun, _from?: number | null): void {
    this.lastRun = run;
    const snap = run.snapshot();
    const model = buildModel(snap, run.barList, { ...run.context, levels: this.levels }, this.params);
    const bars = run.barList;
    this.prim.set(model, bars[0]?.t ?? 0, snap.lastTime ?? bars.at(-1)?.t ?? 0, snap.barMs);
  }

  /** Níveis do período anterior (D/W/M) a partir das velas superiores da exchange — o que o `request.security` do Pine devolve. */
  /** Antes de desenhar um instrumento/timeframe novo: os níveis do anterior não podem aparecer nem por um instante. */
  resetFor(c: { key: string; timeframe: string }): void {
    const id = `${c.key}|${c.timeframe}`;
    if (id === this.levelsFor) return;
    this.levelsFor = id; this.levels = {}; this.expiry = Infinity; this.fetchSeq++;
  }

  async refreshLevels(run: SmcRun, key: string, tf: string): Promise<void> {
    const my = ++this.fetchSeq;
    this.levelsFor = `${key}|${tf}`;
    this.expiry = Infinity; // enquanto o pedido está a decorrer não se repete a cada vela
    const e = run.effective;
    const wanted = levelsWanted(e, tf);
    const want = PERIODS.filter((p) => wanted.includes(p.key));
    const out: NonNullable<IndicatorContext['levels']> = {};
    let expiry = Infinity;
    await Promise.all(want.map(async (p) => {
      try {
        const r = await api<CandlesResponse>(`/api/candles?instrument=${encodeURIComponent(key)}&timeframe=${p.tf}&limit=3`);
        const c = r.candles; if (c.length < 2) return;
        const cur = c[c.length - 1]!; const prev = c[c.length - 2]!;
        out[p.key] = { t: prev.t, high: prev.h, low: prev.l } satisfies PeriodLevel;
        expiry = Math.min(expiry, p.key === 'M' ? nextMonth(cur.t) : cur.t + p.ms);
      } catch { /* a exchange pode não ter este timeframe: o nível simplesmente não se desenha */ }
    }));
    if (my !== this.fetchSeq) return;
    this.levels = out; this.expiry = expiry;
    if (this.lastRun) this.render(this.lastRun);
  }
  /** O período anterior muda quando começa um novo dia/semana/mês: pede-se de novo. */
  needsRefresh(barTime: number): boolean { return barTime >= this.expiry; }

  legend(run: SmcRun): string {
    const e = run.effective;
    if (!this.params.showPanel) return '';
    const label = `SMC · ${esc(e.profile)}`;
    if (!e.operational) return `<span class="lg-i"><i>${label}</i><b class="down">${esc(e.status)}</b></span>`;
    const trend = run.snapshot().swingBias;
    const t = trend === 1 ? '<em class="up">tendência swing: alta</em>' : trend === -1 ? '<em class="down">tendência swing: baixa</em>' : '<em>sem estrutura ainda</em>';
    return `<span class="lg-i"><i>${label} · swing ${e.swingLen} / interno ${e.internalLen}</i> ${t}</span>`;
  }

  destroy(): void { this.fetchSeq++; this.candles.detachPrimitive(this.prim); this.lastRun = null; }
}
