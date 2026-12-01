import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeAll, IndicatorRun, utbot, type Bar, type UtBotOut, type UtBotParams } from '../../src/indicators/index.ts';

interface Fixture { [set: string]: { bars: Bar[]; cases: Array<{ params: Record<string, unknown>; expected: UtBotOut[] }> } }
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'utbot.json'), 'utf8')) as Fixture;
const P = (over: Partial<UtBotParams> = {}): UtBotParams => utbot.normalize(over);

const same = (a: number | null, b: number | null, ctx: string) => {
  if (b === null) { expect(a, ctx).toBeNull(); return; }
  expect(a, ctx).not.toBeNull();
  expect(Math.abs(a! - b) <= 1e-9 * Math.max(1, Math.abs(b)), `${ctx}: ${a} vs ${b}`).toBe(true);
};

describe('UT Bot vs referência independente (porte literal do Pine em Python, velas reais da Binance)', () => {
  for (const [set, data] of Object.entries(fixture)) {
    data.cases.forEach((c, k) => {
      it(`${set} · config ${k + 1} (${JSON.stringify(c.params)})`, () => {
        const out = computeAll(utbot, P(c.params as Partial<UtBotParams>), data.bars);
        expect(out).toHaveLength(c.expected.length);
        out.forEach((o, i) => {
          const e = c.expected[i]!; const ctx = `${set} #${i}`;
          same(o.src, e.src, `${ctx} src`); same(o.atr, e.atr, `${ctx} atr`); same(o.stop, e.stop, `${ctx} stop`);
          expect(o.pos, `${ctx} pos`).toBe(e.pos);
          expect([o.buy, o.sell, o.barBuy, o.barSell], `${ctx} sinais`).toEqual([e.buy, e.sell, e.barBuy, e.barSell]);
        });
      });
    });
  }
  it('os casos têm sinais e viragens suficientes', () => {
    let buys = 0; let sells = 0; let nulls = 0;
    for (const d of Object.values(fixture)) for (const c of d.cases) for (const r of c.expected) { buys += Number(r.buy); sells += Number(r.sell); nulls += Number(r.stop === null); }
    expect(buys).toBeGreaterThan(200); expect(sells).toBeGreaterThan(200); expect(nulls).toBeGreaterThan(20); // aquecimento: stop `na`
  });
});

