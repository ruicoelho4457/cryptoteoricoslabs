import { describe, expect, it } from 'vitest';
import { utBarColor } from '../../web/src/bar-colors.ts';

describe('utBarColor', () => {
  const css = (n: string) => ({ '--up': '#1769c7', '--down': '#c75f00' } as Record<string, string>)[n] ?? '';
  it('modo normal: as cores do script Pine', () => {
    expect(utBarColor('buy', false, css)).toBe('#4CAF50'); expect(utBarColor('sell', false, css)).toBe('#FF5252'); expect(utBarColor(null, false, css)).toBeNull();
  });
  it('modo daltónico: usa a paleta da app (azul/laranja), nunca o verde/vermelho do script', () => {
    expect(utBarColor('buy', true, css)).toBe('#1769c7'); expect(utBarColor('sell', true, css)).toBe('#c75f00');
  });
});
