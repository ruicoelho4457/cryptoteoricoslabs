import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, Time, UTCTimestamp } from 'lightweight-charts';
import { getStrategy, listStrategies } from '../../src/strategies/index.ts';
import { tfSeconds } from '../../src/indicators/obfvg/mtf.ts';
import type { StrategyResult } from '../../src/strategies/service.ts';
import type { Bar } from '../../src/indicators/index.ts';
import { api } from './api.ts';
import { keepFocus } from './focus.ts';
import { esc } from './format.ts';
import { icon } from './icons.ts';
import { fieldsHtml, readParams } from './param-fields.ts';
import { persist, settings } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
export interface StrategyContext { key: string; timeframe: string }

/** Cores do desenho: as cores do desenho vêm do resultado (as do Pine); aqui só as das execuções simuladas. */
const COL = { buy: '#26a69a', sell: '#ef5350' };

export class StrategyPrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  result: StrategyResult | null = null; bars = new Map<number, Bar>();
  private readonly view: IPrimitivePaneView = { zOrder: () => 'top', renderer: (): IPrimitivePaneRenderer => ({ draw: (t) => this.draw(t) }) };
  attached(p: SeriesAttachedParameter<Time>): void { this.param = p; }
  detached(): void { this.param = null; }
  paneViews(): readonly IPrimitivePaneView[] { return [this.view]; }
  updateAllViews(): void { /* as coordenadas calculam-se ao desenhar */ }
  refresh(): void { this.param?.requestUpdate(); }

  private draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const p = this.param; const r = this.result; if (!p || !r) return;
    const ts = p.chart.timeScale(); const series = p.series; const v = r.view; const barMs = tfSeconds(r.timeframe) * 1000;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }) => {
      ctx.save();
      const X = (t: number): number | null => { const x = ts.timeToCoordinate((t / 1000) as UTCTimestamp); return x === null ? null : x * hr; };
      const inView = (x: number | null): x is number => x !== null && x > -80 && x < bitmapSize.width + 80;
      const shown = (show: string | null): boolean => show === null || v[show] !== false;
      // 1 · fundo das velas (`bgcolor`)
      if (r.background.length) {
        const w = Math.max(2, (X(r.range.to) ?? 0) - (X(r.range.to - barMs) ?? 0));
        for (const g of r.background) { if (!shown(g.show)) continue; const x = X(g.t); if (inView(x)) { ctx.fillStyle = g.color; ctx.fillRect(x - w / 2, 0, w, bitmapSize.height); } }
      }
      // 2 · linhas do Pine (`plot`, quebram onde falta a vela)
      for (const ln of r.lines) {
        if (!shown(ln.show) || ln.points.length === 0) continue;
        ctx.strokeStyle = ln.color; ctx.lineWidth = ln.width * vr; ctx.beginPath();
        let prev: number | null = null;
        for (const [t, price] of ln.points) {
          const x = X(t); const y = series.priceToCoordinate(price);
          const joined = prev !== null && t - prev <= barMs * 1.5;
          if (x === null || y === null) { prev = null; continue; }
          if (joined) ctx.lineTo(x, y * vr); else ctx.moveTo(x, y * vr);
          prev = t;
        }
        ctx.stroke();
      }
      // 3 · execuções simuladas (entrada ▲, saída ▼) com o motivo
      ctx.font = `600 ${9 * vr}px 'Fira Sans', system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tri = (x: number, y: number, up: boolean, col: string, text: string): void => {
        const s = 5 * hr; ctx.fillStyle = col; ctx.beginPath();
        if (up) { ctx.moveTo(x, y * vr); ctx.lineTo(x - s, y * vr + 2 * s); ctx.lineTo(x + s, y * vr + 2 * s); } else { ctx.moveTo(x, y * vr); ctx.lineTo(x - s, y * vr - 2 * s); ctx.lineTo(x + s, y * vr - 2 * s); }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = col; ctx.fillText(text, x, up ? y * vr + 2 * s + 8 * vr : y * vr - 2 * s - 8 * vr);
      };
      for (const t of r.trades) {
        const xe = X(t.entryT); const ye = series.priceToCoordinate(t.entryPrice);
        const short = t.dir === 'short';
        if (inView(xe) && ye !== null) tri(xe, ye, !short, short ? COL.sell : COL.buy, t.entryComment);
        const xx = X(t.exitT); const yx = series.priceToCoordinate(t.exitPrice);
        if (inView(xx) && yx !== null) tri(xx, yx, short, t.net >= 0 ? COL.buy : COL.sell, t.exitComment);
      }
      if (r.open) { const x = X(r.open.entryT); const y = series.priceToCoordinate(r.open.entryPrice); const sh = r.last.position < 0; if (inView(x) && y !== null) tri(x, y, !sh, sh ? COL.sell : COL.buy, r.open.entryComment); }
      // 4 · etiquetas do Pine (`plotshape` labelup/labeldown)
      ctx.font = `600 ${10 * vr}px 'Fira Sans', system-ui, sans-serif`;
      for (const lb of r.labels) {
        if (!shown(lb.show)) continue;
        const bar = this.bars.get(lb.t); const x = X(lb.t); if (!bar || !inView(x)) continue;
        const y = series.priceToCoordinate(lb.price ?? (lb.below ? bar.l : bar.h)); if (y === null) continue;
        const w = ctx.measureText(lb.text).width + 12 * hr; const h = 16 * vr; const gap = 6 * vr; const ah = 5 * vr;
        const top = lb.below ? y * vr + gap + ah : y * vr - gap - ah - h;
        ctx.fillStyle = lb.color; ctx.beginPath();
        if (lb.below) { ctx.moveTo(x, y * vr + gap); ctx.lineTo(x - 4 * hr, y * vr + gap + ah); ctx.lineTo(x + 4 * hr, y * vr + gap + ah); } else { ctx.moveTo(x, y * vr - gap); ctx.lineTo(x - 4 * hr, y * vr - gap - ah); ctx.lineTo(x + 4 * hr, y * vr - gap - ah); }
        ctx.closePath(); ctx.fill();
        ctx.beginPath(); if (typeof ctx.roundRect === 'function') ctx.roundRect(x - w / 2, top, w, h, 3 * hr); else ctx.rect(x - w / 2, top, w, h); ctx.fill();
        ctx.fillStyle = lb.textColor; ctx.fillText(lb.text, x, top + h / 2 + 0.5 * vr);
      }
      ctx.restore();
    });
  }
}

/** Query do cálculo: só os parâmetros do Pine que diferem do padrão (o histórico e o desenho vão à parte). */
export function strategyQuery(id: string, params: Record<string, unknown>): string {
  const diff: Record<string, unknown> = {};
  for (const s of getStrategy(id)?.params ?? []) {
    if (s.view) continue;
    const v = params[s.key];
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(s.default)) diff[s.key] = v;
  }
  return JSON.stringify(diff);
}
const viewOf = (id: string, params: Record<string, any>, r: StrategyResult): StrategyResult['view'] => ({ ...r.view, ...Object.fromEntries((getStrategy(id)?.params ?? []).filter((s) => (s as { view?: boolean }).view && s.key !== 'history').map((s) => [s.key, params[s.key] ?? s.default])) });

/** Uma estratégia ligada: desenha no gráfico e pede o resultado ao servidor (cálculo no servidor, sobre todo o histórico). */
class StrategyLayer {
  private readonly prim = new StrategyPrimitive();
  private result: StrategyResult | null = null; private status: 'idle' | 'loading' | 'ok' | 'error' = 'idle'; private message = '';
  private abort: AbortController | null = null; private seq = 0; private fetched = ''; private lastClosed = 0; private timer: ReturnType<typeof setTimeout> | null = null;
  bars: Bar[] = [];
  static listeners = new Set<(id: string, r: StrategyResult | null, status: string, msg: string) => void>();
  constructor(readonly id: string, private readonly candles: ISeriesApi<'Candlestick'>, private params: Record<string, any>, private readonly ctx: () => StrategyContext) { candles.attachPrimitive(this.prim); }

  setParams(p: Record<string, any>): void { this.params = p; this.fetched = ''; this.refresh(true); }
  setBars(bars: Bar[]): void { this.bars = bars; this.prim.bars = new Map(bars.map((b) => [b.t, b])); this.lastClosed = Math.max(0, ...bars.filter((b) => b.closed !== false).map((b) => b.t)); this.prim.refresh(); this.refresh(false); }
  onCandle(bar: Bar): void {
    const i = this.bars.findIndex((b) => b.t === bar.t); if (i >= 0) this.bars[i] = bar; else if (!this.bars.length || bar.t > this.bars[this.bars.length - 1]!.t) this.bars.push(bar);
    this.prim.bars.set(bar.t, bar);
    if (bar.closed !== false && bar.t > this.lastClosed) { this.lastClosed = bar.t; this.fetched = ''; this.refresh(false); }
  }
  recolor(): void { this.prim.refresh(); }

  /** Pede o resultado quando muda o instrumento, o timeframe, os parâmetros ou fecha uma vela (agrupa pedidos seguidos). */
  refresh(now: boolean): void {
    const c = this.ctx(); if (!c.key) return;
    const stamp = `${c.key}|${c.timeframe}|${JSON.stringify(this.params)}`;
    if (stamp === this.fetched && !now) return;
    if (c.key !== this.result?.instrument || c.timeframe !== this.result?.timeframe) { this.result = null; this.prim.result = null; }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.fetch(c, stamp), now ? 0 : 150);
  }
  private async fetch(c: StrategyContext, stamp: string): Promise<void> {
    this.fetched = stamp; this.abort?.abort(); const ctl = new AbortController(); this.abort = ctl; const mine = ++this.seq;
    this.status = 'loading'; this.emit();
    try {
      const q = new URLSearchParams({ strategy: this.id, instrument: c.key, timeframe: c.timeframe, history: String(this.params.history ?? '20000') });
      const cq = strategyQuery(this.id, this.params); if (cq !== '{}') q.set('params', cq);
      const r = await api<StrategyResult>(`/api/strategy?${q}`, ctl.signal);
      if (mine !== this.seq) return;
      this.result = { ...r, view: viewOf(this.id, this.params, r) }; this.prim.result = this.result; this.status = 'ok'; this.message = '';
    } catch (err) {
      if (ctl.signal.aborted || mine !== this.seq) return;
      this.status = 'error'; this.message = (err as Error).message; this.fetched = '';
    }
    this.prim.refresh(); this.emit();
  }
  private emit(): void { for (const f of StrategyLayer.listeners) f(this.id, this.result, this.status, this.message); }

  legend(): string {
    const name = getStrategy(this.id)?.name ?? this.id;
    if (this.status === 'loading' && !this.result) return `<span class="lg-i"><i>${esc(name)}</i><b>a calcular…</b></span>`;
    if (this.status === 'error') return `<span class="lg-i"><i>${esc(name)}</i><b class="down">${esc(this.message)}</b></span>`;
    const r = this.result; if (!r) return `<span class="lg-i"><i>${esc(name)}</i><b>—</b></span>`;
    const s = r.summary; const pos = r.open ? `LONG aberto ${r.open.unrealized >= 0 ? '+' : ''}${r.open.unrealized.toFixed(2)}` : r.pending.buy ? 'compra na próxima abertura' : 'sem posição';
    return `<span class="lg-i"><i>${esc(name)}${r.range.complete ? '' : ' · histórico parcial'}</i><b class="${s.netProfit > 0 ? 'up' : s.netProfit < 0 ? 'down' : ''}">${s.netProfit > 0 ? '+' : ''}${s.netProfit.toFixed(2)} · ${s.totalTrades} op.</b> <em>${esc(pos)}</em></span>`;
  }
  destroy(): void { this.abort?.abort(); if (this.timer) clearTimeout(this.timer); this.candles.detachPrimitive(this.prim); this.result = null; StrategyLayer.listeners.forEach((f) => f(this.id, null, 'idle', '')); }
}

// ------------------------------------------------------------------- ligação ao gráfico
let candlesSeries: ISeriesApi<'Candlestick'> | null = null;
let getBars: () => Bar[] = () => [];
let getCtx: () => StrategyContext = () => ({ key: '', timeframe: '1m' });
const active = new Map<string, StrategyLayer>();
export const onStrategyResult = (f: (id: string, r: StrategyResult | null, status: string, msg: string) => void): void => { StrategyLayer.listeners.add(f); };

/** Os parâmetros da estratégia como estão na sua configuração (popover Estratégias). */
export const paramsOf = (id: string): Record<string, any> => getStrategy(id)!.normalize(settings.strategies[id]?.params ?? {}, 'lenient');

function enable(id: string): void {
  if (!candlesSeries || active.has(id) || !getStrategy(id)) return;
  const layer = new StrategyLayer(id, candlesSeries, paramsOf(id), getCtx);
  active.set(id, layer); layer.setBars(getBars());
}
function disable(id: string): void { active.get(id)?.destroy(); active.delete(id); }

export function initStrategies(series: ISeriesApi<'Candlestick'>, bars: () => Bar[], ctx: () => StrategyContext): void {
  candlesSeries = series; getBars = bars; getCtx = ctx;
  initPopover();
  for (const def of listStrategies()) if (settings.strategies[def.id]?.on) enable(def.id);
}
export function setStrategyBars(bars: Bar[]): void { for (const l of active.values()) l.setBars(bars); }
export function onStrategyCandle(bar: Bar): void { for (const l of active.values()) l.onCandle(bar); }
export function recolorStrategies(): void { for (const l of active.values()) l.recolor(); }
export const strategyLegend = (): string => [...active.values()].map((l) => l.legend()).join('');
/** Ligação para o CSV da janela de dados do Pine (uma linha por vela) com os parâmetros em uso. */
export function strategyDataUrl(id: string, r: StrategyResult): string {
  const params = paramsOf(id); const q = new URLSearchParams({ strategy: id, instrument: r.instrument, timeframe: r.timeframe, history: String(params.history ?? '20000'), format: 'csv' });
  const cq = strategyQuery(id, params); if (cq !== '{}') q.set('params', cq);
  return `/api/strategy?${q}`;
}

// ---------------------------------------------------------------------- popover
function renderList(openGear?: string): void {
  const open = openGear ?? [...document.querySelectorAll<HTMLElement>('#strat-list [data-gear][aria-expanded="true"]')].map((b) => b.closest<HTMLElement>('[data-strat]')?.dataset.strat).join(',');
  keepFocus($('strat-list'), () => {
    $('strat-list').innerHTML = listStrategies().map((def) => {
      const on = settings.strategies[def.id]?.on === true; const p = paramsOf(def.id); const expanded = open.split(',').includes(def.id);
      return `<div class="ind" data-strat="${esc(def.id)}">` +
        `<div class="set-row"><span class="set-lbl" id="st-l-${esc(def.id)}">${esc(def.name)} <small>${esc(def.description)}</small></span>` +
        `<span class="ind-ctl"><button type="button" class="ibtn sm" data-gear aria-expanded="${expanded}" aria-label="Parâmetros de ${esc(def.name)}" title="Parâmetros">${icon('sliders', 14)}</button>` +
        `<button type="button" class="switch" data-toggle role="switch" aria-checked="${on}" aria-labelledby="st-l-${esc(def.id)}"><i></i></button></span></div>` +
        `<div class="ind-params"${expanded ? '' : ' hidden'}>${fieldsHtml(def.id, def.params, p)}<div class="ind-f"><button type="button" class="btn sm" data-reset>Repor predefinições</button></div></div></div>`;
    }).join('');
  });
}
function setSetting(id: string, patch: { on?: boolean; params?: Record<string, unknown> }): void {
  const cur = settings.strategies[id] ?? { on: false, params: {} };
  settings.strategies = { ...settings.strategies, [id]: { on: patch.on ?? cur.on, params: patch.params ?? cur.params } };
  persist();
}
function applyParams(id: string): void { active.get(id)?.setParams(paramsOf(id)); }
function commit(row: HTMLElement, id: string): void {
  const def = getStrategy(id); if (!def) return;
  setSetting(id, { params: readParams(row, (raw, mode) => def.normalize(raw, mode)) }); renderList(id); applyParams(id);
}

function initPopover(): void {
  const pop = $('strat-pop'); const btn = $('btn-strat');
  const toggle = (open?: boolean): void => { const o = open ?? pop.hidden; pop.hidden = !o; btn.setAttribute('aria-expanded', String(o)); if (o) { renderList(); (pop.querySelector('button, input, select') as HTMLElement | null)?.focus(); } };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  document.addEventListener('click', (e) => { if (!pop.hidden && !e.composedPath().includes(pop)) toggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { toggle(false); btn.focus(); } });
  pop.addEventListener('click', (e) => {
    const t = e.target as HTMLElement; const row = t.closest<HTMLElement>('[data-strat]'); if (!row) return;
    const id = row.dataset.strat!;
    if (t.closest('[data-toggle]')) {
      const on = settings.strategies[id]?.on !== true; setSetting(id, { on }); if (on) enable(id); else disable(id);
      btn.classList.toggle('on', active.size > 0); renderList();
    } else if (t.closest('[data-gear]')) {
      const g = row.querySelector<HTMLElement>('[data-gear]')!; const open = g.getAttribute('aria-expanded') !== 'true';
      g.setAttribute('aria-expanded', String(open)); row.querySelector<HTMLElement>('.ind-params')!.hidden = !open;
    } else if (t.closest('[data-reset]')) { setSetting(id, { params: {} }); renderList(id); applyParams(id); }
    else { const sw = t.closest<HTMLElement>('.ind-params .switch[data-param]'); if (sw) { sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')); commit(row, id); } }
  });
  pop.addEventListener('change', (e) => { const el = e.target as HTMLElement; const row = el.closest<HTMLElement>('[data-strat]'); if (row && !el.classList.contains('switch')) commit(row, row.dataset.strat!); });
  btn.classList.toggle('on', active.size > 0);
  renderList();
}
