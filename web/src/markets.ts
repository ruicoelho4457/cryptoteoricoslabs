import { keepFocus } from './focus.ts';
import { api, EXCHANGE_NAMES, MARKET_SHORT, type TickerRowDto } from './api.ts';
import { esc, fmtCompact, fmtPct, fmtPrice, hueOf } from './format.ts';
import { starIcon } from './icons.ts';
import { events, favs, sel, toggleFav } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type SortKey = 'volume' | 'change' | 'name';
let sortKey: SortKey = 'volume';
let sortDir: 1 | -1 = -1;
let query = '';
let quote = '';
let scope = '';
let quotes: Array<{ quote: string; count: number }> = [];
let favOnly = false;
let rows: TickerRowDto[] = [];
let prev = new Map<string, number>();
let counts: Record<string, number> = { spot: 0, swap: 0, future: 0 };
let timer: number | undefined;
let seq = 0;
let onSelect: (key: string) => void = () => {};
let loadedAt = 0;

export function initMarkets(select: (key: string) => void): void {
  onSelect = select;
  let deb: number | undefined;
  $<HTMLInputElement>('mk-search').addEventListener('input', (e) => {
    clearTimeout(deb);
    query = (e.target as HTMLInputElement).value.trim();
    deb = window.setTimeout(() => void refresh(true), 220);
  });
  $('mk-types').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-type]');
    if (b && !b.disabled) events.emit('market-type', b.dataset.type);
  });
  $('mk-quotes').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-quote]');
    if (!b) return;
    quote = b.dataset.quote!;
    renderQuotes();
    void refresh(true);
  });
  $('mk-fav').addEventListener('click', () => { favOnly = !favOnly; $('mk-fav').setAttribute('aria-pressed', String(favOnly)); renderQuotes(); void refresh(true); });
  document.querySelectorAll<HTMLElement>('#mk-head [data-sort]').forEach((h) => h.addEventListener('click', () => {
    const k = h.dataset.sort as SortKey;
    if (sortKey === k) sortDir = (sortDir * -1) as 1 | -1; else { sortKey = k; sortDir = k === 'name' ? 1 : -1; }
    render();
  }));
  const list = $('mk-list');
  list.addEventListener('click', (e) => {
    const star = (e.target as HTMLElement).closest<HTMLElement>('[data-fav]');
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (!row) return;
    if (star) { toggleFav(row.dataset.key!); render(); return; }
    onSelect(row.dataset.key!);
  });
  list.addEventListener('keydown', (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    if (!row) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(row.dataset.key!); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sib = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      (sib as HTMLElement | null)?.focus();
    }
  });
  events.on('favs', () => { if (favOnly) void refresh(true); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(false); });
}

export function setMarketCounts(c: Record<string, number>): void {
  counts = c;
  document.querySelectorAll<HTMLButtonElement>('#mk-types button[data-type]').forEach((b) => {
    const n = c[b.dataset.type!] ?? 0;
    b.disabled = n === 0;
    b.title = n ? `${n.toLocaleString('pt-PT')} mercados` : 'A exchange não tem este tipo de mercado';
    b.setAttribute('aria-pressed', String(b.dataset.type === sel.marketType));
  });
}
export function marketCounts(): Record<string, number> { return counts; }

