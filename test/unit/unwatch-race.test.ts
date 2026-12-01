import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResilientFeed } from '../../src/collector/resilient-feed.ts';
import { PublicExchange } from '../../src/connector/public-exchange.ts';
import { silentLogger } from '../../src/logger.ts';

// Causa raiz medida (2026-11-03, ccxt real contra um servidor WS local): um unWatch emitido enquanto a ligação estava em baixo
// fica pendente no CCXT; quando a ligação volta, o UNSUBSCRIBE chega DEPOIS de o watch novo ter começado e o CCXT rejeita esse watch
// com UnsubscribeError (`cleanUnsubscription`). O `bounded()` desistia de esperar mas não cancelava o unWatch.
function fakeCcxt() {
  const calls: string[] = [];
  let finishUnwatch!: () => void;
  const unwatchDone = new Promise<void>((r) => { finishUnwatch = r; });
  const ex = {
    id: 'fake', name: 'Fake', has: { unWatchTrades: true, unWatchOHLCV: true, unWatchOrderBook: true, watchTrades: true }, options: {}, timeframes: {},
    unWatchTrades: vi.fn(async () => { calls.push('unWatchTrades:start'); await unwatchDone; calls.push('unWatchTrades:end'); }),
    watchTrades: vi.fn(async () => { calls.push('watchTrades'); return []; }),
    unWatchOHLCV: vi.fn(async () => { calls.push('unWatchOHLCV'); }),
    watchOHLCV: vi.fn(async () => { calls.push('watchOHLCV'); return []; }),
  };
  return { ex, calls, finishUnwatch };
}
const facade = (ex: object) => new PublicExchange({ exchangeId: 'fake', venue: 'binance', marketTypes: ['spot'], builderFee: false, log: silentLogger, exchange: ex });

describe('PublicExchange: um watch espera pelo unWatch pendente da mesma subscrição', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('o watch novo só é emitido depois de o unWatch anterior terminar', async () => {
    const { ex, calls, finishUnwatch } = fakeCcxt();
    const f = facade(ex);
    void f.unWatchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(10);
    const w = f.watchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(['unWatchTrades:start']); // o watch está retido
    finishUnwatch();
    await vi.advanceTimersByTimeAsync(10);
    await w;
    expect(calls).toEqual(['unWatchTrades:start', 'unWatchTrades:end', 'watchTrades']);
  });

  it('mesmo que o bounded() já tenha desistido de esperar (5 s), o watch continua a respeitar a ordem até ao limite de espera', async () => {
    const { ex, calls, finishUnwatch } = fakeCcxt();
    const f = facade(ex);
    void f.unWatchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(5_500); // bounded já devolveu
    const w = f.watchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).not.toContain('watchTrades');
    finishUnwatch();
    await vi.advanceTimersByTimeAsync(10);
    await w;
    expect(calls.at(-1)).toBe('watchTrades');
    expect(calls.indexOf('unWatchTrades:end')).toBeLessThan(calls.indexOf('watchTrades'));
  });

  it('um unWatch que nunca termina não bloqueia o watch para sempre (limite de 15 s)', async () => {
    const { ex, calls } = fakeCcxt();
    const f = facade(ex);
    void f.unWatchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(10);
    const w = f.watchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(15_100);
    await w;
    expect(calls).toContain('watchTrades');
  });

  it('subscrições diferentes não se bloqueiam (outro símbolo, outro timeframe)', async () => {
    const { ex, calls } = fakeCcxt();
    const f = facade(ex);
    void f.unWatchTrades('BTC/USDT');
    await vi.advanceTimersByTimeAsync(10);
    await f.watchTrades('ETH/USDT');
    await f.watchOHLCV('BTC/USDT', '1m');
    expect(calls).toEqual(['unWatchTrades:start', 'watchTrades', 'watchOHLCV']);
  });
});

