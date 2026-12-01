import type { ObFvgResult, SignalOut } from '../../src/indicators/obfvg/service.ts';
import type { PanelSnapshot } from '../../src/indicators/obfvg/snapshot.ts';
import { esc, fmt, fmtFixed, isoMin } from './format.ts';

/** Renders puros do painel do OB/FVG: Carteira, Sinais e Legenda (devolvem HTML já escapado). `null` = desconhecido ⇒ «—». */
const DASH = '—';
const fin = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
const nf = (x: number, d: number): string => x.toFixed(d).replace('.', ',');
const money = (x: number | null | undefined, signed = false): string => (fin(x) ? `${signed && x > 0 ? '+' : ''}${fmt(x, 2)}` : DASH);
const px = (x: number | null | undefined, prec: number): string => (fin(x) ? fmtFixed(x, prec) : DASH);
const row = (a: string, b: string, cls = ''): string => `<tr><th scope="row">${esc(a)}</th><td class="${cls}">${b}</td></tr>`;
const note = (t: string): string => `<p class="ob-note">${esc(t)}</p>`;
const cls = (n: number | null | undefined): string => (!fin(n) || n === 0 ? '' : n > 0 ? 'up' : 'down');

export function renderPortfolio(p: PanelSnapshot, quote: string): string {
  const l = p.portfolio.lots; const s = p.portfolio.sim;
  const lots = l.enabled
    ? `<table>${row('Acerto · ganhos/perdas', `${l.winRate === null ? DASH : nf(l.winRate, 1) + '%'} · ${l.wins} / ${l.losses}`)}${row('Banca / stake', `${fmt(l.bank, 2)} / ${fmt(l.budget, 2)} ${esc(quote)}`)}` +
      `${row('Património', `${money(l.equity)} ${esc(quote)}`)}${row('Lucro líquido', `${money(l.pnl, true)} (${money(l.pnlPct, true)}%)`, cls(l.pnl))}` +
      `${row('Realizado / em aberto', `${money(l.realized, true)} / ${money(l.openPnl, true)}`)}${row('Lotes / caixa', `${l.openLots} · ${money(l.cash)} ${esc(quote)}`)}` +
      `${row('DD máx. / taxas', `${nf(l.maxDD, 2)}% / ${money(l.fees)} ${esc(quote)}`)}${row('Cenário · rejeitados', `${esc(l.mode)} · ${l.rejected}`)}</table>`
    : '<p class="ob-sub">Gestão por lotes desligada.</p>';
  const dir = (d: number): string => (d === 1 ? 'long' : d === -1 ? 'short' : 'fora');
  const sim = s.from === null ? DASH : isoMin(s.from).slice(0, 10);
  return `<h3 class="ob-h">Saídas consolidadas (gestão long por lotes)</h3>${lots}` +
    `<h3 class="ob-h">Simulação de nocional ${fmt(s.eur, 0)} ${esc(quote)}/ordem · desde ${esc(sim)}</h3><table>${row('Modo A · sempre no mercado', `${money(s.A.total, true)} · ${s.A.trades} · ${dir(s.A.dir)}`, cls(s.A.total))}${row(`Modo B · sai a +${nf(s.pct, 0)}%`, `${money(s.B.total, true)} · ${s.B.trades} · ${dir(s.B.dir)}`, cls(s.B.total))}</table>` +
    note(`Simulação por OHLC, sem saldo real; comissão ${nf(s.fee, 3)}% por lado na simulação A/B. Todo o histórico carregado (ver «desde»).`);
}

const OUT_LABEL: Record<string, string> = { W: 'TP', L: 'SL', U: 'ambíguo', X: 'expirado', open: 'aberto', NF: 'não preenchido' };
export function renderSignals(r: ObFvgResult, prec: number, max = 200): string {
  const rows = r.signals.slice(-max).reverse().map((s: SignalOut) => `<tr class="${s.dir === 1 ? 'up' : 'down'}" data-t="${s.t}"><td>${esc(isoMin(s.t))}</td><td>${esc(s.name)}${s.star ? ' ★' : ''}${s.source ? ` <span>${esc(s.source)}</span>` : ''}</td><td>${s.quality}</td><td>${s.score}</td><td>${px(s.e, prec)}</td><td>${px(s.sl, prec)}</td><td>${px(s.tp, prec)}</td><td>${fin(s.rr) ? nf(s.rr, 2) : DASH}</td><td>${esc(OUT_LABEL[s.outcomeA] ?? s.outcomeA)}</td><td>${s.outcomeB ? esc(OUT_LABEL[s.outcomeB] ?? s.outcomeB) : DASH}</td></tr>`).join('');
  return `<div class="ob-scroll"><table class="ob-t ob-sig"><thead><tr><th>UTC</th><th>Sinal</th><th title="Qualidade 0–100">Q</th><th title="Confluências">Score</th><th>Entrada</th><th>SL</th><th>TP</th><th>R:R</th><th title="Entrada ao fecho do sinal, alvo antes do stop">Resultado (fecho)</th><th title="Ordem limitada na zona (entrada afinada)">Resultado (limite)</th></tr></thead><tbody>${rows}</tbody></table></div>` +
    note(`${r.signals.length} sinais no histórico (${r.range.bars} velas). Q = qualidade 0–100 e Score = confluências; nenhum é probabilidade. Resultado (fecho): TP = o preço chegou a +${nf(r.panel.efficacy.trackTargetR, 2)}R antes do stop (−1R) nas ${r.panel.efficacy.trackBars} velas seguintes; SL = tocou primeiro no stop; ambíguo = os dois na mesma vela; expirado = nenhum. Resultado (limite): o mesmo com ordem limitada na zona (${r.panel.efficacy.fillBars} velas para preencher). Simulação, não execução.`);
}

export function renderLegend(sbRefTfOnly: boolean): string {
  return `<table class="ob-leg"><tr><td class="buy">💥 SUPER BUY · 🚀 SUPER BUY ★ = refinado (rompimento: acima das EMAs + RSI&lt;60 · fundo: clímax cfm após queda${sbRefTfOnly ? ', 1H–4H' : ''})</td></tr>` +
    `<tr><td class="sell">💥 SUPER SELL = topo estrutural (partiu o mínimo) · benchmark separado do TP</td></tr>` +
    `<tr><td>E (entrada) · SL · TP: linhas do último sinal (parâmetro «Desenhar SL e TP»)</td></tr>` +
    `<tr><td>SAIDA SL · TP 50% · SAIDA EMA: marcas da gestão de lotes</td></tr></table>`;
}
