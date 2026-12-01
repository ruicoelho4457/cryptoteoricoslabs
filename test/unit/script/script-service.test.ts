import { describe, expect, it } from 'vitest';
import { BadRequestError } from '../../../src/errors.ts';
import { ScriptBarsService } from '../../../src/script/bars-service.ts';
import { runScript } from '../../../src/script/run.ts';
import { toStrategyResult } from '../../../src/script/result.ts';
import { EXAMPLES } from '../../../src/script/examples.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const NOW = Date.UTC(2026, 10, 8, 20, 30); const DAY = 86_400_000; const BTC = loadKlines('1d', 'BTCUSDT'); const KEY = 'binance:spot:BTC/USDT';
const fake = (tick: number | null = 0.01) => ({
  instrument: async (k: string) => { if (k !== KEY) throw new Error('desconhecido'); return { key: k, exchange: 'binance', marketType: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT' }; },
  registry: { forInstrument: () => ({ timeframes: ['1d'], priceTick: () => tick, amountStep: () => 0.00001 }) },
  candles: async (_k: string, _tf: string, o: { limit?: number; before?: number } = {}) => {
    const end = o.before === undefined ? BTC.length : BTC.findIndex((x) => x.t >= o.before!); const from = Math.max(0, (end < 0 ? BTC.length : end) - (o.limit ?? 1000));
    return { candles: BTC.slice(from, end < 0 ? BTC.length : end).map((x) => ({ ts: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, state: x.t + DAY > NOW ? 'forming' : 'closed' })), hasMore: from > 0 };
  },
}) as never;

describe('ScriptBarsService', () => {
  it('devolve só velas fechadas, em ordem, com tick e passo; respeita o histórico pedido', async () => {
    const r = await new ScriptBarsService(fake(), () => NOW).bars(KEY, '1d', 500);
    expect(r.bars).toHaveLength(500); expect(r.tick).toBe(0.01); expect(r.amountStep).toBe(0.00001); expect(r.ticker).toBe('BTCUSDT');
    for (let i = 1; i < r.bars.length; i++) expect(r.bars[i]![0]).toBeGreaterThan(r.bars[i - 1]![0]!);
    expect(r.bars.at(-1)![0]).toBeLessThan(NOW - DAY + 1);   // a vela em formação não vem
    const all = await new ScriptBarsService(fake(), () => NOW).bars(KEY, '1d', 'max'); expect(all.bars.length).toBeGreaterThan(3000); expect(all.complete).toBe(true);
  });
  it('recusa história fora dos limites, timeframe sem velas e tick desconhecido', async () => {
    const s = new ScriptBarsService(fake(), () => NOW);
    await expect(s.bars(KEY, '1d', 50)).rejects.toBeInstanceOf(BadRequestError); await expect(s.bars(KEY, '1d', 1_000_000)).rejects.toBeInstanceOf(BadRequestError);
    await expect(s.bars(KEY, '5m', 500)).rejects.toThrow(/Timeframe/); await expect(new ScriptBarsService(fake(null), () => NOW).bars(KEY, '1d', 500)).rejects.toThrow(/tick/);
  });
});

describe('toStrategyResult', () => {
  const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const meta = { instrument: KEY, timeframe: '1d', ticker: 'BTCUSDT', tick: 0.01, complete: true, requested: 'max' as const };
  it('estratégia: operações, resumo e linhas no formato do painel; short mantém a direção', () => {
    const res = runScript({ code: EXAMPLES[0]!.code, bars, tick: 0.01, amountStep: 0.00001, values: { 'Também vender (short)': true } });
    const sr = toStrategyResult(res, bars, meta, NOW)!;
    expect(sr.trades).toHaveLength(res.strategy!.trades.length); expect(sr.trades.some((t) => t.dir === 'short')).toBe(true); expect(sr.trades[0]!.exitReason).toBe(sr.trades[0]!.exitComment);
    expect(sr.summary.totalTrades).toBe(sr.trades.length); expect(sr.lines.map((l) => l.name)).toEqual(['Rápida', 'Lenta']);
    expect(sr.equity.length).toBeLessThanOrEqual(1500); expect(sr.range).toMatchObject({ from: bars[0]!.t, to: bars.at(-1)!.t, bars: bars.length, complete: true });
  });
  it('indicador: sem operações; linhas de painel próprio ficam fora do desenho sobre o preço', () => {
    const res = runScript({ code: EXAMPLES[1]!.code, bars, tick: 0.01, amountStep: null });
    const sr = toStrategyResult(res, bars, meta, NOW)!;
    expect(res.kind).toBe('indicator'); expect(sr.trades).toHaveLength(0); expect(sr.lines).toHaveLength(0); expect(sr.labels.length).toBeGreaterThan(0);
    expect(res.plots[0]!.pane).toBe('separate'); expect(toStrategyResult(res, [], meta)).toBeNull();
  });
});

import { colorRuns } from '../../../src/script/result.ts';
describe('colorRuns', () => {
  it('parte a linha por troços de cor sem deixar intervalos', () => {
    const lines = colorRuns({ id: 'p', title: 'x', color: '#1', width: 2, pane: 'price', points: [[1, 10], [2, 11], [3, 12], [4, 11], [5, 10]], colors: ['#a', '#a', '#b', '#b', '#a'] });
    expect(lines.map((l) => [l.color, l.points.map((p) => p[0])])).toEqual([['#a', [1, 2]], ['#b', [2, 3, 4]], ['#a', [4, 5]]]);
    expect(colorRuns({ id: 'p', title: 'x', color: '#1', width: 2, pane: 'price', points: [[1, 1]] })).toHaveLength(1);
  });
});
