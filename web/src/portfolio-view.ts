import type { PortfolioResult } from '../../src/strategies/portfolio-service.ts';
import { esc, fmt } from './format.ts';
import { DASH, cls, fin, money, nf, note, performanceSvg, px, qty8, returnPct, row, sign } from './strategy-view.ts';

/** Renders puros da simulação de carteira (HTML já escapado). */
const quoteOf = (r: PortfolioResult): string => { const q = (r.instruments[0] ?? '').split('/')[1]?.split(':')[0]; return q ?? 'USDT'; };
const day = (t: number): string => new Date(t).toISOString().slice(0, 10);
/** `binance:spot:BTC/USDT` → `BTC/USDT · Binance`; o título leva a chave inteira. */
export function assetLabel(key: string): string { const [ex, mt, ...rest] = key.split(':'); const sym = rest.join(':'); const pair = sym.split(':')[0]; return `${pair} · ${ex ? ex[0]!.toUpperCase() + ex.slice(1) : ''}${mt && mt !== 'spot' ? ` ${mt}` : ''}`; }
const asset = (key: string): string => `<span title="${esc(key)}">${esc(assetLabel(key))}</span>`;

/** Equity diária da carteira (SVG): linha, base no capital inicial. */
export function equityDaysSvg(days: PortfolioResult['days'], capital: number, w = 760, h = 150): string {
  if (days.length < 2) return '';
  const ys = days.map((d) => d.equity); const lo = Math.min(...ys, capital); const hi = Math.max(...ys, capital); const span = hi - lo || 1;
  const t0 = days[0]!.t; const tw = days[days.length - 1]!.t - t0 || 1; const L = 6; const Rm = 74; const T = 8; const B = 8;
  const X = (t: number): number => L + ((t - t0) / tw) * (w - L - Rm); const Y = (v: number): number => T + ((hi - v) / span) * (h - T - B);
  const line = days.map((d) => `${X(d.t).toFixed(1)},${Y(d.equity).toFixed(1)}`).join(' '); const base = Y(capital).toFixed(1);
  const last = days[days.length - 1]!;
  return `<svg class="st-perf" viewBox="0 0 ${w} ${h}" role="img" aria-label="Equity diária da carteira"><line x1="${L}" x2="${w - Rm}" y1="${base}" y2="${base}" class="st-zero"/><polyline points="${line}" fill="none" class="st-line"/>` +
    `<text x="${w - Rm + 8}" y="${(Y(last.equity) + 4).toFixed(1)}" class="st-tick">${esc(fmt(last.equity, 0))}</text></svg>`;
}

export function renderPfSummary(r: PortfolioResult): string {
  const s = r.summary; const q = esc(quoteOf(r)); const stat = (label: string, big: string, small = '', c = ''): string => `<div class="st-stat"><span>${esc(label)}</span><b class="${c}">${big}</b>${small ? `<em class="${c}">${small}</em>` : ''}</div>`;
  const stats = `<div class="st-stats">` +
    stat('PnL total', `${sign(s.netProfit)}${money(s.netProfit)} <small>${q}</small>`, `${sign(s.netProfitPct)}${nf(s.netProfitPct, 2)}%`, cls(s.netProfit)) + stat('Queda máxima', `${money(s.maxDrawdown)} <small>${q}</small>`, `${nf(s.maxDrawdownPct, 2)}%`) +
    stat('Operações rentáveis', fin(s.percentProfitable) ? `${nf(s.percentProfitable, 2)}%` : DASH, `${s.winners}/${s.totalTrades}`) + stat('Fator de lucro', s.profitFactor === null ? DASH : nf(s.profitFactor, 3)) + `</div>`;
  const bank = `<table>${row('Banca inicial → equity final', `${money(s.initialCapital)} → ${money(s.equity)} ${q}`)}${row('Posições máx. em simultâneo', `${r.stats.maxPositions} (de ${r.instruments.length} ativos)`)}` +
    `${row('Investido (média · máx.)', `${nf(r.stats.avgInvestedPct, 1)}% · ${nf(r.stats.maxInvestedPct, 1)}% da equity`)}` +
    `${row('Entradas recusadas', r.rejections.length === 0 ? 'nenhuma' : Object.entries(r.rejectionsByReason).map(([k, v]) => `${v} ${esc(k)}`).join(' · '), r.rejections.length ? 'down' : '')}${row('Comissões pagas', `${money(r.stats.commissionsPaid)} ${q}`)}${Number(r.params['leverage'] ?? 1) > 1 || r.stats.interestPaid > 0 ? row(`${esc(String(r.params['market'] ?? 'Spot'))} · alavancagem`, `${nf(Number(r.params['leverage'] ?? 1), 1)}× · ${r.params['market'] === 'Perpétuos' ? 'funding' : 'juro'} pago ${money(r.stats.interestPaid)} ${q} · liquidações ${r.stats.liquidations}`, r.stats.liquidations ? 'down' : '') : ''}` +
    `${row('Período', `${day(r.range.from)} a ${day(r.range.to)} · ${r.range.days} dias`)}</table>`;
  const ruin = r.ruin ? `<div class="pf-ruin" role="alert"><b>A banca rebentou</b> em ${esc(day(r.ruin.t))}: a equity chegou a ${esc(money(r.ruin.equity))} ${q} e a simulação terminou nesse dia (as posições que restavam foram liquidadas).</div>` : '';
  const notes = r.notes.length ? r.notes.map((n) => note(n)).join('') : '';
  const perf = r.trades.length ? `<h3 class="ob-h">Performance <span>PnL acumulado ${sign(s.netProfit)}${money(s.netProfit)} ${q}</span></h3>${performanceSvg(r)}` : '<p class="ob-sub">Ainda sem operações fechadas.</p>';
  return ruin + stats + bank + perf + `<h3 class="ob-h">Equity da carteira <span>saldo livre + posições ao fecho</span></h3>${equityDaysSvg(r.days, s.initialCapital)}` + notes +
    note(`${esc(r.strategy.name)} · ${esc(r.timeframe)}. Simulação sobre velas fechadas, com um só saldo para todos os ativos: o lucro realizado volta ao saldo e conta para dimensionar as entradas seguintes. As ordens executam-se na abertura da vela seguinte ao sinal. Não é execução real nem aconselhamento; nada é enviado. Uma lista escolhida hoje tem enviesamento de sobrevivência.`);
}

