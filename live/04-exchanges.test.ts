import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MarketCandle, MarketDataEvent } from '../../src/contracts/index.ts';
import { makeEnv, until, type TestEnv } from './helpers.ts';

// TESTES REAIS (sem chaves) das restantes exchanges: Bybit, OKX, Hyperliquid e Bitget, mais a comparação com a API crua de cada uma.
type Ohlcv = [number, number, number, number, number]; // o,h,l,c,v (v em moeda base)
const j = async (u: string, init?: RequestInit) => { const r = await fetch(u, init); if (!r.ok) throw new Error(`${u} → HTTP ${r.status}`); return r.json() as Promise<any>; };
const num = (x: unknown) => Number(x);

interface Spec {
  /** Nome do bloco de teste. */
  label: string;
  id: string;
  main: { marketType: 'spot' | 'swap'; symbol: string };
  /** Segundo mercado (spot) a ligar em simultâneo, se existir. */
  spot?: string;
  /** Outro ativo do mesmo tipo de mercado. */
  alt: string;
  volumeUnit: 'base' | 'unknown';
  /** Origem esperada das velas em tempo real (`derived` = construídas de watchTrades). */
  liveOrigin: 'websocket' | 'derived';
  /** Limite de histórico REST (velas) que a exchange serve, se existir (Kraken: 720). */
  maxHistory?: number;
  /** A exchange omite períodos sem negócios (p.ex. KuCoin Futures): há lacunas reais e o total pode ficar abaixo do pedido. */
  sparse?: boolean;
  /** Velas que o teste de histórico profundo pede. */
  deep: number;
  raw: () => Promise<Map<number, Ohlcv>>;
}
const SPECS: Spec[] = [
  {
    label: 'bybit', id: 'bybit', main: { marketType: 'swap', symbol: 'BTC/USDT:USDT' }, spot: 'BTC/USDT', alt: 'ETH/USDT:USDT', volumeUnit: 'base', liveOrigin: 'websocket', deep: 1500,
    raw: async () => new Map((await j('https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=1&limit=100')).result.list.map((k: string[]) => [num(k[0]), [num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[5])] as Ohlcv])),
  },
  {
    label: 'okx', id: 'okx', main: { marketType: 'swap', symbol: 'BTC/USDT:USDT' }, spot: 'BTC/USDT', alt: 'ETH/USDT:USDT', volumeUnit: 'base', liveOrigin: 'websocket', deep: 1500,
    // OKX: índice 5 = contratos, índice 6 = moeda base (é o que o CCXT entrega nos swaps).
    raw: async () => new Map((await j('https://www.okx.com/api/v5/market/candles?instId=BTC-USDT-SWAP&bar=1m&limit=100')).data.map((k: string[]) => [num(k[0]), [num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[6])] as Ohlcv])),
  },
  {
    label: 'bitget', id: 'bitget', main: { marketType: 'swap', symbol: 'BTC/USDT:USDT' }, spot: 'BTC/USDT', alt: 'ETH/USDT:USDT', volumeUnit: 'base', liveOrigin: 'websocket', deep: 1500,
    raw: async () => new Map((await j('https://api.bitget.com/api/v2/mix/market/candles?symbol=BTCUSDT&productType=USDT-FUTURES&granularity=1m&limit=100')).data.map((k: string[]) => [num(k[0]), [num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[5])] as Ohlcv])),
  },
  {
    label: 'hyperliquid', id: 'hyperliquid', main: { marketType: 'swap', symbol: 'BTC/USDC:USDC' }, alt: 'ETH/USDC:USDC', volumeUnit: 'base', liveOrigin: 'websocket', deep: 1500,
    raw: async () => {
      const now = Date.now();
      const r = await j('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin: 'BTC', interval: '1m', startTime: now - 100 * 60_000, endTime: now } }) });
      return new Map(r.map((k: any) => [k.t, [num(k.o), num(k.h), num(k.l), num(k.c), num(k.v)] as Ohlcv]));
    },
  },
  {
    // Coinbase Advanced Trade: sem watchOHLCV → velas construídas de watchTrades e reconciliadas por REST.
    label: 'coinbase', id: 'coinbase', main: { marketType: 'spot', symbol: 'BTC/USD' }, alt: 'ETH/USD', volumeUnit: 'base', liveOrigin: 'derived', deep: 1500,
    raw: async () => {
      const end = Math.floor(Date.now() / 1000);
      const r = await j(`https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD/candles?start=${end - 99 * 60}&end=${end}&granularity=ONE_MINUTE&limit=100`);
      return new Map(r.candles.map((k: any) => [num(k.start) * 1000, [num(k.open), num(k.high), num(k.low), num(k.close), num(k.volume)] as Ohlcv]));
    },
  },
  {
    // Kraken: o REST só serve as 720 velas mais recentes (sem paginação para trás).
    label: 'kraken', id: 'kraken', main: { marketType: 'spot', symbol: 'BTC/USD' }, alt: 'ETH/USD', volumeUnit: 'base', liveOrigin: 'websocket', maxHistory: 721, deep: 1000,
    raw: async () => {
      const r = await j('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1');
      const rows = r.result[Object.keys(r.result).find((k) => k !== 'last')!] as Array<Array<string | number>>;
      return new Map(rows.map((k) => [num(k[0]) * 1000, [num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[6])] as Ohlcv]));
    },
  },
  {
    label: 'kucoin (spot)', id: 'kucoin', main: { marketType: 'spot', symbol: 'BTC/USDT' }, alt: 'ETH/USDT', volumeUnit: 'base', liveOrigin: 'websocket', deep: 1500,
    // KuCoin: [tempo, abertura, FECHO, máximo, mínimo, volume, turnover] em ordem decrescente.
    raw: async () => new Map((await j('https://api.kucoin.com/api/v1/market/candles?type=1min&symbol=BTC-USDT')).data.map((k: string[]) => [num(k[0]) * 1000, [num(k[1]), num(k[3]), num(k[4]), num(k[2]), num(k[5])] as Ohlcv])),
  },
  {
    // KuCoin Futures: volume em contratos (lote) → unidade não medida: compara-se só o volume numérico entregue.
    label: 'kucoin (futuros)', id: 'kucoin', main: { marketType: 'swap', symbol: 'BTC/USDT:USDT' }, alt: 'ETH/USDT:USDT', volumeUnit: 'unknown', liveOrigin: 'websocket', sparse: true, deep: 1000,
    raw: async () => {
      const now = Date.now();
      const r = await j(`https://api-futures.kucoin.com/api/v1/kline/query?symbol=XBTUSDTM&granularity=1&from=${now - 99 * 60_000}&to=${now}`);
      return new Map(r.data.map((k: number[]) => [k[0], [num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[5])] as Ohlcv]));
    },
  },
];

