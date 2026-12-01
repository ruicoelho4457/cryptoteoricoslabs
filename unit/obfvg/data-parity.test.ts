import { describe, expect, it } from 'vitest';
import { DATASETS, loadKlines, loadTv } from './fixtures.ts';

for (const { sym, ver } of DATASETS) describe(`${sym} ${ver} · OB/FVG · paridade de dados TradingView × API da Binance (Fase 0)`, () => {
  const daily = loadKlines('1d', sym); const tv = loadTv(sym, ver);
  const byT = new Map(daily.map((k, i) => [k.t / 1000, { k, i }]));
  it('o histórico diário começa em 2017-08-17 e a 1.ª vela do CSV é a barra 2771, como o Pine (`bar_index`)', () => {
    expect(daily[0]!.t).toBe(Date.UTC(2017, 7, 17));
    expect(byT.get(tv[0]!.time)!.i).toBe(tv[0]!['ST_bar_index']);
    expect(daily).toHaveLength(tv.at(-1)!['ST_bar_index']! + 1);
  });
  it('OHLC das velas CONFIRMADAS do CSV é idêntico ao da API (a última, em formação, pode diferir)', () => {
    for (const r of tv.filter((x) => x['ST_bar_confirmed'] === 1)) {
      const k = byT.get(r.time)!.k;
      expect([r['open'], r['high'], r['low'], r['close']], String(r.time)).toEqual([k.o, k.h, k.l, k.c]);
    }
  });
  it('volume: o TradingView difere da API em poucas velas e por menos de 0,05 % (documentado)', () => {
    let diffs = 0;
    for (const r of tv.filter((x) => x['ST_bar_confirmed'] === 1)) {
      const k = byT.get(r.time)!.k;
      const rel = Math.abs(r['ST_volume']! - k.v) / k.v;
      expect(rel).toBeLessThan(5e-4);
      if (rel > 1e-12) diffs++;
    }
    expect(diffs).toBeLessThanOrEqual(10);
  });
  it('velas de 1 h cobrem o diário (≈ 24 por dia) e as semanais começam à segunda-feira UTC', () => {
    const h = loadKlines('1h', sym); const w = loadKlines('1w', sym);
    expect(h.length).toBeGreaterThan(80_000); expect(h.length).toBeLessThanOrEqual(daily.length * 24);
    expect(new Date(w[1]!.t).getUTCDay()).toBe(1);
  });
});
