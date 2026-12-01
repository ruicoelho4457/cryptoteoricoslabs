import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeAll, ema, EMA_COLORS, emaLines, IndicatorRun, type Bar, type EmaParams } from '../../src/indicators/index.ts';

interface Fixture { [set: string]: { bars: Bar[]; cases: Array<{ params: Record<string, unknown>; expected: Array<number[] | null> }> } }
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'ema.json'), 'utf8')) as Fixture;
const P = (over: Record<string, unknown> = {}): EmaParams => ema.normalize(over);
const bar = (i: number, c: number): Bar => ({ t: i * 60_000, o: c, h: c, l: c, c, v: 1 });

describe('EMA vs referência independente (recursão do Pine e forma fechada, velas reais da Binance)', () => {
  for (const [set, data] of Object.entries(fixture)) {
    data.cases.forEach((c, k) => {
      it(`${set} · config ${k + 1}`, () => {
        const out = computeAll(ema, P(c.params), data.bars);
        expect(out).toHaveLength(data.bars.length);
        for (let line = 0; line < 6; line++) {
          const exp = c.expected[line] ?? null;
          out.forEach((o, i) => {
            if (exp === null) { expect(o.v[line], `${set} linha ${line + 1} #${i} escondida`).toBeNull(); return; }
            const got = o.v[line]!;
            expect(Math.abs(got - exp[i]!) <= 1e-9 * Math.max(1, Math.abs(exp[i]!)), `${set} linha ${line + 1} #${i}: ${got} vs ${exp[i]}`).toBe(true);
          });
        }
      });
    });
  }
});

describe('EMA: casos à mão e propriedades', () => {
  it('período 3 (alpha 0,5): começa no 1.º fecho e segue a recursão do Pine', () => {
    const out = computeAll(ema, P({ p1: 3, s2: false, s3: false, s4: false }), [10, 11, 12, 20].map((c, i) => bar(i, c)));
    expect(out.map((o) => o.v[0])).toEqual([10, 10.5, 11.25, 15.625]);
    expect(out[0]!.v.slice(1)).toEqual([null, null, null, null, null]);
  });
  it('período 1 = o próprio fecho; série constante = constante; a EMA fica entre o mínimo e o máximo dos fechos', () => {
    const closes = [5, 9, 3, 8, 6, 7, 2, 10];
    expect(computeAll(ema, P({ p1: 1 }), closes.map((c, i) => bar(i, c))).map((o) => o.v[0])).toEqual(closes);
    const flat = computeAll(ema, P(), Array.from({ length: 50 }, (_, i) => bar(i, 42)));
    flat.forEach((o) => o.v.slice(0, 4).forEach((x) => expect(x).toBe(42)));
    const real = fixture['BTCUSDT_1h']!.bars; const out = computeAll(ema, P(), real);
    const lo = Math.min(...real.map((b) => b.c)); const hi = Math.max(...real.map((b) => b.c));
    out.forEach((o) => o.v.slice(0, 4).forEach((x) => { expect(x!).toBeGreaterThanOrEqual(lo); expect(x!).toBeLessThanOrEqual(hi); }));
  });
  it('períodos maiores reagem mais devagar: numa subida contínua EMA20 > EMA50 > EMA100 > EMA200', () => {
    const out = computeAll(ema, P(), Array.from({ length: 400 }, (_, i) => bar(i, 100 + i)));
    const v = out.at(-1)!.v as number[];
    expect(v[0]!).toBeGreaterThan(v[1]!); expect(v[1]!).toBeGreaterThan(v[2]!); expect(v[2]!).toBeGreaterThan(v[3]!);
    expect(v[0]!).toBeLessThan(499);                       // sempre atrás do preço
  });
  it('uma linha escondida não altera as outras e, ao ser mostrada depois, tem o valor certo (o estado avança sempre)', () => {
    const closes = fixture['NEARUSDT_5m']!.bars;
    const hidden = computeAll(ema, P({ s2: false }), closes); const shown = computeAll(ema, P({ s2: true }), closes);
    hidden.forEach((o, i) => { expect(o.v[1]).toBeNull(); expect(o.v[0]).toBe(shown[i]!.v[0]); expect(o.v[3]).toBe(shown[i]!.v[3]); });
  });
  it('linhas visíveis com as cores do Pine v4 e a ordem das linhas', () => {
    expect(emaLines(P()).map((l) => [l.period, l.color])).toEqual([[20, '#FF5252'], [50, '#FF9800'], [100, '#00BCD4'], [200, '#2196F3']]);
    expect(emaLines(P({ s5: true, p5: 9, s1: false })).map((l) => l.period)).toEqual([50, 100, 200, 9]);
    expect(EMA_COLORS).toHaveLength(6);
  });
});

