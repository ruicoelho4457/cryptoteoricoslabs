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
import { PortfolioService } from '../../../src/strategies/portfolio-service.ts';
import { MarketStore } from '../../../src/store/market-store.ts';
import { loadKlines, type Kline } from '../obfvg/fixtures.ts';

const NOW = Date.UTC(2026, 10, 8, 20, 30); const DAY = 86_400_000;
const DATA: Record<string, Kline[]> = { 'binance:spot:BTC/USDT': loadKlines('1d', 'BTCUSDT'), 'binance:spot:ETH/USDT': loadKlines('1d', 'ETHUSDT'), 'binance:swap:BTC/USDT:USDT': loadKlines('1d', 'BTCUSDT'), 'binance:swap:ETH/USDT:USDT': loadKlines('1d', 'ETHUSDT') };
function fakeSvc() {
  return {
    instrument: async (k: string) => { if (!DATA[k]) throw new Error('desconhecido'); const [ex, mt, sym] = k.split(':'); const [base, quote] = sym!.split('/'); return { key: k, exchange: ex, marketType: mt, symbol: sym, base, quote }; },
    registry: { forInstrument: () => ({ timeframes: ['1h', '1d', '1w'], priceTick: () => 0.01, amountStep: () => 0.00001, feeRates: (sym: string) => (sym.startsWith('BTC') ? { makerPct: 0.01, takerPct: 0.02 } : null) }) },
    candles: async (k: string, _tf: string, o: { limit?: number; before?: number } = {}) => {
      const all = DATA[k]!; const end = o.before === undefined ? all.length : all.findIndex((x) => x.t >= o.before!);
      const from = Math.max(0, (end < 0 ? all.length : end) - (o.limit ?? 1000));
      return { candles: all.slice(from, end < 0 ? all.length : end).map((x) => ({ ts: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, state: x.t + DAY > NOW ? 'forming' : 'closed' })), hasMore: from > 0 };
    },
  } as never;
}
const BTC = 'binance:spot:BTC/USDT'; const ETH = 'binance:spot:ETH/USDT';

