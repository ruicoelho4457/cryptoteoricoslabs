/** Scripts adicionados à app: aparecem nas listas de Indicadores ou de Estratégias, com interruptor e parâmetros, e correm sozinhos no gráfico (ao abrir a app, ao mudar de ativo ou timeframe e a cada vela fechada), sem o editor aberto. */
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { Bar } from '../../src/indicators/index.ts';
import type { ScriptKind } from '../../src/script/convert.ts';
import type { InputDecl } from '../../src/script/engine.ts';
import type { ScriptResult } from '../../src/script/run.ts';
import type { StrategyResult } from '../../src/strategies/service.ts';
import { esc } from './format.ts';
import { icon } from './icons.ts';
import { ScriptLayer } from './script-layer.ts';
import { BUILTIN_APPS } from '../../src/script/builtin.ts';
import { startRun, type ScriptContext, type ScriptRun } from './script-runner.ts';

const KEY = 'ctl.script.apps.v1'; const HISTORY = '20000';
interface Item { id: string; name: string; kind: ScriptKind; code: string; on: boolean; values: Record<string, unknown>; decls: InputDecl[]; expanded?: boolean; /** Incluído na app (não se remove; só se liga e desliga). */ builtin?: boolean; ver?: number }
interface Live { layer: ScriptLayer | null; res: ScriptResult | null; sr: StrategyResult | null; status: 'idle' | 'loading' | 'ok' | 'error'; msg: string; last: { key: string; tf: string } | null; run: ScriptRun | null; timer: ReturnType<typeof setTimeout> | null }

let items: Item[] = [];
try { const j = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { items?: Item[] }; if (Array.isArray(j.items)) items = j.items.filter((x) => x && typeof x.id === 'string' && typeof x.code === 'string' && (x.kind === 'indicator' || x.kind === 'strategy')).map((x) => ({ ...x, values: x.values ?? {}, decls: x.decls ?? [] })); } catch { /* armazenamento indisponível */ }
// scripts incluídos na app: entram na lista se faltam e atualizam o código quando a versão sobe (mantêm o interruptor e os valores)
for (const b of BUILTIN_APPS) {
  const cur = items.find((i) => i.id === b.id);
  if (!cur) items.push({ id: b.id, name: b.name, kind: b.kind, code: b.code, on: true, values: {}, decls: [], builtin: true, ver: b.ver });
  else if (cur.ver !== b.ver || cur.builtin !== true) { cur.code = b.code; cur.kind = b.kind; cur.builtin = true; cur.ver = b.ver; cur.decls = []; }
}
const save = (): void => { try { localStorage.setItem(KEY, JSON.stringify({ items })); } catch { /* ignora */ } };

const live = new Map<string, Live>();
let chart: IChartApi | null = null; let candles: ISeriesApi<'Candlestick'> | null = null; let getCtx: () => ScriptContext = () => ({ key: '', timeframe: '' });
let openEditor: (name: string, code: string) => void = () => undefined; let queue: Promise<void> = Promise.resolve();
const L = (id: string): Live => { let l = live.get(id); if (!l) { l = { layer: null, res: null, sr: null, status: 'idle', msg: '', last: null, run: null, timer: null }; live.set(id, l); } return l; };
const itemOf = (id: string): Item | undefined => items.find((i) => i.id === id);

