import { describe, expect, it } from 'vitest';
import { TradeCandleBuilder } from '../../src/normalizer/trade-candle-builder.ts';
import type { MarketTrade } from '../../src/contracts/index.ts';

const T = Date.UTC(2026, 0, 1, 12, 0);
let n = 0;
const trade = (ts: number, price: number, amount: number, id = String(++n)): MarketTrade => ({
  exchange: 'x', instrumentKey: 'x:spot:A/B', tradeId: id, ts, price, amount, origin: 'websocket', receivedTs: ts, dedupKey: `x#${id}`, quality: { method: 't' },
});

describe('TradeCandleBuilder', () => {
  it('agrega OHLC e volume dentro do período', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    b.ingest(trade(T + 1000, 10, 1));
    b.ingest(trade(T + 2000, 12, 2));
    b.ingest(trade(T + 3000, 9, 1));
    const out = b.ingest(trade(T + 4000, 11, 0.5));
    expect(out.candle).toMatchObject({ ts: T, open: 10, high: 12, low: 9, close: 11, volume: 4.5, state: 'forming', origin: 'derived' });
  });
  it('fecha a vela ao mudar de período e abre a seguinte', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    b.ingest(trade(T + 1000, 10, 1));
    const out = b.ingest(trade(T + 61_000, 20, 1));
    expect(out.closed).toHaveLength(1);
    expect(out.closed[0]).toMatchObject({ ts: T, close: 10, state: 'closed' });
    expect(out.candle).toMatchObject({ ts: T + 60_000, open: 20 });
  });
  it('ignora duplicados e transações atrasadas de períodos já fechados', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    b.ingest(trade(T + 1000, 10, 1, 'a'));
    expect(b.ingest(trade(T + 1000, 10, 1, 'a')).ignored).toBe('duplicate');
    b.ingest(trade(T + 61_000, 20, 1, 'b'));
    expect(b.ingest(trade(T + 2000, 99, 1, 'c')).ignored).toBe('late');
  });
  it('transações fora de ordem no mesmo período respeitam open/close por instante de mercado', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    b.ingest(trade(T + 5000, 11, 1));
    b.ingest(trade(T + 1000, 10, 1)); // chegou depois mas aconteceu antes
    const c = b.ingest(trade(T + 3000, 12, 1)).candle!;
    expect(c.open).toBe(10);
    expect(c.close).toBe(11);
    expect(c.high).toBe(12);
  });
  it('a primeira vela fica marcada como parcial', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    expect(b.ingest(trade(T + 1000, 10, 1)).candle!.quality.notes).toContain('partial-bar-from-trades');
    const second = b.ingest(trade(T + 61_000, 10, 1)).candle!;
    expect(second.quality.notes).toBeUndefined();
  });
  it('closeIfElapsed fecha por tempo e não reabre o período', () => {
    const b = new TradeCandleBuilder('x', 'x:spot:A/B', '1m');
    b.ingest(trade(T + 1000, 10, 1));
    expect(b.closeIfElapsed(T + 30_000)).toBeNull();
    expect(b.closeIfElapsed(T + 60_000)?.state).toBe('closed');
    expect(b.ingest(trade(T + 59_000, 10, 1, 'z')).ignored).toBe('late');
  });
  it('recusa timeframes não fixos', () => {
    expect(() => new TradeCandleBuilder('x', 'k', '1w')).toThrow();
  });
});