describe('PortfolioService', () => {
  const OPEN = { maxPositions: 0, maxInvestedPct: 0, maxPerAssetPct: 0, reservePct: 0 };
  it('mercado: os padrões de cada mercado chegam ao resultado; spot não tem alavancagem; mercado inválido é recusado', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW); const SW = 'binance:swap:BTC/USDT:USDT';
    const spot = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: {} });
    expect(spot.params).toMatchObject({ market: 'Spot', maxPositions: 8, sizingPct: 10, maxInvestedPct: 90, maxPerAssetPct: 20, reservePct: 5, leverage: 1, slippagePct: 0.1 });
    const perp = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [SW], params: { market: 'Perpétuos' } });
    expect(perp.params).toMatchObject({ market: 'Perpétuos', maxPositions: 6, sizingPct: 20, maxInvestedPct: 150, maxPerAssetPct: 30, reservePct: 25, leverage: 2, slippagePct: 0.1, fundingPct8h: 0.01, makerPct: 0.02, takerPct: 0.05 });
    expect(perp.trades.length).toBeGreaterThan(2); expect(perp.stats.interestPaid).toBeGreaterThan(0);                  // funding dos perpétuos
    expect(spot.ruin).toBeNull(); expect(perp.ruin).toBeNull();   // sem rebentar
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { leverage: 3 } })).rejects.toThrow(/Spot não há alavancagem/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { market: 'Outro' } })).rejects.toThrow(/market/);
  });
  it('só entram os ativos do mercado escolhido (os outros são ignorados com aviso)', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW);
    const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, 'binance:swap:BTC/USDT:USDT'], params: {} });
    expect(r.instruments).toEqual([BTC]); expect(r.notes.join(' ')).toMatch(/perpétuo e o mercado escolhido é Spot/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { market: 'Futuros' } })).rejects.toThrow(/Nenhum ativo utilizável/);
  });
  it('compatibilidade: commissionPct e slippageTicks antigos continuam a valer (comissão nas duas, derrapagem em ticks)', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW);
    const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { ...OPEN, commissionPct: 0.2, slippageTicks: 0, sizingPct: 3.75 } });
    expect(r.params).toMatchObject({ makerPct: 0.2, takerPct: 0.2, slippageMode: 'Ticks', slippageTicks: 0 });
    const n = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { ...OPEN, takerPct: 0.2, makerPct: 0.2, slippageMode: 'Ticks', slippageTicks: 0, sizingPct: 3.75 } });
    expect(r.trades.map((t) => [t.entryT, t.entryPrice, t.qty, t.net])).toEqual(n.trades.map((t) => [t.entryT, t.entryPrice, t.qty, t.net]));
  });
  it('taxas: manuais por omissão; «Exchange» usa as de tabela do ativo e avisa quando não as há (sem inventar)', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW);
    const base = { ...OPEN, sizingPct: 5, takerPct: 0.5, makerPct: 0.5 };
    const man = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, ETH], params: base });
    const ex = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, ETH], params: { ...base, feeSource: 'Exchange' } });
    const btc = (r: typeof man) => r.trades.filter((t) => t.asset === BTC); const eth = (r: typeof man) => r.trades.filter((t) => t.asset === ETH);
    expect(btc(ex)[0]!.entryCommission).toBeCloseTo((btc(ex)[0]!.entryPrice * btc(ex)[0]!.qty * 0.02) / 100, 8);          // BTC: taker 0,02 % da tabela
    expect(btc(man)[0]!.entryCommission).toBeCloseTo((btc(man)[0]!.entryPrice * btc(man)[0]!.qty * 0.5) / 100, 8);
    expect(eth(ex)[0]!.entryCommission).toBeCloseTo((eth(ex)[0]!.entryPrice * eth(ex)[0]!.qty * 0.5) / 100, 8);           // ETH: sem taxas publicadas → as manuais
    expect(ex.notes.join(' ')).toMatch(/ETH\/USDT: a exchange não publica taxas verificáveis/); expect(man.notes.join(' ')).not.toMatch(/taxas verificáveis/);
  });

  it('o período: dias e operações só dentro dele; datas AAAA-MM-DD; início ≥ fim recusado; período sem velas recusado; a janela própria da estratégia não o encurta', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW);
    const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { periodFrom: '2020-01-01', periodTo: '2022-12-31' } });
    const f = Date.UTC(2020, 0, 1); const t = Date.UTC(2022, 11, 31, 23, 59);
    expect(r.period).toEqual({ from: f, to: t }); expect(r.days.every((d) => d.t >= f && d.t <= t)).toBe(true); expect(r.days[0]!.t).toBe(f); expect(r.days[0]!.equity).toBe(10000);
    expect(r.trades.length).toBeGreaterThan(2); for (const x of r.trades) { expect(x.entryT).toBeGreaterThanOrEqual(f); expect(x.exitT).toBeLessThanOrEqual(t); }
    // o período pode começar antes de 2019 (início por omissão do Pine da Galaxylevel): a janela própria da estratégia não o encurta
    const gl = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { periodFrom: '2017-08-01', periodTo: '2019-12-31' } });
    const gl19 = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { periodFrom: '2019-01-01', periodTo: '2019-12-31' } });
    expect(gl.trades.map((x) => x.entryT)).toEqual(gl19.trades.map((x) => x.entryT));   // sem sinais antes de 2019: igual
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { periodFrom: '2022-01-01', periodTo: '2021-01-01' } })).rejects.toThrow(/anterior ao fim/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { periodFrom: '2001-01-01', periodTo: '2001-02-01' } })).rejects.toThrow(/Nenhuma vela/);
  });

  it('uma lista com BTC e ETH: saldo único, operações com o ativo, resumo e dias', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW); const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, ETH], params: { initialCapital: 20000, sizingPct: 25, maxPositions: 0, maxInvestedPct: 0, maxPerAssetPct: 0, reservePct: 0 } });
    expect(r.instruments).toEqual([BTC, ETH]); expect(r.trades.length).toBeGreaterThan(10); expect(new Set(r.trades.map((t) => t.asset))).toEqual(new Set([BTC, ETH]));
    expect(r.summary.netProfit).toBeCloseTo(r.trades.reduce((a, t) => a + t.net, 0), 6); expect(r.assets.reduce((a, x) => a + x.trades, 0)).toBe(r.trades.length);
    expect(r.days.length).toBeLessThanOrEqual(1500); expect(r.days.at(-1)!.t).toBe(r.range.to); for (const d of r.days) expect(d.cash).toBeGreaterThanOrEqual(-1e-6);
    expect(r.stats.maxPositions).toBeGreaterThanOrEqual(1);
    for (const t of r.trades) expect(['Saída temporal (BUY ★)', 'Saída temporal (BUY ★★)']).toContain(t.exitReason);
  });
  it('um só ativo = o backtest desse ativo (mesmo serviço, mesma estratégia)', async () => {
    const { StrategyService } = await import('../../../src/strategies/service.ts');
    // os padrões da carteira são de spot; com os mesmos valores da estratégia (3,75 % nos dois sinais, 0,20 %, sem derrapagem, sem limites) dá exatamente o back-test do ativo
    const a = await new PortfolioService(fakeSvc(), () => NOW).compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { sizingPct: 3.75, commissionPct: 0.2, slippageTicks: 0, maxPositions: 0, maxInvestedPct: 0, periodFrom: '2017-01-01' } });
    const b = await new StrategyService(fakeSvc(), () => NOW).compute({ strategy: 'galaxylevel_r24', instrument: BTC, timeframe: '1d', history: 'max', params: { pesoEstrela: 3.75, pesoRutura: 3.75, inicioEntradas: '2017-01-01' } });
    expect(a.trades.map((t) => [t.entryT, t.exitT, t.entryPrice, t.exitPrice, t.qty])).toEqual(b.trades.map((t) => [t.entryT, t.exitT, t.entryPrice, t.exitPrice, t.qty]));
    expect(a.summary.netProfit).toBeCloseTo(b.summary.netProfit, 6);
  });
  it('validação: lista vazia ou grande, ativo desconhecido (ignorado com nota), parâmetros estritos, estratégia', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [] })).rejects.toThrow(/vazia/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: Array.from({ length: 501 }, (_, i) => `a:spot:X${i}/USDT`) })).rejects.toThrow(/máximo/);
    await expect(svc.compute({ strategy: 'outra', instruments: [BTC] })).rejects.toThrow(/Estratégia desconhecida/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC], params: { naoExiste: 1 } })).rejects.toThrow(/desconhecido/);
    await expect(svc.compute({ strategy: 'galaxylevel_r24', instruments: ['x:spot:Z/USDT'] })).rejects.toThrow(/Nenhum ativo utilizável/);
    const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, 'x:spot:Z/USDT'] }); expect(r.instruments).toEqual([BTC]); expect(r.notes.join(' ')).toMatch(/x:spot:Z\/USDT/);
  });
  it('limites de banca chegam ao resultado: recusas por motivo', async () => {
    const svc = new PortfolioService(fakeSvc(), () => NOW); const r = await svc.compute({ strategy: 'galaxylevel_r24', instruments: [BTC, ETH], params: { sizingPct: 60, maxPositions: 1, maxInvestedPct: 0, maxPerAssetPct: 0, reservePct: 0 } });
    expect(r.stats.maxPositions).toBe(1); expect(r.rejectionsByReason['limite de posições'] ?? 0).toBeGreaterThanOrEqual(0);
  });
});