/** Lista de operações da carteira (como no TradingView, com o ativo): saída por cima da entrada, a mais recente primeiro. */
export function renderPfTrades(r: PortfolioResult, max = 400): string {
  const q = esc(quoteOf(r));
  const trade = (t: PortfolioResult['trades'][number], n: number): string => {
    const c = cls(t.net); const val = t.entryPrice * t.qty; const rp = returnPct(t);
    return `<tbody class="st-trade"><tr><td class="st-n" rowspan="2"><b>${n}</b> ${asset(t.asset)}</td><td>Saída <small>${esc(t.exitComment)}</small></td><td>${esc(day(t.exitT))}</td><td>${px(t.exitPrice, 2)}</td>` +
      `<td class="st-size" rowspan="2">${qty8(t.qty)}<small>${money(val)} ${q}</small></td><td class="${c}" rowspan="2">${sign(t.net)}${money(t.net)} <small>${q}</small></td><td class="${c}" rowspan="2">${sign(rp)}${nf(rp, 2)}%</td></tr>` +
      `<tr><td>Entrada <small>${esc(t.entryComment)}</small></td><td>${esc(day(t.entryT))}</td><td>${px(t.entryPrice, 2)}</td></tr></tbody>`;
  };
  const rows = r.trades.map((t, i) => trade(t, i + 1)).slice(-max).reverse().join('');
  return `<div class="ob-scroll st-list"><table class="st-trades"><thead><tr><th>Operação · ativo</th><th>Tipo</th><th>Data</th><th>Preço</th><th>Tamanho</th><th>Lucro líquido</th><th>Retorno</th></tr></thead>${rows}</table></div>` +
    note(`${r.trades.length} operações fechadas, ordenadas pela data de saída; os preços usam a precisão do ativo. Retorno = lucro líquido sobre o valor da entrada mais a comissão de entrada.`);
}

export function renderPfAssets(r: PortfolioResult): string {
  const rows = [...r.assets].sort((a, b) => b.netProfit - a.netProfit).map((a) => `<tr><td>${asset(a.key)}</td><td>${a.trades}</td><td>${a.trades ? nf((100 * a.wins) / a.trades, 0) + '%' : DASH}</td><td class="${cls(a.netProfit)}">${sign(a.netProfit)}${money(a.netProfit)}</td><td>${r.signalLabels.map(([k, l]) => `${a.signals[k] ?? 0} ${esc(l)}`).join(' · ')}</td><td>${a.rejected || DASH}</td><td>${a.open ? 'aberta' : DASH}</td><td>${esc(day(a.from))}</td></tr>`).join('');
  return `<div class="ob-scroll st-list"><table class="st-trades"><thead><tr><th>Ativo</th><th>Operações</th><th>Rentáveis</th><th>Lucro líquido</th><th>Sinais</th><th>Recusadas</th><th>Posição</th><th>Dados desde</th></tr></thead><tbody>${rows}</tbody></table></div>` +
    note('Lucro líquido por ativo (soma das operações fechadas). «Sinais» conta os sinais de cada tipo gerados, tenham ou não entrado (uma posição aberta, a falta de saldo ou um limite podem impedir a entrada).');
}

