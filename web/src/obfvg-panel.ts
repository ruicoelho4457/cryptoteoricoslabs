import type { ObFvgResult } from '../../src/indicators/obfvg/service.ts';
import { esc } from './format.ts';
import { ObFvgView } from './ind-obfvg.ts';
import { renderLegend, renderPortfolio, renderSignals } from './obfvg-view.ts';
import { ui } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Tab = 'port' | 'sig' | 'leg';
const TABS: Array<[Tab, string]> = [['port', 'Carteira'], ['sig', 'Sinais'], ['leg', 'Legenda']];
const KEY = 'ctl.obfvg.panel';

let tab: Tab = 'port'; let collapsed = false;
let last: { r: ObFvgResult | null; status: string; msg: string } = { r: null, status: 'idle', msg: '' };
try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { tab?: Tab; collapsed?: boolean }; if (s.tab && TABS.some(([t]) => t === s.tab)) tab = s.tab; collapsed = s.collapsed === true; } catch { /* armazenamento indisponível */ }
const save = (): void => { try { localStorage.setItem(KEY, JSON.stringify({ tab, collapsed })); } catch { /* ignora */ } };

export function csvQuery(r: ObFvgResult): string {
  const q = new URLSearchParams({ instrument: r.instrument, timeframe: r.timeframe, history: String(r.range.requested), format: 'csv' });
  return `/api/obfvg?${q}`;
}

function body(): string {
  const { r, status, msg } = last;
  if (!r) return status === 'error' ? `<p class="ob-sub down">${esc(msg)}</p>` : '<p class="ob-sub">A calcular o OB/FVG sobre o histórico completo (a primeira vez demora).</p>';
  const quote = r.instrument.split('/')[1]?.split(':')[0] ?? 'USDT';
  const prec = ui.pricePrec;
  switch (tab) {
    case 'port': return renderPortfolio(r.panel, quote);
    case 'sig': return renderSignals(r, prec);
    case 'leg': return renderLegend(false);
  }
}

function paint(): void {
  const host = $('obfvg-panel');
  const show = last.status !== 'idle' || last.r !== null;
  host.hidden = !show;
  if (!show) return;
  const r = last.r;
  const meta = r ? `${esc(r.instrument)} · ${esc(r.timeframe)} · desde ${esc(new Date(r.range.from).toISOString().slice(0, 10))} · ${r.range.bars} velas${r.range.complete ? '' : ' (parcial)'} · LTF ${esc(r.mtf.ltf ?? '—')} · HTF ${esc(r.mtf.htf ?? '—')}` : '';
  $('ob-head').innerHTML = `<b>OB/FVG v14.7.4-R</b><span class="ob-meta">${meta}</span>` +
    `<span class="spacer"></span>${r ? `<a class="ob-btn" href="${esc(csvQuery(r))}" download="obfvg_${esc(r.timeframe)}.csv" title="Colunas ST_*/EX_* por vela">CSV barras</a><button type="button" class="ob-btn" id="ob-csv-sig">CSV sinais</button>` : ''}` +
    `<button type="button" class="ibtn sm" id="ob-collapse" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Mostrar' : 'Esconder'} o painel do OB/FVG" title="${collapsed ? 'Mostrar' : 'Esconder'}">${collapsed ? '▴' : '▾'}</button>`;
  $('ob-tabs').innerHTML = TABS.map(([t, l]) => `<button type="button" role="tab" data-ob-tab="${t}" aria-selected="${t === tab}">${l}</button>`).join('');
  $('ob-tabs').hidden = collapsed; $('ob-body').hidden = collapsed;
  $('ob-notes').hidden = collapsed || !r || r.notes.length === 0;
  $('ob-notes').innerHTML = r ? r.notes.map((n) => `<p>${esc(n)}</p>`).join('') : '';
  $('ob-body').innerHTML = body();
  window.dispatchEvent(new Event('resize')); // o gráfico reajusta-se à altura que sobra
}

export function signalsCsv(r: ObFvgResult): string {
  const head = 'time_utc,signal,source,star,quality,score,close,entry,sl,tp,rr,plan_ok,has_ref,outcome_A,outcome_B';
  return [head, ...r.signals.map((s) => [new Date(s.t).toISOString(), s.name, s.source, s.star ? 1 : 0, s.quality, s.score, s.close, s.e, s.sl, s.tp, s.rr, s.planOk ? 1 : 0, s.hasRef ? 1 : 0, s.outcomeA, s.outcomeB ?? ''].join(','))].join('\n') + '\n';
}

export function initObfvgPanel(): void {
  ObFvgView.listeners.add((r, status, msg) => { last = { r, status, msg }; paint(); });
  const host = $('obfvg-panel');
  host.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>('[data-ob-tab]');
    if (b) { tab = b.dataset['obTab'] as Tab; save(); paint(); return; }
    if (t.closest('#ob-collapse')) { collapsed = !collapsed; save(); paint(); return; }
    if (t.closest('#ob-csv-sig') && last.r) {
      const url = URL.createObjectURL(new Blob([signalsCsv(last.r)], { type: 'text/csv' }));
      const a = document.createElement('a'); a.href = url; a.download = `obfvg_sinais_${last.r.timeframe}.csv`; a.click(); URL.revokeObjectURL(url);
    }
  });
}
