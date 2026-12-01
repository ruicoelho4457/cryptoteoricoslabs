import { keepFocus } from './focus.ts';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { getIndicator as srcGetIndicator, IndicatorRun, listIndicators as srcListIndicators, type AnyIndicator as SrcAnyIndicator, type Bar, type RemoteIndicatorDef } from '../../src/indicators/index.ts';
import { obfvgDef } from '../../src/indicators/obfvg/def.ts';
import type { CandleDto } from './api.ts';
import { esc } from './format.ts';
import { fieldsHtml, readParams } from './param-fields.ts';
import { icon } from './icons.ts';
import { EmaView } from './ind-ema.ts';
import { RsiDivView } from './ind-rsidiv.ts';
import { ObFvgView, RemoteRun } from './ind-obfvg.ts';
import { SmcView } from './ind-smc.ts';
import { SupertrendView } from './ind-supertrend.ts';
import { UtBotView } from './ind-utbot.ts';
import { persist, settings } from './state.ts';
import { initScript, onScriptCandle, recolorScript, scriptLegend, setScriptBars } from './script-panel.ts';
import { initStrategies, onStrategyCandle, recolorStrategies, setStrategyBars, strategyLegend } from './strategies.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Indicadores locais (motor no browser) + remotos (calculados no servidor: OB/FVG). */
type AnyIndicator = SrcAnyIndicator | RemoteIndicatorDef<any>;
const listIndicators = (): AnyIndicator[] => [...srcListIndicators(), obfvgDef];
const getIndicator = (id: string): AnyIndicator | undefined => (id === obfvgDef.id ? obfvgDef : srcGetIndicator(id));

/** Como um indicador se desenha no gráfico. Um indicador novo = um IndicatorDef (src/indicators) + uma View aqui. */
export interface IndicatorView {
  setParams(p: any): void;
  render(run: any, from: number | null): void;
  recolor(): void;
  legend(run: any, index: number): string;
  destroy(): void;
  /** Só alguns (SMC): dados de outros timeframes (níveis D/W/M) que dependem do instrumento. */
  /** Indicadores que pintam as velas (barcolor): cor da vela `i`, ou null para a cor normal. */
  barColor?(run: any, index: number): string | null;
  paintsBars?(): boolean;
  resetFor?(c: ChartContext): void;
  refreshLevels?(run: any, key: string, tf: string): Promise<void>;
  needsRefresh?(barTime: number): boolean;
}

/** Onde está o gráfico agora (instrumento e timeframe): alguns indicadores dependem do timeframe. */
export interface ChartContext { key: string; timeframe: string }

type ViewFactory = (chart: IChartApi, candles: ISeriesApi<'Candlestick'>, params: any) => IndicatorView;
const VIEWS: Record<string, ViewFactory> = {
  supertrend: (chart, candles, params) => new SupertrendView(chart, candles, params),
  smc: (chart, candles, params) => new SmcView(chart, candles, params),
  utbot: (chart, candles, params) => new UtBotView(chart, candles, params),
  ema: (chart, candles, params) => new EmaView(chart, candles, params),
  obfvg: (chart, candles, params) => new ObFvgView(chart, candles, params),
  rsidiv: (chart, candles, params) => new RsiDivView(chart, candles, params),
};

interface Active { def: AnyIndicator; run: any; view: IndicatorView }

let chart: IChartApi | null = null;
let candles: ISeriesApi<'Candlestick'> | null = null;
let getBars: () => Bar[] = () => [];
let getCtx: () => ChartContext = () => ({ key: '', timeframe: '1m' });
let ensureHistory: (n: number) => Promise<void> = async () => {};
let repaint: () => void = () => {};
const active = new Map<string, Active>();

const toBar = (c: CandleDto): Bar => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v, closed: c.s === 'c' });
export const barsOf = (cs: readonly CandleDto[]): Bar[] => cs.map(toBar);

function paramsOf(def: AnyIndicator): Record<string, any> {
  return def.normalize(settings.indicators[def.id]?.params ?? {}, 'lenient');
}

/** Velas que o indicador pede (número fixo ou função dos parâmetros). */
function minHistoryOf(def: AnyIndicator, params: Record<string, any>): number {
  const m = def.minHistory;
  return typeof m === 'function' ? m(params) : (m ?? 0);
}

/** Cria a execução certa: por vela (Supertrend) ou motor com estado e desenhos (SMC). */
function makeRun(def: AnyIndicator, params: Record<string, any>): any {
  return def.kind === 'remote' ? new RemoteRun() : def.kind === 'engine' ? def.createRun(params, { timeframe: getCtx().timeframe }) : new IndicatorRun(def, params);
}
function afterRender(a: Active): void { const c = getCtx(); if (c.key) void a.view.refreshLevels?.(a.run, c.key, c.timeframe); }

