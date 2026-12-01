import { describe, expect, it } from 'vitest';
import { runDaily } from './harness.ts';

/**
 * Resumo da carteira («SAÍDAS CONSOLIDADAS») lido do ECRÃ do TradingView (v14.7.4-R, capturas de 2026-11-08 20:27): é a verdade-terreno dos totais.
 * Só entram valores que não dependem da vela em formação (acerto, realizado, caixa, drawdown, taxas); património/em aberto do ETH dependem do preço ao vivo.
 */
const SCREEN = {
  BTCUSDT: { wins: 12, losses: 7, realized: 1320.36, cash: 11320.36, lots: 0, maxDD: 3.79, fees: 78.65 },
  ETHUSDT: { wins: 12, losses: 7, realized: 3274.37, cash: 12274.37, lots: 1, maxDD: 8.35, fees: 84.56 },
} as const;

describe.each(['BTCUSDT', 'ETHUSDT'] as const)('%s v14704 · resumo da carteira = ecrã do TradingView', (sym) => {
  const run = runDaily({}, sym, 'v14704', true);
  const x = run.eng.lots; const s = SCREEN[sym];
  it('acerto, ganhos/perdas, realizado, caixa, lotes abertos, drawdown e taxas', () => {
    expect([x.wins, x.losses, x.lots.length]).toEqual([s.wins, s.losses, s.lots]);
    expect(Math.round(x.realized * 100) / 100).toBe(s.realized);
    expect(Math.round(x.cash * 100) / 100).toBe(s.cash);
    expect(Math.round(x.maxDD * 100) / 100).toBe(s.maxDD);
    expect(Math.round(x.paidFees * 100) / 100).toBe(s.fees);
  });
  it('acerto em % = ganhos / fechados', () => {
    expect(Math.round((1000 * x.wins) / x.closed) / 10).toBe(63.2);
  });
});
