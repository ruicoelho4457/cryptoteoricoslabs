import type { StrategyResult, TradeOut } from '../../src/strategies/service.ts';
import { esc, fmt, fmtFixed, isoMin } from './format.ts';

/** Renders puros do painel da estratégia (devolvem HTML já escapado). `null`/NaN = desconhecido ⇒ «—». */
export const DASH = '—';
export const fin = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x);
export const nf = (x: number, d: number): string => x.toFixed(d).replace('.', ',');
export const money = (x: number | null | undefined, signed = false): string => (fin(x) ? `${signed && x > 0 ? '+' : ''}${fmt(x, 2)}` : DASH);
export const px = (x: number | null | undefined, prec: number): string => (fin(x) ? fmtFixed(x, prec) : DASH);
export const cls = (n: number | null | undefined): string => (!fin(n) || n === 0 ? '' : n > 0 ? 'up' : 'down');
export const row = (a: string, b: string, c = ''): string => `<tr><th scope="row">${esc(a)}</th><td class="${c}">${b}</td></tr>`;
export const note = (t: string): string => `<p class="ob-note">${esc(t)}</p>`;
const quoteOf = (r: StrategyResult): string => r.instrument.split('/')[1]?.split(':')[0] ?? 'USDT';

export const qty8 = (x: number): string => nf(x, 8).replace(/0+$/, '').replace(/,$/, '');
/** Retorno de uma operação como no TradingView: lucro líquido sobre o valor da entrada mais a comissão de entrada. */
export const returnPct = (t: { net: number; entryPrice: number; qty: number; entryCommission: number }): number => (100 * t.net) / (t.entryPrice * t.qty + t.entryCommission);
const intraday = (r: StrategyResult): boolean => /^\d+[smh]$/.test(r.timeframe);
const when = (r: StrategyResult, t: number): string => (intraday(r) ? isoMin(t) : isoMin(t).slice(0, 10));
export const sign = (x: number): string => (x > 0 ? '+' : '');

/** Passo «redondo» (1, 2, 5 × 10ⁿ) para o eixo do gráfico. */
function niceStep(range: number, ticks: number): number { const raw = range / ticks; const pow = 10 ** Math.floor(Math.log10(raw)); const f = raw / pow; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow; }

/**
 * PnL acumulado das operações fechadas (SVG, como o «Performance» do TradingView): uma linha com um ponto por operação (verde ≥ 0, vermelho < 0),
 * área até ao zero, eixo à direita e o valor final num rótulo. Só números do servidor, nunca texto livre.
 */
