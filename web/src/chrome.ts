import { api, EXCHANGE_NAMES, MARKET_LABEL, type InstrumentDto, type TickerRowDto } from './api.ts';
import { gapCount } from './chart.ts';
import { feed } from './feed.ts';
import { dirClass, esc, fmt, fmtCompact, fmtFixed, fmtPct, fmtPrice, hueOf } from './format.ts';
import { type DerivDto, fundingCountdown } from './panels.ts';
import { events, favs, sel, toggleFav, ui } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ------------------------------------------------------------- cabeçalho do instrumento
let open24: number | null = null;
let hdLast = 0;
let ticker: TickerRowDto | null = null;
let tickerTimer: number | undefined;
let tickerSeq = 0;

function flash(el: HTMLElement, dir: 'up' | 'down'): void {
  el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth; // reinicia a animação
  el.classList.add(dir === 'up' ? 'flash-up' : 'flash-down');
}

function setCell(id: string, text: string, cls = ''): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.className = el.className.replace(/\b(up|down)\b/g, '').trim() + (cls ? ` ${cls}` : '');
}

export function setHeaderInstrument(key: string, inst: InstrumentDto | null, reset = true): void {
  const [exchange, marketType, ...rest] = key.split(':');
  const symbol = rest.join(':');
  const base = inst?.base ?? symbol.split('/')[0] ?? '';
  const quote = inst?.quote ?? symbol.split('/')[1]?.split(':')[0] ?? '';
  $('hd-avatar').style.setProperty('--h', String(hueOf(base)));
  $('hd-avatar').textContent = base.slice(0, 1);
  $('hd-base').textContent = base;
  $('hd-quote').textContent = quote ? `/${quote}` : '';
  const type = marketType === 'spot' ? 'Spot' : inst?.contractType === 'inverse' ? 'Perpétuo inverso' : marketType === 'swap' ? 'Perpétuo' : 'Futuro';
  $('hd-badges').innerHTML = `<span class="pill">${esc(EXCHANGE_NAMES[exchange ?? ''] ?? exchange ?? '')}</span><span class="pill dim">${esc(type)}</span>${inst?.settle ? `<span class="pill dim" title="Moeda de liquidação">liq. ${esc(inst.settle)}</span>` : ''}`;
  paintFav();
  document.querySelectorAll<HTMLElement>('[data-derivs-only]').forEach((e) => { e.hidden = marketType === 'spot'; });
  if (!reset) return;
  $('hd-vol-label').textContent = 'Vol 24h';
  open24 = null; hdLast = 0; ticker = null;
  for (const id of ['hd-last', 'hd-chg', 'hd-high', 'hd-low', 'hd-vol', 'hd-mark', 'hd-index', 'hd-funding', 'hd-funding-cd', 'hd-oi']) setCell(id, '—');
  delete $('hd-last').dataset.dir; // o preço (e a cor) do instrumento anterior não ficam sob o símbolo novo
  document.title = `${base}${quote ? '/' + quote : ''} · CRYPTO TEÓRICOS LABS`;
  startTicker(key);
}

function paintFav(): void {
  const b = $<HTMLButtonElement>('hd-fav');
  const on = !!sel.instKey && favs.has(sel.instKey);
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', on ? 'Remover dos favoritos' : 'Adicionar aos favoritos');
  b.classList.toggle('on', on);
}

function renderPrice(last: number, dirHint?: 'up' | 'down'): void {
  const el = $('hd-last');
  el.textContent = fmtPrice(last, ui.pricePrec);
  if (hdLast && last !== hdLast) { const d = dirHint ?? (last > hdLast ? 'up' : 'down'); flash(el, d); el.dataset.dir = d; }
  hdLast = last;
  if (open24) {
    const pct = (last / open24 - 1) * 100;
    const chip = $('hd-chg');
    chip.innerHTML = `<i class="tri ${pct >= 0 ? 'buy' : 'sell'}" aria-hidden="true"></i>${fmtPct(pct)}`;
    chip.className = `chip-chg ${dirClass(pct)}`;
  }
}

