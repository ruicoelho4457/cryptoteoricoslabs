import { describe, expect, it } from 'vitest';
import { alignDown, isFixedTimeframe, timeframeMs } from '../../src/util/timeframe.ts';

describe('timeframe', () => {
  it('converte para ms', () => {
    expect(timeframeMs('1s')).toBe(1000);
    expect(timeframeMs('5m')).toBe(300_000);
    expect(timeframeMs('4h')).toBe(14_400_000);
    expect(timeframeMs('1d')).toBe(86_400_000);
    expect(timeframeMs('1w')).toBe(604_800_000);
  });
  it('rejeita formatos inválidos', () => {
    expect(() => timeframeMs('5x')).toThrow();
    expect(() => timeframeMs('m5')).toThrow();
  });
  it('só considera fixos os timeframes ≤ 1d', () => {
    expect(isFixedTimeframe('1m')).toBe(true);
    expect(isFixedTimeframe('1d')).toBe(true);
    expect(isFixedTimeframe('3d')).toBe(false);
    expect(isFixedTimeframe('1w')).toBe(false);
    expect(isFixedTimeframe('1M')).toBe(false);
  });
  it('alinha timestamps ao início do período em UTC', () => {
    const t = Date.UTC(2026, 10, 2, 15, 7, 31, 500);
    expect(alignDown(t, '1m')).toBe(Date.UTC(2026, 10, 2, 15, 7));
    expect(alignDown(t, '1h')).toBe(Date.UTC(2026, 10, 2, 15));
    expect(alignDown(t, '1d')).toBe(Date.UTC(2026, 10, 2));
  });
});