const candlesOf = (events: MarketDataEvent[], key: string, tf: string) =>
  events.flatMap((e) => (e.type === 'candle' && e.candle.instrumentKey === key && e.candle.timeframe === tf ? [e.candle] : []));
const sig = (c: MarketCandle) => `${c.ts}|${c.open}|${c.high}|${c.low}|${c.close}|${c.volume}|${c.state}|${c.reconciled}`;
const statesOf = (events: MarketDataEvent[], key: string) => events.flatMap((e) => (e.type === 'status' && e.status.instrumentKey === key ? [e.status.state] : []));

for (const spec of SPECS) {
  describe(`${spec.label} (dados públicos reais)`, () => {
    let env: TestEnv;
    const MAIN = `${spec.id}:${spec.main.marketType}:${spec.main.symbol}`;
    beforeAll(() => { env = makeEnv({ CTL_STALE_AFTER_MS: '30000' }); });
    afterAll(async () => { await env.cleanup(); });

    it('lista mercados: vários ativos, tipos distintos, grandes primeiro', async () => {
      const list = await env.svc.instruments(spec.id, { marketType: spec.main.marketType, limit: 60 });
      expect(list.total).toBeGreaterThan(100);
      const bases = list.instruments.map((i) => i.base);
      expect(new Set(bases).size).toBeGreaterThan(10); // não só o BTC
      expect(bases.slice(0, 12)).toEqual(expect.arrayContaining(['BTC', 'ETH']));
      expect(list.instruments.every((i) => i.marketType === spec.main.marketType && i.key.startsWith(`${spec.id}:`))).toBe(true);
      const types = await env.svc.marketTypes(spec.id);
      expect(types.counts[spec.main.marketType]).toBeGreaterThan(100);
      if (spec.spot) {
        const spot = await env.svc.instruments(spec.id, { marketType: 'spot', q: spec.spot, limit: 5 });
        expect(spot.instruments[0]!.key).toBe(`${spec.id}:spot:${spec.spot}`);
      }
      const search = await env.svc.instruments(spec.id, { marketType: spec.main.marketType, q: 'ETH', limit: 8 });
      expect(search.instruments.some((i) => i.symbol === spec.alt)).toBe(true);
      expect(env.svc.capabilities(spec.id, spec.main.marketType).categories.candles!.rest.status).toBe('available');
    });

    it('histórico: contíguo, coerente, igual à API crua e com o fim do histórico assinalado', async () => {
      const r = await env.svc.candles(MAIN, '1m', { limit: spec.deep });
      expect(r.candles.length).toBeGreaterThanOrEqual(spec.maxHistory ? spec.maxHistory - 5 : spec.sparse ? spec.deep * 0.9 : spec.deep - 2);
      if (spec.maxHistory) {
        expect(r.candles.length).toBeLessThanOrEqual(spec.maxHistory);
        expect(r.hasMore).toBe(false); // a exchange não serve mais atrás: a interface não deve continuar a pedir
      }
      const ts = r.candles.map((c) => c.ts);
      expect(new Set(ts).size).toBe(ts.length);
      expect([...ts].sort((a, b) => a - b)).toEqual(ts);
      expect(ts.every((t) => t % 60_000 === 0)).toBe(true);
      if (!spec.sparse) expect(r.gaps).toEqual([]);
      for (const c of r.candles) {
        expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
        expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
      }
      expect(r.instrument.volumeUnit).toBe(spec.volumeUnit);
      const raw = await spec.raw();
      let compared = 0;
      for (const c of r.candles) {
        const k = raw.get(c.ts);
        if (!k || c.state !== 'closed' || c.ts + 60_000 > Date.now() - 45_000) continue; // só velas já assentes
        expect([c.open, c.high, c.low, c.close, c.volume], `${spec.label} ts ${c.ts}`).toEqual(k);
        compared++;
      }
      expect(compared).toBeGreaterThan(40);
      if (!spec.maxHistory) {
        const older = await env.svc.candles(MAIN, '1m', { limit: 500, before: ts[0]! });
        expect(older.candles.length).toBeGreaterThanOrEqual(spec.sparse ? 450 : 500);
        expect(older.candles.at(-1)!.ts).toBeLessThan(ts[0]!);
        if (!spec.sparse) { expect(older.candles.at(-1)!.ts).toBe(ts[0]! - 60_000); expect(older.gaps).toEqual([]); }
      }
    }, 120_000);

    it('outro ativo e outro timeframe funcionam', async () => {
      const key = `${spec.id}:${spec.main.marketType}:${spec.alt}`;
      const tf = spec.id === 'kraken' || spec.id === 'coinbase' ? '15m' : '15m';
      const r = await env.svc.candles(key, tf, { limit: 300 });
      expect(r.candles.length).toBeGreaterThanOrEqual(spec.sparse ? 250 : 299);
      expect(r.instrument.base).toBe('ETH');
      if (!spec.sparse) expect(r.gaps).toEqual([]);
    }, 60_000);

    it('tempo real: estado live, atualizações sem duplicados', async () => {
      const keys = [MAIN];
      if (spec.spot) keys.push(`${spec.id}:spot:${spec.spot}`);
      const leases = [];
      for (const k of keys) leases.push(await env.svc.acquire('candles', k, '1m'));
      for (const k of keys) {
        await until(() => statesOf(env.events, k).includes('live'), 60_000, `live ${k}`);
        await until(() => candlesOf(env.events, k, '1m').length >= 3, 60_000, `3 atualizações ${k}`);
        const cs = candlesOf(env.events, k, '1m');
        for (let i = 1; i < cs.length; i++) expect(sig(cs[i]!)).not.toBe(sig(cs[i - 1]!));
        if (spec.liveOrigin === 'websocket') expect(cs.length).toBeLessThan(80); // um snapshot de cache não pode inundar de eventos (velas construídas de trades geram 1 evento por negócio)
        expect(cs.every((c) => c.origin === (k === MAIN ? spec.liveOrigin : 'websocket'))).toBe(true);
      }
      leases.forEach((l) => l.release());
    }, 120_000);
  });
}

