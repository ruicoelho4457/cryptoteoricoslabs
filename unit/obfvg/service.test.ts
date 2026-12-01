import { describe, expect, it } from 'vitest';
import { ObFvgService } from '../../../src/indicators/obfvg/service.ts';
import { DATASETS, loadKlines, loadTv, type Kline } from './fixtures.ts';

const NOW = Date.UTC(2026, 10, 8, 20, 30);
const TF_MS: Record<string, number> = { '1d': 86_400_000, '1h': 3_600_000, '1w': 7 * 86_400_000 };

/** Serviço falso: serve as velas dos fixtures (como o `MarketDataService.candles`: `limit` mais recentes, ou as anteriores a `before`). */
function fakeSvc(sym: string, calls: string[] = []) {
  const data: Record<string, Kline[]> = { '1d': loadKlines('1d', sym), '1h': loadKlines('1h', sym), '1w': loadKlines('1w', sym) };
  return {
    instrument: async (k: string) => ({ key: k, exchange: 'binance', marketType: 'spot', symbol: `${sym.slice(0, -4)}/USDT` }),
    registry: { forInstrument: () => ({ timeframes: ['1h', '1d', '1w'], priceTick: () => 0.01 }) },
    candles: async (_k: string, tf: string, o: { limit?: number; before?: number } = {}) => {
      calls.push(`${tf}:${o.before ?? 'latest'}`);
      const all = data[tf]!; const end = o.before === undefined ? all.length : all.findIndex((x) => x.t >= o.before!);
      const from = Math.max(0, (end < 0 ? all.length : end) - (o.limit ?? 1000));
      const rows = all.slice(from, end < 0 ? all.length : end).map((x) => ({ ts: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, state: x.t + TF_MS[tf]! > NOW ? 'forming' : 'closed' }));
      return { candles: rows, hasMore: from > 0 };
    },
  } as never;
}

describe.each(DATASETS.filter((d) => d.ver === 'v14704'))('serviço OB/FVG · $sym (histórico completo, velas pedidas à exchange)', ({ sym, ver }) => {
  const tv = loadTv(sym, ver);
  it('as setas SUPER saem nas mesmas velas, com os mesmos níveis, que o TradingView', async () => {
    const calls: string[] = [];
    const svc = new ObFvgService(fakeSvc(sym, calls), () => NOW);
    const r = await svc.compute({ instrument: `binance:spot:${sym.slice(0, -4)}/USDT`, timeframe: '1d', history: 'max' });
    expect(r.range.complete).toBe(true);
    expect(r.mtf).toMatchObject({ ltf: '1h', htf: '1w' });
    const supers = r.signals.filter((s) => s.type === 2 && s.t / 1000 >= tv[0]!.time).map((s) => s.t / 1000); // o CSV só cobre as últimas velas
    const tvEv = tv.filter((x) => x['ST_direction'] !== 0 && x['ST_bar_confirmed'] === 1);
    expect(supers).toEqual(tvEv.map((x) => x.time));
    for (const x of tvEv) {
      const s = r.signals.find((y) => y.t / 1000 === x.time)!;
      expect(s.dir).toBe(x['ST_direction']); expect(s.sl).toBeCloseTo(x['ST_sl']!, 9); expect(s.tp).toBeCloseTo(x['ST_tp']!, 9); expect(s.e).toBeCloseTo(x['ST_entry']!, 9);
    }
    expect(calls.filter((c) => c.startsWith('1h')).length).toBeGreaterThan(10); // paginou o histórico de 1 h
  });
  it('o resumo da carteira e o CSV de barras saem do mesmo motor', async () => {
    const svc = new ObFvgService(fakeSvc(sym), () => NOW);
    const q = { instrument: `binance:spot:${sym.slice(0, -4)}/USDT`, timeframe: '1d', history: 'max' as const };
    const r = await svc.compute(q);
    expect(r.panel.portfolio.lots.closed).toBe(r.panel.portfolio.lots.wins + r.panel.portfolio.lots.losses + r.panel.portfolio.lots.neutral);
    const csv = await svc.barsCsv(q);
    expect(csv.split('\n')[0]).toContain('ST_direction');
    expect(csv.trim().split('\n').length).toBe(r.range.bars + 1);
  });
  it('história limitada é sinalizada como parcial', async () => {
    const r = await new ObFvgService(fakeSvc(sym), () => NOW).compute({ instrument: `binance:spot:${sym.slice(0, -4)}/USDT`, timeframe: '1d', history: 1000 });
    expect(r.range.complete).toBe(false); expect(r.range.bars).toBe(1000); expect(r.notes.join(' ')).toMatch(/parcial/);
  });
});