async function loadTicker(key: string): Promise<void> {
  const my = ++tickerSeq;
  const [ex, mt] = key.split(':');
  try {
    const r = await api<{ rows: TickerRowDto[] }>(`/api/exchanges/${ex}/tickers?marketType=${mt}&keys=${encodeURIComponent(key)}&limit=1`);
    if (my !== tickerSeq) return;
    const t = r.rows[0];
    if (!t) return;
    ticker = t;
    if (t.last !== null && t.changePct !== null) open24 = t.last / (1 + t.changePct / 100);
    const prec = ui.pricePrec;
    setCell('hd-high', t.high === null ? '—' : fmtPrice(t.high, prec));
    setCell('hd-low', t.low === null ? '—' : fmtPrice(t.low, prec));
    setCell('hd-vol', t.volumeUsd !== null ? '$' + fmtCompact(t.volumeUsd) : t.quoteVolume !== null ? fmtCompact(t.quoteVolume) : '—');
    if (hdLast) renderPrice(hdLast);
  } catch { /* o cabeçalho continua com o preço em tempo real */ }
}
function startTicker(key: string): void {
  clearInterval(tickerTimer);
  void loadTicker(key);
  tickerTimer = window.setInterval(() => { if (!document.hidden && sel.instKey) void loadTicker(sel.instKey); }, 12_000);
}

function renderDerivHeader(d: DerivDto | null): void {
  if (!d) return;
  setCell('hd-mark', d.mark === null ? '—' : fmtFixed(d.mark, ui.pricePrec));
  setCell('hd-index', d.index === null ? '—' : fmtFixed(d.index, ui.pricePrec));
  setCell('hd-funding', d.funding === null ? '—' : fmtPct(d.funding * 100, 4), dirClass(d.funding));
  setCell('hd-oi', d.oiValue !== null ? '$' + fmtCompact(d.oiValue) : d.oi !== null ? fmtCompact(d.oi) : '—');
  const cd = fundingCountdown(); if (cd) setCell('hd-funding-cd', cd);
}

export function initHeader(): void {
  events.on('price', (p) => { const { last } = p as { last: number }; renderPrice(last); });
  events.on('deriv', (d) => renderDerivHeader(d as DerivDto | null));
  events.on('favs', paintFav);
  events.on('chart-state', (s) => {
    const st = s as { state: string };
    if (st.state === 'ready') { const l = $('hd-last'); if (!l.textContent || l.textContent === '—') renderPrice(hdLast || 0); }
  });
  $('hd-fav').addEventListener('click', () => { if (sel.instKey) { toggleFav(sel.instKey); paintFav(); } });
}

// ----------------------------------------------------------------- barra de estado
const FEEDS: Array<[string, string]> = [['chart', 'Velas'], ['book', 'Livro'], ['tape', 'Negócios'], ['deriv', 'Derivados'], ['liq', 'Liquidações']];
const STATE_PT: Record<string, string> = { live: 'em tempo real', connecting: 'a ligar', recovering: 'a recuperar', stale: 'sem dados recentes', down: 'interrompido', stopped: 'parado', error: 'erro' };
let latency: number | null = null;
let sourceText = '';

export function setSourceText(t: string): void { sourceText = t; paintStatus(); }

function paintStatus(): void {
  const chips = FEEDS.flatMap(([id, label]) => {
    const st = feed.statuses.get(id);
    if (!st) return [];
    const cls = st.state === 'live' ? 'ok' : st.state === 'stale' || st.state === 'connecting' || st.state === 'recovering' ? 'warn' : 'bad';
    return [`<li class="fchip ${cls}" title="${esc(`${label}: ${STATE_PT[st.state] ?? st.state} · ${st.method}${st.detail ? ' · ' + st.detail : ''}`)}"><i class="sdot" aria-hidden="true"></i>${label}<span class="vh">: ${STATE_PT[st.state] ?? st.state}</span></li>`];
  });
  $('sb-feeds').innerHTML = chips.join('');
  const link = feed.link;
  const pill = $('conn');
  const chart = feed.statuses.get('chart');
  const state = link === 'down' ? 'down' : link === 'connecting' ? 'connecting' : chart?.state ?? 'connecting';
  pill.dataset.state = state;
  $('conn-text').textContent = link === 'down' ? 'Servidor local indisponível' : state === 'live' ? 'Ao vivo' : (STATE_PT[state] ?? state)[0]!.toUpperCase() + (STATE_PT[state] ?? state).slice(1);
  $('sb-latency').textContent = latency === null ? '— ms' : `${latency} ms`;
  const gaps = gapCount();
  $('sb-source').textContent = sourceText + (gaps ? ` · ${gaps} período(s) sem vela na exchange` : '');
}

