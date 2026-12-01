import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AppConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketDataService } from '../../src/market-data-service.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import type { MarketDataEvent } from '../../src/contracts/index.ts';

export const SPOT = 'binance:spot:BTC/USDT';
export const PERP = 'binance:swap:BTC/USDT:USDT';

export interface TestEnv { svc: MarketDataService; store: MarketStore; cfg: AppConfig; dir: string; events: MarketDataEvent[]; dbPath: string; cleanup(): Promise<void> }

export function makeEnv(env: Record<string, string> = {}, dbPath?: string, dir = mkdtempSync(join(tmpdir(), 'ctl-live-'))): TestEnv {
  const path = dbPath ?? join(dir, 'live.db');
  const cfg = loadConfig({ CTL_DB_PATH: path, CTL_LINGER_MS: '0', CTL_HISTORY_CANDLES: '300', CTL_STALE_AFTER_MS: '15000', ...env });
  const store = new MarketStore(path);
  const svc = new MarketDataService(cfg, store, silentLogger, { backoff: { baseMs: 300, maxMs: 2000 } });
  const events: MarketDataEvent[] = [];
  svc.bus.subscribe({}, (e) => events.push(e));
  return {
    svc, store, cfg, dir, events, dbPath: path,
    async cleanup() { await svc.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(cond: () => boolean, ms: number, what = 'condição'): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout (${ms} ms) a aguardar: ${what}`);
    await wait(50);
  }
}

/** Klines lidos diretamente da API pública da Binance (independente do CCXT) para comparação. */
export async function rawKlines(market: 'spot' | 'swap', symbol: string, interval: string, startTime: number, limit: number): Promise<Array<[number, number, number, number, number, number]>> {
  const base = market === 'spot' ? 'https://api.binance.com/api/v3/klines' : 'https://fapi.binance.com/fapi/v1/klines';
  const r = await fetch(`${base}?symbol=${symbol}&interval=${interval}&startTime=${startTime}&limit=${limit}`);
  if (!r.ok) throw new Error(`klines HTTP ${r.status}`);
  const rows = (await r.json()) as string[][];
  return rows.map((k) => [Number(k[0]), Number(k[1]), Number(k[2]), Number(k[3]), Number(k[4]), Number(k[5])]);
}