export function renderPfBank(r: PortfolioResult): string {
  const q = esc(quoteOf(r));
  const open = r.open.length ? `<h3 class="ob-h">Posições abertas</h3><table class="st-trades"><thead><tr><th>Ativo</th><th>Sinal</th><th>Entrada</th><th>Preço</th><th>Tamanho</th><th>Lucro aberto</th></tr></thead><tbody>${r.open.map((o) => `<tr><td>${asset(o.asset)}</td><td>${esc(o.entryComment)}</td><td>${esc(day(o.entryT))}</td><td>${px(o.entryPrice, 2)}</td><td>${qty8(o.qty)} <small>${money(o.value)} ${q}</small></td><td class="${cls(o.unrealized)}">${sign(o.unrealized)}${money(o.unrealized)}</td></tr>`).join('')}</tbody></table>` : '<p class="ob-sub">Sem posições abertas.</p>';
  const pend = r.pending.length ? `<h3 class="ob-h">Ordens para a próxima abertura</h3><table class="st-trades"><tbody>${r.pending.map((x) => `<tr><td>${asset(x.asset)}</td><td>${esc(x.label === 'EXIT' ? 'VENDA a mercado (saída)' : 'COMPRA a mercado')}</td><td>${qty8(x.qty)}</td></tr>`).join('')}</tbody></table>` : '';
  const rej = r.rejections.length
    ? `<h3 class="ob-h">Entradas recusadas <span>${r.rejections.length}</span></h3><div class="ob-scroll st-list"><table class="st-trades"><thead><tr><th>Dia</th><th>Ativo</th><th>Tamanho</th><th>Custo</th><th>Motivo</th></tr></thead><tbody>${[...r.rejections].reverse().slice(0, 300).map((x) => `<tr><td>${esc(day(x.t))}</td><td>${asset(x.asset)}</td><td>${qty8(x.qty)}</td><td>${money(x.cost)} ${q}</td><td class="down">${esc(x.reason)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="ob-sub">Nenhuma entrada foi recusada: houve sempre saldo (e os limites, se ligados, não foram atingidos).</p>';
  return open + pend + rej + note('Uma entrada é recusada à abertura do dia seguinte ao sinal quando o saldo livre não chega para o custo (preço × quantidade + comissão) ou quando passaria um limite opcional de posições ou de exposição.');
}

const LEGEND_BY_STRATEGY: Record<string, string> = {
  galaxylevel_r24: 'Galaxylevel r24: BUY ★ / ★★ só no diário, com o BTC de contexto; entra com a percentagem (ou a stake fixa) escolhida, sai às 20 velas (40 se a posição se prolongou); sem stop-loss; uma posição por ativo; <b>BUY ★ e BUY ★★ têm a mesma prioridade</b>.',
  obfvg_saidas: 'OB/FVG · SAÍDAS CONSOLIDADAS: cada SUPER BUY confirmado abre um lote de stake fixa (comissão incluída) na abertura seguinte; stop, TP (50 % no TP ou sem parcial), break-even depois do TP e saída ao 2.º fecho abaixo da EMA rápida; vários lotes por ativo; o SUPER SELL não fecha lotes. Cada ativo carrega também o timeframe superior e o inferior do indicador (a 1.ª corrida é lenta).',
};
export function renderPfLegend(strategyId = 'galaxylevel_r24'): string {
  return `<table class="ob-leg"><tr><td>Um <b>único saldo</b> para todos os ativos: cada entrada é paga por ele e a equity da carteira é o saldo livre + as posições ao preço de fecho. O lucro realizado volta ao saldo e conta para as entradas seguintes (quando o tamanho é uma % da equity).</td></tr>` +
    `<tr><td>Período: a banca começa no «Início do período» (nenhuma entrada antes; os indicadores aquecem com o histórico anterior) e a simulação pára no fecho do «Fim do período»: o que ficar aberto marca-se a esse fecho, não se vende. Vela a vela: à abertura executam-se as ordens do fecho anterior (primeiro as vendas, que libertam saldo, depois as compras, pela ordem da lista); depois os stops e alvos dentro da vela; depois a carteira é marcada ao fecho e o script corre em cada ativo.</td></tr>` +
    `<tr><td class="sell">Sem saldo à abertura (ou acima dos limites opcionais) a entrada é recusada e fica registada em «Banca». Spot não tem alavancagem. Em Futuros e Perpétuos cada entrada usa só a margem (nocional ÷ alavancagem); em margem cruzada liquida-se tudo ao fecho se a equity cair abaixo de metade da margem inicial, em isolada cada posição responde pela sua; os perpétuos pagam funding e nos futuros as posições liquidam-se ao último fecho do contrato. Limites: exposição global e por ativo (% da equity) e reserva mínima de saldo livre.</td></tr>` +
    `<tr><td>${LEGEND_BY_STRATEGY[strategyId] ?? ''}</td></tr></table>`;
}