function enable(id: string): void {
  const def = getIndicator(id); const make = VIEWS[id];
  if (!def || !make || !chart || !candles || active.has(id)) return;
  const params = paramsOf(def);
  const view = make(chart, candles, params);
  const run = makeRun(def, params);
  const a: Active = { def, run, view };
  active.set(id, a);
  view.resetFor?.(getCtx());
  run.setBars(getBars());
  view.render(run, null);
  afterRender(a);
  if (view.paintsBars?.()) repaint();
  const need = minHistoryOf(def, params);
  if (need) void ensureHistory(need).then(() => { /* o gráfico volta a chamar setBars ao receber as velas */ });
}

/** Velas a pedir ao carregar um instrumento: o máximo que os indicadores ligados precisam. */
export function wantedHistory(): number {
  let n = 0;
  for (const a of active.values()) n = Math.max(n, minHistoryOf(a.def, paramsOf(a.def)));
  return n;
}

function disable(id: string): void {
  const a = active.get(id); if (!a) return;
  const painted = a.view.paintsBars?.() === true;
  a.view.destroy(); active.delete(id);
  if (painted) repaint(); // as velas voltam à cor normal
}

/** Cor da vela imposta por um indicador (barcolor) ou null. */
export function candleColorAt(timeMs: number): string | null {
  for (const a of active.values()) {
    if (!a.view.barColor) continue;
    const i = a.run.indexOf ? a.run.indexOf(timeMs) : -1;
    if (i >= 0) { const c = a.view.barColor(a.run, i); if (c) return c; }
  }
  return null;
}

// ------------------------------------------------------------------- ligação ao gráfico
export function initIndicators(c: IChartApi, series: ISeriesApi<'Candlestick'>, bars: () => Bar[], ctx: () => ChartContext, history?: (n: number) => Promise<void>, repaintCandles?: () => void): void {
  chart = c; candles = series; getBars = bars; getCtx = ctx; if (history) ensureHistory = history; if (repaintCandles) repaint = repaintCandles;
  initPanel();
  for (const def of listIndicators()) if (settings.indicators[def.id]?.on) enable(def.id);
  initStrategies(series, bars, ctx); // as estratégias partilham o gráfico e o ciclo de velas dos indicadores
  window.addEventListener('ctl-script-legend', () => { if (document.getElementById('legend')?.innerHTML) document.getElementById('legend-ind')!.innerHTML = legendAt(undefined); });
  initScript(c, series, bars, () => { const x = ctx(); return { key: x.key, timeframe: x.timeframe }; }); // o editor de scripts também
}

/** Carregamento ou histórico anterior: recalcula tudo a partir das velas atuais. */
export function setBars(bars: Bar[]): void {
  for (const a of active.values()) {
    a.view.resetFor?.(getCtx());
    if (a.def.kind === 'engine') a.run.setContext({ timeframe: getCtx().timeframe });
    a.run.setBars(bars); a.view.render(a.run, null); afterRender(a);
  }
  setStrategyBars(bars); setScriptBars();
}
export function resetBars(): void { setBars([]); }

/** Vela nova/atualizada em tempo real. A vela em formação só recalcula o último ponto; uma vela antiga corrigida recalcula dali em diante. */
export function onCandle(c: CandleDto): boolean {
  const bar = toBar(c);
  onStrategyCandle(bar); onScriptCandle(bar);
  let rewrote = false;
  for (const a of active.values()) {
    const from = a.run.upsert(bar);
    if (from >= 0) a.view.render(a.run, from);
    if (from >= 0 && from < a.run.length - 1 && a.view.paintsBars?.()) rewrote = true; // cores de velas anteriores mudaram
    if (a.view.needsRefresh?.(bar.t)) afterRender(a);
  }
  return rewrote;
}

export function recolor(): void { for (const a of active.values()) a.view.recolor(); recolorStrategies(); recolorScript(); }

export function legendAt(timeMs: number | undefined): string {
  let html = '';
  for (const a of active.values()) {
    const i = timeMs === undefined || !a.run.indexOf ? a.run.length - 1 : a.run.indexOf(timeMs);
    html += a.view.legend(a.run, i >= 0 ? i : a.run.length - 1);
  }
  return html + strategyLegend() + scriptLegend();
}
export function activeIds(): string[] { return [...active.keys()]; }

