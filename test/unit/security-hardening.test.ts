import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { startApiServer, type ApiServer } from '../../src/api/server.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { collectorId, MarketDataService } from '../../src/market-data-service.ts';
import { createMcpServer } from '../../src/mcp/server.ts';
import { ALL_TOOLS } from '../../src/mcp/tools/index.ts';
import { MarketStore } from '../../src/store/market-store.ts';

// Auditoria geral de 2026-11-08 (docs/AUDITORIA-GERAL-2026-11-08.md): regressões de segurança. Nada toca na rede.
function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ status: -1, body: 'PENDURADO' }), 3000);
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode ?? 0, body }); });
    });
    req.on('error', (e) => { clearTimeout(timer); resolve({ status: -2, body: e.message }); });
    req.end();
  });
}
const wsOutcome = (port: number, origin: string | undefined): Promise<'open' | 'rejected'> => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin === undefined ? undefined : { headers: { Origin: origin } });
  const t = setTimeout(() => { ws.terminate(); res('rejected'); }, 2000);
  ws.on('open', () => { clearTimeout(t); ws.close(); res('open'); });
  ws.on('error', () => { clearTimeout(t); res('rejected'); });
});

describe('servidor: Origin e Sec-Fetch-Site', () => {
  let api: ApiServer; let svc: MarketDataService;
  beforeAll(async () => {
    const cfg = loadConfig({ CTL_DB_PATH: ':memory:' });
    svc = new MarketDataService(cfg, new MarketStore(':memory:'), silentLogger);
    api = await startApiServer(cfg, svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await svc.shutdown(); });

  it('WebSocket com Origin «null» ou malformada é recusado SEM derrubar o servidor', async () => {
    const uncaught: unknown[] = [];
    const h = (e: unknown) => uncaught.push(e);
    process.on('uncaughtException', h);
    try {
      expect(await wsOutcome(api.port, 'null')).toBe('rejected');
      expect(await wsOutcome(api.port, 'http://[malformada')).toBe('rejected');
      expect(await wsOutcome(api.port, 'https://evil.example')).toBe('rejected');
      expect(uncaught).toEqual([]);
      expect((await get(api.port, '/api/exchanges')).status).toBe(200); // continua vivo
    } finally { process.off('uncaughtException', h); }
  });
  it('WebSocket sem Origin (clientes locais) e com a Origin local continuam a abrir', async () => {
    expect(await wsOutcome(api.port, undefined)).toBe('open');
    expect(await wsOutcome(api.port, `http://127.0.0.1:${api.port}`)).toBe('open');
  });
  it('rotas /api e estáticas recusam Origin de terceiros e pedidos cross-site/same-site', async () => {
    for (const path of ['/api/exchanges', '/']) {
      expect((await get(api.port, path, { Origin: 'https://evil.example' })).status, `${path} origin`).toBe(403);
      expect((await get(api.port, path, { Origin: 'null' })).status, `${path} origin null`).toBe(403);
      expect((await get(api.port, path, { 'Sec-Fetch-Site': 'cross-site' })).status, `${path} cross-site`).toBe(403);
      expect((await get(api.port, path, { 'Sec-Fetch-Site': 'same-site' })).status, `${path} same-site`).toBe(403);
    }
  });
  it('navegação de topo vinda de outro site (um link para a interface) é permitida nas páginas estáticas, mas nunca na API', async () => {
    expect((await get(api.port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' })).status).toBe(200);
    expect((await get(api.port, '/api/exchanges', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' })).status).toBe(403);
    expect((await get(api.port, '/', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' })).status).toBe(403);
  });
  it('a própria interface (same-origin, navegação direta, sem cabeçalhos) continua a funcionar', async () => {
    expect((await get(api.port, '/api/exchanges', { 'Sec-Fetch-Site': 'same-origin', Origin: `http://127.0.0.1:${api.port}` })).status).toBe(200);
    expect((await get(api.port, '/api/exchanges', { 'Sec-Fetch-Site': 'none' })).status).toBe(200);
    expect((await get(api.port, '/api/exchanges')).status).toBe(200);
  });
});

describe('export_dataset: o ficheiro nunca sai da pasta de exportação', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-exp-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it('timeframe com «../» não escreve fora', async () => {
    const exportDir = join(dir, 'exports');
    const svc = { instrument: async () => ({ volumeUnit: 'base' }), store: { getTrades: () => [] } } as unknown as MarketDataService;
    const server = createMcpServer({ svc, cfg: loadConfig({ CTL_EXPORT_DIR: exportDir }), log: silentLogger, toolNames: ALL_TOOLS.map((t) => t.name) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: 't', version: '1' }); await c.connect(b);
    const r = await c.callTool({ name: 'export_dataset', arguments: { dataset: 'trades', instrument: 'binance:spot:BTC/USDT', timeframe: '/../../../escapou', rows: 1 } });
    const j = JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
    expect(resolve(j.path).startsWith(resolve(exportDir) + sep)).toBe(true);
    expect(existsSync(join(dir, 'escapou'))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.includes('escapou'))).toEqual([]);
  });
});

describe('collectorId', () => {
  it('só as velas têm timeframe no id; pin e acquire usam a mesma regra', () => {
    expect(collectorId('trades', 'k', '1m')).toBe('trades|k|');
    expect(collectorId('orderbook', 'k', undefined)).toBe('orderbook|k|');
    expect(collectorId('candles', 'k', '1m')).toBe('candles|k|1m');
  });
});
