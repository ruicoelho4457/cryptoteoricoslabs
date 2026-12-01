import { api, EXCHANGE_NAMES, type CandlesResponse, type ExchangeDto } from './api.ts';
import { applyTheme, fitNow, initChart, load, resizeSoon, screenshot } from './chart.ts';
import { exchangeTabs, initHeader, initStatusbar, markExchange, renderTimeframes, setHeaderInstrument, setSourceText } from './chrome.ts';
import { feed } from './feed.ts';
import { esc } from './format.ts';
import { hydrateIcons, icon } from './icons.ts';
import { highlightSelected, initMarkets, marketCounts, refresh as refreshMarkets, setMarketCounts, startPolling } from './markets.ts';
import { initObfvgPanel } from './obfvg-panel.ts';
import { initPortfolio } from './portfolio.ts';
import { initStrategyPanel } from './strategy-panel.ts';
import { initPalette, type PaletteAction } from './palette.ts';
import { bindInstrument, initPanels } from './panels.ts';
import { events, persist, sel, settings, type Theme } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let timeframes: string[] = [];
let exchanges: ExchangeDto[] = [];
let switchSeq = 0;
const narrowMq = matchMedia('(max-width: 1240px)');
let drawer = false; // gaveta de mercados em ecrãs estreitos

// ------------------------------------------------------------------ definições
function applySettings(): void {
  const root = document.documentElement;
  if (settings.theme === 'auto') root.removeAttribute('data-theme'); else root.dataset.theme = settings.theme;
  root.dataset.cb = settings.colorblind ? '1' : '0';
  const marketsOpen = narrowMq.matches ? drawer : settings.marketsOpen;
  $('shell').dataset.markets = marketsOpen ? 'open' : 'closed';
  $('btn-markets').setAttribute('aria-pressed', String(marketsOpen));
  $('shell').dataset.side = settings.sideOpen ? 'open' : 'closed';
  $('btn-side').setAttribute('aria-pressed', String(settings.sideOpen));
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  $('btn-theme').innerHTML = icon(dark ? 'sun' : 'moon', 16);
  $('btn-theme').setAttribute('aria-label', dark ? 'Mudar para o tema claro' : 'Mudar para o tema escuro');
  requestAnimationFrame(() => { applyTheme(); resizeSoon(); });
  events.emit('settings');
}
const save = () => { persist(); applySettings(); paintSettings(); };

function paintSettings(): void {
  document.querySelectorAll<HTMLElement>('#settings-pop [data-theme-opt]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeOpt === settings.theme)));
  document.querySelectorAll<HTMLElement>('#settings-pop [data-levels]').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.levels) === settings.bookLevels)));
  $('sw-cb').setAttribute('aria-checked', String(settings.colorblind));
  $('sw-hollow').setAttribute('aria-checked', String(settings.hollow));
  $('sw-markets').setAttribute('aria-checked', String(settings.marketsOpen));
  $('sw-side').setAttribute('aria-checked', String(settings.sideOpen));
}

function initSettings(): void {
  const pop = $('settings-pop'); const btn = $('btn-settings');
  const toggle = (open?: boolean) => { const o = open ?? pop.hidden; pop.hidden = !o; btn.setAttribute('aria-expanded', String(o)); if (o) (pop.querySelector('button') as HTMLElement | null)?.focus(); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target as Node)) toggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { toggle(false); btn.focus(); } });
  pop.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const th = t.closest<HTMLElement>('[data-theme-opt]'); const lv = t.closest<HTMLElement>('[data-levels]'); const sw = t.closest<HTMLElement>('[role="switch"]');
    if (th) { settings.theme = th.dataset.themeOpt as Theme; save(); }
    else if (lv) { settings.bookLevels = Number(lv.dataset.levels); save(); }
    else if (sw) { if (sw.id === 'sw-cb') settings.colorblind = !settings.colorblind; else if (sw.id === 'sw-hollow') settings.hollow = !settings.hollow; else if (sw.id === 'sw-markets') settings.marketsOpen = !settings.marketsOpen; else if (sw.id === 'sw-side') settings.sideOpen = !settings.sideOpen; save(); }
  });
  $('btn-theme').addEventListener('click', () => { const dark = document.documentElement.dataset.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches); settings.theme = dark ? 'light' : 'dark'; save(); });
  $('btn-markets').addEventListener('click', () => { if (narrowMq.matches) { drawer = !drawer; applySettings(); } else { settings.marketsOpen = !settings.marketsOpen; save(); } });
  narrowMq.addEventListener('change', () => { drawer = false; applySettings(); });
  $('btn-side').addEventListener('click', () => { settings.sideOpen = !settings.sideOpen; save(); });
  document.addEventListener('keydown', (e) => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '[') $('btn-markets').click(); else if (e.key === ']') $('btn-side').click();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (settings.theme === 'auto') applySettings(); });
  paintSettings();
}

