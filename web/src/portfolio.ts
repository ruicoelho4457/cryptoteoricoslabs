import { MARKET_TYPE, MAX_ASSETS, PORTFOLIO_TIMEFRAMES, portfolioSpecSplit, portfolioSpecs, marketOf } from '../../src/strategies/portfolio-spec.ts';
import { getStrategy, listStrategies } from '../../src/strategies/index.ts';
import { paramsOf } from './strategies.ts';
import type { PortfolioResult } from '../../src/strategies/portfolio-service.ts';
import { api } from './api.ts';
import { esc } from './format.ts';
import { REDRAW_KEYS, applyPreset, formHtml, marketIn, mergeRead, normPf } from './portfolio-form.ts';
import { assetLabel, renderPfAssets, renderPfBank, renderPfLegend, renderPfSummary, renderPfTrades } from './portfolio-view.ts';
import { sel } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Tab = 'sum' | 'trades' | 'assets' | 'bank' | 'leg';
const TABS: Array<[Tab, string]> = [['sum', 'Resumo'], ['trades', 'Operações'], ['assets', 'Ativos'], ['bank', 'Banca'], ['leg', 'Legenda']];
const KEY = 'ctl.portfolio.v1';
const STABLE = new Set(['USDC', 'FDUSD', 'TUSD', 'USD1', 'USDP', 'DAI', 'BUSD', 'EUR', 'EURI', 'USDE', 'PYUSD', 'XUSD', 'USDT', 'AEUR', 'GBP', 'U']);
/** Moedas estáveis ou indexadas ao dólar/euro (RLUSD, RWUSD, USDS…): a estratégia não faz sentido sobre elas. */
const isStable = (base: string): boolean => STABLE.has(base) || /^(USD|EUR)/.test(base) || /USD$/.test(base);

interface St { assets: string[]; strategy: string; tf: string; all: Record<string, Record<string, unknown>>; lists: Record<string, string[]>; tab: Tab }
const DEFAULT_STRATEGY = 'galaxylevel_r24'; const FREE_TFS = ['1d', '4h', '1h', '1w', '1M'];
let st: St = { assets: [], strategy: DEFAULT_STRATEGY, tf: '1d', all: {}, lists: {}, tab: 'sum' };
try {
  const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<St> & { params?: Record<string, unknown> };
  const all: Record<string, Record<string, unknown>> = s.all && typeof s.all === 'object' ? s.all : (s.params && typeof s.params === 'object' ? { [DEFAULT_STRATEGY]: s.params } : {});
  st = {
    assets: Array.isArray(s.assets) ? s.assets.filter((x) => typeof x === 'string') : [], strategy: typeof s.strategy === 'string' && getStrategy(s.strategy) ? s.strategy : DEFAULT_STRATEGY, tf: typeof s.tf === 'string' ? s.tf : '1d', all,
    lists: s.lists && typeof s.lists === 'object' ? s.lists : {}, tab: (['sum', 'trades', 'assets', 'bank', 'leg'] as string[]).includes(String(s.tab)) ? (s.tab as Tab) : 'sum',
  };
} catch { /* ignora */ }
const save = (): void => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch { /* ignora */ } };
const specs = (id = st.strategy, market: ReturnType<typeof marketOf> = 'Spot') => portfolioSpecs(getStrategy(id)!, market);
const norm = (raw: unknown, mode?: 'strict' | 'lenient'): Record<string, unknown> => normPf(st.strategy, raw, mode ?? 'lenient');
const curParams = (): Record<string, unknown> => st.all[st.strategy] ?? {};
/** Os timeframes que a estratégia aceita na carteira. */
const tfsOf = (id: string): readonly string[] => PORTFOLIO_TIMEFRAMES[id] ?? FREE_TFS;
function fixTf(): void { const ok = tfsOf(st.strategy); if (!ok.includes(st.tf)) st.tf = ok[0]!; }
let result: PortfolioResult | null = null; let status = ''; let statusErr = false; let busy = false; let abort: AbortController | null = null;

/** Só o que difere do padrão vai no pedido. */
export function portfolioQuery(assets: string[], params: Record<string, unknown>, strategy = DEFAULT_STRATEGY, tf = '1d', inherited: Record<string, unknown> = {}): string {
  const diff: Record<string, unknown> = { ...inherited };
  for (const s of specs(strategy, marketOf(params['market']))) { const v = params[s.key]; if (v !== undefined && JSON.stringify(v) !== JSON.stringify(s.default)) diff[s.key] = v; }
  const q = new URLSearchParams({ strategy, timeframe: tf, instruments: JSON.stringify(assets) });
  if (Object.keys(diff).length) q.set('params', JSON.stringify(diff));
  return `/api/portfolio?${q}`;
}

