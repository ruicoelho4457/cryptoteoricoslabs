import { describe, expect, it } from 'vitest';
import { CandleStore } from '../../src/candle-store.ts';

const DAY = 86_400_000; const NOW = Date.UTC(2026, 10, 15, 12);
const rows = (n: number) => Array.from({ length: n }, (_, i) => { const ts = Math.floor(NOW / DAY) * DAY - (n - i) * DAY; return { ts, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10, state: 'closed' }; });

/** Exchange que, como a Coinbase e a OKX, devolve ZERO velas num primeiro pedido grande (a janela começa antes da cotação) mas serve bem páginas de até 1000. */
function fakeSvc(total: number) {
  const all = rows(total); const calls: Array<{ limit?: number; before?: number }> = [];
  return {
    calls,
    async candles(_k: string, _tf: string, o: { limit?: number; before?: number } = {}) {
      calls.push(o); const limit = o.limit ?? 1000;
      if (o.before === undefined && limit > 1000) return { candles: [], hasMore: false };
      const pool = o.before === undefined ? all : all.filter((r) => r.ts < o.before!);
      const page = pool.slice(-limit); return { candles: page, hasMore: pool.length > page.length };
    },
  };
}

describe('CandleStore: carga inicial em páginas pequenas', () => {
  it('um ativo cujo primeiro pedido grande vem vazio carrega mesmo assim todo o histórico', async () => {
    const svc = fakeSvc(2500); const store = new CandleStore(svc as never, () => NOW);
    const bars = await store.series('x:spot:A/B', '1d', { untilTs: 0 });
    expect(bars).toHaveLength(2500); expect(store.exhausted('x:spot:A/B', '1d')).toBe(true);
    expect(Math.max(...svc.calls.map((c) => c.limit ?? 0))).toBeLessThanOrEqual(1000);
  });
  it('um ativo com poucas velas fica com todas e sem mais pedidos', async () => {
    const svc = fakeSvc(400); const store = new CandleStore(svc as never, () => NOW);
    expect(await store.series('x:spot:A/B', '1d', { untilTs: 0 })).toHaveLength(400); expect(svc.calls).toHaveLength(1);
  });
});
