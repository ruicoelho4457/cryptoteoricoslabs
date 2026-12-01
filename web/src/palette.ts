import { api, EXCHANGE_NAMES, MARKET_SHORT } from './api.ts';
import { esc, hueOf } from './format.ts';
import { icon } from './icons.ts';
import { favs } from './state.ts';

export interface PaletteAction { id: string; label: string; hint?: string; run: () => void }
interface SearchHit { key: string; exchange: string; symbol: string; marketType: string; base: string; quote: string }
interface Item { html: string; run: () => void }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let open = false;
let items: Item[] = [];
let active = 0;
let actions: PaletteAction[] = [];
let onPick: (key: string) => void = () => {};
let seq = 0;
let lastFocus: HTMLElement | null = null;

export function initPalette(a: PaletteAction[], pick: (key: string) => void): void {
  actions = a; onPick = pick;
  const input = $<HTMLInputElement>('pal-input');
  let deb: number | undefined;
  /** Pesquisa já pedida mas ainda não concluída (debounce pendente ou pedido em curso): Enter espera por ela em vez de executar um item da lista antiga. */
  let pending: Promise<void> | null = null;
  const run = (): Promise<void> => { const p = search(input.value.trim()).finally(() => { if (pending === p) pending = null; }); pending = p; return p; };
  input.addEventListener('input', () => { clearTimeout(deb); deb = window.setTimeout(() => { deb = undefined; void run(); }, 110); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; paintActive(); } }
    else if (e.key === 'Enter') {
      e.preventDefault();
      let done = false; // execução única: Enter repetido, Escape ou nova escrita entretanto não podem executar de novo (nem um item da lista seguinte)
      const mySeq = seq;
      const go = () => { if (done || !open) return; done = true; const it = items[active]; if (it) { close(); it.run(); } };
      if (deb !== undefined) { clearTimeout(deb); deb = undefined; void run(); }
      if (pending) void pending.then(() => { if (seq === mySeq || deb === undefined) go(); }); else go();
    }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') e.preventDefault(); // foco preso no diálogo
  });
  $('pal-list').addEventListener('mousedown', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
    if (li) { e.preventDefault(); const it = items[Number(li.dataset.i)]; if (it) { close(); it.run(); } }
  });
  $('pal-backdrop').addEventListener('mousedown', close);
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement).tagName);
    if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); toggle(); }
  });
}

function paintActive(): void {
  document.querySelectorAll<HTMLElement>('#pal-list [data-i]').forEach((li) => { const on = Number(li.dataset.i) === active; li.setAttribute('aria-selected', String(on)); if (on) li.scrollIntoView({ block: 'nearest' }); });
  $('pal-input').setAttribute('aria-activedescendant', `pal-opt-${active}`);
}

function paint(sections: Array<{ title: string; items: Item[] }>): void {
  items = sections.flatMap((s) => s.items);
  let i = 0;
  $('pal-list').innerHTML = items.length ? sections.filter((s) => s.items.length).map((s) =>
    `<li class="grp" role="presentation">${esc(s.title)}</li>` + s.items.map((it) => `<li role="option" id="pal-opt-${i}" data-i="${i++}" aria-selected="false">${it.html}</li>`).join('')).join('')
    : '<li class="empty" role="presentation">Nada encontrado.</li>';
  active = 0;
  paintActive();
}

const hitHtml = (h: SearchHit): string =>
  `<i class="av" style="--h:${hueOf(h.base)}" aria-hidden="true">${esc(h.base.slice(0, 1))}</i><span class="t"><b>${esc(h.base)}</b><em>/${esc(h.quote)}</em></span><span class="m"><span class="pill">${esc(EXCHANGE_NAMES[h.exchange] ?? h.exchange)}</span><span class="pill dim">${MARKET_SHORT[h.marketType] ?? h.marketType}</span></span>`;

async function search(q: string): Promise<void> {
  const my = ++seq;
  const acts = actions.filter((a) => !q || a.label.toLowerCase().includes(q.toLowerCase()) || a.hint?.toLowerCase().includes(q.toLowerCase()));
  const actionItems: Item[] = acts.map((a) => ({ html: `<span class="ic" aria-hidden="true">${icon('command', 14)}</span><span class="t"><b>${esc(a.label)}</b></span><span class="m">${a.hint ? `<span class="pill dim">${esc(a.hint)}</span>` : ''}</span>`, run: a.run }));
  if (!q) {
    const fav = [...favs].slice(0, 8).map((k) => { const [ex, mt, ...rest] = k.split(':'); const sym = rest.join(':'); const [pair] = sym.split(':'); const [base = '', quote = ''] = (pair ?? '').split('/'); return { key: k, exchange: ex ?? '', marketType: mt ?? '', symbol: sym, base, quote } as SearchHit; });
    paint([{ title: 'Favoritos', items: fav.map((h) => ({ html: hitHtml(h), run: () => onPick(h.key) })) }, { title: 'Ações', items: actionItems }]);
    return;
  }
  paint([{ title: 'Ações', items: actionItems }, { title: 'A pesquisar…', items: [] }]);
  try {
    const r = await api<{ instruments: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}&limit=40`);
    if (my !== seq) return;
    paint([{ title: `Ativos em todas as exchanges (${r.instruments.length})`, items: r.instruments.map((h) => ({ html: hitHtml(h), run: () => onPick(h.key) })) }, { title: 'Ações', items: actionItems }]);
  } catch { if (my === seq) paint([{ title: 'Ações', items: actionItems }]); }
}

export function toggle(): void { if (open) close(); else openPalette(); }
function openPalette(): void {
  open = true;
  lastFocus = document.activeElement as HTMLElement | null;
  $('palette').hidden = false;
  const input = $<HTMLInputElement>('pal-input');
  input.value = '';
  void search('');
  requestAnimationFrame(() => input.focus());
}
function close(): void {
  if (!open) return;
  open = false;
  $('palette').hidden = true;
  lastFocus?.focus?.();
}
