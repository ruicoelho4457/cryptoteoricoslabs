import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApiServer, type ApiServer } from '../../src/api/server.ts';
import { silentLogger } from '../../src/logger.ts';
import { makeEnv, type TestEnv } from './helpers.ts';

// TESTES REAIS: cliente MCP oficial (Streamable HTTP, o mesmo transporte do Claude Code e do Codex) contra a app a ligar às exchanges reais.
describe('MCP sobre HTTP (app real)', () => {
  let env: TestEnv;
  let api: ApiServer;
  let client: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    const text = (r.content as Array<{ text: string }>)[0]!.text;
    return { isError: !!r.isError, text, json: r.isError ? null : JSON.parse(text) };
  };

  beforeAll(async () => {
    env = makeEnv({ CTL_DERIVATIVES_POLL_MS: '2000' });
    api = await startApiServer(env.cfg, env.svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
    client = new Client({ name: 'teste-live', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${api.port}/mcp`)));
  });
  afterAll(async () => { await client.close(); await api.close(); await env.cleanup(); });

  it('handshake, instruções e lista de ferramentas', async () => {
    expect(client.getServerVersion()?.name).toBe('crypto-teoricos-labs');
    expect(client.getInstructions()).toMatch(/app_overview/);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['app_overview', 'get_candles', 'export_dataset', 'watch_trades', 'snapshot_orderbook', 'pin_collector']));
    expect(tools.length).toBeGreaterThanOrEqual(18);
  });

  it('app_overview mostra as 8 exchanges com os mercados reais', async () => {
    const r = await call('app_overview');
    expect(r.json.exchanges.map((e: { id: string }) => e.id)).toEqual(['binance', 'coinbase', 'kraken', 'bybit', 'okx', 'kucoin', 'hyperliquid', 'bitget']);
    const bn = r.json.exchanges.find((e: { id: string }) => e.id === 'binance');
    expect(bn.markets.spot).toBeGreaterThan(500);
    expect(bn.markets.swap).toBeGreaterThan(100);
  }, 60_000);

  it('pesquisa de ativos e velas reais com resumo', async () => {
    const s = await call('search_instruments', { exchange: 'kucoin', marketType: 'swap', query: 'SOL', limit: 5 });
    expect(s.json.instruments.some((i: { key: string }) => i.key === 'kucoin:swap:SOL/USDT:USDT')).toBe(true);
    const c = await call('get_candles', { instrument: 'binance:spot:BTC/USDT', timeframe: '5m', limit: 120 });
    expect(c.json.candles).toHaveLength(120);
    expect(c.json.summary.count).toBe(120);
    expect(c.json.instrument.volumeUnit).toBe('base');
    const ts = c.json.candles.map((r: number[]) => r[0]);
    expect([...ts].sort((a: number, b: number) => a - b)).toEqual(ts);
    const bad = await call('get_candles', { instrument: 'binance:spot:NAO/EXISTE', timeframe: '1m' });
    expect(bad.isError).toBe(true);
  }, 90_000);

  it('get_tickers (maiores movimentos) e pesquisa em todas as exchanges', async () => {
    const t = await call('get_tickers', { exchange: 'bybit', marketType: 'swap', sort: 'change', limit: 8 });
    expect(t.json.rows).toHaveLength(8);
    const chg = t.json.rows.map((r: unknown[]) => r[2] as number);
    expect([...chg].sort((a: number, b: number) => b - a)).toEqual(chg);
    const all = await call('search_instruments', { query: 'ETH/USDT', limit: 30 });
    expect(new Set(all.json.instruments.map((i: { exchange: string }) => i.exchange)).size).toBeGreaterThanOrEqual(4);
    const noQuery = await call('search_instruments', {});
    expect(noQuery.isError).toBe(true);
  }, 60_000);

  it('export_dataset de 3000 velas gera um CSV completo que o agente pode abrir', async () => {
    const r = await call('export_dataset', { dataset: 'candles', instrument: 'bybit:swap:BTC/USDT:USDT', timeframe: '1m', rows: 3000 });
    expect(r.json.rows).toBeGreaterThanOrEqual(2999);
    expect(existsSync(r.json.path)).toBe(true);
    const lines = readFileSync(r.json.path, 'utf8').trim().split('\n');
    expect(lines.length).toBe(r.json.rows + 1);
    expect(r.json.path).toContain('/exports/');
    const ts = lines.slice(1).map((l) => Number(l.split(',')[0]));
    expect(new Set(ts).size).toBe(ts.length);
  }, 120_000);

  it('watch_trades (Binance): estatísticas reais com agressor; Kraken sem agressor', async () => {
    const [a, k] = await Promise.all([
      call('watch_trades', { instrument: 'binance:spot:BTC/USDT', seconds: 8 }),
      call('watch_trades', { instrument: 'kraken:spot:BTC/USD', seconds: 20 }),
    ]);
    expect(a.json.stats.count).toBeGreaterThan(5);
    expect(a.json.stats.vwap).toBeGreaterThan(1000);
    expect(a.json.stats.aggressor).not.toBeNull();
    expect(a.json.stats.aggressor.buyCount + a.json.stats.aggressor.sellCount).toBe(a.json.stats.count);
    expect(a.json.collector.state).toBe('live');
    expect(k.json.sideValidated).toBe(false);
    if (k.json.stats.count > 0) expect(k.json.stats.aggressor).toBeNull();
  }, 90_000);

  it('snapshot_orderbook e watch_orderbook', async () => {
    const s = await call('snapshot_orderbook', { instrument: 'okx:spot:BTC/USDT', levels: 5 });
    expect(s.json.bids).toHaveLength(5);
    expect(s.json.stats.spreadBps).toBeGreaterThan(0);
    expect(s.json.bids[0][0]).toBeLessThan(s.json.asks[0][0]);
    const w = await call('watch_orderbook', { instrument: 'binance:spot:BTC/USDT', seconds: 6, sample_ms: 500 });
    expect(w.json.samples.length).toBeGreaterThan(3);
    expect(w.json.summary.spreadBps.avg).toBeGreaterThan(0);
  }, 90_000);

  it('watch_derivatives e watch_liquidations; spot é recusado com erro claro', async () => {
    const d = await call('watch_derivatives', { instrument: 'binance:swap:BTC/USDT:USDT', seconds: 6 });
    expect(d.json.last.mark).toBeGreaterThan(1000);
    expect(d.json.last.funding).not.toBeNull();
    expect(d.json.last.openInterest).toBeGreaterThan(0);
    const l = await call('watch_liquidations', { instrument: 'bybit:swap:BTC/USDT:USDT', seconds: 8 });
    expect(l.json.caveat).toBe('partial coverage');
    expect(l.json.collector.state).toBe('live');
    const noDeriv = await call('watch_derivatives', { instrument: 'binance:spot:BTC/USDT', seconds: 2 });
    expect(noDeriv.isError).toBe(true);
    expect(noDeriv.text).toMatch(/perpétuos e futuros/);
    const noLiq = await call('watch_liquidations', { instrument: 'kraken:spot:BTC/USD', seconds: 2 });
    expect(noLiq.isError).toBe(true);
  }, 90_000);

  it('histórico de derivados da exchange', async () => {
    const h = await call('get_derivatives_history', { instrument: 'binance:swap:BTC/USDT:USDT', metric: 'openInterest', timeframe: '1h', limit: 24 });
    expect(h.json.points.length).toBeGreaterThan(5);
    const f = await call('get_derivatives_history', { instrument: 'okx:swap:BTC/USDT:USDT', metric: 'funding', limit: 10 });
    expect(f.json.points.length).toBeGreaterThan(3);
    const none = await call('get_derivatives_history', { instrument: 'kucoin:swap:BTC/USDT:USDT', metric: 'longShort' });
    expect(none.isError).toBe(true);
  }, 90_000);

  it('gravar e analisar mais tarde: pin → dados persistidos → export → unpin', async () => {
    const key = 'binance:spot:BTC/USDT';
    const pin = await call('pin_collector', { kind: 'trades', instrument: key, persist: true });
    expect(pin.json.storesData).toBe(true);
    const list = await call('list_collectors');
    expect(list.json.running.some((c: { kind: string; pinned: boolean }) => c.kind === 'trades' && c.pinned)).toBe(true);
    expect(list.json.saved.some((c: { id: string }) => c.id === pin.json.id)).toBe(true);
    await new Promise((r) => setTimeout(r, 6000));
    const exp = await call('export_dataset', { dataset: 'trades', instrument: key, rows: 5000 });
    expect(exp.json.rows).toBeGreaterThan(5);
    expect(readFileSync(exp.json.path, 'utf8')).toMatch(/,(buy|sell),/);
    const un = await call('unpin_collector', { id: pin.json.id });
    expect(un.json.removed).toBe(true);
    expect((await call('list_collectors')).json.saved).toHaveLength(0);
  }, 90_000);

  it('segurança: só POST, Host e Origin locais', async () => {
    const send = (method: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: api.port, path: '/mcp', method, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end(method === 'POST' ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) : undefined);
    });
    expect(await send('GET', {})).toBe(405);
    expect(await send('POST', { host: 'evil.example.com' })).toBe(403);
    expect(await send('POST', { origin: 'https://evil.example.com' })).toBe(403);
    expect(await send('POST', { origin: `http://127.0.0.1:${api.port}` })).toBe(200);
  });
});