// --------------------------------------------------------------------- seleção
async function refreshTimeframes(): Promise<void> {
  const cap = await api<{ timeframes: string[] }>(`/api/exchanges/${sel.exchange}/capabilities?marketType=${sel.marketType}`);
  timeframes = cap.timeframes;
  if (!timeframes.includes(sel.tf)) sel.tf = timeframes.includes('1m') ? '1m' : timeframes[0]!;
  renderTimeframes(timeframes, sel.tf, pickTimeframe);
}

async function defaultKey(exchange: string, marketType: string): Promise<string | null> {
  const r = await api<{ instruments: Array<{ key: string; symbol: string }> }>(`/api/exchanges/${exchange}/instruments?marketType=${marketType}&limit=150`);
  const prefs = ['coinbase', 'kraken'].includes(exchange) ? ['BTC/USD', 'BTC/USDC', 'BTC/USDT'] : ['BTC/USDT', 'BTC/USDC', 'BTC/USD'];
  for (const pre of prefs) { const hit = r.instruments.find((i) => i.symbol === pre || i.symbol.startsWith(pre + ':')); if (hit) return hit.key; }
  return r.instruments[0]?.key ?? null;
}

function showOverlay(html: string | null, kind: 'info' | 'error' = 'info'): void {
  const o = $('overlay');
  o.hidden = html === null;
  o.className = `overlay ${kind}`;
  o.innerHTML = html ?? '';
}

async function openKey(key: string): Promise<boolean> {
  const [, mt] = key.split(':');
  sel.instKey = key;
  persist();
  highlightSelected();
  setHeaderInstrument(key, null);
  bindInstrument(key);
  const r = await load(key, sel.tf);
  if (r) {
    setHeaderInstrument(key, r.inst, false);
    setSourceText(`${r.response.source.exchange} · histórico: ${r.response.source.history} · tempo real: ${r.response.source.live}`);
  }
  void mt;
  return r !== null;
}

async function switchExchange(ex: string, preferType?: string, preferKey?: string): Promise<void> {
  const my = ++switchSeq;
  sel.exchange = ex;
  markExchange(ex);
  showOverlay('<div class="spin" aria-hidden="true"></div><p>A carregar mercados…</p>');
  try {
    const mt = await api<{ counts: Record<string, number> }>(`/api/exchanges/${ex}/market-types`);
    if (my !== switchSeq) return;
    const want = preferType && (mt.counts[preferType] ?? 0) > 0 ? preferType : (['spot', 'swap', 'future'].find((t) => (mt.counts[t] ?? 0) > 0) ?? 'spot');
    sel.marketType = want as typeof sel.marketType;
    setMarketCounts(mt.counts);
    await refreshTimeframes();
    if (my !== switchSeq) return;
    startPolling();
    const key = preferKey && preferKey.startsWith(`${ex}:${want}:`) ? preferKey : await defaultKey(ex, want);
    if (my !== switchSeq) return;
    if (!key) { showOverlay('<p>Esta exchange não tem mercados ativos deste tipo.</p>', 'error'); return; }
    const ok = await openKey(key);
    // Instrumento guardado de uma sessão anterior que já não existe (deslistado): recomeça no padrão da exchange.
    if (!ok && my === switchSeq && preferKey && key === preferKey) { const k2 = await defaultKey(ex, want); if (k2 && k2 !== key) await openKey(k2); }
  } catch (err) {
    if (my !== switchSeq) return;
    showOverlay(`<p>Não foi possível carregar ${esc(EXCHANGE_NAMES[ex] ?? ex)}: ${esc((err as Error).message)}</p><button type="button" class="btn" id="retry">Tentar de novo</button>`, 'error');
    document.getElementById('retry')?.addEventListener('click', () => void switchExchange(ex, preferType, preferKey));
  }
}

async function selectKey(key: string): Promise<void> {
  const [ex, mt] = key.split(':');
  if (!ex || !mt) return;
  if (narrowMq.matches && drawer) { drawer = false; applySettings(); }
  if (ex !== sel.exchange) { await switchExchange(ex, mt, key); return; }
  if (mt !== sel.marketType) {
    sel.marketType = mt as typeof sel.marketType;
    setMarketCounts(marketCounts());
    await refreshTimeframes();
    startPolling();
  }
  await openKey(key);
}

function pickTimeframe(tf: string): void {
  if (tf === sel.tf || !sel.instKey) return;
  sel.tf = tf; persist();
  renderTimeframes(timeframes, tf, pickTimeframe);
  void load(sel.instKey, tf).then((r) => { if (r) setSourceText(`${r.response.source.exchange} · histórico: ${r.response.source.history} · tempo real: ${r.response.source.live}`); });
}