describe('fecho e reconciliação em todas as exchanges (em simultâneo)', () => {
  it('cada exchange fecha a vela, reconcilia por REST e a vela confirmada coincide com a API crua', async () => {
    const envs = SPECS.map(() => makeEnv({ CTL_STALE_AFTER_MS: '30000' }));
    try {
      await Promise.all(SPECS.map(async (spec, i) => {
        const env = envs[i]!;
        const key = `${spec.id}:${spec.main.marketType}:${spec.main.symbol}`;
        const lease = await env.svc.acquire('candles', key, '1m');
        await until(() => env.events.some((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled), 130_000, `reconciliação confirmada ${spec.label}`);
        lease.release();
        const batch = env.events.find((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled) as Extract<MarketDataEvent, { type: 'candle-batch' }>;
        const official = batch.candles[0]!;
        expect([official.state, official.reconciled, official.origin], spec.label).toEqual(['closed', true, 'rest']);
        const raw = await spec.raw();
        const k = raw.get(official.ts);
        expect(k, `${spec.label}: vela ${official.ts} existe na API crua`).toBeDefined();
        expect([official.open, official.high, official.low, official.close, official.volume], spec.label).toEqual(k);
        const stored = env.store.getCandles(key, '1m', { limit: 20 }).find((c) => c.ts === official.ts)!;
        expect([stored.state, stored.reconciled]).toEqual(['closed', true]);
      }));
    } finally {
      await Promise.all(envs.map((e) => e.cleanup()));
    }
  }, 220_000);
});
