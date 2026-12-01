import type { StrategyResult } from '../../src/strategies/service.ts';
import { esc } from './format.ts';
import { ui } from './state.ts';
import { onStrategyResult, strategyDataUrl } from './strategies.ts';
import { renderPerformance, renderStrategyLegend, renderTrades } from './strategy-view.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Tab = 'perf' | 'trades' | 'leg';
const TABS: Array<[Tab, string]> = [['perf', 'Resumo'], ['trades', 'Operações'], ['leg', 'Legenda']];
const KEY = 'ctl.strategy.panel';

let tab: Tab = 'perf'; let collapsed = false;
let last: { id: string; r: StrategyResult | null; status: string; msg: string } = { id: '', r: null, status: 'idle', msg: '' };
try { const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { tab?: Tab; collapsed?: boolean }; if (s.tab && TABS.some(([t]) => t === s.tab)) tab = s.tab; collapsed = s.collapsed === true; } catch { /* armazenamento indisponível */ }
const save = (): void => { try { localStorage.setItem(KEY, JSON.stringify({ tab, collapsed })); } catch { /* ignora */ } };

export function tradesCsv(r: StrategyResult): string {
  const head = 'id,entry_utc,entry_price,exit_utc,exit_price,exit_reason,qty,entry_commission,exit_commission,gross,net,bars';
  return [head, ...r.trades.map((t) => [t.id, new Date(t.entryT).toISOString(), t.entryPrice, new Date(t.exitT).toISOString(), t.exitPrice, t.exitComment, t.qty, t.entryCommission, t.exitCommission, t.gross, t.net, t.bars].join(','))].join('\n') + '\n';
}

function body(): string {
  const { r, status, msg } = last;
  if (!r) return status === 'error' ? `<p class="ob-sub down">${esc(msg)}</p>` : '<p class="ob-sub">A calcular a estratégia sobre o histórico (a primeira vez pode demorar).</p>';
  switch (tab) {
    case 'perf': return renderPerformance(r, ui.pricePrec);
    case 'trades': return renderTrades(r, ui.pricePrec);
    case 'leg': return renderStrategyLegend(last.id);
  }
}

function paint(): void {
  const host = $('strat-panel');
  const show = last.status !== 'idle' || last.r !== null;
  host.hidden = !show;
  if (!show) return;
  const r = last.r;
  const meta = r ? `${esc(r.instrument)} · ${esc(r.timeframe)} · desde ${esc(new Date(r.range.from).toISOString().slice(0, 10))} · ${r.range.bars} velas${r.range.complete ? '' : ' (parcial)'} · ${esc(r.meta)}` : '';
  $('st-head').innerHTML = `<b>${esc(r?.strategy.name ?? 'Estratégia')}</b><span class="ob-meta">${meta}</span>` +
    `<span class="spacer"></span>${r ? `<button type="button" class="ob-btn" id="st-csv-trades">CSV operações</button><a class="ob-btn" href="${esc(strategyDataUrl(last.id, r))}" download="estrategia_${esc(r.timeframe)}.csv" title="Séries da janela de dados do Pine por vela">CSV barras</a>` : ''}` +
    `<button type="button" class="ibtn sm" id="st-collapse" aria-expanded="${!collapsed}" aria-label="${collapsed ? 'Mostrar' : 'Esconder'} o painel da estratégia" title="${collapsed ? 'Mostrar' : 'Esconder'}">${collapsed ? '▴' : '▾'}</button>`;
  $('st-tabs').innerHTML = TABS.map(([t, l]) => `<button type="button" role="tab" data-st-tab="${t}" aria-selected="${t === tab}">${l}</button>`).join('');
  $('st-tabs').hidden = collapsed; $('st-body').hidden = collapsed;
  const notes = r ? [...r.notes, ...(r.view['showWarn'] === false ? [] : r.warnings)] : [];
  $('st-notes').hidden = collapsed || notes.length === 0; $('st-notes').innerHTML = notes.map((n) => `<p>${esc(n)}</p>`).join('');
  $('st-body').innerHTML = body();
  window.dispatchEvent(new Event('resize')); // o gráfico reajusta-se à altura que sobra
}

export function initStrategyPanel(): void {
  onStrategyResult((id, r, status, msg) => { last = { id, r, status, msg }; paint(); });
  const host = $('strat-panel');
  host.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const b = t.closest<HTMLElement>('[data-st-tab]');
    if (b) { tab = b.dataset['stTab'] as Tab; save(); paint(); return; }
    if (t.closest('#st-collapse')) { collapsed = !collapsed; save(); paint(); return; }
    if (t.closest('#st-csv-trades') && last.r) {
      const url = URL.createObjectURL(new Blob([tradesCsv(last.r)], { type: 'text/csv' }));
      const a = document.createElement('a'); a.href = url; a.download = `estrategia_operacoes_${last.r.timeframe}.csv`; a.click(); URL.revokeObjectURL(url);
    }
  });
}
