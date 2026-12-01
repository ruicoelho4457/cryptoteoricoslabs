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
const fakeResult = { instrument: KEY, timeframe: '1d', version: '14.7.4-R', tick: 0.01, range: { from: 0, to: 1, bars: 2, requested: 'max', complete: true }, mtf: { ltf: '1h', ltfBars: 1, htf: '1w', htfBars: 1 }, params: {}, view: {}, signals: [{ t: 1000, barIndex: 1, dir: 1, type: 2, name: 'SUPER BUY', source: 'clímax', star: false, quality: 90, score: 4, close: 100, e: 100, sl: 90, tp: 120, rr: 2, planOk: true, hasRef: false, regime: 0, outcomeA: 'W', outcomeB: null }], zones: [], marks: [], regime: [], panel: { asOf: 1 }, notes: [], computedAt: 1 };

describe('/api/obfvg e MCP get_obfvg', () => {
  const calls: unknown[] = [];
  let api: ApiServer; let svc: MarketDataService;
  beforeAll(async () => {
    const cfg = loadConfig({ CTL_DB_PATH: ':memory:' });
    svc = new MarketDataService(cfg, new MarketStore(':memory:'), silentLogger);
    (svc.obfvg as unknown as Record<string, unknown>).compute = async (q: unknown) => { calls.push(q); return fakeResult; };
    (svc.obfvg as unknown as Record<string, unknown>).barsCsv = async () => 'time,ST_direction\n1,0\n';
    api = await startApiServer(cfg, svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await svc.shutdown(); });

  it('pedidos inválidos → 400 antes de calcular', async () => {
    for (const p of ['/api/obfvg', `/api/obfvg?instrument=${KEY}`, `/api/obfvg?instrument=${KEY}&timeframe=1d&params=nao-json`, `/api/obfvg?instrument=${KEY}&timeframe=1d&params=[1]`]) expect((await get(api.port, p)).status, p).toBe(400);
    expect(calls).toHaveLength(0);
  });
  it('parâmetros desconhecidos → 400 com a razão (validação estrita real)', async () => {
    const real = new MarketDataService(loadConfig({ CTL_DB_PATH: ':memory:' }), new MarketStore(':memory:'), silentLogger);
    const a2 = await startApiServer(loadConfig({ CTL_DB_PATH: ':memory:' }), real, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
    const r = await get(a2.port, `/api/obfvg?instrument=${encodeURIComponent(KEY)}&timeframe=1d&params=${encodeURIComponent(JSON.stringify({ naoExiste: 1 }))}`);
    expect(r.status).toBe(400); expect(r.body).toMatch(/desconhecido/);
    await a2.close(); await real.shutdown();
  });
  it('resposta feliz: JSON com o resultado e history por omissão 5000; max aceite; CSV de barras', async () => {
    const a = await get(api.port, `/api/obfvg?instrument=${encodeURIComponent(KEY)}&timeframe=1d`);
    expect(a.status).toBe(200); expect(JSON.parse(a.body).signals[0].name).toBe('SUPER BUY');
    expect(calls.at(-1)).toEqual({ instrument: KEY, timeframe: '1d', history: 5000, params: {} });
    await get(api.port, `/api/obfvg?instrument=${encodeURIComponent(KEY)}&timeframe=1h&history=max&params=${encodeURIComponent('{"minQuality":70}')}`);
    expect(calls.at(-1)).toEqual({ instrument: KEY, timeframe: '1h', history: 'max', params: { minQuality: 70 } });
    const c = await get(api.port, `/api/obfvg?instrument=${encodeURIComponent(KEY)}&timeframe=1d&format=csv`);
    expect(c.status).toBe(200); expect(c.type).toMatch(/text\/csv/); expect(c.body).toContain('ST_direction');
  });
  it('MCP: ferramenta só-leitura que avisa que as estatísticas são simuladas e devolve sinais e painel', async () => {
    const server = createMcpServer({ svc, cfg: loadConfig({}), log: silentLogger, toolNames: ALL_TOOLS.map((t) => t.name) });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a);
    const c = new Client({ name: 't', version: '1' }); await c.connect(b);
    const t = (await c.listTools()).tools.find((x) => x.name === 'get_obfvg')!;
    expect(t.annotations?.readOnlyHint).toBe(true); expect(t.description).toMatch(/NOT real execution/); expect(t.description).toMatch(/validated bar by bar/);
    const r = JSON.parse(((await c.callTool({ name: 'get_obfvg', arguments: { instrument: KEY, timeframe: '1d', history: 'max', signals: 10 } })).content as Array<{ text: string }>)[0]!.text);
    expect(r).toMatchObject({ indicator: { id: 'obfvg' }, signalsTotal: 1, panel: { asOf: 1 } });
    expect(r.signals[0]).toMatchObject({ dir: 'long', type: 'SUPER BUY', outcomeA: 'W', entry: 100, sl: 90 });
    expect(calls.at(-1)).toMatchObject({ history: 'max' });
  });
});