describe('ResilientFeed: UnsubscribeError é um cancelamento, não uma falha', () => {
  const unsub = () => Object.assign(new Error('fake trade::BTC/USDT'), { name: 'UnsubscribeError' });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeEach(() => { vi.useRealTimers(); });

  it('volta a subscrever logo (sem backoff, sem contar tentativa, sem aviso) e repõe os dados em falta (setup(recovering=true))', async () => {
    const warn = vi.fn();
    const log = { ...silentLogger, warn, child: () => log } as typeof silentLogger;
    const states: string[] = [];
    const setups: boolean[] = [];
    let n = 0;
    const feed: ResilientFeed = new ResilientFeed({
      name: 't', staleAfterMs: 10_000, backoffBaseMs: 5_000, backoffMaxMs: 5_000, log,
      onState: (s) => states.push(s),
      hooks: {
        setup: async (rec) => { setups.push(rec); },
        step: async () => { await wait(2); n += 1; if (n === 1) throw unsub(); feed.markData(); },
        teardown: async () => {},
      },
    });
    const t0 = Date.now();
    feed.start();
    for (let i = 0; i < 200 && feed.currentState !== 'live'; i++) await wait(5);
    await feed.stop();
    expect(feed.currentState).toBe('stopped');
    expect(Date.now() - t0).toBeLessThan(1000);            // backoff de 5 s não foi aplicado
    expect(setups).toEqual([false, true]);                   // recuperação de lacunas pedida
    expect(states).not.toContain('recovering') ;
    expect(warn).not.toHaveBeenCalled();
    expect(feed.attempts).toBe(0);
  });

  it('se se repetir sem nunca chegar um dado, passa a falha normal (com backoff) em vez de girar em vazio', async () => {
    const warn = vi.fn();
    const log = { ...silentLogger, warn, child: () => log } as typeof silentLogger;
    let n = 0;
    const feed = new ResilientFeed({
      name: 't', staleAfterMs: 10_000, backoffBaseMs: 20, backoffMaxMs: 20, log, onState: () => {},
      hooks: { setup: async () => {}, step: async () => { n += 1; await wait(1); throw unsub(); }, teardown: async () => {} },
    });
    feed.start();
    await wait(150);
    await feed.stop();
    expect(warn).toHaveBeenCalled();                         // acabou tratado como falha
    expect(n).toBeLessThan(40);                              // e não girou em ciclo apertado
  });
});

describe('PublicExchange: livros que o CCXT não sabe largar', () => {
  const noUnwatch = () => {
    const orderbooks: Record<string, unknown> = { 'BTC/USD': {}, 'ETH/USD': {} };
    const ex = { id: 'fake', name: 'Fake', has: { watchOrderBook: true }, options: {}, timeframes: {}, orderbooks, watchOrderBook: vi.fn(async () => ({})), close: vi.fn(async () => {}) };
    return { ex, orderbooks };
  };
  const mk = (ex: object) => new PublicExchange({ exchangeId: 'fake', venue: 'kraken', marketTypes: ['spot'], builderFee: false, log: silentLogger, exchange: ex });

  it('regista os livros órfãos e larga-os (fecha ligações e limpa a cache) quando a instância fica sem recolhas', async () => {
    const { ex, orderbooks } = noUnwatch();
    const f = mk(ex);
    await f.watchOrderBook('BTC/USD'); await f.watchOrderBook('ETH/USD');
    await f.unWatchOrderBook('BTC/USD'); await f.unWatchOrderBook('ETH/USD');
    expect(f.orphanedBooks).toBe(2);
    expect(await f.releaseOrphans()).toBe(2);
    expect(ex.close).toHaveBeenCalledTimes(1);
    expect(orderbooks).toEqual({});
    expect(f.orphanedBooks).toBe(0);
    expect(await f.releaseOrphans()).toBe(0);
    expect(ex.close).toHaveBeenCalledTimes(1); // nada a largar: não mexe nas ligações
  });

  it('um livro que volta a ser lido deixa de ser órfão', async () => {
    const { ex } = noUnwatch();
    const f = mk(ex);
    await f.unWatchOrderBook('BTC/USD');
    expect(f.orphanedBooks).toBe(1);
    await f.watchOrderBook('BTC/USD');
    expect(f.orphanedBooks).toBe(0);
  });
});