export function performanceSvg(r: { trades: ReadonlyArray<{ net: number }> }, w = 760, h = 230): string {
  if (r.trades.length === 0) return '';
  let c = 0; const cum = r.trades.map((t) => (c += t.net)); const pts = [0, ...cum];
  const lo = Math.min(0, ...cum); const hi = Math.max(0, ...cum); const range = hi - lo || 1;
  const step = niceStep(range, 5); const yMin = Math.floor(lo / step) * step; const yMax = Math.ceil(hi / step) * step;
  const L = 6; const Rm = 74; const T = 14; const B = 10; const X = (i: number): number => L + (i / (pts.length - 1 || 1)) * (w - L - Rm); const Y = (v: number): number => T + ((yMax - v) / (yMax - yMin || 1)) * (h - T - B);
  const ticks: number[] = []; for (let v = yMin; v <= yMax + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  const line = pts.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
  const area = `${X(0).toFixed(1)},${Y(0).toFixed(1)} ${line} ${X(pts.length - 1).toFixed(1)},${Y(0).toFixed(1)}`;
  const grid = ticks.map((v) => `<line x1="${L}" x2="${w - Rm}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="${v === 0 ? 'st-zero' : 'st-grid'}"/><text x="${w - Rm + 8}" y="${(Y(v) + 4).toFixed(1)}" class="st-tick">${esc(fmt(v, step < 1 ? 2 : 0))}</text>`).join('');
  const dots = cum.map((v, i) => `<circle cx="${X(i + 1).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="3.4" class="${v >= 0 ? 'st-dot-up' : 'st-dot-dn'}"/>`).join('');
  const last = cum[cum.length - 1]!; const ly = Y(last);
  return `<svg class="st-perf" viewBox="0 0 ${w} ${h}" role="img" aria-label="PnL acumulado das operações fechadas">${grid}<polygon points="${area}" class="st-area"/><polyline points="${line}" fill="none" class="st-line"/>${dots}` +
    `<rect x="${w - Rm + 4}" y="${(ly - 10).toFixed(1)}" width="${Rm - 8}" height="20" rx="3" class="${last >= 0 ? 'st-badge-up' : 'st-badge-dn'}"/><text x="${w - Rm / 2}" y="${(ly + 4).toFixed(1)}" class="st-badge-t" text-anchor="middle">${esc(fmt(last, 2))}</text></svg>`;
}

/** Resumo: os quatro números-chave e o gráfico do PnL acumulado; o resto das estatísticas fica recolhido. */
export function renderPerformance(r: StrategyResult, prec: number): string {
  const s = r.summary; const q = esc(quoteOf(r));
  const stat = (label: string, big: string, small = '', c = ''): string => `<div class="st-stat"><span>${esc(label)}</span><b class="${c}">${big}</b>${small ? `<em class="${c}">${small}</em>` : ''}</div>`;
  const statsHtml = `<div class="st-stats">` +
    stat('PnL total', `${sign(s.netProfit)}${money(s.netProfit)} <small>${q}</small>`, `${sign(s.netProfitPct)}${nf(s.netProfitPct, 2)}%`, cls(s.netProfit)) +
    stat('Queda máxima', `${money(s.maxDrawdown)} <small>${q}</small>`, `${nf(s.maxDrawdownPct, 2)}%`) +
    stat('Operações rentáveis', fin(s.percentProfitable) ? `${nf(s.percentProfitable, 2)}%` : DASH, `${s.winners}/${s.totalTrades}`) +
    stat('Fator de lucro', s.profitFactor === null ? DASH : nf(s.profitFactor, 3)) + `</div>`;
  const status: string[] = [];
  if (r.open) status.push(`Posição aberta (${esc(r.open.entryComment)}): ${qty8(r.open.qty)} a ${px(r.open.entryPrice, prec)} · ${sign(r.open.unrealized)}${money(r.open.unrealized)} ${q}${r.open.stop !== null ? ` · stop ${px(r.open.stop, prec)}` : ''}`);
  if (r.pending.buy) status.push(`Ordem pendente: COMPRA a mercado (${esc(r.pending.buy.label)}) na abertura da próxima vela, ${qty8(r.pending.buy.qty)} (≈ ${money(r.pending.buy.cash)} ${q})`);
  if (r.pending.sell) status.push(`Ordem pendente: VENDA a mercado na abertura da próxima vela (${esc(r.pending.sell.label)})`);
  const statusHtml = status.length ? `<p class="st-status">${status.join('<br>')}</p>` : '';
  const ind = r.indicators.map((x) => `${x.label} ${fin(x.value) ? nf(x.value, x.digits) : DASH}`).join(' · ');
  const more = `<table>${row('Lucro bruto / perda bruta', `${money(s.grossProfit)} / ${money(s.grossLoss)} ${q}`)}${row('Média por operação', `${money(s.avgTrade, true)} ${q}`, cls(s.avgTrade))}` +
    `${row('Média ganho / perda', `${money(s.avgWin, true)} / ${money(s.avgLoss, true)} ${q}${s.ratioAvgWinLoss === null ? '' : ` · rácio ${nf(s.ratioAvgWinLoss, 2)}`}`)}${row('Maior ganho / maior perda', `${money(s.largestWin, true)} / ${money(s.largestLoss, true)} ${q}`)}` +
    `${row('Duração média', s.avgBarsInTrade === null ? DASH : `${nf(s.avgBarsInTrade, 1)} velas`)}${row('Comissões pagas', `${money(s.commissionsPaid)} ${q}`)}${row('Equity · lucro aberto', `${money(s.equity)} ${q} · ${money(s.openProfit, true)}`)}` +
    `${row('Buy & hold no período', s.buyAndHoldPct === null ? DASH : `${sign(s.buyAndHoldPct)}${nf(s.buyAndHoldPct, 2)}%`, cls(s.buyAndHoldPct))}${row('Indicadores (última vela)', esc(ind) || DASH)}</table>`;
  const chart = r.trades.length ? `<h3 class="ob-h">Performance <span>PnL acumulado ${sign(s.netProfit)}${money(s.netProfit)} ${q}</span></h3>${performanceSvg(r)}` : '<p class="ob-sub">Ainda sem operações fechadas.</p>';
  return statsHtml + statusHtml + chart + `<details class="ob-det"><summary>Mais estatísticas</summary>${more}</details>` +
    note(`Simulação sobre velas fechadas, ${nf(s.initialCapital, 0)} ${quoteOf(r)} de capital, comissão e derrapagem das propriedades da estratégia; as ordens executam-se na abertura da vela seguinte ao sinal. Não é execução real nem aconselhamento; nada é enviado.`);
}

/** Lista de operações como no TradingView: cada operação em duas linhas (saída por cima da entrada), a mais recente primeiro. */
export function renderTrades(r: StrategyResult, prec: number, max = 300): string {
  const q = esc(quoteOf(r));
  const trade = (t: TradeOut): string => {
    const c = cls(t.net); const val = t.entryPrice * t.qty;
    return `<tbody class="st-trade"><tr><td class="st-n" rowspan="2"><b>${t.id}</b> <span class="st-long">${t.dir === 'short' ? 'Venda' : 'Compra'}</span></td><td>Saída <small>${esc(t.exitComment)}</small></td><td title="${esc(t.exitAlert)}">${esc(when(r, t.exitT))}</td><td>${px(t.exitPrice, prec)} <small>${q}</small></td>` +
      `<td class="st-size" rowspan="2">${qty8(t.qty)}<small>${money(val)} ${q}</small></td><td class="${c}" rowspan="2">${sign(t.net)}${money(t.net)} <small>${q}</small></td><td class="${c}" rowspan="2">${sign(returnPct(t))}${nf(returnPct(t), 2)}%</td></tr>` +
      `<tr><td>Entrada <small>${esc(t.entryComment)}</small></td><td title="${esc(t.entryAlert)}">${esc(when(r, t.entryT))}</td><td>${px(t.entryPrice, prec)} <small>${q}</small></td></tr></tbody>`;
  };
  const o = r.open;
  const openRow = o ? `<tbody class="st-trade"><tr><td class="st-n" rowspan="2"><b>${r.trades.length + 1}</b> <span class="st-long">Compra</span></td><td>Saída</td><td>Aberta</td><td>${DASH}</td><td class="st-size" rowspan="2">${qty8(o.qty)}<small>${money(o.entryPrice * o.qty)} ${q}</small></td><td class="${cls(o.unrealized)}" rowspan="2">${sign(o.unrealized)}${money(o.unrealized)} <small>${q}</small></td><td rowspan="2">${DASH}</td></tr>` +
    `<tr><td>Entrada <small>${esc(o.entryComment)}</small></td><td>${esc(when(r, o.entryT))}</td><td>${px(o.entryPrice, prec)} <small>${q}</small></td></tr></tbody>` : '';
  const rows = r.trades.slice(-max).reverse().map(trade).join('');
  return `<div class="ob-scroll st-list"><table class="st-trades"><thead><tr><th>Operação</th><th>Tipo</th><th>Data</th><th>Preço</th><th>Tamanho</th><th>Lucro líquido</th><th>Retorno</th></tr></thead>${openRow}${rows}</table></div>` +
    note(`${r.trades.length} operações fechadas${o ? ' e 1 aberta' : ''}. Retorno = lucro líquido sobre o valor da entrada mais a comissão de entrada.`);
}

export function renderStrategyLegend(id = 'galaxylevel_r24'): string {
  if (id === 'galaxylevel_r24') {
    return `<table class="ob-leg"><tr><td class="buy"><b>BUY ★</b> (verde) e <b>BUY ★★</b> (verde-azulado): vela em que o sinal fechou. A ordem executa-se na abertura da vela seguinte com 3,75 % / 1,875 % do capital (parâmetros).</td></tr>` +
      `<tr><td><b>HOLD</b> (azul): às 20 velas a posição prolongou-se (máximo ≥ entrada + 3 ATR, fecho ≥ entrada + 1,5 ATR e ≥ EMA21): mantém-se até às 40. <b>EXIT</b> (vermelho): saída às 20 velas, ou às 40 se se prolongou, executada na abertura seguinte.</td></tr>` +
      `<tr><td class="sell">▲ verde / ▼ vermelho: execução simulada ao preço da abertura (comissão 0,20 %, sem derrapagem); o texto é o motivo. Não há stop-loss: só a saída temporal.</td></tr>` +
      `<tr><td>Linhas: EMA21 (amarela), EMA72 (laranja), EMA200 (cinzenta). Os sinais só existem no gráfico diário (1D); o BTC é o contexto (tem de ter velas do mesmo timeframe).</td></tr></table>`;
  }
  return `<table class="ob-leg"><tr><td class="buy"><b>SUPER BUY</b> (verde; <b>★</b> dourado = refinado): vela em que o sinal fechou. Cada um abre um lote na abertura da vela seguinte (stake e comissão dos parâmetros). <b>SUPER SELL</b> (magenta) é só informação: não fecha lotes.</td></tr>` +
    `<tr><td class="sell">Marcas laranja: <b>SAÍDA SL</b> (stop, ou break-even depois do TP), <b>TP 50%</b> (parcial, cenário 1) e <b>SAÍDA EMA</b> (2.º fecho abaixo da EMA rápida, executada na abertura seguinte).</td></tr>` +
    `<tr><td>Linhas: EMA rápida (verde-azulada) e EMA lenta (vermelha). Fundo verde/vermelho: regime de expansão de alta/baixa. Uma «operação» é um lote; vários lotes podem estar abertos ao mesmo tempo.</td></tr></table>`;
}
