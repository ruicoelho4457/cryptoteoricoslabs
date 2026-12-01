import { afterEach, describe, expect, it } from 'vitest';
import { OrderBookCollector, topOfBook, bookLimitFor } from '../../src/collector/orderbook-collector.ts';
import { LiquidationCollector } from '../../src/collector/liquidation-collector.ts';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import type { PublicExchange, RawBook, RawLiquidation } from '../../src/connector/public-exchange.ts';
import type { Instrument, MarketDataEvent } from '../../src/contracts/index.ts';

// SIMULADO: valida a lógica dos coletores com uma exchange falsa. A conectividade real está em test/live/05-categories.test.ts.
const inst: Instrument = { key: 'fake:swap:A/B:B', exchange: 'fake', marketType: 'swap', contractType: 'linear', symbol: 'A/B:B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(5); } }

describe('topOfBook', () => {
  it('limita a profundidade, ordena e descarta níveis inválidos', () => {
    const book: RawBook = { bids: [[99, 1], [100, 2], [98, 0], [97, NaN]], asks: [[103, 1], [101, 1], [102, 3]] };
    const t = topOfBook(book, 2);
    expect(t.bids).toEqual([{ price: 100, amount: 2 }, { price: 99, amount: 1 }]);
    expect(t.asks).toEqual([{ price: 101, amount: 1 }, { price: 102, amount: 3 }]);
    expect(t.notes).toEqual(['bids-resorted', 'asks-resorted']);
  });
  it('não percorre livros gigantes (só um prefixo)', () => {
    const asks = Array.from({ length: 20000 }, (_, i) => [100 + i, 1] as [number, number]);
    const bids = Array.from({ length: 20000 }, (_, i) => [99 - i, 1] as [number, number]);
    const t = topOfBook({ bids, asks }, 20);
    expect(t.bids).toHaveLength(20);
    expect(t.bids[0]!.price).toBe(99);
  });
  it('a Kraken usa um limit aceite (25) e as outras o padrão', () => {
    expect(bookLimitFor('kraken')).toBe(25);
    expect(bookLimitFor('coinbase')).toBe(20);
  });
});

class FakeBookExchange {
  has = { watchOrderBook: true, unWatchOrderBook: true };
  queue: Array<RawBook | Error> = [];
  waiter: ((v: RawBook | Error) => void) | null = null;
  unwatch = 0;
  push(v: RawBook | Error) { if (this.waiter) { const w = this.waiter; this.waiter = null; w(v); } else this.queue.push(v); }
  watchOrderBook(): Promise<RawBook> {
    return new Promise((res, rej) => { const d = (v: RawBook | Error) => (v instanceof Error ? rej(v) : res(v)); const n = this.queue.shift(); if (n) d(n); else this.waiter = d; });
  }
  async fetchOrderBook(): Promise<RawBook> { return { bids: [[100, 1]], asks: [[101, 1]] }; }
  async unWatchOrderBook() { this.unwatch++; }
}
const book = (bid: number, ask: number, nonce?: number, extra = 1): RawBook => ({ bids: [[bid, extra], [bid - 1, 1]], asks: [[ask, extra], [ask + 1, 1]], nonce, timestamp: Date.now() });

describe('OrderBookCollector (simulado)', () => {
  let c: OrderBookCollector;
  afterEach(async () => { await c?.stop(); });
  function make(intervalMs = 30) {
    const fake = new FakeBookExchange();
    const bus = new MarketDataBus(silentLogger);
    const events: MarketDataEvent[] = [];
    bus.subscribe({}, (e) => events.push(e));
    const cfg = loadConfig({ CTL_BOOK_INTERVAL_MS: String(Math.max(50, intervalMs)), CTL_BOOK_DEPTH: '2', CTL_STALE_AFTER_MS: '60000' });
    c = new OrderBookCollector({ cfg, inst, exchange: fake as unknown as PublicExchange, bus, log: silentLogger, backoff: { baseMs: 10, maxMs: 20 } });
    c.start();
    return { fake, events, snaps: () => events.filter((e): e is Extract<MarketDataEvent, { type: 'orderbook-snapshot' }> => e.type === 'orderbook-snapshot') };
  }

  it('publica instantâneos limitados à profundidade configurada e não repete livros idênticos', async () => {
    const { fake, snaps } = make();
    await until(() => fake.waiter !== null);
    fake.push(book(100, 101, 1));
    await until(() => snaps().length === 1);
    fake.push(book(100, 101, 2)); // igual no que se publica (só a sequência mudou)
    await wait(120);
    expect(snaps()).toHaveLength(1);
    fake.push(book(100, 102, 3));
    await until(() => snaps().length === 2);
    const s = snaps()[1]!.snapshot;
    expect(s.bids).toHaveLength(2);
    expect(s.sequence).toBe(3);
    expect(s.depth).toBe(2);
  });

  it('o último estado nunca se perde: atualizações rápidas são agrupadas e a final é publicada', async () => {
    const { fake, snaps } = make(200);
    await until(() => fake.waiter !== null);
    fake.push(book(100, 101, 1));
    await until(() => snaps().length === 1);
    for (let i = 2; i <= 6; i++) { fake.push(book(100 + i, 110 + i, i)); await wait(5); }
    await until(() => snaps().length >= 2, 1500);
    await wait(300);
    expect(snaps().at(-1)!.snapshot.bids[0]!.price).toBe(106); // o estado mais recente
    expect(snaps().length).toBeLessThan(5);
  });

  it('nunca publica dois instantâneos mais próximos que o intervalo nem o mesmo livro duas vezes seguidas (padrão A,B,A)', async () => {
    const fake = new FakeBookExchange();
    const bus = new MarketDataBus(silentLogger);
    const pubs: Array<{ at: number; top: number }> = [];
    bus.subscribe({ types: ['orderbook-snapshot'] }, (e) => { if (e.type === 'orderbook-snapshot') pubs.push({ at: Date.now(), top: e.snapshot.bids[0]!.price }); });
    const cfg = loadConfig({ CTL_BOOK_INTERVAL_MS: '60', CTL_BOOK_DEPTH: '2', CTL_STALE_AFTER_MS: '60000' });
    c = new OrderBookCollector({ cfg, inst, exchange: fake as unknown as PublicExchange, bus, log: silentLogger, backoff: { baseMs: 10, maxMs: 20 } });
    c.start();
    await until(() => fake.waiter !== null);
    for (let i = 0; i < 80; i++) { fake.push(book(i % 3 === 2 ? 100 : 100 + (i % 3), 120, i)); await wait(7); }
    await wait(200);
    expect(pubs.length).toBeGreaterThan(3);
    for (let i = 1; i < pubs.length; i++) {
      expect(pubs[i]!.at - pubs[i - 1]!.at).toBeGreaterThanOrEqual(55);
      expect(pubs[i]!.top).not.toBe(pubs[i - 1]!.top);
    }
  }, 10_000);

  it('livro incompleto logo após subscrever (poucos níveis) não é publicado durante o arranque', async () => {
    const { fake, snaps } = make();
    await until(() => fake.waiter !== null);
    fake.push({ bids: [[100, 1]], asks: [[101, 1]], nonce: 1, timestamp: Date.now() }); // 1 nível: livro parcial
    await wait(100);
    expect(snaps()).toHaveLength(0);
  });

  it('livro cruzado não é publicado e, se persistir, força nova subscrição', async () => {
    const { fake, snaps, events } = make();
    await until(() => fake.waiter !== null);
    fake.push(book(100, 101, 1));
    await until(() => snaps().length === 1);
    for (let i = 0; i < 8; i++) fake.push(book(105, 104, 2 + i)); // bid ≥ ask
    await until(() => events.some((e) => e.type === 'status' && e.status.state === 'recovering'), 3000);
    expect(snaps()).toHaveLength(1);
    await until(() => fake.unwatch > 0, 2000); // a subscrição antiga é libertada depois do backoff
  });

  it('assinala regressão do número de sequência', async () => {
    const { fake, snaps } = make();
    await until(() => fake.waiter !== null);
    fake.push(book(100, 101, 10));
    await until(() => snaps().length === 1);
    fake.push(book(100, 102, 5));
    await until(() => snaps().length === 2);
    expect(snaps()[1]!.snapshot.quality.notes).toContain('sequence-regression');
  });
});

describe('LiquidationCollector (simulado)', () => {
  it('passa a live sem liquidações (o watch só devolve quando há uma) e deduplica as recebidas', async () => {
    const bus = new MarketDataBus(silentLogger);
    const events: MarketDataEvent[] = [];
    bus.subscribe({}, (e) => events.push(e));
    let resolveWatch: ((r: RawLiquidation[]) => void) | null = null;
    const fake = { has: { watchLiquidations: true, unWatchLiquidations: false }, watchLiquidations: () => new Promise<RawLiquidation[]>((r) => { resolveWatch = r; }), unWatchLiquidations: async () => {} };
    const c = new LiquidationCollector({ cfg: loadConfig({}), inst, exchange: fake as unknown as PublicExchange, bus, log: silentLogger });
    c.start();
    await until(() => events.some((e) => e.type === 'status' && e.status.state === 'live'), 5000);
    const liq = { timestamp: Date.now(), price: 100, baseValue: 2, quoteValue: 200, side: 'sell' };
    resolveWatch!([liq, liq]);
    await until(() => events.some((e) => e.type === 'liquidation'));
    await wait(30);
    expect(events.filter((e) => e.type === 'liquidation')).toHaveLength(1);
    const l = (events.find((e) => e.type === 'liquidation') as Extract<MarketDataEvent, { type: 'liquidation' }>).liquidation;
    expect(l.quality.notes).toContain('cobertura-parcial');
    expect(l.orderSide).toBe('sell');
    await c.stop();
  }, 15_000);
});