/** Mercado, período, capital, entradas, custos e alavancagem (iguais em todas as estratégias; só os campos do mercado e do modo escolhidos). O resto vem da configuração da estratégia. */
const paramsHtml = (p: Record<string, unknown>): string => formHtml(st.strategy, p);
/** Parâmetros que a carteira não mostra mas herda da configuração da estratégia (só os que diferem do padrão). */
function inheritedDiff(strategy: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}; const cfg = paramsOf(strategy);
  for (const s of portfolioSpecSplit(strategy, getStrategy(strategy)!, marketIn(curParams())).advanced) { const v = cfg[s.key]; if (v !== undefined && JSON.stringify(v) !== JSON.stringify(s.default)) out[s.key] = v; }
  return out;
}
function renderHead(): void { const d = getStrategy(st.strategy); const el = document.getElementById('pf-sub'); if (el) el.textContent = `${d?.name ?? ''} · ${st.tf} · um só saldo para todos os ativos`; }
function renderSide(): void {
  fixTf(); renderHead(); const p = norm(curParams()); const names = Object.keys(st.lists).sort();
  $('pf-side').innerHTML =
    `<h3>Listas guardadas</h3><div class="pf-row"><select id="pf-lists" aria-label="Listas guardadas"><option value="">— escolher —</option>${names.map((n) => `<option value="${esc(n)}">${esc(n)} (${st.lists[n]!.length})</option>`).join('')}</select><button type="button" class="btn sm" id="pf-del"${names.length ? '' : ' disabled'}>Apagar</button></div>` +
    `<div class="pf-row"><input type="text" id="pf-name" placeholder="Nome para guardar esta lista" maxlength="40" aria-label="Nome da lista"><button type="button" class="btn sm" id="pf-save">Guardar</button></div>` +
    `<h3>Ativos <span id="pf-count">(${st.assets.length}/${MAX_ASSETS})</span></h3><div class="pf-chips" id="pf-chips">${chips()}</div>` +
    `<div class="pf-row"><input type="search" id="pf-search" placeholder="Pesquisar e adicionar (ex.: SOL, ETH/USDT)" autocomplete="off" aria-label="Pesquisar ativos"></div><ul class="pf-hits" id="pf-hits" hidden></ul>` +
    `<div class="pf-row"><button type="button" class="btn sm" id="pf-add-chart">+ Ativo do gráfico</button><button type="button" class="btn sm" id="pf-clear">Limpar</button></div>` +
    `<div class="pf-row pf-top"><span class="pf-sub">Top ${esc(marketLabel())} USDT (${esc(sel.exchange)}) por volume</span></div><div class="pf-row pf-top"><button type="button" class="btn sm" data-top="20">20</button><button type="button" class="btn sm" data-top="100">100</button><button type="button" class="btn sm" data-top="500">500</button><input type="number" id="pf-top-n" min="1" max="${MAX_ASSETS}" step="1" value="${topN}" aria-label="Quantidade de ativos do top"><button type="button" class="btn sm" id="pf-add-top">+ Adicionar</button></div>` +
    `<h3>Estratégia e timeframe</h3><div class="pf-row"><select id="pf-strategy" aria-label="Estratégia">${listStrategies().map((d) => `<option value="${esc(d.id)}"${d.id === st.strategy ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>` +
    `<select id="pf-tf" aria-label="Timeframe">${tfsOf(st.strategy).map((t) => `<option value="${esc(t)}"${t === st.tf ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div>` +
    `<h3>Banca e parâmetros</h3><div id="pf-params">${paramsHtml(p)}</div>` +
    `<button type="button" class="btn primary pf-run" id="pf-run">${busy ? 'A simular…' : 'Simular carteira'}</button><div class="pf-status${statusErr ? ' err' : ''}" id="pf-status" role="status">${esc(status)}</div>`;
}
const marketLabel = (): string => marketIn(curParams()).toLowerCase();
/** Ativos da lista que não são do mercado escolhido (a simulação ignora-os). */
const mismatched = (): number => st.assets.filter((k) => k.split(':')[1] !== MARKET_TYPE[marketIn(curParams())]).length;
const mismatchNote = (): string => (mismatched() ? `<span class="pf-sub warn">${mismatched()} ativo(s) não são ${esc(marketIn(curParams()))} e serão ignorados.</span>` : '');
const chips = (): string => st.assets.map((k) => `<span class="pf-chip" title="${esc(k)}">${esc(assetLabel(k))}<button type="button" data-rm="${esc(k)}" aria-label="Remover ${esc(assetLabel(k))}">×</button></span>`).join('') + mismatchNote() || '<span class="pf-sub">Sem ativos: pesquisa e adiciona.</span>';
function refreshChips(): void { $('pf-chips').innerHTML = chips(); $('pf-count').textContent = `(${st.assets.length}/${MAX_ASSETS})`; save(); }

function renderMain(): void {
  $('pf-tabs').innerHTML = TABS.map(([t, l]) => `<button type="button" role="tab" data-pf-tab="${t}" aria-selected="${t === st.tab}">${l}</button>`).join('');
  const el = $('pf-res');
  if (!result) { el.innerHTML = `<p class="ob-sub">${busy ? 'A calcular a carteira (a primeira vez carrega o histórico diário de cada ativo e pode demorar).' : 'Escolhe os ativos, a banca e carrega em «Simular carteira». O resultado aparece aqui.'}</p>`; return; }
  el.innerHTML = st.tab === 'sum' ? renderPfSummary(result) : st.tab === 'trades' ? renderPfTrades(result) : st.tab === 'assets' ? renderPfAssets(result) : st.tab === 'bank' ? renderPfBank(result) : renderPfLegend(st.strategy);
}

function addAssets(keys: string[]): number {
  let n = 0; for (const k of keys) { if (st.assets.length >= MAX_ASSETS) break; if (!st.assets.includes(k)) { st.assets.push(k); n++; } }
  refreshChips(); return n;
}

async function run(): Promise<void> {
  if (busy) return;
  st.all[st.strategy] = mergeRead($('pf-params'), st.strategy, curParams()); save();
  if (st.assets.length === 0) { status = 'Adiciona pelo menos um ativo.'; statusErr = true; renderSide(); return; }
  busy = true; status = `A simular ${st.assets.length} ativo(s)…`; statusErr = false; renderSide(); renderMain();
  abort?.abort(); const c = new AbortController(); abort = c;
  try { result = await api<PortfolioResult>(portfolioQuery(st.assets, curParams(), st.strategy, st.tf, inheritedDiff(st.strategy)), c.signal); status = result.ruin ? `A banca rebentou em ${new Date(result.ruin.t).toISOString().slice(0, 10)}: simulação terminada nesse dia.` : `Concluído: ${result.trades.length} operações em ${result.instruments.length} ativo(s).`; statusErr = result.ruin !== null; }
  catch (err) { if (c.signal.aborted) return; result = null; status = (err as Error).message; statusErr = true; }
  busy = false; renderSide(); renderMain();
}

let topN = 20;
let searchSeq = 0;
async function search(text: string): Promise<void> {
  const hits = $('pf-hits'); const mine = ++searchSeq;
  if (!text.trim()) { hits.hidden = true; hits.innerHTML = ''; return; }
  try {
    const r = await api<{ instruments: Array<{ key: string; base: string; quote: string; exchange: string; marketType: string }> }>(`/api/search?q=${encodeURIComponent(text.trim())}&limit=14`);
    if (mine !== searchSeq) return;
    hits.innerHTML = r.instruments.map((h) => `<li tabindex="0" data-key="${esc(h.key)}"><b>${esc(h.base)}</b>/${esc(h.quote)}<em>${esc(h.exchange)} · ${esc(h.marketType)}</em></li>`).join('') || '<li>Nada encontrado.</li>'; hits.hidden = false;
  } catch { /* a pesquisa é só uma ajuda */ }
}

export function openPortfolio(): void {
  $('pf-overlay').hidden = false; document.body.classList.add('modal-open'); renderSide(); renderMain(); ($('pf-search') as HTMLInputElement).focus();
}
function closePortfolio(): void { $('pf-overlay').hidden = true; document.body.classList.remove('modal-open'); abort?.abort(); busy = false; }

export function initPortfolio(): void {
  $('btn-pf').addEventListener('click', () => { $('strat-pop').hidden = true; $('btn-strat').setAttribute('aria-expanded', 'false'); openPortfolio(); });
  $('pf-close').addEventListener('click', closePortfolio);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('pf-overlay').hidden) { e.preventDefault(); closePortfolio(); $('btn-strat').focus(); } });
  const root = $('pf');
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement; const tab = t.closest<HTMLElement>('[data-pf-tab]');
    if (tab) { st.tab = tab.dataset['pfTab'] as Tab; save(); renderMain(); return; }
    const rm = t.closest<HTMLElement>('[data-rm]'); if (rm) { st.assets = st.assets.filter((k) => k !== rm.dataset['rm']); refreshChips(); return; }
    const hit = t.closest<HTMLElement>('#pf-hits li[data-key]'); if (hit) { addAssets([hit.dataset['key']!]); ($('pf-search') as HTMLInputElement).value = ''; $('pf-hits').hidden = true; return; }
    if (t.closest('#pf-run')) { void run(); return; }
    if (t.closest('#pf-clear')) { st.assets = []; refreshChips(); return; }
    if (t.closest('#pf-add-chart')) { if (sel.instKey) addAssets([sel.instKey]); else { status = 'Não há ativo aberto no gráfico.'; statusErr = true; $('pf-status').textContent = status; } return; }
    const topBtn = t.closest<HTMLElement>('[data-top]'); const addTop = t.closest('#pf-add-top');
    if (topBtn || addTop) {
      const inp = $('pf-top-n') as HTMLInputElement; const want = topBtn ? Number(topBtn.dataset['top']) : Number(inp.value);
      if (!Number.isInteger(want) || want < 1 || want > MAX_ASSETS) { status = `A quantidade tem de ser um inteiro entre 1 e ${MAX_ASSETS}.`; statusErr = true; $('pf-status').textContent = status; $('pf-status').classList.add('err'); return; }
      topN = want; inp.value = String(want);
      void (async () => {
        status = `A obter o top ${want}…`; statusErr = false; $('pf-status').textContent = status; $('pf-status').classList.remove('err');
        try {
          const r = await api<{ rows: Array<{ key: string; base: string }> }>(`/api/exchanges/${encodeURIComponent(sel.exchange)}/tickers?marketType=${MARKET_TYPE[marketIn(curParams())]}&sort=volume&quote=USDT&limit=1000`);
          const top = r.rows.filter((x) => !isStable(x.base)).slice(0, want);
          const room = MAX_ASSETS - st.assets.length; const n = addAssets(top.map((x) => x.key));
          status = `${n} ativo(s) adicionados` + (top.length < want ? ` (a exchange só tem ${top.length} neste mercado)` : '') + (n < top.length && room < top.length ? ` (limite de ${MAX_ASSETS} na lista)` : '') + '.';
          if (want >= 100 && n >= 100) status += ' Com muitos ativos a 1.ª simulação demora (carrega o histórico de cada um).';
        } catch (err) { status = (err as Error).message; statusErr = true; }
        $('pf-status').textContent = status; $('pf-status').classList.toggle('err', statusErr);
      })(); return;
    }
    if (t.closest('#pf-save')) { const name = ($('pf-name') as HTMLInputElement).value.trim(); if (name && st.assets.length) { st.lists[name] = [...st.assets]; save(); renderSide(); } return; }
    if (t.closest('#pf-del')) { const n = ($('pf-lists') as HTMLSelectElement).value; if (n && st.lists[n]) { delete st.lists[n]; save(); renderSide(); } return; }
    const sw = t.closest<HTMLElement>('#pf-params .switch[data-param]'); if (sw) { sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')); st.all[st.strategy] = mergeRead($('pf-params'), st.strategy, curParams()); save(); }
  });
  root.addEventListener('change', (e) => {
    const el = e.target as HTMLElement;
    if (el.id === 'pf-strategy') {
      const mk = marketIn(curParams()); st.strategy = (el as HTMLSelectElement).value; if (!st.all[st.strategy]) st.all[st.strategy] = applyPreset({}, mk);   // o mercado escolhido acompanha a mudança de estratégia
      fixTf(); result = null; status = ''; save(); renderSide(); renderMain(); return; }
    if (el.id === 'pf-tf') { st.tf = (el as HTMLSelectElement).value; result = null; save(); renderHead(); renderMain(); return; }
    if (el.id === 'pf-lists') { const n = (el as HTMLSelectElement).value; if (n && st.lists[n]) { st.assets = [...st.lists[n]!]; refreshChips(); } }
    else if (el.closest('#pf-params')) {
      const key = el.dataset['param'] ?? ''; const cur = mergeRead($('pf-params'), st.strategy, curParams());
      // escolher o mercado carrega os valores predefinidos dele; mudar de modo mostra os campos que lhe correspondem
      st.all[st.strategy] = key === 'market' ? applyPreset(cur, marketOf(cur['market'])) : cur; save();
      if (REDRAW_KEYS.has(key)) { renderSide(); }
    }
  });
  let deb: number | undefined;
  root.addEventListener('input', (e) => { const el = e.target as HTMLElement; if (el.id === 'pf-search') { clearTimeout(deb); deb = window.setTimeout(() => void search((el as HTMLInputElement).value), 150); } });
  root.addEventListener('keydown', (e) => { const el = e.target as HTMLElement; if (e.key === 'Enter' && el.matches('#pf-hits li[data-key]')) { addAssets([el.dataset['key']!]); } });
}