async function ping(): Promise<void> {
  const t0 = performance.now();
  try { await fetch('/api/health', { cache: 'no-store' }); latency = Math.round(performance.now() - t0); } catch { latency = null; }
  paintStatus();
}

export function initStatusbar(): void {
  events.on('feed-status', paintStatus);
  events.on('feed-link', paintStatus);
  events.on('chart-state', paintStatus);
  const clock = $('sb-clock');
  const tick = () => { clock.textContent = new Date().toISOString().slice(11, 19) + ' UTC'; };
  tick(); setInterval(tick, 1000);
  void ping(); setInterval(() => { if (!document.hidden) void ping(); }, 6000);
  paintStatus();
}

export function exchangeTabs(list: Array<{ id: string; enabled: boolean }>, onPick: (id: string) => void): void {
  const host = $('ex-tabs');
  host.innerHTML = list.map((e) => `<button role="tab" type="button" data-ex="${e.id}" aria-selected="false" ${e.enabled ? '' : 'disabled'} title="${esc(EXCHANGE_NAMES[e.id] ?? e.id)}">${esc(EXCHANGE_NAMES[e.id] ?? e.id)}</button>`).join('');
  host.addEventListener('click', (ev) => { const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-ex]'); if (b && !b.disabled) onPick(b.dataset.ex!); });
  host.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
    const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const n = tabs[(i + (ev.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!;
    n.focus(); onPick(n.dataset.ex!);
  });
}
export function markExchange(id: string): void {
  document.querySelectorAll<HTMLButtonElement>('#ex-tabs button').forEach((b) => { const on = b.dataset.ex === id; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
}

// ----------------------------------------------------------------- timeframes
const QUICK = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'];
export function renderTimeframes(all: string[], current: string, pick: (tf: string) => void): void {
  const quick = QUICK.filter((t) => all.includes(t)).slice(0, 7);
  const more = all.filter((t) => !quick.includes(t));
  const btn = (t: string) => `<button type="button" role="radio" data-tf="${esc(t)}" aria-checked="${t === current}" class="tfb">${esc(t)}</button>`;
  $('tf-group').innerHTML = quick.map(btn).join('') +
    (more.length ? `<span class="tf-more"><button type="button" id="tf-more-btn" class="tfb" aria-haspopup="menu" aria-expanded="false" aria-label="Mais timeframes">${more.includes(current) ? current : 'Mais'}<span class="chev" aria-hidden="true"></span></button><div id="tf-menu" class="menu" role="menu" hidden>${more.map((t) => `<button type="button" role="menuitemradio" data-tf="${esc(t)}" aria-checked="${t === current}">${esc(t)}</button>`).join('')}</div></span>` : '');
  const menu = document.getElementById('tf-menu');
  const mb = document.getElementById('tf-more-btn');
  if (mb && menu) {
    mb.classList.toggle('on', more.includes(current));
    mb.addEventListener('click', (e) => { e.stopPropagation(); const o = menu.hidden; menu.hidden = !o; mb.setAttribute('aria-expanded', String(o)); });
    document.addEventListener('click', () => { menu.hidden = true; mb.setAttribute('aria-expanded', 'false'); });
  }
  $('tf-group').onclick = (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-tf]'); if (b) pick(b.dataset.tf!); };
}
export function marketLabel(t: string): string { return MARKET_LABEL[t] ?? t; }
export function fmtVol(n: number): string { return fmt(n, 0); }
