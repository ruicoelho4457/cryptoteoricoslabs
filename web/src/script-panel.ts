/** Painel «Editor de scripts»: escreve código (TypeScript/JavaScript no estilo do Pine), corre-o num Worker isolado sobre as velas do gráfico e mostra o resultado no gráfico e nos separadores. Só leitura. */
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { Bar } from '../../src/indicators/index.ts';
import { EXAMPLES, NEW_SCRIPT } from '../../src/script/examples.ts';
import type { InputDecl } from '../../src/script/engine.ts';
import type { ScriptResult } from '../../src/script/run.ts';
import type { StrategyResult } from '../../src/strategies/service.ts';
import { convertKind, detectKind, type ScriptKind } from '../../src/script/convert.ts';
import { addScriptApp, appsLegend, appsOnBars, appsOnCandle, appsRecolor, hasScriptApp, initScriptApps } from './script-apps.ts';
import { detectLang, invalidateBars, startRun, type ScriptContext, type ScriptRun } from './script-runner.ts';
import { esc } from './format.ts';
import { ScriptLayer } from './script-layer.ts';
import { API_DOCS, createEditor, type Editor } from './script-editor.ts';
import { ui } from './state.ts';
import { renderPerformance, renderTrades } from './strategy-view.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Tab = 'code' | 'sum' | 'trades' | 'console' | 'help';
const TABS: Array<[Tab, string]> = [['code', 'Editor'], ['sum', 'Resumo'], ['trades', 'Operações'], ['console', 'Consola'], ['help', 'Ajuda']];
const KEY = 'ctl.script.v1';
interface Saved { scripts: Record<string, string>; current: string; values: Record<string, Record<string, unknown>>; history: string; open: boolean; tab: Tab; height: number }
export type { ScriptContext };

const st: Saved = { scripts: {}, current: '', values: {}, history: '20000', open: false, tab: 'code', height: 0 };
try { Object.assign(st, JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { /* armazenamento indisponível */ }
if (!st.scripts || typeof st.scripts !== 'object') st.scripts = {};
const save = (): void => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* ignora */ } };

let editor: Editor | null = null; let layer: ScriptLayer | null = null; let getBars: () => Bar[] = () => []; let getCtx: () => ScriptContext = () => ({ key: '', timeframe: '' });
let result: ScriptResult | null = null; let sr: StrategyResult | null = null; let status = ''; let statusErr = false; let busy = false; let current: ScriptRun | null = null; let rerun: ReturnType<typeof setTimeout> | null = null;
let langNow: 'js' | 'pine' = 'js'; let lastRun: { key: string; tf: string } | null = null; let applied = false; let dirty = false;

const names = (): string[] => Object.keys(st.scripts).sort();
const currentCode = (): string => (st.current && st.scripts[st.current] !== undefined ? st.scripts[st.current]! : EXAMPLES[0]!.code);
const valuesOf = (): Record<string, unknown> => st.values[st.current || '_'] ?? {};

