import { describe, expect, it } from 'vitest';
import { GL_DEFAULTS } from '../../src/strategies/galaxylevel-r24/params.ts';
import { simulatePortfolio } from '../../src/strategies/galaxylevel-r24/portfolio.ts';
import type { PortfolioResult } from '../../src/strategies/portfolio-service.ts';
import { assetLabel, equityDaysSvg, renderPfAssets, renderPfBank, renderPfLegend, renderPfSummary, renderPfTrades } from '../../web/src/portfolio-view.ts';
import { portfolioQuery } from '../../web/src/portfolio.ts';
import { loadKlines } from '../unit/obfvg/fixtures.ts';

const btc = loadKlines('1d', 'BTCUSDT'); const eth = loadKlines('1d', 'ETHUSDT');
const A = 'binance:spot:BTC/USDT'; const B = 'binance:spot:ETH/USDT';
const shifted = btc.map((b) => ({ ...b, t: b.t + 7 * 86_400_000 }));   // o mesmo ativo desfasado: sinais noutros dias, para haver posições em simultâneo
const out = simulatePortfolio([{ key: A, ticker: 'BTCUSDT', bars: btc, tick: 0.01, amountStep: 0.00001 }, { key: B, ticker: 'ETHUSDT', bars: eth, tick: 0.01, amountStep: 0.00001 }, { key: 'binance:spot:SOL/USDT', ticker: 'SOLUSDT', bars: shifted, tick: 0.01, amountStep: 0.00001 }], btc, { ...GL_DEFAULTS, pesoEstrela: 90, pesoRutura: 90, maxPositions: 0, maxInvestedPct: 0 });
const byReason: Record<string, number> = {}; for (const r of out.rejections) byReason[r.reason] = (byReason[r.reason] ?? 0) + 1;
const res: PortfolioResult = { strategy: { id: 'galaxylevel_r24', name: 'G', version: 'r24' }, timeframe: '1d', period: { from: 0, to: 1 }, signalLabels: [['star', 'BUY ★'], ['rutura', 'BUY ★★']], instruments: [A, B, 'binance:spot:SOL/USDT'], params: {}, range: { from: out.days[0]!.t, to: out.days.at(-1)!.t, days: out.days.length }, summary: out.summary,
  trades: out.trades.map((t) => ({ ...t, exitReason: 'x' })), assets: out.assets, rejections: out.rejections, rejectionsByReason: byReason, days: out.days, open: out.open, pending: out.pending,
  stats: { maxPositions: out.maxPositions, avgInvestedPct: out.avgInvestedPct, maxInvestedPct: out.maxInvestedPct, commissionsPaid: out.commissionsPaid, interestPaid: out.interestPaid, liquidations: out.liquidations }, notes: ['Nota <b>x</b>'], ruin: out.ruin, computedAt: 1 };

describe('Carteira · renders', () => {
  it('Resumo: os quatro números-chave, os dados da banca, os gráficos e a nota escapada', () => {
    const h = renderPfSummary(res).replace(/[  ]/g, ' ');
    for (const t of ['PnL total', 'Queda máxima', 'Operações rentáveis', 'Fator de lucro', 'Posições máx. em simultâneo', 'Investido (média · máx.)', 'Entradas recusadas', 'Comissões pagas', 'Equity da carteira', '<svg class="st-perf"', 'um só saldo']) expect(h, t).toContain(t);
    expect(h).toContain('Nota &lt;b&gt;x&lt;/b&gt;'); expect(h).not.toMatch(/NaN|undefined/); expect(res.rejections.length).toBeGreaterThan(0); expect(h).toContain('sem saldo');
  });
  it('Operações: a coluna do ativo com a chave no title, ordem pela saída, duas linhas por operação', () => {
    const h = renderPfTrades(res); expect(h).toContain('title="binance:spot:ETH/USDT"'); expect(h).toContain('ETH/USDT · Binance');
    expect((h.match(/<tbody class="st-trade">/g) ?? []).length).toBe(res.trades.length); expect(h).not.toMatch(/NaN/); expect(h).toContain('rowspan="2"');
  });
  it('Ativos: uma linha por ativo, com sinais e recusas; soma das operações igual ao total', () => {
    const h = renderPfAssets(res); expect(h).toContain('BTC/USDT · Binance'); expect(h).toContain('★★'); expect(h).not.toMatch(/NaN/);
    expect(res.assets.reduce((a, x) => a + x.trades, 0)).toBe(res.trades.length);
  });
  it('Banca: recusas com o motivo, posições abertas e ordens pendentes', () => {
    const h = renderPfBank(res); expect(h).toContain('Entradas recusadas'); expect(h).toContain('sem saldo'); expect(h).not.toMatch(/NaN/);
    const e = renderPfBank({ ...res, rejections: [], open: [], pending: [] }); expect(e).toContain('Nenhuma entrada foi recusada'); expect(e).toContain('Sem posições abertas');
  });
  it('equity diária (SVG) e legenda com a regra do saldo e a prioridade igual', () => {
    const s = equityDaysSvg(res.days, 10000); expect(s).toContain('<polyline'); expect(s).not.toMatch(/NaN/); expect(equityDaysSvg([], 10000)).toBe('');
    const l = renderPfLegend(); expect(l).toContain('único saldo'); expect(l).toContain('mesma prioridade'); expect(l).toContain('conta para as entradas seguintes');
  });
  it('assetLabel e o pedido só levam o que difere do padrão', () => {
    expect(assetLabel('binance:swap:BTC/USDT:USDT')).toBe('BTC/USDT · Binance swap'); expect(assetLabel(A)).toBe('BTC/USDT · Binance');
    const q = new URLSearchParams(portfolioQuery([A, B], { initialCapital: 10000, maxPositions: 5, pesoEstrela: 3.75 }).split('?')[1]);
    expect(JSON.parse(q.get('instruments')!)).toEqual([A, B]); expect(JSON.parse(q.get('params')!)).toEqual({ maxPositions: 5 }); expect(q.get('strategy')).toBe('galaxylevel_r24');
    expect(new URLSearchParams(portfolioQuery([A], {}).split('?')[1]).get('params')).toBeNull();
  });
  it('a carteira herda da configuração da estratégia os parâmetros que não mostra (só os que diferem do padrão) e o diálogo não os mostra', () => {
    const q = new URLSearchParams(portfolioQuery([A], { initialCapital: 10000 }, 'obfvg_saidas', '1d', { minQuality: 70, useHTF: false }).split('?')[1]);
    expect(q.get('strategy')).toBe('obfvg_saidas'); expect(q.get('timeframe')).toBe('1d'); expect(JSON.parse(q.get('params')!)).toEqual({ minQuality: 70, useHTF: false });
  });
  it('banca rebentada: aviso em destaque com a data e a equity; sem rebentar, sem aviso', () => {
    expect(renderPfSummary(res)).not.toContain('pf-ruin');
    const h = renderPfSummary({ ...res, ruin: { t: Date.UTC(2025, 2, 14), equity: -312.5 } }).replace(/[\u00a0\u202f]/g, ' ');
    expect(h).toContain('role="alert"'); expect(h).toContain('A banca rebentou'); expect(h).toContain('2025-03-14'); expect(h).toContain('-312,50'); expect(h.indexOf('pf-ruin')).toBeLessThan(h.indexOf('st-stats'));
  });
});