export function highlightSelected(): void {
  document.querySelectorAll('#mk-list [data-key]').forEach((r) => r.setAttribute('aria-selected', String((r as HTMLElement).dataset.key === sel.instKey)));
  document.querySelectorAll<HTMLButtonElement>('#mk-types button[data-type]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === sel.marketType)));
}

export function startPolling(): void {
  clearInterval(timer);
  timer = window.setInterval(() => { if (!document.hidden) void refresh(false); }, 15_000);
  void refresh(true);
}

function renderQuotes(): void {
  const host = $('mk-quotes');
  host.hidden = favOnly || quotes.length < 2;
  const chip = (q: string, label: string, n?: number) => `<button type="button" data-quote="${esc(q)}" aria-pressed="${q === quote}"${n !== undefined ? ` title="${n.toLocaleString('pt-PT')} mercados"` : ''}>${esc(label)}</button>`;
  host.innerHTML = chip('', 'Todas') + quotes.slice(0, 14).map((x) => chip(x.quote, x.quote, x.count)).join('');
}

export async function refresh(showLoading: boolean): Promise<void> {
  const my = ++seq;
  const exchange = sel.exchange;
  // Outra exchange ou outro tipo de mercado: a moeda de cotação escolhida (e a lista) deixam de valer.
  const nowScope = `${exchange}|${sel.marketType}`;
  if (nowScope !== scope) { scope = nowScope; quote = ''; quotes = []; }
  if (showLoading) { $('mk-list').innerHTML = '<div class="skeleton-rows" aria-hidden="true">' + '<i></i>'.repeat(16) + '</div>'; $('mk-count').textContent = ''; }
  try {
    let data: TickerRowDto[] = [];
    if (favOnly) {
      const byType = new Map<string, string[]>();
      for (const k of favs) { const [ex, mt] = k.split(':'); if (ex === exchange && mt) byType.set(mt, [...(byType.get(mt) ?? []), k]); }
      const parts = await Promise.all([...byType.entries()].map(([mt, keys]) => api<{ rows: TickerRowDto[] }>(`/api/exchanges/${exchange}/tickers?marketType=${mt}&keys=${encodeURIComponent(keys.join(','))}&limit=200`).catch(() => ({ rows: [] }))));
      data = parts.flatMap((p) => p.rows);
    } else {
      const r = await api<{ rows: TickerRowDto[]; total: number; quotes?: Array<{ quote: string; count: number }> }>(`/api/exchanges/${exchange}/tickers?marketType=${sel.marketType}&sort=volume&limit=300${query ? `&q=${encodeURIComponent(query)}` : ''}${quote ? `&quote=${encodeURIComponent(quote)}` : ''}`);
      data = r.rows;
      if (my === seq) { quotes = r.quotes ?? []; if (quote && !quotes.some((x) => x.quote === quote)) quote = ''; }
      $('mk-count').textContent = `${r.total.toLocaleString('pt-PT')} mercados${r.total > data.length ? ` · ${data.length} mostrados` : ''}`;
    }
    if (my !== seq) return;
    renderQuotes();
    prev = new Map(rows.filter((r) => r.last !== null).map((r) => [r.key, r.last!]));
    rows = data;
    loadedAt = Date.now();
    render();
    events.emit('tickers', rows);
  } catch (err) {
    if (my !== seq) return;
    if (!rows.length || showLoading) $('mk-list').innerHTML = `<p class="empty err">Estatísticas 24h indisponíveis: ${esc((err as Error).message)}</p>`;
  }
}

function render(): void {
  const sorted = [...rows].sort((a, b) => {
    if (sortKey === 'name') return a.symbol.localeCompare(b.symbol) * sortDir;
    const va = sortKey === 'change' ? a.changePct : a.volumeUsd; const vb = sortKey === 'change' ? b.changePct : b.volumeUsd;
    return ((va ?? -Infinity) - (vb ?? -Infinity)) * sortDir || a.symbol.localeCompare(b.symbol);
  });
  document.querySelectorAll<HTMLElement>('#mk-head [data-sort]').forEach((h) => h.setAttribute('aria-sort', h.dataset.sort === sortKey ? (sortDir === 1 ? 'ascending' : 'descending') : 'none'));
  const list = $('mk-list');
  const scroll = list.scrollTop;
  const showType = favOnly;
  keepFocus(list, () => {
    list.innerHTML = sorted.length ? sorted.map((r) => {
      const was = prev.get(r.key);
      const flash = was !== undefined && r.last !== null && r.last !== was ? (r.last > was ? ' flash-up' : ' flash-down') : '';
      const chg = r.changePct;
      const prec = r.last !== null ? (String(r.last).split('.')[1]?.length ?? 0) : 2;
      return `<div class="mrow" role="row" tabindex="0" data-key="${esc(r.key)}" title="${esc(r.symbol)}" aria-selected="${r.key === sel.instKey}">` +
        `<button class="star" data-fav type="button" aria-label="${favs.has(r.key) ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}" aria-pressed="${favs.has(r.key)}">${starIcon(favs.has(r.key), 13)}</button>` +
        `<span class="sym" role="gridcell"><i class="av" style="--h:${hueOf(r.base)}" aria-hidden="true">${esc(r.base.slice(0, 1))}</i><b>${esc(r.base)}</b><em>/${esc(r.quote)}</em>${showType ? `<small>${MARKET_SHORT[r.marketType] ?? ''}</small>` : ''}</span>` +
        `<span class="num${flash}" role="gridcell">${r.last === null ? '—' : fmtPrice(r.last, prec)}</span>` +
        `<span class="num chg ${chg === null ? '' : chg > 0 ? 'up' : chg < 0 ? 'down' : ''}" role="gridcell">${chg !== null ? `<i class="tri ${chg >= 0 ? 'buy' : 'sell'}" aria-hidden="true"></i>` : ''}${fmtPct(chg)}</span>` +
        `<span class="num vol" role="gridcell">${r.volumeUsd !== null ? fmtCompact(r.volumeUsd) : '—'}</span></div>`;
    }).join('') : `<p class="empty">${favOnly ? 'Ainda não tens favoritos nesta exchange. Clica na estrela de um mercado.' : 'Nenhum mercado encontrado.'}</p>`;
  });
  list.scrollTop = scroll;
}

export function currentTicker(key: string): TickerRowDto | undefined { return rows.find((r) => r.key === key); }
export function exchangeLabel(id: string): string { return EXCHANGE_NAMES[id] ?? id; }
export function lastRefresh(): number { return loadedAt; }
