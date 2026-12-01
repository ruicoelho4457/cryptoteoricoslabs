import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnv, type TestEnv } from './helpers.ts';

// TESTES REAIS: estatísticas 24h de todos os mercados de cada exchange/tipo (REST fetchTickers), sem chaves.
const COMBOS: Array<[string, 'spot' | 'swap' | 'future']> = [
  ['binance', 'spot'], ['binance', 'swap'], ['binance', 'future'], ['coinbase', 'spot'], ['kraken', 'spot'],
  ['bybit', 'spot'], ['bybit', 'swap'], ['okx', 'spot'], ['okx', 'swap'], ['okx', 'future'],
  ['kucoin', 'spot'], ['kucoin', 'swap'], ['hyperliquid', 'spot'], ['hyperliquid', 'swap'], ['bitget', 'spot'], ['bitget', 'swap'],
];

describe('tickers 24h por exchange e tipo de mercado', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv(); });
  afterAll(async () => { await env.cleanup(); });

  for (const [exchange, marketType] of COMBOS) {
    it(`${exchange} ${marketType}`, async () => {
      const r = await env.svc.tickers(exchange, marketType, { limit: 1000 });
      expect(r.total).toBeGreaterThan(8);
      const withLast = r.rows.filter((x) => x.last !== null && x.last > 0).length;
      expect(withLast / r.rows.length).toBeGreaterThan(0.75);
      const withChg = r.rows.filter((x) => x.changePct !== null).length;
      expect(withChg / r.rows.length).toBeGreaterThan(0.75);
      expect(r.rows.every((x) => x.marketType === marketType && x.key.startsWith(`${exchange}:${marketType}:`))).toBe(true);
      // Ordenado por volume USD (pares stable/stable no fim); o topo tem de ter volume plausível.
      const top = r.rows.find((x) => x.volumeUsd !== null)!;
      expect(top.volumeUsd!).toBeGreaterThan(50_000);
      const vols = r.rows.filter((x) => !['USDT', 'USDC', 'USD', 'DAI', 'BUSD', 'FDUSD', 'TUSD', 'USDE', 'USDD'].includes(x.base)).map((x) => x.volumeUsd ?? -1);
      expect([...vols].sort((a, b) => b - a)).toEqual(vols);
      // Pesquisa e filtro por chaves.
      const btc = await env.svc.tickers(exchange, marketType, { q: 'BTC', limit: 20 });
      expect(btc.rows.every((x) => x.symbol.toUpperCase().includes('BTC'))).toBe(true);
    }, 150_000);
  }
});
