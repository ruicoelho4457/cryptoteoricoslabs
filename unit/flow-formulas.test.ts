import { describe, expect, it } from 'vitest';
import { aggregateMinutes, binanceKlineToFlow, deltaFromTaker, formatCompact, roundSig, tradeQuote, withCvd, type FlowMinute } from '../../src/flow/formulas.ts';

const M = 60_000;
const min = (t: number, o: Partial<FlowMinute> = {}): FlowMinute => ({ t, buy: 0, sell: 0, liqBuy: 0, liqSell: 0, tradesComplete: true, liqComplete: true, ...o });

describe('deltaFromTaker', () => {
  it('Delta = compra − venda = 2·compra − volume', () => {
    expect(deltaFromTaker(100, 70)).toEqual({ buy: 70, sell: 30, delta: 40 });
    expect(deltaFromTaker(100, 20)).toEqual({ buy: 20, sell: 80, delta: -60 });
    expect(deltaFromTaker(0, 0)).toEqual({ buy: 0, sell: 0, delta: 0 });
  });
  it('rejeita valores inválidos ou incoerentes (compra > volume) em vez de os corrigir', () => {
    expect(deltaFromTaker(100, 101)).toBeNull();
    expect(deltaFromTaker(-1, 0)).toBeNull();
    expect(deltaFromTaker(NaN, 1)).toBeNull();
    expect(deltaFromTaker(null, 1)).toBeNull();
    expect(deltaFromTaker(1, undefined)).toBeNull();
  });
  it('tolera só o ruído de arredondamento', () => {
    const d = deltaFromTaker(100, 100 * (1 + 1e-12))!;
    expect(d.sell).toBe(0); expect(d.delta).toBe(100);
  });
});

describe('binanceKlineToFlow', () => {
  // [openTime, o, h, l, c, vol base, closeTime, vol cotação, nº trades, taker buy base, taker buy cotação, ignore]
  const spot = [1_700_000_000_000, '1', '2', '0.5', '1.5', '10', 1_700_000_059_999, '1500', 42, '4', '600', '0'];
  it('spot/linear: usa o volume e o taker buy EM COTAÇÃO (índices 7 e 10)', () => {
    expect(binanceKlineToFlow(spot, 'quote')).toEqual({ t: 1_700_000_000_000, volume: 1500, buy: 600, sell: 900, delta: -300 });
  });
  it('COIN-M: contratos (5 e 9) × tamanho do contrato = USD', () => {
    const row = [1_700_000_000_000, '1', '2', '0.5', '1.5', '30', 1_700_000_059_999, '0.2', 5, '12', '0.08', '0'];
    expect(binanceKlineToFlow(row, 'inverse', 100)).toEqual({ t: 1_700_000_000_000, volume: 3000, buy: 1200, sell: 1800, delta: -600 });
    expect(binanceKlineToFlow(row, 'inverse', 0)).toBeNull();
  });
  it('linha corrompida → null', () => {
    expect(binanceKlineToFlow(['x'], 'quote')).toBeNull();
    expect(binanceKlineToFlow([1, 0, 0, 0, 0, 0, 0, '10', 0, 0, '11'], 'quote')).toBeNull();
  });
});

describe('tradeQuote', () => {
  it('linear/spot: preço × quantidade; inverso: contratos × tamanho', () => {
    expect(tradeQuote(50, 2, 'quote')).toBe(100);
    expect(tradeQuote(50, 3, 'inverse', 100)).toBe(300);
    expect(tradeQuote(0, 1, 'quote')).toBeNull();
    expect(tradeQuote(1, -1, 'quote')).toBeNull();
    expect(tradeQuote(1, 1, 'inverse', 0)).toBeNull();
  });
});

