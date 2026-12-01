import { describe, expect, it } from 'vitest';
import { StrategyService } from '../../../src/strategies/service.ts';
import { loadKlines, type Kline } from '../obfvg/fixtures.ts';

const NOW = Date.UTC(2026, 10, 8, 20, 30);
const DAY = 86_400_000;
const KEY = 'binance:spot:BTC/USDT';

function fakeSvc(calls: string[] = [], all: Kline[] = loadKlines('1d', 'BTCUSDT')) {
  return {
    instrument: async (k: string) => ({ key: k, exchange: 'binance', marketType: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT' }),
    registry: { forInstrument: () => ({ timeframes: ['1h', '1d', '1w'], priceTick: () => 0.01, amountStep: () => 0.00001 }) },
    candles: async (_k: string, tf: string, o: { limit?: number; before?: number } = {}) => {
      calls.push(`${tf}:${o.before ?? 'latest'}`);
      const end = o.before === undefined ? all.length : all.findIndex((x) => x.t >= o.before!);
      const from = Math.max(0, (end < 0 ? all.length : end) - (o.limit ?? 1000));
      const rows = all.slice(from, end < 0 ? all.length : end).map((x) => ({ ts: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, state: x.t + DAY > NOW ? 'forming' : 'closed' }));
      return { candles: rows, hasMore: from > 0 };
    },
  } as never;
}

const buys = (r: { labels: Array<{ t: number; text: string }> }): number[] => r.labels.filter((l) => l.text.startsWith('BUY')).map((l) => l.t);
const GL = { strategy: 'galaxylevel_r24', instrument: KEY, timeframe: '1d' };

describe('StrategyService · backtest sobre as velas da exchange (BTCUSDT 1d)', () => {
  it('histórico completo: operações, desempenho coerente e ordens pendentes; só velas fechadas', async () => {
    const calls: string[] = [];
    const svc = new StrategyService(fakeSvc(calls), () => NOW);
    const r = await svc.compute({ ...GL, history: 'max' });
    expect(r.range.complete).toBe(true); expect(r.notes).toHaveLength(0); expect(r.ticker).toBe('BTCUSDT'); expect(r.period).toBe('D'); expect(r.meta).toBe('BTC de contexto BINANCE:BTCUSDT');
    expect(calls.length).toBeGreaterThan(0);
    const closed = loadKlines('1d', 'BTCUSDT').filter((k) => k.t + DAY <= NOW);
    expect(r.range.bars).toBe(closed.length); expect(r.range.to).toBe(closed.at(-1)!.t);
    expect(r.trades.length).toBeGreaterThan(5);
    const sum = r.trades.reduce((a, t) => a + t.net, 0);
    expect(r.summary.netProfit).toBeCloseTo(sum, 6); expect(r.summary.totalTrades).toBe(r.trades.length);
    expect(r.summary.winners + r.summary.losers).toBeLessThanOrEqual(r.trades.length);
    expect(r.summary.grossProfit + r.summary.grossLoss).toBeCloseTo(sum, 6);
    expect(r.summary.equity).toBeCloseTo(10000 + sum + r.summary.openProfit, 6);
    expect(r.summary.maxDrawdown).toBeGreaterThanOrEqual(0); expect(r.summary.percentProfitable).toBeGreaterThan(0);
    expect(r.equity.length).toBeLessThanOrEqual(1500); expect(r.equity.at(-1)![0]).toBe(r.range.to);
    expect(buys(r).length).toBe(r.trades.length + (r.open ? 1 : 0) + (r.pending.buy ? 1 : 0));
  });
  it('histórico limitado avisa que o resultado difere do de um histórico completo', async () => {
    const svc = new StrategyService(fakeSvc(), () => NOW);
    const r = await svc.compute({ ...GL, history: 1000 });
    expect(r.range.complete).toBe(false); expect(r.range.bars).toBe(1000); expect(r.notes.join(' ')).toMatch(/Histórico parcial/);
  });
  it('parâmetros: estrito (desconhecido → erro), editáveis (propriedades) e a chave de cache distingue-os', async () => {
    const svc = new StrategyService(fakeSvc(), () => NOW);
    const q = { ...GL, history: 'max' as const };
    await expect(svc.compute({ ...q, params: { naoExiste: 1 } })).rejects.toThrow(/desconhecido/);
    await expect(svc.compute({ ...q, strategy: 'outra' })).rejects.toThrow(/desconhecida/);
    const a = await svc.compute(q); const b = await svc.compute({ ...q, params: { commissionPct: 0 } }); const s5 = await svc.compute({ ...q, params: { slippageTicks: 5 } });
    expect(b.summary.netProfit).toBeGreaterThan(a.summary.netProfit); expect(b.trades.length).toBe(a.trades.length);
    expect(s5.trades[0]!.entryPrice).toBeCloseTo(a.trades[0]!.entryPrice + 0.05, 9);
    const c = await svc.compute({ ...q, params: { showEmas: false } });
    expect(c.view['showEmas']).toBe(false); expect(c.summary.netProfit).toBe(a.summary.netProfit);
  });
  it('a ordem pendente da última vela fechada é exposta (compra na abertura seguinte) quando há sinal', async () => {
    const all = loadKlines('1d', 'BTCUSDT');
    const full = await new StrategyService(fakeSvc(), () => NOW).compute({ ...GL, history: 'max' });
    const idx = all.findIndex((k) => k.t === buys(full)[10]!);
    // o histórico acaba na vela do sinal: a vela seguinte (onde a ordem executaria) ainda não existe
    const r = await new StrategyService(fakeSvc([], all.slice(0, idx + 1)), () => all[idx]!.t + DAY + 60_000).compute({ ...GL, history: 'max' });
    expect(r.pending.buy).not.toBeNull(); expect(r.pending.buy!.qty).toBeGreaterThan(0); expect(buys(r).at(-1)).toBe(all[idx]!.t); expect(r.open).toBeNull();
  });
});

import { glDef } from '../../../src/strategies/galaxylevel-r24/def.ts';
describe('Parâmetros da estratégia', () => {
  it('as datas: inicial à 00:00 UTC, final (só dia) até às 23:59 UTC; o padrão faz ida e volta sem mudar', () => {
    const p = glDef.normalize({ inicioEntradas: '2024-05-01', fimEntradas: '2024-05-01' }, 'strict') as Record<string, number>;
    expect(p['inicioEntradas']).toBe(Date.UTC(2024, 4, 1, 0, 0)); expect(p['fimEntradas']).toBe(Date.UTC(2024, 4, 1, 23, 59));
    const d = glDef.normalize({}, 'strict') as Record<string, number>;
    const back = glDef.normalize({ inicioEntradas: new Date(d['inicioEntradas']!).toISOString().slice(0, 10), fimEntradas: new Date(d['fimEntradas']!).toISOString().slice(0, 10) }, 'strict') as Record<string, number>;
    expect([back['inicioEntradas'], back['fimEntradas']]).toEqual([d['inicioEntradas'], d['fimEntradas']]);
  });
  it('limites do Pine: valores fora do intervalo são recusados no modo estrito', () => {
    expect(() => glDef.normalize({ pesoEstrela: 0 }, 'strict')).toThrow(/fora do intervalo/);
    expect(() => glDef.normalize({ modoEntradas: 'outro' }, 'strict')).toThrow(/tem de ser um de/);
  });
});

describe('StrategyService · Galaxylevel r24 (contexto do BTC, desenho do Pine)', () => {
  const q = { strategy: 'galaxylevel_r24', instrument: KEY, timeframe: '1d', history: 'max' as const };
  it('corre no 1d com o BTC como contexto: operações, etiquetas, médias, contexto e CSV', async () => {
    const svc = new StrategyService(fakeSvc(), () => NOW); const r = await svc.compute(q);
    expect(r.strategy.id).toBe('galaxylevel_r24'); expect(r.trades.length).toBeGreaterThan(5); expect(r.range.complete).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual(['ema21', 'ema72', 'ema200']); expect(r.labels.some((l) => l.text === 'BUY ★' || l.text === 'BUY ★★')).toBe(true);
    for (const t of r.trades) { expect(['Saída temporal (BUY ★)', 'Saída temporal (BUY ★★)']).toContain(t.exitReason); expect([20, 40]).toContain(t.bars); }
    expect(r.summary.netProfit).toBeCloseTo(r.trades.reduce((a, t) => a + t.net, 0), 6); expect(r.view['showEmas']).toBe(true);
    const csv = (await svc.barsCsv(q)).trim().split('\n'); expect(csv[0]!.split(',').slice(0, 6)).toEqual(['time', 'EMA21', 'EMA72', 'EMA200', 'Preço de entrada executado', 'Velas da posição']);
  });
  it('um BTC de contexto inválido ou sem velas desse timeframe é recusado; fora do 1d não pede contexto', async () => {
    const svc = new StrategyService(fakeSvc(), () => NOW);
    await expect(svc.compute({ ...q, params: { btcSym: 'lixo' } })).rejects.toThrow(/inválido/);
    const w = await svc.compute({ ...q, timeframe: '1w', params: { btcSym: 'lixo' } });   // 1w: sem sinais e sem contexto, por isso o símbolo nem se usa
    expect(w.trades).toHaveLength(0); expect(w.warnings.join(' ')).toMatch(/apenas no diario 1D/);
  });
});
