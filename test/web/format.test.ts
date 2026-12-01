import { describe, expect, it } from 'vitest';
import { decimalsOf, fmt, fmtAmount, fmtCompact, fmtFixed, fmtPct, fmtPrice, hms, hueOf, isoMin } from '../../web/src/format.ts';

// Espaço usado pelo Intl em pt-PT como separador de milhares / antes de unidade (pode ser NBSP ou espaço estreito conforme a versão do ICU).
const norm = (s: string) => s.replace(/[  ]/g, ' ');

describe('formatação de números (pt-PT)', () => {
  it('fmtCompact: escalas e arredondamento sem "1000,0 K"', () => {
    const c = (n: number) => norm(fmtCompact(n));
    expect(c(1_234_567)).toBe('1,23 M');
    expect(c(5_600_000_000)).toBe('5,60 B');
    expect(c(12_345)).toBe('12,3 K');
    expect(c(999_950)).toBe('1,00 M');            // antes: "1000,0 K"
    expect(c(999_999)).toBe('1,00 M');
    expect(c(999_999_999)).toBe('1,00 B');        // antes: "1000,00 M"
    expect(c(999_999_999_999)).toBe('1,00 T');
    expect(c(-1_500_000)).toBe('-1,50 M');
    expect(c(-999_999)).toBe('-1,00 M');
    expect(c(0)).toBe('0');
    expect(c(42.1234)).toBe('42,12');
    expect(c(0.5)).toBe('0,5000');
    expect(c(Number.NaN)).toBe('—');
    expect(fmtCompact(null)).toBe('—');
  });

  it('fmtPct: sinal explícito e nunca "-0,00%"', () => {
    expect(fmtPct(12.345)).toBe('+12,35%');
    expect(fmtPct(-3)).toBe('-3,00%');
    expect(fmtPct(0)).toBe('0,00%');
    expect(fmtPct(-0.001)).toBe('0,00%');
    expect(fmtPct(0.004)).toBe('0,00%');
    expect(fmtPct(-0.006)).toBe('-0,01%');
    expect(fmtPct(0.0001, 4)).toBe('+0,0001%');
    expect(fmtPct(undefined)).toBe('—');
  });

  it('fmtPrice mostra todas as casas do valor, nunca menos do que a precisão do instrumento', () => {
    expect(norm(fmtPrice(77_386.9, 2))).toBe('77 386,90');
    expect(fmtPrice(3.895, 2)).toBe('3,895');
    expect(fmtPrice(0.0048735, 2)).toBe('0,0048735');
    expect(fmtPrice(7.5e-7, 2)).toBe('0,00000075');
    expect(fmtPrice(100, 0)).toBe('100');
  });

  it('decimalsOf: inteiros, decimais e notação científica', () => {
    expect([decimalsOf(100), decimalsOf(3.895), decimalsOf(7.5e-7), decimalsOf(1e-7), decimalsOf(1.5e21)]).toEqual([0, 3, 8, 7, 0]);
  });

  it('fmtAmount adapta as casas à grandeza', () => {
    expect(fmtAmount(0.001)).toBe('0,00100');
    expect(fmtAmount(2.5)).toBe('2,5000');
    expect(fmtAmount(15)).toBe('15,000');
    expect(norm(fmtAmount(2500))).toBe('2500,0');
  });

  it('fmtFixed limita o ruído de vírgula flutuante em valores calculados', () => {
    expect(fmtFixed(0.1 + 0.2, 2)).toBe('0,30');
    expect(norm(fmtFixed(77_364.250000001, 2))).toBe('77 364,25');
  });

  it('datas sempre em UTC', () => {
    const t = Date.UTC(2026, 10, 3, 13, 5, 9);
    expect(hms(t)).toBe('13:05:09');
    expect(isoMin(t)).toBe('2026-11-03 13:05');
  });

  it('hueOf é estável e fica em [0, 360)', () => {
    expect(hueOf('NEAR')).toBe(hueOf('NEAR'));
    for (const s of ['A', 'BTC', 'ZZZZZZZZZZ', '1000SATS']) { const h = hueOf(s); expect(h).toBeGreaterThanOrEqual(0); expect(h).toBeLessThan(360); }
  });

  it('fmt limita as casas a [0, 12]', () => {
    expect(fmt(1.5, -3)).toBe('2');
    expect(fmt(1 / 3, 99).split(',')[1]).toHaveLength(12);
  });
});
