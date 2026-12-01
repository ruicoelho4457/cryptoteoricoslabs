import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { MarketCandle, MarketLiquidation, MarketTrade } from '../../src/contracts/index.ts';
import { bookStats, csvLine, liquidationStats, summarizeCandles, tradeStats } from '../../src/mcp/aggregate.ts';
import { createMcpServer } from '../../src/mcp/server.ts';
import { ALL_TOOLS } from '../../src/mcp/tools/index.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import { BadRequestError, NotFoundError, type MarketDataService } from '../../src/market-data-service.ts';
import { staticCapabilityMatrix } from '../../src/connector/capabilities.ts';

const T = Date.UTC(2026, 0, 1);
const candle = (i: number, close: number, state: 'closed' | 'forming' = 'closed', reconciled = true): MarketCandle => ({
  exchange: 'x', instrumentKey: 'x:spot:A/B', timeframe: '1m', ts: T + i * 60_000, open: close - 1, high: close + 2, low: close - 2, close, volume: 10, state, origin: 'rest', receivedTs: T, reconciled, quality: { method: 't' },
});
const trade = (ts: number, price: number, amount: number, side?: 'buy' | 'sell'): MarketTrade => ({ exchange: 'x', instrumentKey: 'k', ts, price, amount, side, origin: 'websocket', receivedTs: ts, dedupKey: `${ts}${price}`, quality: { method: 't' } });

describe('agregações MCP', () => {
  it('summarizeCandles: contagens, variação e estado das velas', () => {
    const s = summarizeCandles([candle(0, 100), candle(1, 110), candle(2, 99, 'closed', false), candle(3, 105, 'forming', false)])!;
    expect(s.count).toBe(4);
    expect(s.open).toBe(99);
    expect(s.close).toBe(105);
    expect(s.high).toBe(112);
    expect(s.volume).toBe(40);
    expect(s.unconfirmedClosed).toBe(1);
    expect(s.forming).toBe(1);
    expect(s.stdevLogReturnPct).toBeGreaterThan(0);
    expect(summarizeCandles([])).toBeNull();
  });
  it('bookStats: spread, mid, desequilíbrio e liquidez por bps com alcance', () => {
    const b = bookStats({ bids: [{ price: 99.9, amount: 3 }, { price: 99.5, amount: 1 }, { price: 98, amount: 10 }], asks: [{ price: 100.1, amount: 1 }, { price: 100.5, amount: 1 }, { price: 103, amount: 5 }] })!;
    expect(b.mid).toBe(100);
    expect(b.spread).toBeCloseTo(0.2, 6);
    expect(b.spreadBps).toBeCloseTo(20, 1);
    expect(b.top10.bidShare).toBeCloseTo(14 / 21, 3);
    expect(b.withinBps['25']).toEqual({ bidAmount: 3, askAmount: 1 }); // ±0,25 % = 99,75..100,25
    expect(b.withinBps['100']).toEqual({ bidAmount: 4, askAmount: 2 });
    expect(b.reachBps.ask).toBeCloseTo(300, 1);
    expect(bookStats({ bids: [], asks: [] })).toBeNull();
  });
  it('tradeStats: VWAP, extremos e agressor só quando validado', () => {
    const ts = [trade(1000, 100, 1, 'buy'), trade(1500, 102, 3, 'sell'), trade(2500, 101, 2, 'buy')];
    const v = tradeStats(ts, { sideValidated: true, topN: 2, contractAmountsUnknown: false }) as Record<string, any>;
    expect(v.count).toBe(3);
    expect(v.amount).toBe(6);
    expect(v.vwap).toBeCloseTo((100 + 306 + 202) / 6, 6);
    expect([v.min, v.max, v.open, v.close]).toEqual([100, 102, 100, 101]);
    expect(v.aggressor).toEqual({ buyAmount: 3, sellAmount: 3, buyCount: 2, sellCount: 1, deltaAmount: 0 });
    expect(v.largest[0].amount).toBe(3);
    const n = tradeStats(ts, { sideValidated: false, topN: 1, contractAmountsUnknown: true }) as Record<string, any>;
    expect(n.aggressor).toBeNull(); // nunca adivinhado
    expect(n.notionalQuote).toBeNull(); // lotes de contratos: sem notional
    expect(n.largest[0].side).toBeNull();
    expect(tradeStats([], { sideValidated: true, topN: 1, contractAmountsUnknown: false })).toEqual({ count: 0 });
  });
  it('liquidationStats e csvLine (escape)', () => {
    const l = (side: 'buy' | 'sell' | undefined, amount: number): MarketLiquidation => ({ exchange: 'x', instrumentKey: 'k', ts: 1, price: 10, amount, orderSide: side, origin: 'websocket', receivedTs: 1, dedupKey: `${amount}`, quality: { method: 't' } });
    const s = liquidationStats([l('sell', 2), l('sell', 1), l('buy', 4), l(undefined, 1)]);
    expect(s.byOrderSide.sell).toEqual({ count: 2, amount: 3, quoteValue: 30 });
    expect(s.byOrderSide.unknown.count).toBe(1);
    expect(csvLine(['a', 'b,c', 'd"e', null, 1.5])).toBe('a,"b,c","d""e",,1.5\n');
  });
});