describe('aggregateMinutes', () => {
  const base = 10 * 5 * M; // alinhado a 5 min
  const five = () => { const m = new Map<number, FlowMinute>(); for (let i = 0; i < 5; i++) m.set(base + i * M, min(base + i * M, { buy: 10 + i, sell: 5, liqBuy: 1, liqSell: 3 })); return m; };
  it('soma minuto a minuto: Delta = Σbuy − Σsell; Liq Δ = Σbuy − Σsell das liquidações', () => {
    const a = aggregateMinutes(five(), base, base + 5 * M);
    expect(a).toEqual({ volume: 60 + 25, buy: 60, sell: 25, delta: 35, liqBuy: 5, liqSell: 15, liqDelta: -10 });
  });
  it('minuto em falta → sem valor (nunca estima)', () => {
    const m = five(); m.delete(base + 2 * M);
    const a = aggregateMinutes(m, base, base + 5 * M);
    expect(a.delta).toBeNull(); expect(a.volume).toBeNull(); expect(a.liqDelta).toBeNull();
  });
  it('transações e liquidações têm cobertura independente', () => {
    const m = five(); m.set(base + M, min(base + M, { buy: 1, sell: 1, liqComplete: false }));
    const a = aggregateMinutes(m, base, base + 5 * M);
    expect(a.delta).not.toBeNull(); expect(a.liqDelta).toBeNull();
    const m2 = five(); m2.set(base + M, min(base + M, { tradesComplete: false }));
    const b = aggregateMinutes(m2, base, base + 5 * M);
    expect(b.delta).toBeNull(); expect(b.liqDelta).toBe(-8); // 4 minutos × (1 − 3); o minuto substituído não tem liquidações
  });
  it('vela em formação: `until` trunca ao minuto corrente mas exige todos os minutos desde a abertura', () => {
    const m = new Map<number, FlowMinute>([[base, min(base, { buy: 4, sell: 1 })], [base + M, min(base + M, { buy: 2, sell: 2 })]]);
    expect(aggregateMinutes(m, base, base + 5 * M).delta).toBeNull(); // vela fechada: faltam minutos
    expect(aggregateMinutes(m, base, base + 5 * M, { until: base + M + 30_000 }).delta).toBe(3); // 2 minutos (o corrente conta inteiro)
    expect(aggregateMinutes(m, base, base + 5 * M, { until: base + 2 * M + 1 }).delta).toBeNull(); // o 3.º minuto não existe
    const late = new Map<number, FlowMinute>([[base + M, min(base + M, { buy: 9, sell: 1 })]]); // gravador arrancou a meio da vela
    expect(aggregateMinutes(late, base, base + 5 * M, { until: base + M + 10_000 }).delta).toBeNull();
    expect(aggregateMinutes(m, base, base + 5 * M, { until: base }).delta).toBeNull();
  });
  it('intervalo desalinhado ou vazio → null', () => {
    expect(aggregateMinutes(five(), base + 1, base + 5 * M).delta).toBeNull();
    expect(aggregateMinutes(five(), base, base).delta).toBeNull();
  });
});

describe('withCvd', () => {
  it('soma acumulada de Delta', () => {
    expect(withCvd([{ delta: 5 }, { delta: -2 }, { delta: 10 }]).map((b) => b.cvd)).toEqual([5, 3, 13]);
  });
  it('uma vela sem Delta quebra o segmento e o CVD recomeça em 0', () => {
    expect(withCvd([{ delta: 5 }, { delta: null }, { delta: 4 }, { delta: 1 }]).map((b) => b.cvd)).toEqual([5, null, 4, 5]);
  });
  it('não altera a entrada', () => {
    const inp = [{ delta: 1 }]; withCvd(inp); expect(inp).toEqual([{ delta: 1 }]);
  });
});

describe('formatCompact', () => {
  it.each([
    [0, '0'], [5, '5'], [12.34, '12.3'], [100, '100'], [999, '999'],
    [1000, '1K'], [1234, '1.23K'], [15_800, '15.8K'], [100_000, '100K'], [999_600, '1M'],
    [14_200_000, '14.2M'], [-14_200_000, '−14.2M'], [1_000_000_000, '1B'], [2_500_000_000, '2.5B'],
  ])('%d → %s', (v, out) => expect(formatCompact(v)).toBe(out));
  it.each([[14_200_000, '14M'], [-14_200_000, '−14M'], [1_234, '1.2K'], [999_600, '1M'], [9_960, '10K'], [12.34, '12'], [5.55, '5.5'], [0, '0'], [1_000_000_000, '1B']])('curto: %d → %s', (v, out) => expect(formatCompact(v, { short: true })).toBe(out));
  it('sinal explícito e valores ausentes', () => {
    expect(formatCompact(12_000_000, { signed: true })).toBe('+12M');
    expect(formatCompact(-3_000, { signed: true })).toBe('−3K');
    expect(formatCompact(0, { signed: true })).toBe('0');
    expect(formatCompact(null)).toBe('—');
    expect(formatCompact(NaN)).toBe('—');
  });
});

describe('formatCompact — valores pequenos não nulos nunca viram «0» (auditoria 2026-11-08)', () => {
  it.each([[0.04, '0.04'], [0.004, '0.004'], [0.96, '0.96'], [0.5, '0.5'], [0.000123, '0.00012']])('curto: %d → %s', (v, out) => expect(formatCompact(v, { short: true })).toBe(out));
  it('com sinal e normal', () => {
    expect(formatCompact(-0.03, { short: true, signed: true })).toBe('−0.03');
    expect(formatCompact(0.04, { short: true, signed: true })).toBe('+0.04');
    expect(formatCompact(0.0123)).toBe('0.0123');
    expect(formatCompact(0, { short: true })).toBe('0'); // zero real continua a ser 0
  });
});

describe('roundSig', () => {
  it('10 algarismos significativos: não perde valores pequenos (BTC) nem sujidade de vírgula flutuante', () => {
    expect(roundSig(0.004123456789123)).toBe(0.004123456789);
    expect(roundSig(0.1 + 0.2)).toBe(0.3);
    expect(roundSig(123456789.123456)).toBe(123456789.1);
    expect(roundSig(null)).toBeNull(); expect(roundSig(NaN)).toBeNull();
  });
});
