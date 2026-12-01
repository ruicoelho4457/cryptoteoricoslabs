import { request } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApiServer, type ApiServer } from '../../../src/api/server.ts';
import { loadConfig } from '../../../src/config.ts';
import { silentLogger } from '../../../src/logger.ts';
import { MarketDataService } from '../../../src/market-data-service.ts';
import { createMcpServer } from '../../../src/mcp/server.ts';
import { ALL_TOOLS } from '../../../src/mcp/tools/index.ts';
import { MarketStore } from '../../../src/store/market-store.ts';

function get(port: number, path: string): Promise<{ status: number; body: string; type: string }> {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = ''; res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, type: String(res.headers['content-type'] ?? '') }));
    });
    req.on('error', (e) => resolve({ status: -2, body: e.message, type: '' }));
    req.end();
  });
}
const KEY = 'binance:spot:BTC/USDT';
const trade = { id: 1, entryT: 1000, entryPrice: 100.02, entryComment: 'BUY', entryAlert: '{}', exitT: 2000, exitPrice: 110, exitComment: 'SELL', exitAlert: '{}', qty: 1, entryCommission: 0.8, exitCommission: 0.88, gross: 9.98, net: 8.3, bars: 3, exitReason: 'Saída temporal (BUY ★)' };
const fakeResult = {
  strategy: { id: 'galaxylevel_r24', name: 'x', version: 'r24' }, instrument: KEY, timeframe: '1d', ticker: 'BTCUSDT', period: 'D', tick: 0.01, meta: 'BTC de contexto BINANCE:BTCUSDT',
  range: { from: 0, to: 1, bars: 2, requested: 'max', complete: true }, params: {}, view: {}, summary: { netProfit: 8.3, equity: 10008.3 }, trades: [trade], open: null, labels: [], lines: [], background: [], warnings: [], equity: [], indicators: [{ label: 'Score', value: 50, digits: 1 }],
  pending: { buy: null, sell: null, stop: null }, last: { t: 1, position: 0 }, notes: [], computedAt: 1,
};

describe('/api/strategy e MCP get_strategy', () => {
  const calls: unknown[] = [];
  let api: ApiServer; let svc: MarketDataService;
  beforeAll(async () => {
    const cfg = loadConfig({ CTL_DB_PATH: ':memory:' });
    svc = new MarketDataService(cfg, new MarketStore(':memory:'), silentLogger);
    (svc.strategies as unknown as Record<string, unknown>).compute = async (q: unknown) => { calls.push(q); return fakeResult; };
    (svc.strategies as unknown as Record<string, unknown>).barsCsv = async () => 'time,EMA21\n1,0.5\n';
    api = await startApiServer(cfg, svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await svc.shutdown(); });

  it('pedidos inválidos → 400 antes de calcular', async () => {
    for (const p of ['/api/strategy', `/api/strategy?instrument=${KEY}`, `/api/strategy?instrument=${KEY}&timeframe=1d&params=nao-json`, `/api/strategy?instrument=${KEY}&timeframe=1d&params=[1]`]) expect((await get(api.port, p)).status, p).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('estratégia desconhecida e parâmetros desconhecidos → 400 com a razão (validação estrita real)', async () => {
    const real = new MarketDataService(loadConfig({ CTL_DB_PATH: ':memory:' }), new MarketStore(':memory:'), silentLogger);
    const a2 = await startApiServer(loadConfig({ CTL_DB_PATH: ':memory:' }), real, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
    const r = await get(a2.port, `/api/strategy?instrument=${encodeURIComponent(KEY)}&timeframe=1d&params=${encodeURIComponent(JSON.stringify({ naoExiste: 1 }))}`);
    expect(r.status).toBe(400); expect(r.body).toMatch(/desconhecido/);
    const o = await get(a2.port, `/api/strategy?instrument=${encodeURIComponent(KEY)}&timeframe=1d&strategy=outra`);
    expect(o.status).toBe(400); expect(o.body).toMatch(/desconhecida/);
    await a2.close(); await real.shutdown();
  });
  it('resposta feliz: JSON, history por omissão 20000, max aceite, CSV da janela de dados', async () => {
    const a = await get(api.port, `/api/strategy?instrument=${encodeURIComponent(KEY)}&timeframe=1d`);
    expect(a.status).toBe(200); expect(JSON.parse(a.body).trades[0].exitComment).toBe('SELL');
    expect(calls.at(-1)).toEqual({ strategy: 'galaxylevel_r24', instrument: KEY, timeframe: '1d', history: 20000, params: {} });
    await get(api.port, `/api/strategy?instrument=${encodeURIComponent(KEY)}&timeframe=1h&history=max&params=${encodeURIComponent('{"commissionPct":0.1}')}`);
    expect(calls.at(-1)).toEqual({ strategy: 'galaxylevel_r24', instrument: KEY, timeframe: '1h', history: 'max', params: { commissionPct: 0.1 } });
    const c = await get(api.port, `/api/strategy?instrument=${encodeURIComponent(KEY)}&timeframe=1d&format=csv`);
    expect(c.status).toBe(200); expect(c.type).toMatch(/text\/csv/); expect(c.body).toContain('EMA21');
  });
  it('MCP: ferramenta só-leitura que avisa que nada é enviado e devolve resumo, operações e ordens pendentes', async () => {
    const server = createMcpServer({ svc, cfg: loadConfig({}), log: silentLogger, toolNames: ALL_TOOLS.map((t) => t.name) });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a);
    const c = new Client({ name: 't', version: '1' }); await c.connect(b);
    const t = (await c.listTools()).tools.find((x) => x.name === 'get_strategy')!;
    expect(t.annotations?.readOnlyHint).toBe(true); expect(t.description).toMatch(/Nothing is ever sent/); expect(t.description).toMatch(/NEXT open/);
    const r = JSON.parse(((await c.callTool({ name: 'get_strategy', arguments: { instrument: KEY, timeframe: '1d', history: 'max', trades: 5 } })).content as Array<{ text: string }>)[0]!.text);
    expect(r).toMatchObject({ strategy: { id: 'galaxylevel_r24' }, tradesTotal: 1, pending: { buy: null }, last: { position: 0 } });
    expect(r.trades[0]).toMatchObject({ entryPrice: 100.02, exitReason: 'SELL', net: 8.3 });
    expect(r.caveat).toMatch(/not real execution/);
    expect(calls.at(-1)).toMatchObject({ history: 'max' });
  });
});
