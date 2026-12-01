import { describe, expect, it } from 'vitest';
import { htfAuto, htfFor, ltfAuto, ltfFor, tfSeconds } from '../../../src/indicators/obfvg/mtf.ts';
import { obfvgDef, splitParams } from '../../../src/indicators/obfvg/def.ts';
import { OBFVG_DEFAULTS } from '../../../src/indicators/obfvg/params.ts';
import { OBFVG_SPECS } from '../../../src/indicators/obfvg/params-spec.ts';

describe('OB/FVG · esquema de parâmetros gerado do Pine', () => {
  it('cada parâmetro de cálculo tem esquema e o valor por omissão do esquema é o do motor', () => {
    const byKey = new Map(OBFVG_SPECS.map((s) => [s.key, s]));
    for (const [k, v] of Object.entries(OBFVG_DEFAULTS)) {
      const s = byKey.get(k);
      expect(s, `falta esquema de ${k}`).toBeDefined();
      if (k === 'simFrom' || k === 'xFrom') continue; // timestamp('01 Jan 2025') em UTC: o motor guarda ms
      expect(s!.default, k).toEqual(v);
    }
  });
  it('as chaves de desenho estão marcadas e a normalização completa/valida', () => {
    const p = obfvgDef.normalize({ minQuality: 70, plotOB: true });
    expect(p.minQuality).toBe(70); expect(p.plotOB).toBe(true); expect(p.emaFastLength).toBe(21);
    expect(() => obfvgDef.normalize({ minQuality: 500 })).toThrow(/intervalo/);
    expect(() => obfvgDef.normalize({ nome: 1 })).toThrow(/desconhecido/);
    const { compute, view } = splitParams(p);
    expect(compute.minQuality).toBe(70); expect(view.plotOB).toBe(true); expect('plotOB' in compute).toBe(false);
  });
  it('datas aceitam AAAA-MM-DD', () => {
    expect(obfvgDef.normalize({ simFrom: '2025-01-01' }).simFrom).toBe(Date.UTC(2025, 0, 1));
  });
});

describe('OB/FVG · timeframes automáticos (f_ltfAuto / f_autoHTF do Pine)', () => {
  it.each([['3m', '1m', '1h'], ['1m', '1m', '15m'], ['5m', '1m', '1h'], ['15m', '5m', '4h'], ['30m', '5m', '4h'], ['1h', '15m', '1d'], ['4h', '30m', '1d'], ['1d', '1h', '1w'], ['1w', '4h', '1M']])('%s → LTF %s · HTF %s', (tf, ltf, htf) => {
    expect(ltfAuto(tfSeconds(tf))).toBe(ltf); expect(htfAuto(tfSeconds(tf))).toBe(htf);
  });
  it('modo manual e travão «nunca maior que o gráfico»', () => {
    expect(ltfFor('60', '1d')).toBe('1h'); expect(ltfFor('60', '15m')).toBe('15m'); expect(ltfFor('Auto', '1m')).toBe('1m');
    expect(htfFor('Manual', '240', '15m')).toBe('4h'); expect(htfFor('Manual', 'D', '1h')).toBe('1d'); expect(htfFor('Auto', '240', '1d')).toBe('1w');
  });
});
