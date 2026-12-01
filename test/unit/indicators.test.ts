import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeAll, getIndicator, IndicatorRun, INDICATORS, listIndicators, normalizeParams, ParamError, supertrend, type Bar, type SupertrendOut, type SupertrendParams } from '../../src/indicators/index.ts';

interface Fixture { [set: string]: { bars: Bar[]; cases: Array<{ params: Record<string, unknown>; expected: SupertrendOut[] }> } }
const fixture = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'supertrend.json'), 'utf8')) as Fixture;
const P = (over: Partial<SupertrendParams> = {}): SupertrendParams => supertrend.normalize(over);

const same = (a: number | null, b: number | null, ctx: string) => {
  if (b === null) { expect(a, ctx).toBeNull(); return; }
  expect(a, ctx).not.toBeNull();
  expect(Math.abs(a! - b) <= 1e-9 * Math.max(1, Math.abs(b)), `${ctx}: ${a} vs ${b}`).toBe(true);
};

describe('Supertrend vs referência independente (porte literal do Pine em Python, velas reais da Binance)', () => {
  for (const [set, data] of Object.entries(fixture)) {
    data.cases.forEach((c, k) => {
      it(`${set} · config ${k + 1} (${JSON.stringify(c.params)})`, () => {
        const out = computeAll(supertrend, P(c.params as Partial<SupertrendParams>), data.bars);
        expect(out).toHaveLength(c.expected.length);
        out.forEach((o, i) => {
          const e = c.expected[i]!; const ctx = `${set} #${i}`;
          same(o.up, e.up, `${ctx} up`); same(o.dn, e.dn, `${ctx} dn`); same(o.atr, e.atr, `${ctx} atr`); same(o.line, e.line, `${ctx} line`);
          expect(o.trend, `${ctx} trend`).toBe(e.trend); expect(o.buy, `${ctx} buy`).toBe(e.buy); expect(o.sell, `${ctx} sell`).toBe(e.sell);
        });
      });
    });
  }
});

describe('Supertrend: casos construídos à mão', () => {
  const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ t: i * 60_000, o, h, l, c, v: 1 });

  it('aquecimento: sem bandas até à vela N; ATR = SMA das primeiras N (true range da 1.ª vela = máx − mín)', () => {
    const bars = [bar(0, 10, 12, 8, 11), bar(1, 11, 13, 10, 12), bar(2, 12, 14, 11, 13)]; // tr: 4, 3, 3
    const out = computeAll(supertrend, P({ period: 3, multiplier: 1 }), bars);
    expect(out.map((o) => o.atr)).toEqual([null, null, (4 + 3 + 3) / 3]);
    expect(out[0]!.up).toBeNull(); expect(out[1]!.line).toBeNull();
    expect(out[2]!.up).toBeCloseTo((14 + 11) / 2 - 10 / 3, 12); // hl2 − 1 × atr
    expect(out.every((o) => o.trend === 1 && !o.buy && !o.sell)).toBe(true);
  });

  it('a banda de alta só sobe enquanto o fecho anterior estiver acima dela, e a tendência vira quando o fecho cruza a banda anterior', () => {
    const up = Array.from({ length: 12 }, (_, i) => bar(i, 100 + i, 101 + i, 99 + i, 100.5 + i));
    const crash = [bar(12, 112, 112, 80, 81), bar(13, 81, 82, 78, 79)];
    const recover = Array.from({ length: 10 }, (_, i) => bar(14 + i, 80 + i * 6, 82 + i * 6, 79 + i * 6, 81 + i * 6));
    const out = computeAll(supertrend, P({ period: 3, multiplier: 1 }), [...up, ...crash, ...recover]);
    const bands = out.slice(3, 12).map((o) => o.up!);
    expect(bands.every((v, i) => i === 0 || v >= bands[i - 1]!)).toBe(true); // só sobe
    expect(out[12]!.trend).toBe(-1); expect(out[12]!.sell).toBe(true); expect(out[12]!.line).toBe(out[12]!.dn);
    expect(out.filter((o) => o.sell)).toHaveLength(1);
    expect(out.some((o) => o.buy)).toBe(true);
    expect(out.filter((o) => o.buy || o.sell).length).toBeGreaterThanOrEqual(2);
  });

  it('sinais só na vela da viragem (nunca em duas velas seguidas) e alternam buy/sell', () => {
    const data = fixture['BTCUSDT_1h']!.bars;
    const out = computeAll(supertrend, P(), data);
    const flips = out.map((o, i) => ({ i, side: o.buy ? 'buy' : o.sell ? 'sell' : null })).filter((x) => x.side);
    expect(flips.length).toBeGreaterThan(3);
    flips.forEach((f, k) => { if (k > 0) { expect(f.side).not.toBe(flips[k - 1]!.side); expect(f.i).toBeGreaterThan(flips[k - 1]!.i); } });
  });

  it('linha = banda de alta em tendência 1 e banda de baixa em tendência -1', () => {
    const out = computeAll(supertrend, P(), fixture['NEARUSDT_5m']!.bars);
    for (const o of out) if (o.line !== null) expect(o.line).toBe(o.trend === 1 ? o.up : o.dn);
  });
});