describe('registo de ferramentas MCP', () => {
  it('nomes únicos em snake_case, descrições úteis e acesso declarado', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of ALL_TOOLS) {
      expect(t.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(t.description.length, t.name).toBeGreaterThan(60);
      expect(t.title.length).toBeGreaterThan(3);
    }
    expect(names.length).toBeGreaterThanOrEqual(17);
  });
  it('só duas ferramentas alteram configuração (recolhas) e nenhuma tem nome de negociação/contas', () => {
    expect(ALL_TOOLS.filter((t) => t.access === 'config').map((t) => t.name).sort()).toEqual(['pin_collector', 'unpin_collector']);
    for (const t of ALL_TOOLS) expect(t.name).not.toMatch(/place|create_order|cancel|withdraw|transfer|balance|position|leverage|execute|^buy|^sell|margin|borrow/);
  });
});

describe('servidor MCP (cliente real em memória, serviço simulado)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-mcp-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const store = new MarketStore(':memory:');
  const inst = { key: 'x:spot:A/B', exchange: 'x', marketType: 'spot', contractType: 'spot', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' };
  const all = Array.from({ length: 12_000 }, (_, i) => candle(i, 100 + (i % 7)));
  let calls = 0;
  const svc = {
    store,
    listExchanges: () => [{ id: 'binance', name: 'Binance', enabled: true, validated: true }],
    marketTypes: async () => ({ source: 'rest', counts: { spot: 5, swap: 2, future: 0 } }),
    collectorStatuses: () => [],
    capabilities: (e: string, m?: 'spot' | 'swap' | 'future') => staticCapabilityMatrix(e, m),
    instrument: async (k: string) => { if (k !== inst.key) throw new NotFoundError(`Instrumento desconhecido: ${k}`); return inst; },
    candles: async (k: string, tf: string, o: { limit?: number; before?: number }) => {
      calls++;
      if (k !== inst.key) throw new NotFoundError(`Instrumento desconhecido: ${k}`);
      if (tf === '7m') throw new BadRequestError('Timeframe não suportado por x: 7m');
      const end = o.before === undefined ? all.length : all.findIndex((c) => c.ts >= o.before!);
      const start = Math.max(0, end - (o.limit ?? 200));
      return { instrument: inst, timeframe: tf, candles: all.slice(start, end), hasMore: start > 0, gaps: [], source: { exchange: 'X', history: 'REST', live: 'WS', marketsSource: 'rest' } };
    },
  } as unknown as MarketDataService;

  async function client() {
    const cfg = loadConfig({ CTL_EXPORT_DIR: join(dir, 'exports') });
    const server = createMcpServer({ svc, cfg, log: silentLogger, toolNames: ALL_TOOLS.map((t) => t.name) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: 'teste', version: '1' });
    await c.connect(b);
    return { c, cfg };
  }
  const json = (r: any) => JSON.parse(r.content[0].text);

  it('lista as ferramentas com anotações de só-leitura', async () => {
    const { c } = await client();
    const { tools } = await c.listTools();
    expect(tools.length).toBe(ALL_TOOLS.length);
    expect(tools.find((t) => t.name === 'get_candles')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === 'pin_collector')!.annotations?.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === 'pin_collector')!.annotations?.destructiveHint).toBe(false);
  });

  it('app_overview, get_capabilities e get_data_semantics funcionam sem rede', async () => {
    const { c } = await client();
    const ov = json(await c.callTool({ name: 'app_overview', arguments: {} }));
    expect(ov.exchanges[0]).toMatchObject({ id: 'binance', markets: { spot: 5, swap: 2, future: 0 }, aggressorSideValidated: true });
    expect(ov.tools).toContain('export_dataset');
    const cap = json(await c.callTool({ name: 'get_capabilities', arguments: { exchange: 'kraken' } }));
    expect(cap.notes.join(' ')).toMatch(/720/);
    expect(cap.aggressorSideValidated).toBe(false);
    const sem = json(await c.callTool({ name: 'get_data_semantics', arguments: {} }));
    expect(sem.markdown).toContain('Order book');
  });

  it('get_candles devolve linhas compactas + resumo e traduz erros em isError', async () => {
    const { c } = await client();
    const ok = json(await c.callTool({ name: 'get_candles', arguments: { instrument: inst.key, timeframe: '1m', limit: 50 } }));
    expect(ok.candles).toHaveLength(50);
    expect(ok.candles[0]).toHaveLength(8);
    expect(ok.summary.count).toBe(50);
    const nf = await c.callTool({ name: 'get_candles', arguments: { instrument: 'x:spot:Z/Z', timeframe: '1m' } });
    expect(nf.isError).toBe(true);
    expect((nf.content as any)[0].text).toMatch(/desconhecido/);
    const bad = await c.callTool({ name: 'get_candles', arguments: { instrument: inst.key, timeframe: '7m' } });
    expect(bad.isError).toBe(true);
    // validação de argumentos pelo esquema (limite máximo inline)
    const big = await c.callTool({ name: 'get_candles', arguments: { instrument: inst.key, timeframe: '1m', limit: 99999 } }).catch((e) => ({ isError: true, thrown: String(e) }));
    expect((big as any).isError).toBe(true);
  });

  it('export_dataset: pagina para trás, escreve CSV ordenado + meta e confina o ficheiro à pasta de exportação', async () => {
    const { c, cfg } = await client();
    calls = 0;
    const r = json(await c.callTool({ name: 'export_dataset', arguments: { dataset: 'candles', instrument: inst.key, timeframe: '1m', rows: 11_000 } }));
    expect(r.rows).toBe(11_000);
    expect(calls).toBe(3); // 5000 + 5000 + 1000
    expect(r.path.startsWith(cfg.exportDir)).toBe(true);
    expect(r.path).not.toMatch(/\.\./);
    const lines = readFileSync(r.path, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(11_001);
    expect(lines[0]).toBe('ts,iso,open,high,low,close,volume,closed,confirmed');
    const ts = lines.slice(1).map((l) => Number(l.split(',')[0]));
    expect([...ts].sort((x, y) => x - y)).toEqual(ts);
    expect(new Set(ts).size).toBe(ts.length);
    const meta = JSON.parse(readFileSync(r.metaPath, 'utf8'));
    expect(meta).toMatchObject({ rows: 11_000, timestampUnit: 'ms UTC', volumeUnit: 'base' });
    const jl = json(await c.callTool({ name: 'export_dataset', arguments: { dataset: 'candles', instrument: inst.key, timeframe: '1m', rows: 5, format: 'jsonl' } }));
    expect(JSON.parse(readFileSync(jl.path, 'utf8').split('\n')[0]!)).toMatchObject({ open: expect.any(Number), ts: expect.any(Number) });
    const noTf = await c.callTool({ name: 'export_dataset', arguments: { dataset: 'candles', instrument: inst.key } });
    expect(noTf.isError).toBe(true);
    expect(existsSync(r.path)).toBe(true);
  });

  it('export de trades/derivados gravados e aviso quando não há dados', async () => {
    const { c } = await client();
    store.insertTrades([{ exchange: 'x', instrumentKey: inst.key, tradeId: '1', ts: T, price: 1.5, amount: 2, side: 'buy', origin: 'websocket', receivedTs: T, dedupKey: 'x#1', quality: { method: 't' } }]);
    const t = json(await c.callTool({ name: 'export_dataset', arguments: { dataset: 'trades', instrument: inst.key, rows: 10 } }));
    expect(t.rows).toBe(1);
    expect(readFileSync(t.path, 'utf8')).toContain('1.5,2,buy,1');
    const d = json(await c.callTool({ name: 'export_dataset', arguments: { dataset: 'derivatives_samples', instrument: inst.key, rows: 10 } }));
    expect(d.rows).toBe(0);
    expect(d.notes.join(' ')).toMatch(/pin_collector/);
    const st = json(await c.callTool({ name: 'get_stored_trades', arguments: { instrument: inst.key } }));
    expect(st.trades).toEqual([[T, 1.5, 2, 'buy', '1']]);
  });

  it('get_indicator: valores idênticos ao motor do gráfico, parâmetros validados e catálogo disponível', async () => {
    const { computeAll, supertrend } = await import('../../src/indicators/index.ts');
    const { c } = await client();
    const r = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'supertrend', instrument: 'x:spot:A/B', timeframe: '1m', candles: 300, rows: 20, params: { period: 7, multiplier: 2 } } }));
    expect(r.indicator).toMatchObject({ id: 'supertrend', version: supertrend.version });
    expect(r.params).toMatchObject({ period: 7, multiplier: 2, source: 'hl2', rmaAtr: true });
    expect(r.rows).toHaveLength(20);
    expect(r.columns).toEqual(['ts', 'close', 'line', 'trend', 'up', 'dn', 'atr', 'buy', 'sell']);
    const slice = all.slice(all.length - 300);
    const expected = computeAll(supertrend, supertrend.normalize({ period: 7, multiplier: 2 }), slice.map((k) => ({ t: k.ts, o: k.open, h: k.high, l: k.low, c: k.close, v: k.volume })));
    const last = expected.at(-1)!;
    expect(r.current).toMatchObject({ trend: last.trend === 1 ? 'up' : 'down', lastCandleClosed: true });
    expect(r.current.line).toBeCloseTo(last.line!, 6);
    expect(r.rows.at(-1)[2]).toBeCloseTo(last.line!, 6);
    expect(r.warmup).toBe(7);

    const bad = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'supertrend', instrument: 'x:spot:A/B', timeframe: '1m', params: { period: 0 } } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toMatch(/period/);
    const unknown = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'rsi', instrument: 'x:spot:A/B', timeframe: '1m' } });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.content)).toMatch(/supertrend/);
    const cat = json(await c.callTool({ name: 'get_indicator', arguments: { list_indicators: true } }));
    expect(cat.indicators[0]).toMatchObject({ id: 'supertrend', overlay: true });
    expect(cat.indicators[0].params.map((p: { key: string }) => p.key)).toEqual(['period', 'multiplier', 'source', 'rmaAtr', 'showSignals', 'highlighter']);
  });

  it('get_indicator smc: estado, perfil efetivo e eventos iguais ao motor do gráfico; só conta velas fechadas', async () => {
    const { smc, SmcRun } = await import('../../src/indicators/index.ts');
    const { c } = await client();
    const wave = (i: number) => 100 + 10 * Math.sin(i / 9) + 3 * Math.sin(i / 3);
    const mk = (i: number): MarketCandle => ({ ...candle(i, wave(i)), high: wave(i) + 2, low: wave(i) - 2, open: wave(i - 1), state: i === 599 ? 'forming' : 'closed' });
    const data = Array.from({ length: 600 }, (_, i) => mk(i));
    const original = (svc as unknown as { candles: unknown }).candles;
    const limits: Array<number | undefined> = [];
    (svc as unknown as { candles: unknown }).candles = async (k: string, tf: string, o: { limit?: number }) => (limits.push(o.limit), { instrument: inst, timeframe: tf, candles: data.slice(-(o.limit ?? 200)), hasMore: false, gaps: [], source: { exchange: 'X', history: 'REST', live: 'WS', marketsSource: 'rest' } });
    try {
      const r = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'smc', instrument: 'x:spot:A/B', timeframe: '1h', rows: 5 } }));
      expect(r.indicator).toMatchObject({ id: 'smc', version: smc.version });
      expect(limits[0]).toBe(3000); // sem `candles`: o SMC usa o histórico que precisa
      expect(r.effective).toMatchObject({ profile: '1h', active: true, swingLength: 30, internalLength: 5 });
      const run = new SmcRun(smc.normalize({}), { timeframe: '1h' });
      run.setBars(data.map((k) => ({ t: k.ts, o: k.open, h: k.high, l: k.low, c: k.close, v: k.volume, closed: k.state === 'closed' })));
      const snap = run.snapshot();
      const structures = snap.events.filter((e) => e.k === 'structure');
      expect(structures.length).toBeGreaterThan(3);
      expect(r.state.swingTrend).toBe(snap.swingBias === 1 ? 'bullish' : snap.swingBias === -1 ? 'bearish' : 'none');
      expect(r.state.lastCandleClosed).toBe(false);
      expect(r.lastStructureBreaks).toHaveLength(5);
      expect(r.lastStructureBreaks.at(-1)).toMatchObject({ level: (structures.at(-1) as any).level, tag: (structures.at(-1) as any).tag });
      expect(r.orderBlocks.swing.length).toBe(Math.min(3, snap.swingOBs.length));
      expect(r.note).toMatch(/CLOSED candles/);
      const manual = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'smc', instrument: 'x:spot:A/B', timeframe: '1h', params: { profile: '4h' } } }));
      expect(manual.effective).toMatchObject({ profile: '4h', active: false });
      expect(manual.lastStructureBreaks).toEqual([]);
      const bad = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'smc', instrument: 'x:spot:A/B', timeframe: '1h', params: { profile: '7h' } } });
      expect(bad.isError).toBe(true);
      const cat = json(await c.callTool({ name: 'get_indicator', arguments: { list_indicators: true } }));
      expect(cat.indicators.map((d: { id: string }) => d.id)).toEqual(['supertrend', 'smc', 'utbot', 'ema', 'rsidiv']);
    } finally { (svc as unknown as { candles: unknown }).candles = original; }
  });

  it('get_indicator rsidiv: RSI, pivôs e divergências iguais ao motor do gráfico; a divergência sai `lbR` velas depois do pivô', async () => {
    const { computeAll, rsidiv } = await import('../../src/indicators/index.ts');
    const { c } = await client();
    const params = { len: 9, lbL: 3, lbR: 3, rangeLower: 2 };
    const r = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'rsidiv', instrument: 'x:spot:A/B', timeframe: '1m', candles: 600, rows: 12, params } }));
    expect(r.indicator).toMatchObject({ id: 'rsidiv', version: rsidiv.version }); expect(r.params).toMatchObject(params);
    const slice = all.slice(all.length - 600);
    const exp = computeAll(rsidiv, rsidiv.normalize(params), slice.map((k) => ({ t: k.ts, o: k.open, h: k.high, l: k.low, c: k.close, v: k.volume })));
    const last = exp.at(-1)!;
    expect(r.rows).toHaveLength(12); expect(r.rows.at(-1)[2]).toBeCloseTo(last.osc!, 6); expect(r.current.rsi).toBeCloseTo(last.osc!, 6); expect(r.warmup).toBe(15);
    const total = exp.filter((o) => o.bull || o.hiddenBull || o.bear || o.hiddenBear).length;
    expect(r.lastDivergences.length).toBe(Math.min(20, total));
    for (const d of r.lastDivergences) expect(d.detectedTs - d.pivotTs).toBe(3 * 60_000);
    const bad = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'rsidiv', instrument: 'x:spot:A/B', timeframe: '1m', params: { len: 0 } } });
    expect(bad.isError).toBe(true);
  });

  it('get_indicator utbot: stop, posição e sinais iguais ao motor do gráfico', async () => {
    const { computeAll, utbot } = await import('../../src/indicators/index.ts');
    const { c } = await client();
    const r = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'utbot', instrument: 'x:spot:A/B', timeframe: '1m', candles: 400, rows: 15, params: { keyValue: 2, atrPeriod: 7, heikinAshi: true } } }));
    expect(r.indicator).toMatchObject({ id: 'utbot', version: utbot.version });
    expect(r.params).toMatchObject({ keyValue: 2, atrPeriod: 7, heikinAshi: true });
    const slice = all.slice(all.length - 400);
    const exp = computeAll(utbot, utbot.normalize({ keyValue: 2, atrPeriod: 7, heikinAshi: true }), slice.map((k) => ({ t: k.ts, o: k.open, h: k.high, l: k.low, c: k.close, v: k.volume })));
    const last = exp.at(-1)!;
    expect(r.rows).toHaveLength(15);
    expect(r.rows.at(-1)[3]).toBeCloseTo(last.stop!, 6);
    expect(r.current).toMatchObject({ position: last.pos === 1 ? 'long' : last.pos === -1 ? 'short' : 'none', lastCandleClosed: true });
    expect(r.current.stop).toBeCloseTo(last.stop!, 6);
    expect(r.lastSignals.length).toBe(Math.min(10, exp.filter((o) => o.buy || o.sell).length));
    const bad = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'utbot', instrument: 'x:spot:A/B', timeframe: '1m', params: { keyValue: 0 } } });
    expect(bad.isError).toBe(true);
  });

  it('get_indicator ema: valores, posição do fecho, ordem e cruzamentos iguais ao motor; histórico pedido cresce com o período', async () => {
    const { computeAll, ema } = await import('../../src/indicators/index.ts');
    const { c } = await client();
    const wave = (i: number) => 100 + 15 * Math.sin(i / 25) + 2 * Math.sin(i / 3);
    const data = Array.from({ length: 1200 }, (_, i) => ({ ...candle(i, wave(i)), open: wave(i), high: wave(i) + 1, low: wave(i) - 1 }));
    const original = (svc as unknown as { candles: unknown }).candles;
    const limits: Array<number | undefined> = [];
    (svc as unknown as { candles: unknown }).candles = async (_k: string, tf: string, o: { limit?: number }) => (limits.push(o.limit), { instrument: inst, timeframe: tf, candles: data.slice(-(o.limit ?? 200)), hasMore: false, gaps: [], source: { exchange: 'X', history: 'REST', live: 'WS', marketsSource: 'rest' } });
    try {
      const r = json(await c.callTool({ name: 'get_indicator', arguments: { indicator: 'ema', instrument: 'x:spot:A/B', timeframe: '1h', rows: 5, params: { p1: 10, p2: 30, s3: false, s4: true, p4: 120 } } }));
      expect(limits[0]).toBe(1000);                       // 5 × 120 = 600 → mínimo 1000
      expect(r.lines.map((l: { period: number }) => l.period)).toEqual([10, 30, 120]);
      expect(r.columns).toEqual(['ts', 'close', 'ema10', 'ema30', 'ema120']);
      const exp = computeAll(ema, ema.normalize({ p1: 10, p2: 30, s3: false, s4: true, p4: 120 }), data.slice(-1000).map((k) => ({ t: k.ts, o: k.open, h: k.high, l: k.low, c: k.close, v: k.volume })));
      const last = exp.at(-1)!;
      expect(r.rows).toHaveLength(5);
      expect(r.rows.at(-1)[2]).toBeCloseTo(last.v[0]!, 6); expect(r.rows.at(-1)[4]).toBeCloseTo(last.v[3]!, 6);
      expect(r.current.emas.map((e: { period: number }) => e.period)).toEqual([10, 30, 120]);
      expect(r.current.emas[0].value).toBeCloseTo(last.v[0]!, 6);
      expect(r.lastCrosses.length).toBeGreaterThan(0);
      for (const x of r.lastCrosses) expect(['bullish', 'bearish']).toContain(x.direction);
      limits.length = 0;
      await c.callTool({ name: 'get_indicator', arguments: { indicator: 'ema', instrument: 'x:spot:A/B', timeframe: '1h', params: { p4: 800 } } });
      expect(limits[0]).toBe(4000);                       // 5 × 800
      const bad = await c.callTool({ name: 'get_indicator', arguments: { indicator: 'ema', instrument: 'x:spot:A/B', timeframe: '1h', params: { p1: 0 } } });
      expect(bad.isError).toBe(true);
    } finally { (svc as unknown as { candles: unknown }).candles = original; }
  });
});

