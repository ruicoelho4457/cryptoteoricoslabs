import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeWebSocket, installWebSocket, mountDom } from './helpers.ts';

type FeedMod = typeof import('../../web/src/feed.ts');
type StateMod = typeof import('../../web/src/state.ts');

describe('feed: ligação única, subscrições e reconexão', () => {
  let feed: FeedMod['feed'];
  let events: StateMod['events'];
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    mountDom();
    installWebSocket();
    ({ feed } = await import('../../web/src/feed.ts'));
    ({ events } = await import('../../web/src/state.ts'));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('só envia depois de a ligação abrir e reenvia todas as subscrições quando abre', () => {
    const got: unknown[] = [];
    feed.subscribe('book', { channel: 'book', instrument: 'binance:spot:BTC/USDT' }, (m) => got.push(m));
    const ws = FakeWebSocket.last;
    expect(ws.sent).toEqual([]);
    ws.open();
    expect(ws.sent).toEqual([{ op: 'subscribe', id: 'book', channel: 'book', instrument: 'binance:spot:BTC/USDT' }]);
    expect(feed.link).toBe('open');
  });

  it('descarta mensagens de outro instrumento ou timeframe com o mesmo id (subscrição anterior)', () => {
    const got: Array<{ type: string }> = [];
    feed.subscribe('chart', { channel: 'candles', instrument: 'binance:spot:NEAR/USDT', timeframe: '1m' }, (m) => got.push(m));
    const ws = FakeWebSocket.last; ws.open();
    ws.receive({ id: 'chart', type: 'candle', i: 'binance:spot:BTC/USDT', tf: '1m' }); // ativo antigo
    ws.receive({ id: 'chart', type: 'candle', i: 'binance:spot:NEAR/USDT', tf: '5m' }); // timeframe antigo
    ws.receive({ id: 'chart', type: 'candle', i: 'binance:spot:NEAR/USDT', tf: '1m' });
    expect(got).toHaveLength(1);
  });

  it('ignora JSON inválido sem rebentar e guarda o estado das recolhas', () => {
    feed.subscribe('chart', { channel: 'candles', instrument: 'x:spot:A/B', timeframe: '1m' }, () => {});
    const ws = FakeWebSocket.last; ws.open();
    expect(() => ws.receive('{isto não é json')).not.toThrow();
    ws.receive({ id: 'chart', type: 'status', i: 'x:spot:A/B', status: { kind: 'candles', state: 'live' } });
    expect(feed.statuses.get('chart')?.state).toBe('live');
    feed.unsubscribe('chart');
    expect(feed.statuses.has('chart')).toBe(false);
    expect(ws.sent.at(-1)).toEqual({ op: 'unsubscribe', id: 'chart' });
  });

  it('reconecta com recuo e volta a subscrever tudo; avisa que reconectou', () => {
    feed.subscribe('book', { channel: 'book', instrument: 'a:spot:X/Y' }, () => {});
    feed.subscribe('tape', { channel: 'trades', instrument: 'a:spot:X/Y' }, () => {});
    const first = FakeWebSocket.last; first.open();
    const reconnected = vi.fn();
    events.on('feed-reconnected', reconnected);
    first.close(); // o servidor caiu
    expect(feed.link).toBe('down');
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.last; second.open();
    expect(second.sent.map((m) => m.id)).toEqual(['book', 'tape']);
    expect(feed.link).toBe('open');
    expect(reconnected).toHaveBeenCalledTimes(1);
  });

  it('o recuo cresce a cada falha e não ultrapassa 15 s', () => {
    feed.subscribe('book', { channel: 'book', instrument: 'a:spot:X/Y' }, () => {});
    FakeWebSocket.last.open();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      FakeWebSocket.last.close();
      const before = FakeWebSocket.instances.length;
      let waited = 0;
      while (FakeWebSocket.instances.length === before) { vi.advanceTimersByTime(100); waited += 100; }
      delays.push(waited);
    }
    expect(delays[0]).toBe(1000);
    expect(delays[1]).toBeGreaterThan(delays[0]!);
    expect(Math.max(...delays)).toBeLessThanOrEqual(15_000);
  });
});