// ---------------------------------------------------------------- execução
function schedule(id: string, ms = 300): void {
  const l = L(id); if (l.timer) clearTimeout(l.timer);
  l.timer = setTimeout(() => { queue = queue.then(() => runItem(id)).catch(() => undefined); }, ms);
}
async function runItem(id: string): Promise<void> {
  const it = itemOf(id); const l = L(id); if (!it || !it.on || !candles || !chart) return;
  const c = getCtx(); if (!c.key) return;
  l.status = 'loading'; l.msg = ''; paint();
  try {
    l.run?.cancel(); const r = startRun({ code: it.code, values: it.values, ctx: c, history: HISTORY }); l.run = r;
    const out = await r.promise; if (!itemOf(id)?.on) return;
    l.res = out.res; l.sr = out.sr; l.last = { key: c.key, tf: c.timeframe };
    if (out.res.inputs.length) { it.decls = out.res.inputs; save(); }
    if (out.res.error) { l.status = 'error'; l.msg = `${out.res.error.line ? `linha ${out.res.error.line}: ` : ''}${out.res.error.message}`; l.layer?.clear(); }
    else { l.status = 'ok'; if (out.sr) { l.layer ??= new ScriptLayer(chart, candles); l.layer.show(out.sr, out.res, out.data.bars.map((b): Bar => ({ t: b[0]!, o: b[1]!, h: b[2]!, l: b[3]!, c: b[4]!, v: b[5]! }))); } }
  } catch (err) { if ((err as Error).message !== 'Execução parada.') { l.status = 'error'; l.msg = (err as Error).message; } }
  l.run = null; paint(); legendChanged();
}
function enable(it: Item): void { it.on = true; save(); schedule(it.id, 0); }
function disable(it: Item): void { it.on = false; save(); const l = L(it.id); l.run?.cancel(); if (l.timer) clearTimeout(l.timer); l.layer?.clear(); l.sr = null; l.status = 'idle'; paint(); legendChanged(); }
function legendChanged(): void { window.dispatchEvent(new Event('ctl-script-legend')); }