function head(): void {
  const opts = [`<option value="">— exemplos —</option>`, ...EXAMPLES.map((e) => `<option value="ex:${esc(e.id)}">${esc(e.name)}</option>`)].join('') + (names().length ? `<optgroup label="Os meus scripts">${names().map((n) => `<option value="my:${esc(n)}"${n === st.current ? ' selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>` : '');
  const lang = detectLang(editor?.get() ?? currentCode());
  $('sc-head').innerHTML = `<b>Editor de scripts</b><span class="sc-lang" title="Detetado pelo código: //@version=… é Pine; o resto é JavaScript">${lang === 'pine' ? 'Pine' : 'JS'}</span><select id="sc-pick" aria-label="Abrir script">${opts}</select>` +
    `<input type="text" id="sc-name" maxlength="40" placeholder="Nome para guardar" value="${esc(st.current)}" aria-label="Nome do script"><button type="button" class="ob-btn" id="sc-save">Guardar</button><button type="button" class="ob-btn" id="sc-new">Novo</button><button type="button" class="ob-btn" id="sc-open" title="Abrir um ficheiro .pine ou .js">Abrir ficheiro…</button><input type="file" id="sc-file" accept=".pine,.js,.ts,.txt" hidden><button type="button" class="ob-btn sc-add-btn" id="sc-add" title="Põe o script nas listas de Indicadores ou de Estratégias, a correr sozinho no gráfico">Adicionar à app…</button><button type="button" class="ob-btn" id="sc-del"${st.current && st.scripts[st.current] !== undefined ? '' : ' disabled'}>Apagar</button>` +
    `<select id="sc-hist" aria-label="Velas">${[['5000', '5 000 velas'], ['20000', '20 000 velas'], ['max', 'Máximo']].map(([v, l]) => `<option value="${v}"${v === st.history ? ' selected' : ''}>${l}</option>`).join('')}</select>` +
    `<button type="button" class="btn sm primary" id="sc-run" title="Executar (Ctrl/⌘+Enter)">${busy ? 'A executar…' : '▶ Executar'}</button>${busy ? '<button type="button" class="ob-btn" id="sc-stop">Parar</button>' : ''}${applied ? '<button type="button" class="ob-btn" id="sc-remove" title="Tira o desenho do gráfico">Tirar do gráfico</button>' : ''}` +
    `<span class="sc-status${statusErr ? ' down' : ''}" id="sc-status" role="status">${esc(status)}</span><span class="spacer"></span><button type="button" class="ibtn sm" id="sc-close" aria-label="Fechar o editor" title="Fechar">✕</button>`;
}
function tabs(): void { $('sc-tabs').innerHTML = TABS.map(([t, l]) => `<button type="button" role="tab" data-sc-tab="${t}" aria-selected="${t === st.tab}">${l}${t === 'console' && result && (result.error || result.logs.length || result.notes.length) ? ` <i class="sc-dot${result.error ? ' err' : ''}"></i>` : ''}</button>`).join(''); }

function inputsHtml(): string {
  const decls: InputDecl[] = result?.inputs ?? []; if (decls.length === 0) return '<p class="ob-sub">As entradas declaradas com input.int / input.float / input.bool / input.string aparecem aqui depois de executares.</p>';
  const v = valuesOf();
  return decls.map((d) => {
    const cur = v[d.id] ?? d.def; const id = esc(d.id);
    if (d.kind === 'bool') return `<label class="sc-in"><span>${esc(d.title)}</span><input type="checkbox" data-in="${id}"${cur === true || cur === 'true' ? ' checked' : ''}></label>`;
    if (d.kind === 'string' && d.options?.length) return `<label class="sc-in"><span>${esc(d.title)}</span><select data-in="${id}">${d.options.map((o) => `<option${o === cur ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    if (d.kind === 'string') return `<label class="sc-in"><span>${esc(d.title)}</span><input type="text" data-in="${id}" value="${esc(String(cur))}"></label>`;
    return `<label class="sc-in"><span>${esc(d.title)}</span><input type="number" data-in="${id}" value="${esc(String(cur))}"${Number.isFinite(d.min) ? ` min="${Number(d.min)}"` : ''}${Number.isFinite(d.max) ? ` max="${Number(d.max)}"` : ''} step="${Number.isFinite(d.step) ? Number(d.step) : d.kind === 'int' ? 1 : 'any'}"></label>`;
  }).join('');
}
function other(): string {
  if (st.tab === 'help') return `<div class="ob-scroll"><p class="ob-note">Escreve JavaScript/TypeScript no estilo do Pine. O código fora de <code>onBar()</code> corre uma vez; <code>onBar()</code> corre em cada vela fechada, por ordem. Chama as funções <code>ta.*</code> e <code>plot</code> em todas as velas (como no Pine). As ordens colocam-se ao fecho e executam-se na abertura da vela seguinte. Corre num Worker isolado, sem rede; só lê dados públicos e nunca envia ordens.</p><table class="ob-leg">${API_DOCS.map(([l, k, d]) => `<tr><td><code>${esc(l)}</code> <em>${esc(k)}</em><br>${esc(d)}</td></tr>`).join('')}</table></div>`;
  if (st.tab === 'console') {
    const rows: string[] = [];
    if (result?.error) rows.push(`<p class="ob-sub down">Erro${result.error.line ? ` na linha ${result.error.line}` : ''}${result.error.bar !== null ? ` (vela ${result.error.bar})` : ''}: ${esc(result.error.message)}</p>`);
    for (const n of result?.notes ?? []) rows.push(`<p class="ob-sub">${esc(n)}</p>`);
    if (result?.logs.length) rows.push(`<pre class="sc-log">${esc(result.logs.join('\n'))}</pre>`);
    return `<div class="ob-scroll">${rows.join('') || '<p class="ob-sub">Sem mensagens. Usa log(...) dentro de onBar() para escrever aqui.</p>'}</div>`;
  }
  if (!sr || !result) return '<p class="ob-sub">Executa o script para ver o resultado.</p>';
  if (result.kind !== 'strategy') return '<p class="ob-sub">Este script é um indicador (indicator({...})): não tem operações nem desempenho. Declara strategy({...}) e usa strategy.entry para testar uma estratégia.</p>';
  return st.tab === 'sum' ? renderPerformance(sr, ui.pricePrec) : renderTrades(sr, ui.pricePrec);
}
function body(): void {
  tabs(); const code = st.tab === 'code';
  $('sc-code').hidden = !code; $('sc-other').hidden = code; $('sc-inputs').innerHTML = inputsHtml();
  if (!code) $('sc-other').innerHTML = other();
}
function paint(): void { head(); body(); window.dispatchEvent(new Event('resize')); }
function setStatus(msg: string, err = false): void { status = msg; statusErr = err; const el = document.getElementById('sc-status'); if (el) { el.textContent = msg; el.classList.toggle('down', err); } }

async function run(): Promise<void> {
  if (busy) return; const c = getCtx();
  if (!c.key) { setStatus('Abre um ativo no gráfico primeiro.', true); return; }
  const code = editor?.get() ?? currentCode(); editor?.markError(null);
  busy = true; setStatus('A carregar as velas…'); paint();
  try {
    const r = startRun({ code, values: valuesOf(), ctx: c, history: st.history, onStatus: (m) => { setStatus(m); head(); } }); current = r;
    const { res, data, sr: s2 } = await r.promise; result = res; sr = s2; lastRun = { key: c.key, tf: c.timeframe };
    if (res.error) { editor?.markError(res.error.line); setStatus(`Erro${res.error.line ? ` na linha ${res.error.line}` : ''}: ${res.error.message}`, true); if (st.tab !== 'code') st.tab = 'console'; }
    else setStatus(`${res.name}: ${res.ms} ms em ${res.bars} velas${res.kind === 'strategy' && res.strategy ? ` · ${res.strategy.trades.length} operações` : ''}${data.complete ? '' : ' · histórico parcial'}.`);
    if (sr && layer) { layer.show(sr, res, data.bars.map((b): Bar => ({ t: b[0]!, o: b[1]!, h: b[2]!, l: b[3]!, c: b[4]!, v: b[5]! }))); applied = true; }
  } catch (err) { setStatus((err as Error).message, true); }
  current = null; busy = false; paint();
}

function schedule(ms = 400): void { if (rerun) clearTimeout(rerun); rerun = setTimeout(() => { if (!busy) void run(); }, ms); }
function open(show: boolean): void { st.open = show; save(); $('script-panel').hidden = !show; $('btn-script').setAttribute('aria-pressed', String(show)); if (show) { paint(); editor?.focus(); } window.dispatchEvent(new Event('resize')); }

/** Carrega um script (de um item da app) no editor e abre o painel. */
function loadIntoEditor(name: string, code: string): void {
  st.scripts[name] = code; st.current = name; st.tab = 'code'; result = null; sr = null; editor?.set(code); langNow = detectLang(code); editor?.setLang(langNow); save(); open(true); paint(); editor?.focus();
}
function addPop(): void {
  const pop = $('sc-add-pop'); const code = editor?.get() ?? ''; const kind = detectKind(code) ?? (result?.kind ?? 'indicator'); const name = st.current || result?.name || 'Meu script';
  pop.hidden = false;
  pop.innerHTML = `<b>Adicionar à app</b><label class="sc-add-row">Nome <input type="text" id="sc-add-name" maxlength="40" value="${esc(name)}"></label>` +
    `<div class="sc-add-kind" role="radiogroup" aria-label="Tipo"><label><input type="radio" name="sc-add-kind" value="indicator"${kind === 'indicator' ? ' checked' : ''}> Indicador <small>desenha no gráfico (Indicadores)</small></label>` +
    `<label><input type="radio" name="sc-add-kind" value="strategy"${kind === 'strategy' ? ' checked' : ''}> Estratégia <small>com operações e desempenho (Estratégias)</small></label></div>` +
    `<p class="ob-sub" id="sc-add-msg">${hasScriptApp(name) ? 'Já existe com este nome: será atualizado.' : 'Se mudares o tipo, a declaração do topo do código é trocada.'}</p>` +
    `<div class="sc-add-btns"><button type="button" class="btn sm primary" id="sc-add-ok">Adicionar</button><button type="button" class="btn sm" id="sc-add-cancel">Cancelar</button></div>`;
  ($('sc-add-name') as HTMLInputElement).focus();
}
function addConfirm(): void {
  const name = ($('sc-add-name') as HTMLInputElement).value.trim(); const kind = (document.querySelector<HTMLInputElement>('input[name="sc-add-kind"]:checked')?.value ?? 'indicator') as ScriptKind;
  const msg = $('sc-add-msg'); if (!name) { msg.textContent = 'Dá um nome ao script.'; msg.classList.add('down'); return; }
  const cur = editor?.get() ?? ''; const c = convertKind(cur, kind);
  if (c.error) { msg.textContent = c.error; msg.classList.add('down'); return; }
  const values = { ...valuesOf() };
  if (c.changed) editor?.set(c.code);
  st.scripts[name] = c.code; st.values[name] = values; st.current = name; save(); langNow = detectLang(c.code); editor?.setLang(langNow);
  layer?.clear(); applied = false; sr = null; lastRun = null;   // o desenho passa a ser o do script na app (não duplica)
  addScriptApp(name, kind, c.code, values); $('sc-add-pop').hidden = true; paint();
  setStatus(`«${name}» adicionado à app como ${kind === 'indicator' ? 'indicador' : 'estratégia'}${c.changed ? ' (declaração trocada no código)' : ''}: liga-o e desliga-o em ${kind === 'indicator' ? 'Indicadores' : 'Estratégias'}.`);
}

export function initScript(chart: IChartApi, candles: ISeriesApi<'Candlestick'>, bars: () => Bar[], ctx: () => ScriptContext): void {
  getBars = bars; getCtx = ctx; layer = new ScriptLayer(chart, candles); initScriptApps(chart, candles, bars, ctx, loadIntoEditor);
  editor = createEditor($('sc-editor'), currentCode(), (code) => { dirty = true; const l = detectLang(code); if (l !== langNow) { langNow = l; editor?.setLang(l); const b = document.querySelector('.sc-lang'); if (b) b.textContent = l === 'pine' ? 'Pine' : 'JS'; } if (st.current) { st.scripts[st.current] = code; save(); } }, () => void run());
  const root = $('script-panel');
  $('btn-script').addEventListener('click', () => open($('script-panel').hidden === true));
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement; const tab = t.closest<HTMLElement>('[data-sc-tab]');
    if (tab) { st.tab = tab.dataset['scTab'] as Tab; save(); body(); if (st.tab === 'code') editor?.focus(); return; }
    if (t.closest('#sc-run')) { void run(); return; }
    if (t.closest('#sc-stop')) { current?.cancel(); return; }
    if (t.closest('#sc-add')) { if ($('sc-add-pop').hidden) addPop(); else $('sc-add-pop').hidden = true; return; }
    if (t.closest('#sc-add-ok')) { addConfirm(); return; }
    if (t.closest('#sc-add-cancel')) { $('sc-add-pop').hidden = true; return; }
    if (t.closest('#sc-open')) { ($('sc-file') as HTMLInputElement).click(); return; }
    if (t.closest('#sc-close')) { open(false); return; }
    if (t.closest('#sc-remove')) { layer?.clear(); applied = false; sr = null; lastRun = null; paint(); return; }
    if (t.closest('#sc-new')) { st.current = ''; editor?.set(NEW_SCRIPT); editor?.setLang('js'); langNow = 'js'; dirty = false; save(); paint(); return; }
    if (t.closest('#sc-save')) {
      const n = ($('sc-name') as HTMLInputElement).value.trim(); if (!n) { setStatus('Dá um nome ao script para o guardar.', true); return; }
      st.scripts[n] = editor?.get() ?? ''; st.current = n; dirty = false; save(); setStatus(`Guardado: ${n}.`); head(); return;
    }
    if (t.closest('#sc-del')) { if (st.current) { delete st.scripts[st.current]; delete st.values[st.current]; st.current = ''; save(); paint(); } }
  });
  root.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.id === 'sc-pick') {
      const v = el.value; if (!v) return;
      if (v.startsWith('ex:')) { const ex = EXAMPLES.find((x) => x.id === v.slice(3)); if (ex) { st.current = ''; editor?.set(ex.code); editor?.setLang(ex.lang); langNow = ex.lang; } }
      else { const n = v.slice(3); if (st.scripts[n] !== undefined) { st.current = n; editor?.set(st.scripts[n]!); langNow = detectLang(st.scripts[n]!); editor?.setLang(langNow); } }
      result = null; sr = null; save(); paint(); return;
    }
    if (el.id === 'sc-file') {
      const f = (el as HTMLInputElement).files?.[0]; if (!f) return;
      void f.text().then((txt) => { st.current = ''; editor?.set(txt); langNow = detectLang(txt); editor?.setLang(langNow); result = null; sr = null; save(); paint(); setStatus(`Aberto: ${f.name}. Carrega em Executar.`); });
      (el as HTMLInputElement).value = ''; return;
    }
    if (el.id === 'sc-hist') { st.history = el.value; save(); return; }
    const id = (el as HTMLElement).dataset['in']; if (id !== undefined) {
      const k = st.current || '_'; const cur = (st.values[k] ??= {});
      cur[id] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value; save(); schedule(250);
    }
  });
  const handle = $('sc-resize'); const apply = (): void => { if (st.height >= 160) root.style.height = root.style.maxHeight = `${st.height}px`; window.dispatchEvent(new Event('resize')); };
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); handle.setPointerCapture(e.pointerId); const y0 = e.clientY; const h0 = root.getBoundingClientRect().height;
    const move = (m: PointerEvent): void => { st.height = Math.max(160, Math.min(window.innerHeight - 200, Math.round(h0 + (y0 - m.clientY)))); apply(); };
    const up = (): void => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); save(); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up);
  });
  apply(); editor.setLang(detectLang(currentCode())); head();
  if (st.open) open(true);
}
/** O instrumento ou o timeframe do gráfico mudou: volta a correr o script já aplicado (como no TradingView). */
export function setScriptBars(): void {
  appsOnBars();
  if (!applied || busy) return; const c = getCtx(); if (!c.key || !lastRun) return;
  if (c.key !== lastRun.key || c.timeframe !== lastRun.tf) schedule(600);
}
/** Vela fechada nova: refaz o cálculo com as velas atualizadas (o servidor devolve-as já fechadas). */
export function onScriptCandle(bar: Bar): void { appsOnCandle(bar); if (bar.closed !== false) invalidateBars(); if (applied && !busy && bar.closed !== false) schedule(800); }
export const recolorScript = (): void => { layer?.recolor(); appsRecolor(); };
export function scriptLegend(): string {
  if (!applied || !result || result.error) return appsLegend();
  const s = result.strategy?.summary;
  return `<span class="lg-i"><i>${esc(result.name)}</i>${s ? `<b class="${s.netProfit > 0 ? 'up' : s.netProfit < 0 ? 'down' : ''}">${s.netProfit > 0 ? '+' : ''}${s.netProfit.toFixed(2)} · ${s.totalTrades} op.</b>` : '<b>indicador</b>'}</span>` + appsLegend();
}
void dirty;
