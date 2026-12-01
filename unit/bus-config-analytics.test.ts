import { describe, expect, it, vi } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { evaluateRequirements, type AnalyticsModule } from '../../src/analytics/interfaces.ts';
import { buildCapabilityMatrix, staticCapabilityMatrix, PLANNED_EXCHANGES } from '../../src/connector/capabilities.ts';
import type { MarketCandle, MarketDataEvent } from '../../src/contracts/index.ts';

const candle = (inst: string, tf: string, ts: number): MarketCandle => ({
  exchange: inst.split(':')[0]!, instrumentKey: inst, timeframe: tf, ts, open: 1, high: 1, low: 1, close: 1, volume: 1,
  state: 'closed', origin: 'rest', receivedTs: ts, reconciled: true, quality: { method: 't' },
});
const ev = (inst: string, tf: string, ts = 0): MarketDataEvent => ({ type: 'candle', candle: candle(inst, tf, ts), isNewBar: false });

describe('MarketDataBus', () => {
  it('encaminha só eventos que cumprem o filtro', () => {
    const bus = new MarketDataBus(silentLogger);
    const a = vi.fn(); const b = vi.fn(); const c = vi.fn();
    bus.subscribe({ instrumentKey: 'binance:spot:A/B', timeframe: '1m' }, a);
    bus.subscribe({ exchange: 'binance' }, b);
    bus.subscribe({ types: ['trade'] }, c);
    bus.publish(ev('binance:spot:A/B', '1m'));
    bus.publish(ev('binance:spot:A/B', '5m'));
    bus.publish(ev('bybit:spot:A/B', '1m'));
    expect([a.mock.calls.length, b.mock.calls.length, c.mock.calls.length]).toEqual([1, 2, 0]);
  });
  it('um consumidor que falha não afeta os outros nem quem publica', () => {
    const bus = new MarketDataBus(silentLogger);
    const ok = vi.fn();
    bus.subscribe({}, () => { throw new Error('boom'); });
    bus.subscribe({}, ok);
    expect(() => bus.publish(ev('binance:spot:A/B', '1m'))).not.toThrow();
    expect(ok).toHaveBeenCalledOnce();
  });
  it('cancelar a subscrição remove o consumidor', () => {
    const bus = new MarketDataBus(silentLogger);
    const h = vi.fn();
    const off = bus.subscribe({}, h);
    off();
    bus.publish(ev('binance:spot:A/B', '1m'));
    expect(h).not.toHaveBeenCalled();
    expect(bus.subscriberCount).toBe(0);
  });
  it('um módulo analítico futuro consegue consumir dados normalizados sem conhecer a exchange', () => {
    // Consumidor mínimo (contador) que implementa o contrato AnalyticsModule: prova a integração, não é um indicador.
    const seen: number[] = [];
    const mod: AnalyticsModule = {
      id: 'contagem', version: '0', requires: [{ kind: 'candles', timeframe: '1m', minHistory: 1 }],
      initialize: async () => [],
      onEvent: (e) => { if (e.type === 'candle') seen.push(e.candle.ts); return []; },
      dispose: () => {},
    };
    const bus = new MarketDataBus(silentLogger);
    bus.subscribe({ timeframe: '1m' }, (e) => mod.onEvent(e));
    bus.publish(ev('bybit:swap:X/Y:Y', '1m', 5));
    bus.publish(ev('binance:spot:A/B', '1m', 7));
    expect(seen).toEqual([5, 7]);
  });
});

describe('config', () => {
  it('tem valores por omissão seguros', () => {
    const c = loadConfig({});
    expect(c.host).toBe('127.0.0.1');
    expect(c.exchanges).toEqual(['binance', 'coinbase', 'kraken', 'bybit', 'okx', 'kucoin', 'hyperliquid', 'bitget']);
    expect(c.trades.persist).toBe(false);
    expect(c.builderFee).toBe(false);
  });
  it('recusa expor a API fora da máquina local', () => {
    expect(() => loadConfig({ CTL_HOST: '0.0.0.0' })).toThrow(/local/);
  });
  it('valida números e modos', () => {
    expect(() => loadConfig({ CTL_PORT: 'abc' })).toThrow();
    expect(() => loadConfig({ CTL_LIVE_MODE: 'xyz' })).toThrow();
    expect(loadConfig({ CTL_TRADES_PERSIST: '1', CTL_TRADES_RETENTION_HOURS: '48' }).trades).toMatchObject({ persist: true, retentionHours: 48 });
  });
});

describe('matriz de capacidades e requisitos de módulos', () => {
  it('lê flags reais do CCXT sem assumir igualdade entre exchanges (offline)', () => {
    const matrices = PLANNED_EXCHANGES.map((id) => staticCapabilityMatrix(id));
    for (const m of matrices) {
      expect(m.categories.candles!.rest.method).toBe('fetchOHLCV');
      expect(m.timeframes.length).toBeGreaterThan(5);
    }
    const binance = matrices.find((m) => m.exchange === 'binance')!;
    expect(binance.categories.candles!.ws.status).toBe('available');
    expect(binance.validated).toBe(true);
    expect(matrices.filter((m) => m.validated).map((m) => m.exchange).sort()).toEqual(['binance', 'bitget', 'bybit', 'coinbase', 'hyperliquid', 'kraken', 'kucoin', 'okx']);
    // Diferenças reais: nem todas oferecem os mesmos fluxos de derivados.
    const markWs = new Set(matrices.map((m) => m.categories.markPrice!.ws.status));
    expect(markWs.size).toBeGreaterThan(1);
  });
  it('classifica emulado e indisponível a partir de `has`', () => {
    const m = buildCapabilityMatrix('x', { fetchOHLCV: true, watchOHLCV: false, fetchTrades: 'emulated' }, ['1m']);
    expect(m.categories.candles!.ws.status).toBe('unavailable');
    expect(m.categories.trades!.rest.status).toBe('emulated');
    expect(m.categories.orderBook!.rest.status).toBe('unavailable');
  });
  it('não promete compatibilidade: distingue pronto, sem coletor e indisponível', () => {
    const m = buildCapabilityMatrix('x', { fetchOHLCV: true, watchOHLCV: true, fetchTrades: true, watchTrades: true, fetchOrderBook: true, watchOrderBook: true, fetchFundingRate: true }, ['1m', '1h']);
    const r = evaluateRequirements([
      { kind: 'candles', timeframe: '1h', minHistory: 100 },
      { kind: 'candles', timeframe: '3m', minHistory: 1 },
      { kind: 'trades' },
      { kind: 'trades', persistedHistory: true },
      { kind: 'orderBook', depth: 20, incremental: true },
      { kind: 'fundingRate' },
      { kind: 'openInterest' },
      { kind: 'liquidations' },
    ], m, { isDerivatives: true });
    expect(r.map((x) => x.status)).toEqual(['ready', 'unavailable', 'ready', 'needs-collector', 'needs-collector', 'ready', 'unavailable', 'unavailable']);
    const spot = evaluateRequirements([{ kind: 'fundingRate' }], m, { isDerivatives: false });
    expect(spot[0]!.status).toBe('unavailable');
  });
});