describe('IndicatorRun com EMA: tempo real = cálculo completo', () => {
  const bars = fixture['BTCUSDT_1h']!.bars.slice(0, 200);
  const params = P({ s5: true, p5: 9 });
  const full = computeAll(ema, params, bars);
  it('velas acrescentadas uma a uma (várias atualizações da vela em formação) dão o cálculo completo', () => {
    const run = new IndicatorRun(ema, params);
    for (const b of bars) { run.upsert({ ...b, c: b.o, closed: false }); run.upsert({ ...b, c: (b.o + b.c) / 2, closed: false }); run.upsert(b); }
    expect(run.outputs).toEqual(full);
  });
  it('vela antiga corrigida recalcula dali em diante', () => {
    const run = new IndicatorRun(ema, params); run.setBars(bars);
    expect(run.upsert({ ...bars[80]!, c: bars[80]!.c * 1.1 })).toBe(80);
    run.upsert(bars[80]!);
    expect(run.outputs).toEqual(full);
  });
});

describe('EMA: parâmetros e histórico pedido', () => {
  it('predefinições iguais às do script (20/50/100/200 visíveis; 2 linhas extra escondidas) e validação', () => {
    expect(ema.normalize({})).toEqual({ p1: 20, s1: true, p2: 50, s2: true, p3: 100, s3: true, p4: 200, s4: true, p5: 9, s5: false, p6: 21, s6: false });
    expect(() => ema.normalize({ p1: 0 })).toThrow(/p1/);
    expect(() => ema.normalize({ p2: 1001 })).toThrow(/p2/);
    expect(() => ema.normalize({ p3: 2.5 })).toThrow(/inteiro/);
    expect(() => ema.normalize({ s1: 'sim' })).toThrow(/verdadeiro/);
    expect(ema.normalize({ p1: 0, p2: 5000 }, 'lenient')).toMatchObject({ p1: 1, p2: 1000 });
  });
  it('o histórico pedido cresce com o maior período visível (≈ 5 períodos, entre 1000 e 5000 velas)', () => {
    const need = ema.minHistory as (p: EmaParams) => number;
    expect(need(P())).toBe(1000);                          // 200 × 5
    expect(need(P({ p4: 500 }))).toBe(2500);
    expect(need(P({ s5: true, p5: 1000 }))).toBe(5000);
    expect(need(P({ s4: false, s3: false, s2: false, s1: true, p1: 9 }))).toBe(1000);
    expect(need(P({ p6: 1000 }))).toBe(1000);              // linha escondida não conta
  });
  it('a semente deixa de contar com ~5 períodos de histórico (EMA200: 1000 velas vs 5000 dão a mesma coisa até 0,5 % do desvio inicial)', () => {
    const closes = Array.from({ length: 5000 }, (_, i) => 100 + 30 * Math.sin(i / 90) + (i % 7));
    const long = computeAll(ema, P(), closes.map((c, i) => bar(i, c))).at(-1)!.v[3]!;
    const short = computeAll(ema, P(), closes.slice(-1000).map((c, i) => bar(i, c))).at(-1)!.v[3]!;
    expect(Math.abs(long - short) / long).toBeLessThan(1e-4);
  });
});
