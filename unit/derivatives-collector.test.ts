import { describe, expect, it } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { DerivativesCollector } from '../../src/collector/derivatives-collector.ts';
import { loadConfig } from '../../src/config.ts';
import type { PublicExchange } from '../../src/connector/public-exchange.ts';
import type { Instrument, MarketDataEvent } from '../../src/contracts/index.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';

// Auditoria 2026-11-08: com o REST em baixo o coletor ficava «live» a gravar valores antigos com carimbos novos (histórico plano fabricado).
const inst: Instrument = { key: 'fake:swap:A/B:B', exchange: 'fake', marketType: 'swap', contractType: 'linear', symbol: 'A/B:B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' } as Instrument;

function rig(opts: { noMarkFetch?: boolean } = {}) {
  const state = { fail: new Set<string>() };
  const call = (name: string, v: unknown) => async () => { if (state.fail.has(name)) throw new Error(`${name} em baixo`); return v; };
  const exchange = {
    has: { fetchOpenInterest: true, fetchFundingRate: true, fetchMarkPrice: !opts.noMarkFetch },
    fetchOpenInterest: call('oi', { openInterestAmount: 100, openInterestValue: 5000 }),
    fetchFundingRate: call('funding', { fundingRate: 0.0001, nextFundingTimestamp: 123, markPrice: 50, indexPrice: 49 }),
    fetchMarkPrice: call('mark', { markPrice: 50, indexPrice: 49 }),
  } as unknown as PublicExchange;
  const bus = new MarketDataBus(silentLogger);
  const events: MarketDataEvent[] = [];
  bus.subscribe({}, (e) => events.push(e));
  const store = new MarketStore(':memory:');
  const c = new DerivativesCollector({ cfg: loadConfig({ CTL_DERIVATIVES_POLL_MS: '1000' }), inst, exchange, bus, store, log: silentLogger, persist: true });
  const poll = () => (c as unknown as { pollRest(): Promise<void> }).pollRest();
  const samples = () => store.getDerivativesSamples(inst.key, { limit: 100 });
  const published = () => events.filter((e) => e.type === 'derivatives') as Array<Extract<MarketDataEvent, { type: 'derivatives' }>>;
  return { state, poll, samples, published };
}

describe('DerivativesCollector — REST em baixo', () => {
  it('se TODOS os pedidos falham não se publica nem grava nada (o ciclo falha e o coletor recua), em vez de repetir valores antigos com carimbo novo', async () => {
    const r = rig();
    await r.poll();
    expect(r.samples()).toHaveLength(1);
    r.state.fail = new Set(['oi', 'funding', 'mark']);
    await expect(r.poll()).rejects.toThrow(/falharam/);
    expect(r.samples()).toHaveLength(1);
    expect(r.published()).toHaveLength(1);
  });
  it('um pedido que falha 3 ciclos seguidos deixa o seu campo desconhecido (não fica o valor velho); os outros continuam', async () => {
    const r = rig();
    await r.poll();
    r.state.fail = new Set(['oi']);
    await r.poll(); await r.poll();
    expect(r.published().at(-1)!.data.openInterest).toBe(100); // 2 falhas: ainda o último valor conhecido
    await r.poll();
    const last = r.published().at(-1)!.data;
    expect(last.openInterest).toBeUndefined(); expect(last.openInterestValue).toBeUndefined();
    expect(last.fundingRate).toBe(0.0001); expect(last.markPrice).toBe(50);
  });
  it('quando o pedido volta, o campo volta', async () => {
    const r = rig();
    r.state.fail = new Set(['oi']);
    await r.poll(); await r.poll(); await r.poll();
    r.state.fail = new Set();
    await r.poll();
    expect(r.published().at(-1)!.data.openInterest).toBe(100);
  });

  it('Bybit/Hyperliquid (sem fetchMarkPrice): o mark/index vêm do funding, por isso também ficam desconhecidos quando o funding falha de forma persistente', async () => {
    const r = rig({ noMarkFetch: true });
    await r.poll();
    expect(r.published().at(-1)!.data.markPrice).toBe(50);
    r.state.fail = new Set(['funding']); // o OI continua a responder
    await r.poll(); await r.poll(); await r.poll();
    const last = r.published().at(-1)!.data;
    expect(last.markPrice).toBeUndefined(); expect(last.indexPrice).toBeUndefined(); expect(last.fundingRate).toBeUndefined();
    expect(last.openInterest).toBe(100);
  });
});