describe('IndicatorRun: atualização em tempo real = cálculo completo', () => {
  const bars = fixture['BTCUSDT_1h']!.bars.slice(0, 200);
  const params = P();
  const full = computeAll(supertrend, params, bars);

  it('velas acrescentadas uma a uma (com várias atualizações da vela em formação) dão exatamente o cálculo completo', () => {
    const run = new IndicatorRun(supertrend, params);
    for (const b of bars) {
      // a vela em formação evolui: abertura → … → valores finais
      run.upsert({ ...b, h: b.o, l: b.o, c: b.o });
      run.upsert({ ...b, c: (b.o + b.c) / 2, h: Math.max(b.o, (b.o + b.c) / 2), l: Math.min(b.o, (b.o + b.c) / 2) });
      run.upsert(b);
    }
    expect(run.outputs).toEqual(full);
  });

  it('atualizar a última vela devolve o índice dela e só recalcula esse ponto', () => {
    const run = new IndicatorRun(supertrend, params);
    run.setBars(bars);
    const last = bars.at(-1)!;
    expect(run.upsert({ ...last, c: last.c * 1.01 })).toBe(bars.length - 1);
    expect(run.outputs.slice(0, -1)).toEqual(full.slice(0, -1));
    expect(run.upsert(last)).toBe(bars.length - 1);
    expect(run.outputs).toEqual(full);
  });

  it('uma vela antiga corrigida (reconciliação) recalcula dali para a frente e volta ao valor original ao repor', () => {
    const run = new IndicatorRun(supertrend, params);
    run.setBars(bars);
    const k = 120;
    const changed = run.upsert({ ...bars[k]!, h: bars[k]!.h * 1.05, c: bars[k]!.c * 1.04 });
    expect(changed).toBe(k);
    expect(run.outputs.slice(0, k)).toEqual(full.slice(0, k));
    expect(run.outputs.slice(k)).not.toEqual(full.slice(k));
    run.upsert(bars[k]!);
    expect(run.outputs).toEqual(full);
  });

  it('vela anterior ao início é ignorada; vela em falta no meio é inserida pela ordem certa', () => {
    const run = new IndicatorRun(supertrend, params);
    run.setBars(bars.filter((_, i) => i !== 50));
    expect(run.upsert({ ...bars[0]!, t: bars[0]!.t - 3_600_000 })).toBe(-1);
    expect(run.upsert(bars[50]!)).toBe(50);
    expect(run.outputs).toEqual(full);
    expect(run.length).toBe(bars.length);
  });

  it('o cálculo não depende do ponto de partida a longo prazo (converge): 1000 vs 400 velas dão o mesmo nas últimas 100', () => {
    const long = (() => {
      const base = fixture['BTCUSDT_1h']!.bars;
      return [...base, ...base.map((b) => ({ ...b, t: b.t + base.length * 3_600_000 }))]; // 800 velas
    })();
    const a = computeAll(supertrend, params, long);
    const b = computeAll(supertrend, params, long.slice(400));
    // ATR (RMA) converge; a banda/tendência também após a primeira viragem
    const tail = (arr: SupertrendOut[]) => arr.slice(-100);
    tail(a).forEach((o, i) => same(tail(b)[i]!.atr, o.atr, `atr ${i}`));
    expect(tail(a).map((o) => o.trend)).toEqual(tail(b).map((o) => o.trend));
  });
});

describe('parâmetros e registo', () => {
  it('predefinições iguais às do script original', () => {
    expect(supertrend.normalize({})).toEqual({ period: 10, multiplier: 3, source: 'hl2', rmaAtr: true, showSignals: true, highlighter: true });
  });
  it('modo estrito (MCP/API) recusa valores inválidos com mensagem clara; modo leniente (interface) corrige', () => {
    expect(() => supertrend.normalize({ period: 0 })).toThrow(ParamError);
    expect(() => supertrend.normalize({ period: 2.5 })).toThrow(/inteiro/);
    expect(() => supertrend.normalize({ multiplier: 'x' })).toThrow(/número/);
    expect(() => supertrend.normalize({ source: 'vwap' })).toThrow(/um de/);
    expect(() => supertrend.normalize({ nope: 1 })).toThrow(/desconhecido/);
    expect(() => supertrend.normalize(5)).toThrow(/objeto/);
    expect(supertrend.normalize({ period: 0, multiplier: 999, source: 'vwap', rmaAtr: 'sim' }, 'lenient')).toMatchObject({ period: 1, multiplier: 50, source: 'hl2', rmaAtr: true });
    expect(supertrend.normalize({ period: '14' }, 'lenient').period).toBe(14);
  });
  it('registo: supertrend disponível e com esquema de parâmetros completo', () => {
    expect(getIndicator('supertrend')).toBe(INDICATORS['supertrend']);
    expect(getIndicator('nope')).toBeUndefined();
    expect(listIndicators().map((d) => d.id)).toContain('supertrend');
    expect(normalizeParams(supertrend.params, undefined)).toHaveProperty('period', 10);
    expect(supertrend.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