// ---------------------------------------------------------------- interface (listas dos popovers)
const statusText = (it: Item): string => {
  const l = L(it.id); if (!it.on) return 'desligado'; if (l.status === 'loading') return 'a calcular…'; if (l.status === 'error') return l.msg;
  const s = l.res?.strategy?.summary; return s ? `${s.netProfit > 0 ? '+' : ''}${s.netProfit.toFixed(2)} · ${s.totalTrades} op.` : l.status === 'ok' ? 'ativo' : '…';
};
function inputsHtml(it: Item): string {
  if (it.decls.length === 0) return '<p class="ob-sub">Os parâmetros (input.*) aparecem depois da primeira execução.</p>';
  return it.decls.map((d) => {
    const cur = it.values[d.id] ?? d.def; const id = esc(d.id);
    if (d.kind === 'bool') return `<label class="sc-in"><span>${esc(d.title)}</span><input type="checkbox" data-app-in="${id}"${cur === true || cur === 'true' ? ' checked' : ''}></label>`;
    if (d.kind === 'string' && d.options?.length) return `<label class="sc-in"><span>${esc(d.title)}</span><select data-app-in="${id}">${d.options.map((o) => `<option${o === cur ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (d.kind === 'string') return `<label class="sc-in"><span>${esc(d.title)}</span><input type="text" data-app-in="${id}" value="${esc(String(cur))}"></label>`;
    return `<label class="sc-in"><span>${esc(d.title)}</span><input type="number" data-app-in="${id}" value="${esc(String(cur))}"${Number.isFinite(d.min) ? ` min="${Number(d.min)}"` : ''}${Number.isFinite(d.max) ? ` max="${Number(d.max)}"` : ''} step="${Number.isFinite(d.step) ? Number(d.step) : d.kind === 'int' ? 1 : 'any'}"></label>`;
  }).join('');
}
function listHtml(kind: ScriptKind): string {
  const mine = items.filter((i) => i.kind === kind); if (mine.length === 0) return '';
  return `<div class="ind-head sc-apps-head">Os meus scripts <small>Adicionados no editor; correm sozinhos no gráfico.</small></div>` + mine.map((it) => {
    const st = L(it.id).status; const bad = st === 'error' && it.on;
    return `<div class="ind" data-app="${esc(it.id)}"><div class="set-row"><span class="set-lbl" id="app-l-${esc(it.id)}">${esc(it.name)} <small class="${bad ? 'down' : ''}">${esc(statusText(it))}</small></span>` +
      `<span class="ind-ctl"><button type="button" class="ibtn sm" data-app-gear aria-expanded="${it.expanded === true}" aria-label="Parâmetros de ${esc(it.name)}" title="Parâmetros">${icon('sliders', 14)}</button>` +
      `<button type="button" class="ibtn sm" data-app-edit aria-label="Abrir ${esc(it.name)} no editor" title="Abrir no editor">${icon('code', 14)}</button>` +
      (it.builtin ? '' : `<button type="button" class="ibtn sm" data-app-del aria-label="Remover ${esc(it.name)} da app" title="Remover da app">✕</button>`) +
      `<button type="button" class="switch" data-app-toggle role="switch" aria-checked="${it.on}" aria-labelledby="app-l-${esc(it.id)}"><i></i></button></span></div>` +
      `<div class="ind-params"${it.expanded ? '' : ' hidden'}>${inputsHtml(it)}</div></div>`;
  }).join('');
}
function paint(): void {
  for (const [id, kind] of [['ind-scripts', 'indicator'], ['strat-scripts', 'strategy']] as const) {
    const el = document.getElementById(id); if (!el) continue;
    // não refazer a lista enquanto se escreve num parâmetro
    if (el.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset['appIn'] !== undefined) continue;
    el.innerHTML = listHtml(kind);
  }
}

// ---------------------------------------------------------------- API
export function initScriptApps(c: IChartApi, series: ISeriesApi<'Candlestick'>, bars: () => Bar[], ctx: () => ScriptContext, edit: (name: string, code: string) => void): void {
  void bars; chart = c; candles = series; getCtx = ctx; openEditor = edit;
  for (const id of ['ind-scripts', 'strat-scripts']) {
    const el = document.getElementById(id); if (!el) continue;
    el.addEventListener('click', (e) => {
      const t = e.target as HTMLElement; const row = t.closest<HTMLElement>('[data-app]'); const it = row ? itemOf(row.dataset['app']!) : undefined; if (!it) return;
      if (t.closest('[data-app-toggle]')) { if (it.on) disable(it); else { enable(it); } paint(); return; }
      if (t.closest('[data-app-gear]')) { it.expanded = !it.expanded; save(); paint(); return; }
      if (t.closest('[data-app-edit]')) { openEditor(it.name, it.code); return; }
      if (t.closest('[data-app-del]') && !it.builtin) { disable(it); L(it.id).layer?.clear(); live.delete(it.id); items = items.filter((x) => x.id !== it.id); save(); paint(); }
    });
    el.addEventListener('change', (e) => {
      const el2 = e.target as HTMLInputElement | HTMLSelectElement; const k = el2.dataset['appIn']; if (k === undefined) return;
      const row = el2.closest<HTMLElement>('[data-app]'); const it = row ? itemOf(row.dataset['app']!) : undefined; if (!it) return;
      it.values[k] = el2 instanceof HTMLInputElement && el2.type === 'checkbox' ? el2.checked : el2.value; save(); if (it.on) schedule(it.id, 250);
    });
  }
  paint(); for (const it of items) if (it.on) schedule(it.id, 400);
}
/** Adiciona (ou atualiza, se já existe com o mesmo nome) um script à app e liga-o. */
export function addScriptApp(name: string, kind: ScriptKind, code: string, values: Record<string, unknown>): void {
  const id = name.trim(); const old = itemOf(id);
  if (old) { old.kind = kind; old.code = code; old.values = { ...values }; old.on = true; save(); const l = L(id); l.layer?.clear(); schedule(id, 0); }
  else { items.push({ id, name: id, kind, code, on: true, values: { ...values }, decls: [], expanded: false }); save(); schedule(id, 0); }
  paint();
}
export const hasScriptApp = (name: string): boolean => itemOf(name.trim()) !== undefined;
/** Mudou o instrumento ou o timeframe (ou chegaram as velas): refaz os que correm. */
export function appsOnBars(): void {
  const c = getCtx(); if (!c.key) return;
  for (const it of items) { if (!it.on) continue; const l = L(it.id); if (!l.last || l.last.key !== c.key || l.last.tf !== c.timeframe) { if (l.status !== 'loading') schedule(it.id, 600); } }
}
export function appsOnCandle(bar: Bar): void { if (bar.closed === false) return; for (const it of items) if (it.on) schedule(it.id, 900); }
export const appsRecolor = (): void => { for (const l of live.values()) l.layer?.recolor(); };
export function appsLegend(): string {
  return items.filter((i) => i.on && L(i.id).status === 'ok').map((it) => {
    const l = L(it.id); const s = l.res?.strategy?.summary;
    return `<span class="lg-i"><i>${esc(it.name)}</i>${s ? `<b class="${s.netProfit > 0 ? 'up' : s.netProfit < 0 ? 'down' : ''}">${s.netProfit > 0 ? '+' : ''}${s.netProfit.toFixed(2)} · ${s.totalTrades} op.</b>` : '<b>indicador</b>'}</span>`;
  }).join('');
}
