import { describe, expect, it } from 'vitest';
import type { StrategyResult } from '../../src/strategies/service.ts';
import { performanceSvg, renderPerformance, renderStrategyLegend, renderTrades, returnPct } from '../../web/src/strategy-view.ts';

const trade = (id: number, net: number, reason = 'Saída temporal (BUY ★)', comment = 'EXIT ★') => ({ id, entryT: Date.UTC(2026, 0, id), entryPrice: 100.02, entryComment: 'BUY', entryAlert: '{"action":"BUY","x":"<b>"}', exitT: Date.UTC(2026, 0, id + 2), exitPrice: 110, exitComment: comment, exitAlert: '{}', qty: 0.00158, entryCommission: 0.8, exitCommission: 0.88, gross: net + 1.68, net, bars: 2, exitReason: reason });
const res = {
  strategy: { id: 'galaxylevel_r24', name: 'S', version: 'r24' }, instrument: 'binance:spot:BTC/USDT', timeframe: '1d', ticker: 'BTCUSDT', period: 'D', tick: 0.01, meta: 'BTC de contexto BINANCE:BTCUSDT',
  range: { from: 0, to: 1, bars: 100, requested: 'max', complete: true }, params: {}, view: {},
  summary: { initialCapital: 10000, netProfit: -32.37, netProfitPct: -0.3237, grossProfit: 40, grossLoss: -72.37, profitFactor: 0.553, commissionsPaid: 250, totalTrades: 2, winners: 1, losers: 1, percentProfitable: 50, avgTrade: -16.185, avgWin: 40, avgLoss: -72.37, ratioAvgWinLoss: 0.55, largestWin: 40, largestLoss: -72.37, avgBarsInTrade: 2, maxDrawdown: 80.5, maxDrawdownPct: 0.8, equity: 9967.63, openProfit: 0, buyAndHoldPct: 120.5 },
  trades: [trade(1, 40), trade(2, -72.37, 'Saída temporal (BUY ★★)', 'EXIT ★★')], open: null, labels: [], lines: [], background: [], warnings: [], indicators: [{ label: 'Score', value: 0.5, digits: 3 }, { label: 'Trigger', value: Number.NaN, digits: 3 }, { label: 'RSI', value: -90, digits: 1 }],
  equity: [[0, 10000], [1, 10040], [2, 9967.63]], pending: { buy: { label: 'BUY', qty: 0.00158, cash: 100.5, message: '{}' }, sell: null, stop: null },
  last: { t: 1, position: 0 }, notes: [], computedAt: 1,
} as unknown as StrategyResult;

describe('Estratégia · relatório no estilo do TradingView', () => {
  it('Resumo: os quatro números-chave, a ordem pendente, o gráfico e as restantes estatísticas recolhidas', () => {
    const h = renderPerformance(res, 2).replace(/[\u00a0\u202f]/g, ' ');
    for (const t of ['PnL total', '-32,37', '-0,32%', 'Queda máxima', '80,50', '0,80%', 'Operações rentáveis', '50,00%', '1/2', 'Fator de lucro', '0,553', 'Ordem pendente: COMPRA a mercado (BUY)', '<details class="ob-det"><summary>Mais estatísticas', 'Performance', '<svg class="st-perf"', 'Score 0,500 · Trigger —']) expect(h, t).toContain(t);
    expect(h).not.toMatch(/NaN|undefined/); expect(h.indexOf('<details')).toBeGreaterThan(h.indexOf('st-perf'));
  });
  it('Gráfico: PnL acumulado, um ponto por operação (verde ≥ 0, vermelho < 0), zero, eixo e rótulo do valor final', () => {
    const svg = performanceSvg(res); expect(svg).toContain('st-zero'); expect(svg).toContain('st-line'); expect(svg).not.toMatch(/NaN/);
    expect((svg.match(/<circle/g) ?? []).length).toBe(2); expect(svg).toContain('st-dot-up'); expect(svg).toContain('st-dot-dn');   // 40 → +40; depois −72,37 → −32,37
    expect(svg.replace(/[\u00a0\u202f]/g, ' ')).toContain('-32,37'); expect(svg).toContain('st-badge-dn');
    expect(performanceSvg({ ...res, trades: [] } as StrategyResult)).toBe('');
  });
  it('Operações: cada operação em duas linhas (saída e entrada), mais recente primeiro, retorno e lucro com cor', () => {
    const h = renderTrades(res, 2).replace(/[\u00a0\u202f]/g, ' ');
    expect(h.indexOf('Stop-loss') === -1 ? h.indexOf('>2</b>') : 0).toBeLessThan(h.indexOf('>1</b>'));
    expect((h.match(/<tbody class="st-trade">/g) ?? []).length).toBe(2); expect((h.match(/Saída <small>/g) ?? []).length).toBe(2); expect((h.match(/Entrada <small>/g) ?? []).length).toBe(2);
    expect(h).toContain('title="{&quot;action&quot;:&quot;BUY&quot;,&quot;x&quot;:&quot;&lt;b&gt;&quot;}"'); expect(h).not.toContain('<b>"'); expect(h).toContain('+40,00'); expect(h).toContain('-72,37'); expect(h).toContain('0,00158'); expect(h).not.toMatch(/NaN/);
    expect(h).toContain('rowspan="2"'); expect(h).toContain('class="up"'); expect(h).toContain('class="down"');
  });
  it('a posição aberta aparece como a 1.ª linha (saída «Aberta») e no resumo', () => {
    const o = { ...res, open: { entryT: Date.UTC(2026, 10, 1), entryPrice: 100, entryComment: 'BUY ★', qty: 0.5, unrealized: -3.2, stop: null } } as StrategyResult;
    const h = renderTrades(o, 2); expect(h).toContain('Aberta'); expect(h).toContain('BUY ★'); expect(h).toContain('>3</b>'); expect(renderPerformance(o, 2)).toContain('Posição aberta (BUY ★)');
  });
  it('Legenda explica as marcas e que as ordens executam na abertura seguinte', () => {
    expect(renderStrategyLegend()).toContain('20 velas'); expect(renderStrategyLegend('galaxylevel_r24')).toContain('abertura da vela seguinte'); const o = renderStrategyLegend('obfvg_saidas'); expect(o).toContain('SUPER BUY'); expect(o).toContain('lote');
  });
});

import { strategyQuery } from '../../web/src/strategies.ts';
import { tradesCsv } from '../../web/src/strategy-panel.ts';

describe('Estratégia · query do cálculo e CSV de operações', () => {
  it('a query só leva o que difere do padrão e nunca os parâmetros de desenho/histórico', () => {
    expect(strategyQuery('galaxylevel_r24', { pesoEstrela: 3.75, showEmas: false, history: 'max', commissionPct: 0.1, modoEntradas: 'Só BUY ★' })).toBe('{"modoEntradas":"Só BUY ★","commissionPct":0.1}');
    expect(strategyQuery('galaxylevel_r24', {})).toBe('{}');
  });
  it('CSV das operações: cabeçalho e uma linha por operação com valores exatos', () => {
    const lines = tradesCsv(res).trim().split('\n');
    expect(lines[0]).toBe('id,entry_utc,entry_price,exit_utc,exit_price,exit_reason,qty,entry_commission,exit_commission,gross,net,bars'); expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(',100.02,'); expect(lines[1]).toContain(',EXIT ★,0.00158,0.8,0.88,');
  });
});