// ---------------------------------------------------------------------- arranque
function copy(text: string, what: string): void {
  void navigator.clipboard?.writeText(text).then(() => toast(`${what} copiado.`), () => toast('Não foi possível copiar.', 'error'));
}
function toast(msg: string, kind: 'ok' | 'error' = 'ok'): void {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function paletteActions(): PaletteAction[] {
  const acts: PaletteAction[] = [
    { id: 'theme', label: 'Alternar tema claro/escuro', hint: 'tema', run: () => $('btn-theme').click() },
    { id: 'markets', label: 'Mostrar/ocultar painel de mercados', hint: '[', run: () => $('btn-markets').click() },
    { id: 'side', label: 'Mostrar/ocultar livro de ordens e fluxo', hint: ']', run: () => $('btn-side').click() },
    { id: 'auto', label: 'Escala de preço automática', hint: 'gráfico', run: () => $('btn-auto').click() },
    { id: 'focus', label: 'Modo gráfico (esconder painéis laterais)', hint: 'ecrã', run: () => toggleFocus() },
    { id: 'shot', label: 'Guardar imagem do gráfico (PNG)', hint: 'gráfico', run: () => screenshot() },
    { id: 'now', label: 'Ir para a vela mais recente', hint: 'gráfico', run: () => fitNow() },
    { id: 'mcp1', label: 'Copiar comando para ligar o Claude Code (MCP)', hint: 'MCP', run: () => copy(`claude mcp add --scope user --transport http crypto-teoricos-labs ${location.origin}/mcp`, 'Comando') },
    { id: 'mcp2', label: 'Copiar comando para ligar o Codex (MCP)', hint: 'MCP', run: () => copy(`codex mcp add crypto-teoricos-labs --url ${location.origin}/mcp`, 'Comando') },
  ];
  for (const e of exchanges.filter((x) => x.enabled)) acts.push({ id: `ex-${e.id}`, label: `Ir para ${EXCHANGE_NAMES[e.id] ?? e.id}`, hint: 'exchange', run: () => void switchExchange(e.id, sel.marketType) });
  for (const tf of timeframes) acts.push({ id: `tf-${tf}`, label: `Timeframe ${tf}`, hint: 'timeframe', run: () => pickTimeframe(tf) });
  return acts;
}

function toggleFocus(): void {
  const s = $('shell');
  const on = s.dataset.focus !== '1';
  s.dataset.focus = on ? '1' : '0';
  requestAnimationFrame(resizeSoon);
}

function initChartToolbar(): void {
  $('btn-shot').addEventListener('click', () => screenshot());
  $('btn-focus').addEventListener('click', () => toggleFocus());
  events.on('chart-state', (s) => {
    const st = s as { state: string; message?: string };
    if (st.state === 'loading') showOverlay('<div class="spin" aria-hidden="true"></div><p>A carregar velas…</p>');
    else if (st.state === 'empty') showOverlay('<p>Sem velas disponíveis para esta seleção.</p>');
    else if (st.state === 'error') { showOverlay(`<p>Não foi possível carregar os dados: ${esc(st.message ?? '')}</p><button type="button" class="btn" id="retry">Tentar de novo</button>`, 'error'); document.getElementById('retry')?.addEventListener('click', () => { if (sel.instKey) void openKey(sel.instKey); }); }
    else showOverlay(null);
  });
}

async function init(): Promise<void> {
  hydrateIcons();
  applySettings();
  initSettings();
  initChart();
  initHeader();
  initStatusbar();
  initPanels();
  initChartToolbar();
  initObfvgPanel();
  initStrategyPanel();
  initPortfolio();
  initMarkets((k) => void selectKey(k));
  events.on('market-type', (t) => {
    const mt = t as typeof sel.marketType;
    if (mt === sel.marketType) return;
    void (async () => { sel.marketType = mt; setMarketCounts(marketCounts()); await refreshTimeframes(); startPolling(); const k = await defaultKey(sel.exchange, mt); if (k) await openKey(k); })().catch((err) => toast((err as Error).message, 'error'));
  });
  events.on('feed-link', () => { /* a barra de estado reage */ });
  try {
    const r = await api<{ exchanges: ExchangeDto[] }>('/api/exchanges');
    exchanges = r.exchanges;
    exchangeTabs(exchanges, (id) => void switchExchange(id, sel.marketType));
    initPalette(paletteActions(), (k) => void selectKey(k));
    const start = exchanges.find((e) => e.id === sel.exchange && e.enabled)?.id ?? exchanges.find((e) => e.enabled)?.id ?? 'binance';
    await switchExchange(start, sel.marketType, sel.instKey ?? undefined);
  } catch (err) {
    showOverlay(`<p>Servidor local indisponível: ${esc((err as Error).message)}</p><button type="button" class="btn" id="retry">Tentar de novo</button>`, 'error');
    document.getElementById('retry')?.addEventListener('click', () => location.reload());
  }
  feed.connect();
  void refreshMarkets;
}
void init();
