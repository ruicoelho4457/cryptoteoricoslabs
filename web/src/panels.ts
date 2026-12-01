import { api, type CapEntry } from './api.ts';
import { feed } from './feed.ts';
import { dirClass, esc, fmt, fmtAmount, fmtCompact, fmtFixed, fmtPct, fmtPrice, hms } from './format.ts';
import { icon } from './icons.ts';
import { events, persist, sel, settings, ui } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface BookDto { t: number; rt: number; seq: number | null; b: Array<[number, number]>; a: Array<[number, number]>; n: string[] }
export interface TradeDto { t: number; p: number; a: number; s: 'buy' | 'sell' | null; id: string | null }
export interface DerivDto { t: number; oi: number | null; oiValue: number | null; funding: number | null; nextFunding: number | null; mark: number | null; index: number | null; src: string; method: string; notes: string[] }
export interface LiqDto { t: number; p: number; a: number; q: number | null; side: 'buy' | 'sell' | null }
type Msg = { type: string; message?: string; book?: BookDto; trades?: TradeDto[]; data?: DerivDto; liquidation?: LiqDto; sideValidated?: boolean };

let bookMode: 'list' | 'depth' = 'list';
let lastBook: BookDto | null = null;
let prevMid = 0;
const tapeRows: TradeDto[] = [];
const liqRows: LiqDto[] = [];
const markSeries: number[] = [];
let tapeSideValidated = false;
export let lastDeriv: DerivDto | null = null;
let activeKey: string | null = null;
let fundingTimer: number | undefined;

const isDerivs = () => sel.marketType !== 'spot';
const msg = (id: string, text: string) => { $(id).innerHTML = `<p class="empty">${esc(text)}</p>`; };

// ---------------------------------------------------------------- livro
function renderBookList(b: BookDto): void {
  const n = settings.bookLevels;
  const asks = b.a.slice(0, n); const bids = b.b.slice(0, n);
  let c = 0; const ac = asks.map(([, a]) => (c += a)); c = 0; const bc = bids.map(([, a]) => (c += a));
  const max = Math.max(ac.at(-1) ?? 1, bc.at(-1) ?? 1);
  const row = (side: 'ask' | 'bid', p: number, a: number, cum: number) =>
    `<div class="lvl ${side}" style="--w:${((cum / max) * 100).toFixed(1)}%"><span class="p">${fmtPrice(p, ui.pricePrec)}</span><span>${fmtAmount(a)}</span><span class="cum">${fmtAmount(cum)}</span></div>`;
  const bb = bids[0]?.[0]; const ba = asks[0]?.[0];
  const mid = bb !== undefined && ba !== undefined ? (bb + ba) / 2 : null;
  const spread = bb !== undefined && ba !== undefined ? ba - bb : null;
  const dir = mid === null || !prevMid ? '' : mid > prevMid ? 'up' : mid < prevMid ? 'down' : '';
  if (mid !== null) prevMid = mid;
  const share = (bc.at(-1) ?? 0) / Math.max(1e-12, (bc.at(-1) ?? 0) + (ac.at(-1) ?? 0));
  $('book-body').innerHTML =
    `<div class="lvl head"><span>Preço</span><span>Qtd (${esc(ui.volumeLabel || '')})</span><span>Acum.</span></div>` +
    [...asks].reverse().map((l, i) => row('ask', l[0], l[1], ac[asks.length - 1 - i]!)).join('') +
    `<div class="mid ${dir}"><b class="mono">${mid === null ? '—' : fmtFixed(mid, ui.pricePrec)}</b><span class="mono">spread ${spread === null ? '—' : fmt(spread, Math.max(ui.pricePrec, 2))}${spread !== null && mid ? ` · ${fmt((spread / mid) * 100, 3)}%` : ''}</span></div>` +
    bids.map((l, i) => row('bid', l[0], l[1], bc[i]!)).join('') +
    `<div class="ratio" title="Quantidade nos ${n} melhores níveis: compra vs venda"><span class="rb" style="width:${(share * 100).toFixed(1)}%"></span><em>C ${(share * 100).toFixed(0)}%</em><em>V ${((1 - share) * 100).toFixed(0)}%</em></div>`;
}

