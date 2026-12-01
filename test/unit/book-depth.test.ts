import { afterEach, describe, expect, it } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { bookLimitFor, OrderBookCollector } from '../../src/collector/orderbook-collector.ts';
import { loadConfig } from '../../src/config.ts';
import type { Instrument, MarketDataEvent } from '../../src/contracts/index.ts';
import type { PublicExchange, RawBook } from '../../src/connector/public-exchange.ts';
import { silentLogger } from '../../src/logger.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000) { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(5); } }

const deepBook = (n: number): RawBook => ({ bids: Array.from({ length: n }, (_, i) => [100 - i * 0.1, 1 + i]), asks: Array.from({ length: n }, (_, i) => [100.1 + i * 0.1, 1 + i]), nonce: 1, timestamp: Date.now() });
const inst = (exchange: string, marketType: Instrument['marketType'] = 'swap'): Instrument => ({ key: `${exchange}:${marketType}:A/B`, exchange, marketType, contractType: marketType === 'spot' ? 'spot' : 'linear', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' });

describe('limites do livro por exchange (medidos no BTC)', () => {
  it('OKX 400, Bybit 200 só em derivados (spot mantém 50), Kraken 25, resto (incl. Binance) 20', () => {
    expect(bookLimitFor('binance', 'spot')).toBe(20);
    expect(bookLimitFor('binance', 'swap')).toBe(20);
    expect(bookLimitFor('okx', 'swap')).toBe(400);
    expect(bookLimitFor('bybit', 'swap')).toBe(200);
    expect(bookLimitFor('bybit', 'future')).toBe(200);
    expect(bookLimitFor('bybit', 'spot')).toBe(50);
    expect(bookLimitFor('kraken', 'spot')).toBe(25);
    expect(bookLimitFor('coinbase', 'spot')).toBe(20);
  });
});

describe('OrderBookCollector — profundidade publicada', () => {
  let c: OrderBookCollector | undefined;
  afterEach(async () => { await c?.stop(); });
  function run(i: Instrument, levels: number, cfgDepth = 20) {
    const limits: number[] = [];
    let sent = false;
    const fake = {
      has: { watchOrderBook: true, unWatchOrderBook: true },
      watchOrderBook: (_s: string, limit: number) => { limits.push(limit); if (!sent) { sent = true; return Promise.resolve(deepBook(levels)); } return new Promise<RawBook>(() => {}); },
      fetchOrderBook: async () => deepBook(5), unWatchOrderBook: async () => {},
    };
    const bus = new MarketDataBus(silentLogger);
    const events: MarketDataEvent[] = [];
    bus.subscribe({}, (e) => events.push(e));
    c = new OrderBookCollector({ cfg: loadConfig({ CTL_BOOK_DEPTH: String(cfgDepth), CTL_BOOK_INTERVAL_MS: '50', CTL_STALE_AFTER_MS: '60000' }), inst: i, exchange: fake as unknown as PublicExchange, bus, log: silentLogger, backoff: { baseMs: 10, maxMs: 20 } });
    c.start();
    return { limits, snaps: () => events.filter((e): e is Extract<MarketDataEvent, { type: 'orderbook-snapshot' }> => e.type === 'orderbook-snapshot') };
  }
  it('Binance: pede 20 níveis ao CCXT e publica só CTL_BOOK_DEPTH (mesmo que chegue um livro mais fundo)', async () => {
    const r = run(inst('binance'), 300);
    await until(() => r.snaps().length === 1);
    expect(r.limits[0]).toBe(20);
    expect(r.snaps()[0]!.snapshot.bids).toHaveLength(20);
    expect(r.snaps()[0]!.snapshot.asks).toHaveLength(20);
  });
  it('Bybit derivado pede 200; Bybit spot continua a pedir 50', async () => {
    const a = run(inst('bybit', 'swap'), 5); await until(() => a.limits.length > 0); expect(a.limits[0]).toBe(200); await c!.stop();
    const b = run(inst('bybit', 'spot'), 5); await until(() => b.limits.length > 0); expect(b.limits[0]).toBe(50);
  });
  it('qualquer exchange publica só CTL_BOOK_DEPTH níveis', async () => {
    const r = run(inst('fake'), 300, 7);
    await until(() => r.snaps().length === 1);
    expect(r.snaps()[0]!.snapshot.bids).toHaveLength(7);
  });
});
