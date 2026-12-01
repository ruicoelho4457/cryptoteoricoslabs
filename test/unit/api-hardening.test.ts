import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startApiServer, type ApiServer } from '../../src/api/server.ts';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketDataService } from '../../src/market-data-service.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import { decimalsOf, fmtPrice } from '../../web/src/format.ts';
import { matches } from '../../web/src/match.ts';

// Regressões encontradas na auditoria de 2026-11-02. Nenhum destes casos toca na rede: a validação tem de acontecer ANTES de qualquer pedido à exchange.
function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: -1, body: 'PENDURADO' }), 3000);
    const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, body }); });
    });
    req.on('error', (e) => { clearTimeout(timer); resolve({ status: -2, body: e.message }); });
    req.end();
  });
}

describe('API: validação e códigos de erro (sem rede)', () => {
  let api: ApiServer;
  let svc: MarketDataService;
  beforeAll(async () => {
    const cfg = loadConfig({ CTL_DB_PATH: ':memory:' });
    svc = new MarketDataService(cfg, new MarketStore(':memory:'), silentLogger);
    api = await startApiServer(cfg, svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await svc.shutdown(); });

  it('URL malformada num ficheiro estático responde 400 em vez de deixar a ligação pendurada', async () => {
    const r = await get(api.port, '/%E0%A4%A');
    expect(r.status).toBe(400);
    expect((await get(api.port, '/%00')).status).toBe(400);
  });
  it('codificação inválida num caminho da API é 400 (não 502)', async () => {
    expect((await get(api.port, '/api/exchanges/%E0%A4%A/capabilities')).status).toBe(400);
  });
  it.each([
    ['limit=abc', '/api/candles?instrument=binance:spot:BTC/USDT&timeframe=1m&limit=abc'],
    ['limit=-5', '/api/candles?instrument=binance:spot:BTC/USDT&timeframe=1m&limit=-5'],
    ['limit=1e9', '/api/candles?instrument=binance:spot:BTC/USDT&timeframe=1m&limit=1000000000'],
    ['limit=1.5', '/api/candles?instrument=binance:spot:BTC/USDT&timeframe=1m&limit=1.5'],
    ['before=abc', '/api/candles?instrument=binance:spot:BTC/USDT&timeframe=1m&before=abc'],
    ['samples limit=abc', '/api/derivatives/samples?instrument=binance:swap:BTC/USDT:USDT&limit=abc'],
    ['tickers limit=0', '/api/exchanges/binance/tickers?marketType=spot&limit=0'],
    ['search limit=abc', '/api/search?q=BTC&limit=abc'],
    ['search marketType inválido', '/api/search?q=BTC&marketType=zzz'],
    ['capabilities marketType inválido', '/api/exchanges/binance/capabilities?marketType=zzz'],
    ['instrument inválido', '/api/candles?instrument=lixo&timeframe=1m'],
    ['instrument com tipo inválido', '/api/candles?instrument=binance:margin:BTC/USDT&timeframe=1m'],
  ])('%s → 400', async (_l, path) => {
    const r = await get(api.port, path);
    expect(r.status, r.body).toBe(400);
  });
  it.each([
    ['instruments', '/api/exchanges/foo/instruments'],
    ['capabilities', '/api/exchanges/foo/capabilities'],
    ['market-types', '/api/exchanges/foo/market-types'],
    ['tickers', '/api/exchanges/foo/tickers?marketType=spot'],
  ])('exchange desconhecida (%s) → 404', async (_l, path) => {
    const r = await get(api.port, path);
    expect(r.status, r.body).toBe(404);
  });
});

describe('WebSocket: trocar de ativo com o mesmo id não pode misturar ativos nem deixar coletores presos', () => {
  const mk = (k: string, close: number) => ({ type: 'candle' as const, isNewBar: false, candle: { exchange: 'x', instrumentKey: k, timeframe: '1m', ts: 1, open: 1, high: 1, low: 1, close, volume: 1, state: 'forming' as const, origin: 'websocket' as const, receivedTs: 1, reconciled: false, quality: { method: 't' } } });

  async function setup(delays: Record<string, number>) {
    const bus = new MarketDataBus(silentLogger);
    const counts = { acquired: 0, released: 0 };
    const svc = {
      bus, collectorStatuses: () => [],
      acquire: async (_k: string, inst: string) => {
        await new Promise((r) => setTimeout(r, delays[inst] ?? 5));
        counts.acquired++;
        return { collector: { status: () => ({ kind: 'candles', state: 'live', method: 'fake', since: 0, attempt: 0, instrumentKey: inst }) }, release: () => { counts.released++; } };
      },
    } as unknown as MarketDataService;
    const api = await startApiServer(loadConfig({ CTL_DB_PATH: ':memory:' }), svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
    const ws = new WebSocket(`ws://127.0.0.1:${api.port}/ws`);
    const got: Array<Record<string, any>> = [];
    ws.on('message', (d) => got.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.once('open', () => r()));
    const send = (m: unknown) => ws.send(JSON.stringify(m));
    return { bus, counts, ws, api, got, send, close: async () => { ws.close(); await api.close(); } };
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('subscribe(A lento) → unsubscribe → subscribe(B): só chegam dados de B e o lease de A é libertado', async () => {
    const t = await setup({ 'x:spot:A/B': 250, 'x:spot:C/D': 20 });
    t.send({ op: 'subscribe', id: 'chart', channel: 'candles', instrument: 'x:spot:A/B', timeframe: '1m' });
    await wait(20);
    t.send({ op: 'unsubscribe', id: 'chart' });
    t.send({ op: 'subscribe', id: 'chart', channel: 'candles', instrument: 'x:spot:C/D', timeframe: '1m' });
    await wait(500);
    t.bus.publish(mk('x:spot:A/B', 111));
    t.bus.publish(mk('x:spot:C/D', 222));
    await wait(150);
    const candles = t.got.filter((m) => m.type === 'candle');
    expect(candles.map((m) => m.candle.c)).toEqual([222]);
    expect(candles[0]!.i).toBe('x:spot:C/D'); // etiquetado para o cliente poder validar
    expect(candles[0]!.tf).toBe('1m');
    expect(t.counts).toEqual({ acquired: 2, released: 1 });
    await t.close();
  });

  it('subscribe(A lento) → unsubscribe: não fica subscrição nem lease preso', async () => {
    const t = await setup({ 'x:spot:A/B': 150 });
    t.send({ op: 'subscribe', id: 'chart', channel: 'candles', instrument: 'x:spot:A/B', timeframe: '1m' });
    await wait(20);
    t.send({ op: 'unsubscribe', id: 'chart' });
    await wait(350);
    t.bus.publish(mk('x:spot:A/B', 111));
    await wait(100);
    expect(t.got.filter((m) => m.type === 'candle' || m.type === 'subscribed')).toEqual([]);
    expect(t.counts).toEqual({ acquired: 1, released: 1 });
    await t.close();
  });

  it('fechar o socket com uma subscrição ainda a arrancar também liberta o lease', async () => {
    const t = await setup({ 'x:spot:A/B': 150 });
    t.send({ op: 'subscribe', id: 'chart', channel: 'candles', instrument: 'x:spot:A/B', timeframe: '1m' });
    await wait(20);
    t.ws.close();
    await wait(350);
    expect(t.counts).toEqual({ acquired: 1, released: 1 });
    await t.api.close();
  });
});

describe('cliente web: validação de mensagens tardias e formatação de preços minúsculos', () => {
  it('descarta mensagens de outro instrumento ou timeframe', () => {
    const sub = { params: { instrument: 'binance:spot:NEAR/USDT', timeframe: '1m' } };
    expect(matches(sub, { i: 'binance:spot:NEAR/USDT', tf: '1m' })).toBe(true);
    expect(matches(sub, { i: 'binance:spot:BTC/USDT', tf: '1m' })).toBe(false);
    expect(matches(sub, { i: 'binance:spot:NEAR/USDT', tf: '5m' })).toBe(false);
    expect(matches(sub, {})).toBe(true); // mensagens sem etiqueta (erros) passam
    expect(matches({ params: { instrument: 'k' } }, { i: 'k', tf: '1m' })).toBe(true); // canais sem timeframe
  });
  it('decimalsOf conta as casas reais em notação científica', () => {
    expect(decimalsOf(0.00000478)).toBe(8);
    expect(decimalsOf(7.5e-7)).toBe(8);
    expect(decimalsOf(1.234e-8)).toBe(11);
    expect(decimalsOf(123.456)).toBe(3);
    expect(decimalsOf(100)).toBe(0);
    expect(fmtPrice(7.5e-7, 2).replace(/\s/g, '')).toBe('0,00000075');
  });
});