function renderDepth(b: BookDto): void {
  const W = 320; const H = 150; const pad = 4;
  const bids = b.b.slice(0, 20); const asks = b.a.slice(0, 20);
  if (!bids.length || !asks.length) return;
  const bc: Array<[number, number]> = []; let c = 0; for (const [p, a] of bids) { c += a; bc.push([p, c]); }
  const ac: Array<[number, number]> = []; c = 0; for (const [p, a] of asks) { c += a; ac.push([p, c]); }
  const minP = bc.at(-1)![0]; const maxP = ac.at(-1)![0];
  const maxC = Math.max(bc.at(-1)![1], ac.at(-1)![1]);
  const x = (p: number) => pad + ((p - minP) / Math.max(1e-12, maxP - minP)) * (W - 2 * pad);
  const y = (v: number) => H - pad - (v / maxC) * (H - 2 * pad - 14);
  const path = (pts: Array<[number, number]>, flip: boolean) => {
    const sorted = flip ? [...pts].reverse() : pts;
    let d = `M ${x(sorted[0]![0]).toFixed(1)} ${(H - pad).toFixed(1)}`;
    let prevY = H - pad;
    for (const [p, cum] of sorted) { const px = x(p).toFixed(1); d += ` L ${px} ${prevY.toFixed(1)} L ${px} ${y(cum).toFixed(1)}`; prevY = y(cum); }
    return `${d} L ${x(sorted.at(-1)![0]).toFixed(1)} ${(H - pad).toFixed(1)} Z`;
  };
  const mid = (bids[0]![0] + asks[0]![0]) / 2;
  $('depth-body').innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Profundidade acumulada do livro de ordens">` +
    `<path d="${path(bc, true)}" class="d-bid"/><path d="${path(ac, false)}" class="d-ask"/>` +
    `<line x1="${x(mid).toFixed(1)}" x2="${x(mid).toFixed(1)}" y1="4" y2="${H - pad}" class="d-mid"/></svg>` +
    `<div class="d-axis"><span>${fmtPrice(minP, ui.pricePrec)}</span><b>${fmtFixed(mid, ui.pricePrec)}</b><span>${fmtPrice(maxP, ui.pricePrec)}</span></div>`;
}

function renderBook(): void {
  if (!lastBook) return;
  if (bookMode === 'list') renderBookList(lastBook); else renderDepth(lastBook);
  $('book-meta').textContent = `${hms(lastBook.rt)} UTC${lastBook.seq !== null ? ` · seq ${lastBook.seq}` : ''}${lastBook.n.length ? ' · ⚠ ' + lastBook.n.join(', ') : ''}`;
}

// --------------------------------------------------------------- negócios
function renderTape(): void {
  const rows = tapeRows.slice(0, 40);
  const sorted = rows.map((r) => r.a).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
  $('tape-body').innerHTML = rows.map((t) => {
    const cls = tapeSideValidated && t.s ? (t.s === 'buy' ? 'up' : 'down') : '';
    const big = median > 0 && t.a >= median * 5 ? ' big' : '';
    const mark = tapeSideValidated && t.s ? `<i class="tri ${t.s}" role="img" aria-label="${t.s === 'buy' ? 'compra agressora' : 'venda agressora'}"></i>` : '<i class="dot" aria-hidden="true"></i>';
    return `<li class="${cls}${big}">${mark}<span>${hms(t.t)}</span><span class="p">${fmtPrice(t.p, ui.pricePrec)}</span><span>${fmtAmount(t.a)}</span></li>`;
  }).join('');
  $('tape-meta').textContent = tapeSideValidated ? 'lado agressor' : 'lado não validado nesta exchange';
}

// ---------------------------------------------------------------- derivados
function sparkline(vals: number[], w = 120, h = 28): string {
  if (vals.length < 2) return '';
  const lo = Math.min(...vals); const hi = Math.max(...vals); const span = hi - lo || 1;
  const pts = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 2 - ((v - lo) / span) * (h - 4)).toFixed(1)}`).join(' ');
  const up = vals.at(-1)! >= vals[0]!;
  return `<svg viewBox="0 0 ${w} ${h}" class="spark ${up ? 'up' : 'down'}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

