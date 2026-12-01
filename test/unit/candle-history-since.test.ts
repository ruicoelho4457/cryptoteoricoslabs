import { describe, expect, it } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { CandleHistory } from '../../src/collector/candle-history.ts';
import { loadConfig } from '../../src/config.ts';
import type { Instrument } from '../../src/contracts/index.ts';
import type { ExchangeRegistry } from '../../src/connector/registry.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';

// Regressão: `since` = agora − N velas × duração. Em timeframes grandes (1M × 1000 velas ≈ 83 anos) dava um instante ANTERIOR a 1970 (negativo):
// a Binance recusava o pedido ("Illegal characters in startTime") e o gráfico mensal e os níveis PMH/PML não funcionavam.
const inst: Instrument = { key: 'x:spot:A/B', exchange: 'x', marketType: 'spot', contractType: 'spot', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' } as Instrument;

function setup(historyCandles: string) {
  const sinces: Array<number | undefined> = [];
  const fake = {
    has: { fetchOHLCV: true }, name: 'Fake', timeframes: ['1M', '1w', '1d'],
    async fetchOHLCV(_s: string, _tf: string, since?: number) { sinces.push(since); return []; },
  };
  const registry = { get: () => fake, forInstrument: () => fake } as unknown as ExchangeRegistry;
  const cfg = loadConfig({ CTL_HISTORY_CANDLES: historyCandles });
  const history = new CandleHistory(cfg, new MarketStore(':memory:'), new MarketDataBus(silentLogger), registry, silentLogger);
  return { history, sinces };
}

describe('CandleHistory: `since` nunca é negativo (timeframes grandes)', () => {
  for (const tf of ['1M', '1w', '1d']) {
    it(`latest ${tf} com 1000 velas`, async () => {
      const { history, sinces } = setup('1000');
      await history.latest(inst, tf, 1000);
      expect(sinces.length).toBeGreaterThan(0);
      for (const s of sinces) { expect(s, `since=${s}`).toBeGreaterThanOrEqual(0); expect(Number.isInteger(s)).toBe(true); }
    });
  }
  it('older 1M com 1000 velas para trás também fica dentro de limites válidos', async () => {
    const { history, sinces } = setup('1000');
    await history.older(inst, '1M', Date.UTC(2020, 0, 1), 1000);
    for (const s of sinces) expect(s, `since=${s}`).toBeGreaterThanOrEqual(0);
  });
});
