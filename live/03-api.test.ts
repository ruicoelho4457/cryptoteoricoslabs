import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startApiServer, type ApiServer } from '../../src/api/server.ts';
import { silentLogger } from '../../src/logger.ts';
import { PERP, SPOT, makeEnv, until, type TestEnv } from './helpers.ts';

// TESTES REAIS: servidor HTTP/WS da aplicação a ligar à Binance real. Requerem Internet.
interface Msg { type: string; id?: string; candle?: { t: number; o: number; h: number; l: number; c: number; v: number; s: string }; status?: { state: string }; message?: string }

function rawGet(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('API interna (HTTP + WebSocket)', () => {
  let env: TestEnv;
  let api: ApiServer;
  beforeAll(async () => {
    env = makeEnv();
    api = await startApiServer(env.cfg, env.svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await env.cleanup(); });

  it('serve o frontend, exchanges, matriz de capacidades e instrumentos', async () => {
    const html = await rawGet(api.port, '/');
    expect(html.status).toBe(200);
    expect(html.body).toContain('CRYPTO TEÓRICOS');
    const ex = JSON.parse((await rawGet(api.port, '/api/exchanges', { host: `127.0.0.1:${api.port}` })).body);
    expect(ex.exchanges.find((e: { id: string }) => e.id === 'binance')).toMatchObject({ enabled: true, validated: true });
    const cap = JSON.parse((await rawGet(api.port, '/api/exchanges/binance/capabilities')).body);
    expect(cap.categories.candles.ws).toMatchObject({ method: 'watchOHLCV', status: 'available' });
    expect(cap.categories.openInterest.implementation).toBe('implemented');
    expect(cap.categories.indexPrice.implementation).toBe('contract-only');
    expect(cap.timeframes).toContain('1m');
    const inst = JSON.parse((await rawGet(api.port, '/api/exchanges/binance/instruments?marketType=swap&q=ETH&limit=5')).body);
    expect(inst.instruments.length).toBeGreaterThan(0);
    expect(inst.instruments.every((i: { marketType: string }) => i.marketType === 'swap')).toBe(true);
  });

  it('tickers 24h ordenados por volume e pesquisa global entre exchanges', async () => {
    const t = JSON.parse((await rawGet(api.port, '/api/exchanges/kucoin/tickers?marketType=swap&limit=15')).body);
    expect(t.rows.length).toBe(15);
    expect(t.total).toBeGreaterThan(100);
    expect(t.rows.every((r: { last: number | null; marketType: string }) => r.last !== null && r.last > 0 && r.marketType === 'swap')).toBe(true);
    const usd = t.rows.map((r: { volumeUsd: number | null }) => r.volumeUsd ?? -1);
    expect([...usd].sort((a: number, b: number) => b - a)).toEqual(usd);
    const one = JSON.parse((await rawGet(api.port, `/api/exchanges/kucoin/tickers?marketType=swap&keys=${encodeURIComponent('kucoin:swap:BTC/USDT:USDT')}&limit=5`)).body);
    expect(one.rows.map((r: { key: string }) => r.key)).toEqual(['kucoin:swap:BTC/USDT:USDT']);
    const g = JSON.parse((await rawGet(api.port, '/api/search?q=SOL&limit=40')).body);
    expect(new Set(g.instruments.map((i: { exchange: string }) => i.exchange)).size).toBeGreaterThanOrEqual(4);
    expect(g.instruments.every((i: { base: string; symbol: string }) => i.symbol.toUpperCase().includes('SOL'))).toBe(true);
    expect((await rawGet(api.port, '/api/search')).status).toBe(400);
    const cap = JSON.parse((await rawGet(api.port, '/api/exchanges/kraken/capabilities')).body);
    expect(cap.notes.join(' ')).toMatch(/720/);
    expect(cap.aggressorSideValidated).toBe(false);
  }, 60_000);

  it('devolve velas normalizadas e valida parâmetros', async () => {
    const r = JSON.parse((await rawGet(api.port, `/api/candles?instrument=${encodeURIComponent(PERP)}&timeframe=15m&limit=120`)).body);
    expect(r.candles).toHaveLength(120);
    expect(r.instrument.key).toBe(PERP);
    expect(r.source.live).toContain('watchOHLCV');
    expect(Object.keys(r.candles[0]).sort()).toEqual(['c', 'h', 'l', 'o', 'r', 's', 'src', 't', 'v']);
    const bad = await rawGet(api.port, `/api/candles?instrument=${encodeURIComponent(SPOT)}&timeframe=7m`);
    expect(bad.status).toBe(400);
    const missing = await rawGet(api.port, '/api/candles?instrument=binance:spot:NAO/EXISTE&timeframe=1m');
    expect(missing.status).toBe(404);
  });

  it('WebSocket: subscreve, recebe estado e atualizações reais; fechar liberta o coletor', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${api.port}/ws`);
    const msgs: Msg[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    ws.send(JSON.stringify({ op: 'subscribe', id: 'chart', instrument: SPOT, timeframe: '1m' }));
    await until(() => msgs.some((m) => m.type === 'subscribed'), 20_000, 'subscribed');
    await until(() => msgs.filter((m) => m.type === 'candle').length >= 3, 30_000, '3 velas por WS');
    await until(() => msgs.some((m) => m.type === 'status' && m.status?.state === 'live'), 30_000, 'status live');
    expect(env.svc.collectorStatuses()).toHaveLength(1);
    const c = msgs.find((m) => m.type === 'candle')!.candle!;
    expect(c.h).toBeGreaterThanOrEqual(c.l);
    expect(msgs.every((m) => m.type === 'error' ? false : true)).toBe(true);
    ws.send(JSON.stringify({ op: 'subscribe', id: 'x', instrument: 'binance:spot:NAO/EXISTE', timeframe: '1m' }));
    await until(() => msgs.some((m) => m.type === 'error' && m.id === 'x'), 10_000, 'erro de subscrição inválida');
    ws.close();
    await until(() => env.svc.collectorStatuses().length === 0, 15_000, 'coletor libertado ao fechar o cliente');
  }, 90_000);

  it('segurança local: recusa Host/Origin estranhos, métodos não-GET e path traversal', async () => {
    expect((await rawGet(api.port, '/api/health', { host: 'evil.example.com' })).status).toBe(403);
    expect((await rawGet(api.port, '/..%2f..%2fpackage.json')).status).toBeGreaterThanOrEqual(403);
    const trav = await rawGet(api.port, '/%2e%2e/%2e%2e/etc/passwd');
    expect([403, 404]).toContain(trav.status);
    const code = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${api.port}/ws`, { headers: { Origin: 'https://evil.example.com' } });
      ws.on('open', () => { ws.close(); resolve(0); });
      ws.on('error', () => resolve(1));
      ws.on('unexpected-response', () => resolve(2));
    });
    expect(code).not.toBe(0);
    const post = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: api.port, path: '/api/health', method: 'POST' }, (res) => resolve(res.statusCode ?? 0));
      req.on('error', reject); req.end();
    });
    expect(post).toBe(405);
  });
});