function renderDerivs(d: DerivDto): void {
  const prem = d.mark !== null && d.index !== null && d.index !== 0 ? (d.mark / d.index - 1) * 100 : null;
  const cell = (label: string, value: string, cls = '', sub = '') => `<div class="kv"><dt>${label}</dt><dd class="${cls}">${value}</dd>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const na = '<span class="na" title="a exchange não fornece este dado">—</span>';
  $('deriv-body').innerHTML =
    cell('Mark', d.mark === null ? na : fmtFixed(d.mark, ui.pricePrec), '', sparkline(markSeries)) +
    cell('Index', d.index === null ? na : fmtFixed(d.index, ui.pricePrec)) +
    cell('Prémio', prem === null ? na : fmtPct(prem, 3), dirClass(prem)) +
    cell('Funding', d.funding === null ? na : fmtPct(d.funding * 100, 4), dirClass(d.funding)) +
    cell('Próximo funding', '<span id="next-funding">—</span>') +
    cell('Open interest', d.oi === null ? na : fmtCompact(d.oi)) +
    cell('OI (valor)', d.oiValue === null ? na : '$' + fmtCompact(d.oiValue)) +
    `<div class="kv wide meta"><dt>Fonte</dt><dd>${esc(d.method)} · ${hms(d.t)} UTC${d.notes.length ? ' · ⚠ ' + esc(d.notes.join('; ')) : ''}</dd></div>`;
  tickFunding();
}
export function fundingCountdown(): string | null {
  if (!lastDeriv?.nextFunding) return null;
  const ms = lastDeriv.nextFunding - Date.now();
  if (ms <= 0) return 'a calcular…';
  return `${Math.floor(ms / 3_600_000)}h ${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, '0')}m ${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`;
}
function tickFunding(): void {
  const t = fundingCountdown();
  const el = document.getElementById('next-funding'); if (el && t) el.textContent = t;
  const h = document.getElementById('hd-funding-cd'); if (h && t) h.textContent = t;
}

function renderLiq(): void {
  $('liq-body').innerHTML = liqRows.slice(0, 25).map((l) => `<li class="${l.side === 'sell' ? 'down' : l.side === 'buy' ? 'up' : ''}"><span>${l.side ? `<i class="tri ${l.side}" aria-hidden="true"></i><span class="sr-only">${l.side === 'buy' ? 'compra forçada (short liquidado)' : 'venda forçada (long liquidado)'}</span>` : ''}${hms(l.t)}</span><span class="p">${fmtPrice(l.p, ui.pricePrec)}</span><span>${fmtAmount(l.a)}</span><span>${l.q !== null ? '$' + fmtCompact(l.q) : ''}</span></li>`).join('')
    || '<li class="empty">Sem liquidações recebidas desde que abriu (cobertura parcial por desenho das exchanges).</li>';
}

// ---------------------------------------------------------------- dados
async function renderCoverage(): Promise<void> {
  const el = $('cov-body');
  try {
    const cap = await api<{ categories: Record<string, CapEntry>; notes: string[]; aggressorSideValidated: boolean }>(`/api/exchanges/${sel.exchange}/capabilities?marketType=${sel.marketType}`);
    const names: Record<string, string> = { candles: 'Velas', trades: 'Transações', orderBook: 'Livro L2', openInterest: 'Open interest', fundingRate: 'Funding', markPrice: 'Mark/Index', liquidations: 'Liquidações' };
    const chips = Object.entries(names).filter(([k]) => isDerivs() || !cap.categories[k]?.derivativesOnly).map(([k, label]) => {
      const c = cap.categories[k]; if (!c) return '';
      const best = c.ws.status === 'available' ? 'tempo real' : c.rest.status === 'available' ? 'REST' : c.ws.status === 'emulated' || c.rest.status === 'emulated' ? 'emulado' : 'indisponível';
      const cls = best === 'indisponível' ? 'off' : best === 'emulado' ? 'emu' : 'on';
      return `<li class="chip ${cls}" title="${esc(`REST: ${c.rest.method ?? '—'} (${c.rest.status}) · WS: ${c.ws.method ?? '—'} (${c.ws.status})`)}"><b>${label}</b><span>${best}</span></li>`;
    }).join('');
    el.innerHTML = `<ul class="chips">${chips}</ul><ul class="notes">${cap.notes.map((n) => `<li>${icon('info', 13)}<span>${esc(n)}</span></li>`).join('')}</ul>`;
  } catch { el.innerHTML = '<p class="empty">Cobertura indisponível.</p>'; }
}

// --------------------------------------------------------------- ligações
function onMsg(m: Msg & { id?: string }): void {
  if (m.type === 'error') { const t = `Indisponível: ${m.message ?? ''}`; if (m.id === 'book') msg('book-body', t); else if (m.id === 'tape') msg('tape-body', t); else if (m.id === 'deriv') msg('deriv-body', t); else if (m.id === 'liq') msg('liq-body', t); return; }
  if (m.id === 'book' && m.type === 'book' && m.book) { lastBook = m.book; renderBook(); }
  else if (m.id === 'tape') {
    if (m.type === 'subscribed') { tapeSideValidated = !!m.sideValidated; renderTape(); }
    else if (m.type === 'trades' && m.trades) { tapeRows.unshift(...[...m.trades].reverse()); tapeRows.length = Math.min(tapeRows.length, 80); renderTape(); }
  } else if (m.id === 'deriv' && m.type === 'derivatives' && m.data) {
    lastDeriv = m.data;
    if (m.data.mark !== null) { markSeries.push(m.data.mark); if (markSeries.length > 150) markSeries.shift(); }
    if (ui.panelTab === 'deriv') renderDerivs(m.data);
    events.emit('deriv', m.data);
  } else if (m.id === 'liq' && m.type === 'liquidation' && m.liquidation) { liqRows.unshift(m.liquidation); liqRows.length = Math.min(liqRows.length, 60); if (ui.panelTab === 'liq') renderLiq(); }
}

function subscribeTab(tab: string): void {
  for (const id of ['tape', 'liq']) feed.unsubscribe(id);
  if (!activeKey) return;
  if (tab === 'tape') feed.subscribe('tape', { channel: 'trades', instrument: activeKey }, onMsg);
  else if (tab === 'liq' && isDerivs()) feed.subscribe('liq', { channel: 'liquidations', instrument: activeKey }, onMsg);
  else if (tab === 'data') void renderCoverage();
  else if (tab === 'deriv' && lastDeriv) renderDerivs(lastDeriv);
}

export function setTab(tab: string): void {
  if ((tab === 'deriv' || tab === 'liq') && !isDerivs()) tab = 'tape';
  ui.panelTab = tab;
  persist();
  document.querySelectorAll<HTMLElement>('#lower-tabs [role="tab"]').forEach((b) => { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  document.querySelectorAll<HTMLElement>('.tabpanel').forEach((p) => { p.hidden = p.id !== `tab-${tab}`; });
  subscribeTab(tab);
}

/** Chamado quando o instrumento muda: reinicia livro, derivados e o separador ativo. */
export function bindInstrument(key: string): void {
  activeKey = key;
  lastBook = null; prevMid = 0; tapeRows.length = 0; liqRows.length = 0; markSeries.length = 0; lastDeriv = null;
  for (const id of ['book', 'deriv']) feed.unsubscribe(id);
  const derivs = isDerivs();
  document.querySelectorAll<HTMLElement>('[data-derivs-only]').forEach((e) => { e.hidden = !derivs; });
  $('book-body').innerHTML = '<div class="skeleton-rows" aria-hidden="true">' + '<i></i>'.repeat(14) + '</div>';
  $('tape-body').innerHTML = ''; $('deriv-body').innerHTML = ''; renderLiq();
  feed.subscribe('book', { channel: 'book', instrument: key }, onMsg);
  if (derivs) feed.subscribe('deriv', { channel: 'derivatives', instrument: key }, onMsg);
  events.emit('deriv', null);
  setTab(ui.panelTab);
  clearInterval(fundingTimer);
  fundingTimer = window.setInterval(tickFunding, 1000);
}

export function initPanels(): void {
  $('lower-tabs').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[role="tab"]'); if (b?.dataset.tab) setTab(b.dataset.tab); });
  $('lower-tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = [...document.querySelectorAll<HTMLElement>('#lower-tabs [role="tab"]:not([hidden])')];
    const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!;
    next.focus(); setTab(next.dataset.tab!);
  });
  document.querySelectorAll<HTMLElement>('#book-mode [data-mode]').forEach((b) => b.addEventListener('click', () => {
    bookMode = b.dataset.mode as 'list' | 'depth';
    document.querySelectorAll<HTMLElement>('#book-mode [data-mode]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    $('book-body').hidden = bookMode !== 'list'; $('depth-body').hidden = bookMode !== 'depth';
    renderBook();
  }));
  events.on('settings', () => renderBook());
}