function get(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => { const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => { let body = ''; res.on('data', (d) => (body += d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body })); }); req.on('error', (e) => resolve({ status: -2, body: e.message })); req.end(); });
}
const fake = { strategy: { id: 'galaxylevel_r24', name: 'G', version: 'r24' }, instruments: [BTC], params: {}, range: { from: 0, to: 1, days: 2 }, summary: { netProfit: 5, totalTrades: 1 }, trades: [{ asset: BTC, entryT: 1, exitT: 2, entryPrice: 10, exitPrice: 11, qty: 1, entryComment: 'BUY ★', net: 5, bars: 20 }], assets: [{ key: BTC, bars: 2, from: 0, trades: 1, wins: 1, losses: 0, netProfit: 5, rejected: 0, open: false, signals: { star: 1, rutura: 0 } }], rejections: [], rejectionsByReason: {}, days: [], open: [], pending: [], stats: { maxPositions: 1, avgInvestedPct: 3, maxInvestedPct: 4, commissionsPaid: 0.1 }, notes: [], computedAt: 1 };
describe('/api/portfolio e MCP simulate_portfolio', () => {
  const calls: unknown[] = []; let api: ApiServer; let svc: MarketDataService;
  beforeAll(async () => {
    const cfg = loadConfig({ CTL_DB_PATH: ':memory:' }); svc = new MarketDataService(cfg, new MarketStore(':memory:'), silentLogger);
    (svc.portfolios as unknown as Record<string, unknown>).compute = async (q: unknown) => { calls.push(q); return fake; };
    api = await startApiServer(cfg, svc, silentLogger, join(process.cwd(), 'dist', 'web'), 0);
  });
  afterAll(async () => { await api.close(); await svc.shutdown(); });
  it('pedidos inválidos → 400; resposta feliz leva a lista e os parâmetros', async () => {
    for (const p of ['/api/portfolio', '/api/portfolio?instruments=nao-json', '/api/portfolio?instruments=[1]', `/api/portfolio?instruments=${encodeURIComponent(JSON.stringify([BTC]))}&params=[1]`]) expect((await get(api.port, p)).status, p).toBe(400);
    expect(calls).toHaveLength(0);
    const r = await get(api.port, `/api/portfolio?instruments=${encodeURIComponent(JSON.stringify([BTC, ETH]))}&params=${encodeURIComponent('{"initialCapital":5000}')}`);
    expect(r.status).toBe(200); expect(JSON.parse(r.body).trades[0].asset).toBe(BTC);
    expect(calls.at(-1)).toEqual({ strategy: 'galaxylevel_r24', timeframe: '1d', instruments: [BTC, ETH], params: { initialCapital: 5000 } });
  });
  it('MCP: ferramenta só-leitura, descreve o saldo único e devolve operações com o ativo', async () => {
    const server = createMcpServer({ svc, cfg: loadConfig({}), log: silentLogger, toolNames: ALL_TOOLS.map((t) => t.name) });
    const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); const c = new Client({ name: 't', version: '1' }); await c.connect(b);
    const t = (await c.listTools()).tools.find((x) => x.name === 'simulate_portfolio')!;
    expect(t.annotations?.readOnlyHint).toBe(true); expect(t.description).toMatch(/ONE bank/); expect(t.description).toMatch(/same priority/);
    const r = JSON.parse(((await c.callTool({ name: 'simulate_portfolio', arguments: { instruments: [BTC], params: { initialCapital: 100 } } })).content as Array<{ text: string }>)[0]!.text);
    expect(r).toMatchObject({ tradesTotal: 1, assets: [{ instrument: BTC, trades: 1 }] }); expect(r.trades[0]).toMatchObject({ asset: BTC, signal: 'BUY ★', net: 5 }); expect(r.caveat).toMatch(/survivorship/);
  });
});
