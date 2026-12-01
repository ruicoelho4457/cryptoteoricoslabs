/** Cores do Pine v4 do UT Bot (color.green / color.red). */
export const UT_GREEN = '#4CAF50'; export const UT_RED = '#FF5252'; export const UT_BLUE = '#2196F3';

/**
 * Cor da vela pintada pelo UT Bot. No modo daltónico usa a paleta da app (`--up`/`--down`, azul/laranja): o verde/vermelho fixo do script ignorava-a e a
 * direção ficava só na cor (DESIGN.md: «a direção nunca depende só da cor»).
 */
export function utBarColor(side: 'buy' | 'sell' | null, colorblind: boolean, readCss: (name: string) => string): string | null {
  if (side === null) return null;
  if (colorblind) return readCss(side === 'buy' ? '--up' : '--down') || (side === 'buy' ? UT_GREEN : UT_RED);
  return side === 'buy' ? UT_GREEN : UT_RED;
}
