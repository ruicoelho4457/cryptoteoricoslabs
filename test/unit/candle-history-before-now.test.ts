import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { CandleHistory } from '../../src/collector/candle-history.ts';
import { loadConfig } from '../../src/config.ts';
import type { ExchangeRegistry } from '../../src/connector/registry.ts';
import type { Instrument } from '../../src/contracts/index.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';

// Auditoria 2026-11-08: `older(before = agora)` numa chave nunca sincronizada gravava a vela EM FORMAÇÃO como fechada e confirmada (e a regra de
// não-despromoção bloqueava depois as atualizações ao vivo).
const H = 3_600_000;
const inst: Instrument = { key: 'x:swap:A/B', exchange: 'x', marketType: 'swap', contractType: 'linear', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' } as Instrument;

describe('CandleHistory.older com before = agora numa chave nova', () => {
  it('nunca grava como fechada/confirmada a vela do período corrente nem uma que fechou há menos de 30 s', async () => {
    const now = Date.now();
    const cur = Math.floor(now / H) * H;
    const fake = {
      has: { fetchOHLCV: true }, name: 'Fake', timeframes: ['1h'],
      async fetchOHLCV(_s: string, _tf: string, since = 0, limit = 1000) {
        const rows: Array<[number, number, number, number, number, number]> = [];
        for (let t = Math.max(Math.ceil(since / H) * H, cur - 10 * H); t <= cur && rows.length < limit; t += H) rows.push([t, 10, 11, 9, 10, 1]); // inclui a vela em formação
        return rows;
      },
    };
    const registry = { get: () => fake, forInstrument: () => fake } as unknown as ExchangeRegistry;
    const store = new MarketStore(':memory:');
    const history = new CandleHistory(loadConfig({ CTL_HISTORY_CANDLES: '1000' }), store, new MarketDataBus(silentLogger), registry, silentLogger);
    await history.older(inst, '1h', now, 5);
    const stored = store.getCandles(inst.key, '1h', { limit: 100 });
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((c) => c.ts + H <= now - 30_000)).toBe(true); // só períodos já fechados e assentes
    expect(stored.find((c) => c.ts === cur)).toBeUndefined();
  });

  afterEach(() => { vi.useRealTimers(); });
  it('uma janela vazia por causa do corte «só períodos assentes» não fixa o início do histórico (historyFloor) nem fecha o histórico anterior', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cur = Math.floor(Date.now() / H) * H;
    vi.setSystemTime(cur + 40 * 60_000); // 40 min dentro da hora: a janela de 1 vela (30..) cai toda no período corrente
    const now = Date.now();
    const fake = {
      has: { fetchOHLCV: true }, name: 'Fake', timeframes: ['1h'],
      async fetchOHLCV(_s: string, _tf: string, since = 0, limit = 1000) {
        const rows: Array<[number, number, number, number, number, number]> = [];
        for (let t = Math.max(Math.ceil(since / H) * H, cur - 50 * H); t <= cur && rows.length < limit; t += H) rows.push([t, 10, 11, 9, 10, 1]);
        return rows;
      },
    };
    const registry = { get: () => fake, forInstrument: () => fake } as unknown as ExchangeRegistry;
    const store = new MarketStore(':memory:');
    const history = new CandleHistory(loadConfig({ CTL_HISTORY_CANDLES: '1000' }), store, new MarketDataBus(silentLogger), registry, silentLogger);
    await history.older(inst, '1h', now, 1);
    expect(store.getSyncState(inst.key, '1h').historyFloor).toBeNull();
    const w = await history.older(inst, '1h', now, 20);
    expect(w.candles.length).toBeGreaterThanOrEqual(15); // o histórico anterior continua acessível
  });
});