// ---------------------------------------------------------------------- painel
function renderPanel(openGear?: string): void {
  const open = openGear ?? [...document.querySelectorAll<HTMLElement>('#ind-list [data-gear][aria-expanded="true"]')].map((b) => b.closest<HTMLElement>('[data-ind]')?.dataset.ind).join(',');
  keepFocus($('ind-list'), () => {
    $('ind-list').innerHTML = listIndicators().map((def) => {
      const on = settings.indicators[def.id]?.on === true;
      const p = paramsOf(def);
      const expanded = open.split(',').includes(def.id);
      return `<div class="ind" data-ind="${esc(def.id)}">` +
        `<div class="set-row"><span class="set-lbl" id="ind-l-${esc(def.id)}">${esc(def.name)} <small>${esc(def.description)}</small></span>` +
        `<span class="ind-ctl"><button type="button" class="ibtn sm" data-gear aria-expanded="${expanded}" aria-label="Parâmetros de ${esc(def.name)}" title="Parâmetros">${icon('sliders', 14)}</button>` +
        `<button type="button" class="switch" data-toggle role="switch" aria-checked="${on}" aria-labelledby="ind-l-${esc(def.id)}"><i></i></button></span></div>` +
        `<div class="ind-params"${expanded ? '' : ' hidden'}>${fieldsHtml(def.id, def.params, p)}<div class="ind-f"><button type="button" class="btn sm" data-reset>Repor predefinições</button></div></div></div>`;
    }).join('');
  });
}

function setSetting(id: string, patch: { on?: boolean; params?: Record<string, unknown> }): void {
  const cur = settings.indicators[id] ?? { on: false, params: {} };
  settings.indicators = { ...settings.indicators, [id]: { on: patch.on ?? cur.on, params: patch.params ?? cur.params } };
  persist();
}

function applyParams(id: string): void {
  const a = active.get(id); if (!a) return;
  const params = paramsOf(a.def);
  a.view.setParams(params);
  const run = makeRun(a.def, params);
  run.setBars(getBars());
  const next: Active = { ...a, run };
  active.set(id, next);
  a.view.render(run, null);
  afterRender(next);
  repaint();
  const need = minHistoryOf(a.def, params);          // um período maior pede mais histórico já, não só no próximo carregamento
  if (need) void ensureHistory(need);
}

function initPanel(): void {
  const pop = $('ind-pop'); const btn = $('btn-ind');
  const toggle = (open?: boolean) => { const o = open ?? pop.hidden; pop.hidden = !o; btn.setAttribute('aria-expanded', String(o)); if (o) { renderPanel(); (pop.querySelector('button, input, select') as HTMLElement | null)?.focus(); } };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  // composedPath: o painel volta a desenhar-se ao clicar (o alvo deixa de estar na árvore), por isso `contains` daria um falso "clique fora".
  document.addEventListener('click', (e) => { if (!pop.hidden && !e.composedPath().includes(pop)) toggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { toggle(false); btn.focus(); } });
  pop.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const row = t.closest<HTMLElement>('[data-ind]'); if (!row) return;
    const id = row.dataset.ind!; const def = getIndicator(id); if (!def) return;
    if (t.closest('[data-toggle]')) {
      const on = settings.indicators[id]?.on !== true;
      setSetting(id, { on });
      if (on) enable(id); else disable(id);
      btn.classList.toggle('on', active.size > 0);
      renderPanel();
    } else if (t.closest('[data-gear]')) {
      const g = row.querySelector<HTMLElement>('[data-gear]')!; const open = g.getAttribute('aria-expanded') !== 'true';
      g.setAttribute('aria-expanded', String(open)); row.querySelector<HTMLElement>('.ind-params')!.hidden = !open;
    } else if (t.closest('[data-reset]')) {
      setSetting(id, { params: {} }); renderPanel(id); applyParams(id);
    } else {
      const sw = t.closest<HTMLElement>('.ind-params .switch[data-param]');
      if (sw) { sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')); commit(row, def); }
    }
  });
  pop.addEventListener('change', (e) => { const row = (e.target as HTMLElement).closest<HTMLElement>('[data-ind]'); const def = row && getIndicator(row.dataset.ind!); if (row && def && !(e.target as HTMLElement).classList.contains('switch')) commit(row, def); });
  btn.classList.toggle('on', active.size > 0);
  renderPanel();
}

function commit(row: HTMLElement, def: AnyIndicator): void {
  setSetting(def.id, { params: readParams(row, (raw, mode) => def.normalize(raw, mode)) });
  renderPanel(def.id);
  applyParams(def.id);
}
