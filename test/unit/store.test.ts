import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MarketStore } from '../../src/store/market-store.ts';
import type { MarketCandle, MarketTrade } from '../../src/contracts/index.ts';

const K = 'binance:spot:BTC/USDT';
const T = Date.UTC(2026, 0, 1);
const candle = (i: number, over: Partial<MarketCandle> = {}): MarketCandle => ({
  exchange: 'binance', instrumentKey: K, timeframe: '1m', ts: T + i * 60_000,
  open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1.5 + i, state: 'closed', origin: 'rest',
  receivedTs: T, reconciled: true, quality: { method: 'fetchOHLCV' }, ...over,
});
const trade = (id: string, ts: number, received = ts): MarketTrade => ({
  exchange: 'binance', instrumentKey: K, tradeId: id, ts, price: 1, amount: 1, origin: 'websocket', receivedTs: received, dedupKey: `${K}#${id}`, quality: { method: 'x' },
});

describe('MarketStore', () => {
  let store: MarketStore;
  afterEach(() => store?.close());

  it('não duplica velas: a mesma chave é uma única linha', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles([candle(0), candle(1)]);
    expect(store.upsertCandles([candle(0), candle(1)])).toBe(0); // idênticas: nenhuma alteração
    expect(store.getCandleRange(K, '1m')!.count).toBe(2);
  });

  it('atualiza a vela em formação e distingue mercados/timeframes', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles([candle(0, { state: 'forming', reconciled: false, close: 105 })]);
    store.upsertCandles([candle(0, { state: 'forming', reconciled: false, close: 106 })]);
    store.upsertCandles([candle(0, { instrumentKey: 'binance:swap:BTC/USDT:USDT', close: 999 })]);
    store.upsertCandles([candle(0, { timeframe: '5m', close: 777 })]);
    expect(store.getCandles(K, '1m', { limit: 10 })[0]!.close).toBe(106);
    expect(store.getCandles('binance:swap:BTC/USDT:USDT', '1m', { limit: 10 })[0]!.close).toBe(999);
    expect(store.getCandles(K, '5m', { limit: 10 })[0]!.close).toBe(777);
  });

  it('nunca degrada qualidade: reconciliada não é substituída e fechada não volta a em formação', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles([candle(0, { close: 150 })]); // fechada + reconciliada
    store.upsertCandles([candle(0, { close: 111, state: 'closed', reconciled: false })]); // WS não reconciliada
    store.upsertCandles([candle(0, { close: 122, state: 'forming', reconciled: false })]);
    const c = store.getCandles(K, '1m', { limit: 1 })[0]!;
    expect(c.close).toBe(150);
    expect(c.state).toBe('closed');
    expect(c.reconciled).toBe(true);
  });

  it('uma vela fechada por WS é substituída pela confirmação REST', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles([candle(0, { close: 111, reconciled: false, origin: 'websocket' })]);
    store.upsertCandles([candle(0, { close: 112, reconciled: true })]);
    const c = store.getCandles(K, '1m', { limit: 1 })[0]!;
    expect([c.close, c.reconciled, c.origin]).toEqual([112, true, 'rest']);
  });

  it('devolve janelas por ordem cronológica com paginação por `before`', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles(Array.from({ length: 10 }, (_, i) => candle(i)));
    const last3 = store.getCandles(K, '1m', { limit: 3 });
    expect(last3.map((c) => c.ts)).toEqual([T + 7 * 60_000, T + 8 * 60_000, T + 9 * 60_000]);
    const prev = store.getCandles(K, '1m', { limit: 3, before: last3[0]!.ts });
    expect(prev.map((c) => c.ts)).toEqual([T + 4 * 60_000, T + 5 * 60_000, T + 6 * 60_000]);
  });

  it('identifica períodos em falta sem os preencher', () => {
    store = new MarketStore(':memory:');
    store.upsertCandles([candle(0), candle(1), candle(4), candle(5), candle(9)]);
    expect(store.findGaps(K, '1m')).toEqual([
      { from: T + 2 * 60_000, to: T + 3 * 60_000, missing: 2 },
      { from: T + 6 * 60_000, to: T + 8 * 60_000, missing: 3 },
    ]);
    expect(store.getCandleRange(K, '1m')!.count).toBe(5);
    expect(store.findGaps(K, '1w')).toEqual([]); // grelha não fixa
  });

  it('preserva a precisão dos doubles entregues pelo CCXT', () => {
    store = new MarketStore(':memory:');
    const c = candle(0, { open: 0.1 + 0.2, high: 1e-8, low: 0.00000001, close: 123456789.12345678, volume: 0.123456789012 });
    store.upsertCandles([c]);
    const r = store.getCandles(K, '1m', { limit: 1 })[0]!;
    expect([r.open, r.high, r.low, r.close, r.volume]).toEqual([c.open, c.high, c.low, c.close, c.volume]);
  });

  it('persiste e recupera após reabrir o ficheiro', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctl-store-'));
    try {
      const path = join(dir, 'x.db');
      store = new MarketStore(path);
      store.upsertCandles([candle(0), candle(1)]);
      store.setSyncState(K, '1m', { coveredFrom: T, coveredTo: T + 60_000, historyFloor: T - 1 });
      store.saveCollectorConfig({ id: 'c1', kind: 'candles', instrument: K, timeframe: '1m', enabled: true, persist: false, createdAt: 1 });
      store.close();
      store = new MarketStore(path);
      expect(store.getCandles(K, '1m', { limit: 10 })).toHaveLength(2);
      expect(store.getSyncState(K, '1m')).toMatchObject({ coveredFrom: T, coveredTo: T + 60_000, historyFloor: T - 1 });
      expect(store.listCollectorConfigs()).toHaveLength(1);
    } finally {
      store?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('transações: sem duplicados e com retenção por idade, linhas e payload bruto', () => {
    store = new MarketStore(':memory:');
    const now = Date.now();
    store.insertTrades([trade('1', now - 10_000_000, now - 10_000_000), trade('2', now - 1000, now - 1000), trade('3', now, now)]);
    expect(store.insertTrades([trade('3', now, now)])).toBe(0); // duplicado ignorado
    expect(store.countTrades()).toBe(3);
    const r1 = store.purgeTrades({ retentionHours: 1, maxRows: 100, maxRawRows: 100 }, now);
    expect(r1.aged).toBe(1);
    store.insertTrades([trade('4', now + 1, now + 1), trade('5', now + 2, now + 2)]);
    const r2 = store.purgeTrades({ retentionHours: 1, maxRows: 3, maxRawRows: 100 }, now + 3);
    expect(r2.overflow).toBe(1);
    expect(store.countTrades()).toBe(3);
    expect(store.getTrades(K, { limit: 10 }).map((t) => t.tradeId)).toEqual(['3', '4', '5']);
    store.insertTrades([{ ...trade('6', now + 3, now + 3), raw: { a: 1 } }, { ...trade('7', now + 4, now + 4), raw: { a: 2 } }]);
    expect(store.purgeTrades({ retentionHours: 1, maxRows: 100, maxRawRows: 1 }, now + 5).rawCleared).toBe(1);
  });
});
