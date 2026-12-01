import { describe, expect, it } from 'vitest';
import { MarketStore } from '../../src/store/market-store.ts';

const M = 60_000; const DAY = 86_400_000;

describe('armazenamento dos minutos de fluxo (o que alimenta o painel Volume/CVD/Delta/Liq Δ)', () => {
  it('transações e liquidações gravam-se por canais independentes sobre o mesmo minuto', () => {
    const s = new MarketStore(':memory:');
    s.upsertFlowTrades('k', [{ t: M, buy: 5, sell: 7 }]);
    s.upsertFlowLiquidations('k', [{ t: M, liqBuy: 2, liqSell: 3 }]);
    expect(s.getFlowMinutes('k', 0, 2 * M)).toEqual([{ t: M, buy: 5, sell: 7, liqBuy: 2, liqSell: 3, tradesComplete: true, liqComplete: true }]);
    s.close();
  });
  it('invalidar um canal só retira o «completo» desse canal e mantém os valores', () => {
    const s = new MarketStore(':memory:');
    s.upsertFlowTrades('k', [{ t: M, buy: 5, sell: 7 }]); s.upsertFlowLiquidations('k', [{ t: M, liqBuy: 2, liqSell: 3 }]);
    s.invalidateFlow('k', M, 'trades');
    expect(s.getFlowMinutes('k', 0, 2 * M)[0]).toMatchObject({ tradesComplete: false, liqComplete: true, buy: 5 });
    s.invalidateFlow('k', M, 'liq');
    expect(s.getFlowMinutes('k', 0, 2 * M)[0]).toMatchObject({ liqComplete: false });
    s.close();
  });
  it('a retenção apaga só os minutos mais antigos que o prazo e devolve quantos', () => {
    const s = new MarketStore(':memory:');
    const now = 100 * DAY;
    s.upsertFlowTrades('k', [{ t: now - 40 * DAY, buy: 1, sell: 1 }, { t: now - 29 * DAY, buy: 2, sell: 2 }, { t: now - M, buy: 3, sell: 3 }]);
    expect(s.purgeFlow(30, now)).toBe(1);
    expect(s.getFlowMinutes('k', 0, now + DAY).map((m) => m.buy)).toEqual([2, 3]);
    s.close();
  });
});
