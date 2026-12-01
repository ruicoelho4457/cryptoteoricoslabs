import { describe, expect, it } from 'vitest';
import { BUILTIN_APPS } from '../../../src/script/builtin.ts';
import { detectKind } from '../../../src/script/convert.ts';
import { runScript } from '../../../src/script/run.ts';
import { glDef } from '../../../src/strategies/galaxylevel-r24/def.ts';
import { glRunner } from '../../../src/strategies/galaxylevel-r24/runner.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const toBars = (sym: 'BTCUSDT' | 'ETHUSDT') => loadKlines('1d', sym).map((x) => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v }));
const day = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('Galaxylevel r24 — Sinais (indicador incluído na app)', () => {
  const app = BUILTIN_APPS[0]!;
  it('é um indicador em Pine, sem ordens', () => {
    expect(app.kind).toBe('indicator'); expect(detectKind(app.code)).toBe('indicator'); expect(app.code).not.toMatch(/strategy\./); expect(app.code.startsWith('//@version=6')).toBe(true);
  });
  for (const sym of ['BTCUSDT', 'ETHUSDT'] as const) it(`${sym}: os sinais (BUY ★, BUY ★★, HOLD, EXIT) e as datas são iguais aos da estratégia nativa (já validada contra o TradingView)`, () => {
    const bars = toBars(sym); const btc = toBars('BTCUSDT');
    const r = runScript({ code: app.code, bars, tick: 0.01, amountStep: 0.00001, lang: 'pine', extra: { 'BINANCE:BTCUSDT|1d': btc }, meta: { ticker: sym, tickerId: `binance:spot:${sym.slice(0, 3)}/USDT`, tf: '1d' } });
    expect(r.error).toBeNull(); expect(r.kind).toBe('indicator'); expect(r.needs).toEqual([]);
    const nat = glRunner.run({ bars, params: glDef.normalize({}, 'strict'), tick: 0.01, amountStep: 0.00001, tf: '1d', ticker: sym, context: btc });
    const a = r.labels.map((l) => `${day(l.t)} ${l.text}`).sort(); const b = nat.labels.map((l) => `${day(l.t)} ${l.text}`).sort();
    expect(a.length).toBeGreaterThan(30); expect(a).toEqual(b);
    expect(r.plots.map((p) => p.title)).toEqual(['EMA21', 'EMA72', 'EMA200']);
  });
  it('sem as velas do BTC pede-as (contexto); fora do gráfico diário não dá sinais', () => {
    const bars = toBars('BTCUSDT'); const a = runScript({ code: app.code, bars, tick: 0.01, amountStep: null, lang: 'pine', meta: { ticker: 'BTCUSDT', tickerId: 'binance:spot:BTC/USDT', tf: '1d' } });
    expect(a.needs).toEqual([{ symbol: 'BINANCE:BTCUSDT', tf: '1d' }]);
    const h = loadKlines('1h', 'BTCUSDT').slice(-3000).map((x) => ({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v }));
    const w = runScript({ code: app.code, bars: h, tick: 0.01, amountStep: null, lang: 'pine', extra: { 'BINANCE:BTCUSDT|1h': h }, meta: { ticker: 'BTCUSDT', tickerId: 'binance:spot:BTC/USDT', tf: '1h' } });
    expect(w.error).toBeNull(); expect(w.labels).toHaveLength(0);
  });
});