describe('UT Bot: casos construídos à mão', () => {
  const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ t: i * 60_000, o, h, l, c, v: 1 });

  it('aquecimento: stop na até o ATR existir; a partir daí começa em fecho − nLoss', () => {
    const bars = [bar(0, 10, 12, 8, 11), bar(1, 11, 13, 10, 12), bar(2, 12, 14, 11, 13)]; // tr: 4, 3, 3
    const out = computeAll(utbot, P({ atrPeriod: 3, keyValue: 2 }), bars);
    expect(out.map((o) => o.stop)).toEqual([null, null, 13 - 2 * (10 / 3)]);
    expect(out.map((o) => o.pos)).toEqual([0, 0, 0]);
    expect(out.every((o) => !o.buy && !o.sell)).toBe(true);
    expect(out[2]!.barBuy).toBe(true); expect(out[0]!.barBuy).toBe(false);
  });

  it('o stop só sobe enquanto o preço está acima e inverte (stop acima do preço) quando o preço o perfura; sinais na vela do cruzamento', () => {
    const closes = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 100, 96, 92, 100, 108, 116, 124];
    const bars = closes.map((c, i) => bar(i, c - 0.5, c + 1, c - 1, c));
    const out = computeAll(utbot, P({ atrPeriod: 3, keyValue: 1 }), bars);
    const upStops = out.slice(3, 10).map((o) => o.stop!);
    expect(upStops.every((v, i) => i === 0 || v >= upStops[i - 1]!)).toBe(true);
    const sells = out.map((o, i) => (o.sell ? i : -1)).filter((i) => i >= 0);
    const buys = out.map((o, i) => (o.buy ? i : -1)).filter((i) => i >= 0);
    expect(sells.length).toBeGreaterThanOrEqual(1);
    expect(buys.length).toBeGreaterThanOrEqual(1);
    const s = sells[0]!;
    expect(out[s]!.src).toBeLessThan(out[s]!.stop!);            // fecho abaixo do stop
    expect(out[s - 1]!.src).toBeGreaterThanOrEqual(out[s - 1]!.stop!); // e na vela anterior não estava abaixo
    expect(out[s]!.pos).toBe(-1);
    expect(out.slice(s).find((o, i) => o.buy && i > 0)).toBeTruthy();
  });

  it('Heikin Ashi: src = (abertura+máx+mín+fecho)/4; o ATR continua a ser o da vela normal', () => {
    const bars = [bar(0, 10, 14, 8, 12), bar(1, 12, 15, 11, 13), bar(2, 13, 16, 12, 15)];
    const ha = computeAll(utbot, P({ atrPeriod: 2, heikinAshi: true }), bars);
    const normal = computeAll(utbot, P({ atrPeriod: 2, heikinAshi: false }), bars);
    expect(ha[0]!.src).toBe((10 + 14 + 8 + 12) / 4);
    expect(ha.map((o) => o.atr)).toEqual(normal.map((o) => o.atr));
    expect(ha[2]!.src).not.toBe(normal[2]!.src);
  });

  it('cruzamento com igualdade na vela anterior (src[1] == stop[1], ATR zero): conta como cruzamento (<=)', () => {
    const flat = (i: number): Bar => bar(i, 100, 100, 100, 100);
    const up = computeAll(utbot, P({ atrPeriod: 3 }), [flat(0), flat(1), flat(2), flat(3), bar(4, 100, 101, 100, 101)]);
    expect(up[3]!.stop).toBe(100);                       // ATR 0: o stop colado ao preço
    expect(up[4]!.buy).toBe(true); expect(up[4]!.sell).toBe(false);
    const down = computeAll(utbot, P({ atrPeriod: 3 }), [flat(0), flat(1), flat(2), flat(3), bar(4, 100, 100, 99, 99)]);
    expect(down[4]!.sell).toBe(true); expect(down[4]!.buy).toBe(false);
  });

  it('alternam buy e sell, nunca na mesma vela', () => {
    const out = computeAll(utbot, P(), fixture['BTCUSDT_1h']!.bars);
    let last: string | null = null;
    out.forEach((o) => { expect(o.buy && o.sell).toBe(false); const k = o.buy ? 'buy' : o.sell ? 'sell' : null; if (k) { expect(k).not.toBe(last); last = k; } });
  });
});

describe('IndicatorRun com UT Bot: tempo real = cálculo completo', () => {
  const bars = fixture['NEARUSDT_5m']!.bars.slice(0, 200);
  const params = P({ heikinAshi: true });
  const full = computeAll(utbot, params, bars);
  it('velas acrescentadas uma a uma (várias atualizações da vela em formação) dão o cálculo completo', () => {
    const run = new IndicatorRun(utbot, params);
    for (const b of bars) {
      run.upsert({ ...b, h: b.o, l: b.o, c: b.o, closed: false });
      run.upsert({ ...b, c: (b.o + b.c) / 2, closed: false });
      run.upsert(b);
    }
    expect(run.outputs).toEqual(full);
  });
  it('vela antiga corrigida recalcula dali em diante', () => {
    const run = new IndicatorRun(utbot, params); run.setBars(bars);
    expect(run.upsert({ ...bars[120]!, c: bars[120]!.c * 1.05, h: bars[120]!.h * 1.06 })).toBe(120);
    run.upsert(bars[120]!);
    expect(run.outputs).toEqual(full);
  });
});

describe('UT Bot: parâmetros', () => {
  it('predefinições iguais às do script e validação', () => {
    expect(utbot.normalize({})).toEqual({ keyValue: 1, atrPeriod: 10, heikinAshi: false, colorBars: true, showStop: false });
    expect(() => utbot.normalize({ keyValue: 0 })).toThrow(/keyValue/);
    expect(() => utbot.normalize({ atrPeriod: 1.5 })).toThrow(/inteiro/);
    expect(utbot.normalize({ keyValue: 0, atrPeriod: 999 }, 'lenient')).toMatchObject({ keyValue: 1, atrPeriod: 500 });
  });
});
