import { afterEach, describe, expect, it } from 'vitest';
import { CandleCollector } from '../../src/collector/candle-collector.ts';
import { CandleHistory } from '../../src/collector/candle-history.ts';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { loadConfig } from '../../src/config.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import type { PublicExchange, RawOhlcv } from '../../src/connector/public-exchange.ts';
import type { ExchangeRegistry } from '../../src/connector/registry.ts';
import type { Instrument, MarketDataEvent } from '../../src/contracts/index.ts';

// SIMULADO: exchange falsa que devolve linhas controladas. Valida a lógica de deduplicação, fecho, reconciliação e
// recuperação do coletor. NÃO é prova de conectividade real: ver test/live.

const MIN = 60_000;
const T0 = Math.floor(Date.now() / MIN) * MIN;
const inst: Instrument = { key: 'fake:spot:A/B', exchange: 'fake', marketType: 'spot', contractType: 'spot', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' };
const row = (ts: number, close = 10, vol = 1): RawOhlcv => [ts, 10, Math.max(10, close), Math.min(10, close), close, vol];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout a aguardar condição'); await wait(5); }
}

class FakeExchange {
  has = { watchOHLCV: true, fetchOHLCV: true, unWatchOHLCV: true };
  name = 'Fake';
  timeframes = ['1m'];
  queue: Array<RawOhlcv[] | Error> = [];
  waiter: ((v: RawOhlcv[] | Error) => void) | null = null;
  fetches: Array<{ since?: number; limit?: number }> = [];
  fetchImpl: (since?: number, limit?: number) => RawOhlcv[] = () => [];
  unwatchCalls = 0;
  /** Segura as respostas do REST (os pedidos já avaliaram `fetchImpl` antes de esperar). */
  gate: Promise<void> = Promise.resolve();
  push(v: RawOhlcv[] | Error) { if (this.waiter) { const w = this.waiter; this.waiter = null; w(v); } else this.queue.push(v); }
  watchOHLCV(): Promise<RawOhlcv[]> {
    return new Promise((resolve, reject) => {
      const deliver = (v: RawOhlcv[] | Error) => (v instanceof Error ? reject(v) : resolve(v));
      const next = this.queue.shift();
      if (next) deliver(next); else this.waiter = deliver;
    });
  }
  async fetchOHLCV(_s: string, _t: string, since?: number, limit?: number): Promise<RawOhlcv[]> {
    this.fetches.push({ since, limit });
    const rows = this.fetchImpl(since, limit);
    await this.gate;
    return rows;
  }
  async unWatchOHLCV() { this.unwatchCalls++; }
}

function setup(backfillRetryMs = [20, 20, 20]) {
  const fake = new FakeExchange();
  const store = new MarketStore(':memory:');
  const bus = new MarketDataBus(silentLogger);
  const cfg = loadConfig({ CTL_HISTORY_CANDLES: '10', CTL_STALE_AFTER_MS: '60000' });
  const registry = { get: () => fake, forInstrument: () => fake } as unknown as ExchangeRegistry;
  const history = new CandleHistory(cfg, store, bus, registry, silentLogger);
  const events: MarketDataEvent[] = [];
  bus.subscribe({}, (e) => events.push(e));
  const collector = new CandleCollector({
    cfg, inst, timeframe: '1m', exchange: fake as unknown as PublicExchange, history, store, bus, log: silentLogger,
    backoff: { baseMs: 10, maxMs: 30 }, reconcileDelayMs: 15, backfillRetryMs,
  });
  return { fake, store, bus, events, collector, history };
}
const candleEvents = (events: MarketDataEvent[]) => events.filter((e): e is Extract<MarketDataEvent, { type: 'candle' }> => e.type === 'candle');

describe('CandleCollector (exchange simulada)', () => {
  let ctx: ReturnType<typeof setup>;
  afterEach(async () => { await ctx.collector.stop(); ctx.store.close(); });

  it('não emite eventos duplicados para atualizações idênticas', async () => {
    ctx = setup();
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    ctx.fake.push([row(T0, 11, 1)]); // repetida
    ctx.fake.push([row(T0, 11, 1)]);
    ctx.fake.push([row(T0, 12, 2)]); // alterada
    await until(() => candleEvents(ctx.events).length === 2);
    await wait(30);
    expect(candleEvents(ctx.events)).toHaveLength(2);
    expect(candleEvents(ctx.events).map((e) => e.candle.close)).toEqual([11, 12]);
    expect(candleEvents(ctx.events).every((e) => e.candle.state === 'forming')).toBe(true);
  });

  it('deteta o fecho por mudança de período e reconcilia com a fonte oficial', async () => {
    ctx = setup();
    ctx.fake.fetchImpl = (since) => since === T0 - 1 ? [row(T0, 13.5, 3), row(T0 + MIN, 14, 1)] : [];
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 13, 2)]);
    ctx.fake.push([row(T0 + MIN, 14, 1)]);
    // Confirmada só depois de duas leituras REST estáveis (a 1.ª fica como fechada não confirmada).
    await until(() => ctx.events.some((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled));
    const unconfirmed = ctx.events.find((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && !e.candles[0]!.reconciled);
    expect(unconfirmed).toBeDefined();
    const ce = candleEvents(ctx.events);
    const closed = ce.find((e) => e.candle.ts === T0 && e.candle.state === 'closed')!;
    expect(closed.candle.reconciled).toBe(false); // fecho provisório visto por WS
    expect(ce.find((e) => e.candle.ts === T0 + MIN)!.isNewBar).toBe(true);
    const official = ctx.store.getCandles(inst.key, '1m', { limit: 10 }).find((c) => c.ts === T0)!;
    expect([official.close, official.volume, official.reconciled, official.origin]).toEqual([13.5, 3, true, 'rest']);
    // Uma atualização WS tardia da vela já confirmada não a degrada.
    ctx.fake.push([row(T0, 99, 99)]);
    await wait(50);
    expect(ctx.store.getCandles(inst.key, '1m', { limit: 10 }).find((c) => c.ts === T0)!.close).toBe(13.5);
  });

  it('recupera de uma falha: backoff, nova sincronização REST (recuperação) e sem duplicados', async () => {
    ctx = setup();
    const statuses: string[] = [];
    ctx.bus.subscribe({ types: ['status'] }, (e) => { if (e.type === 'status') statuses.push(e.status.state); });
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    const fetchesBefore = ctx.fake.fetches.length;
    ctx.fake.fetchImpl = () => [row(T0, 12, 2)]; // durante a falha a vela mudou
    ctx.fake.push(new Error('ws caiu'));
    await until(() => statuses.includes('recovering'));
    await until(() => ctx.fake.waiter !== null && statuses.lastIndexOf('recovering') >= 0);
    ctx.fake.push([row(T0, 12, 2)]); // o tempo real volta com o mesmo valor que a recuperação REST trouxe
    await until(() => statuses.at(-1) === 'live');
    expect(ctx.fake.fetches.length).toBeGreaterThan(fetchesBefore); // houve sincronização REST de recuperação
    expect(ctx.fake.unwatchCalls).toBeGreaterThan(0); // subscrição antiga libertada
    const closes = candleEvents(ctx.events).map((e) => e.candle.close);
    expect(closes.filter((c) => c === 12).length).toBeLessThanOrEqual(1); // sem evento duplicado para o mesmo estado
    expect(ctx.store.getCandles(inst.key, '1m', { limit: 10 }).filter((c) => c.ts === T0)).toHaveLength(1);
  });

  it('salto de vários períodos dispara recuperação REST das velas em falta', async () => {
    ctx = setup();
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    const before = ctx.fake.fetches.length;
    ctx.fake.fetchImpl = () => [row(T0 + MIN, 10, 1), row(T0 + 2 * MIN, 10, 1), row(T0 + 3 * MIN, 10, 1)];
    ctx.fake.push([row(T0 + 3 * MIN, 10, 1)]); // saltou 2 períodos
    await until(() => ctx.fake.fetches.length > before);
    await until(() => ctx.store.getCandles(inst.key, '1m', { limit: 10 }).length >= 4);
    const ts = ctx.store.getCandles(inst.key, '1m', { limit: 10 }).map((c) => c.ts);
    expect(ts).toEqual([T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN]);
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([]);
  });

  it('uma recuperação REST que falha é repetida (o buraco não fica permanente nem passa por «lacuna real da exchange»)', async () => {
    ctx = setup();
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    let calls = 0;
    ctx.fake.fetchImpl = () => { if (calls++ === 0) throw new Error('rede em baixo'); return [row(T0 + MIN, 10, 1), row(T0 + 2 * MIN, 10, 1), row(T0 + 3 * MIN, 10, 1)]; };
    ctx.fake.push([row(T0 + 3 * MIN, 10, 1)]); // salto de 2 períodos; a 1.ª recuperação falha
    await until(() => ctx.store.getCandles(inst.key, '1m', { limit: 10 }).length >= 4);
    expect(ctx.store.getCandles(inst.key, '1m', { limit: 10 }).map((c) => c.ts)).toEqual([T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN]);
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([]);
  });

  it('a repetição da recuperação parte do buraco, não de onde a vela em formação já levou o `coveredTo` (a gravação periódica corre a cada 2 s)', async () => {
    ctx = setup([2_600]); // a repetição só chega depois de a gravação periódica da vela em formação (2 s)
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    let calls = 0;
    ctx.fake.fetchImpl = (since) => { if (calls++ === 0) throw new Error('rede em baixo'); return [1, 2, 3].map((k) => row(T0 + k * MIN, 10, 1)).filter((r) => r[0] > (since ?? 0)); };
    ctx.fake.push([row(T0 + 3 * MIN, 10, 1)]); // salto de 2 períodos; a 1.ª recuperação falha
    await until(() => ctx.store.getCandles(inst.key, '1m', { limit: 10 }).length >= 4, 6000);
    expect(ctx.store.getCandles(inst.key, '1m', { limit: 10 }).map((c) => c.ts)).toEqual([T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN]);
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([]);
  }, 10_000);

  it('um segundo salto durante uma recuperação em curso não se perde: corre outra recuperação a seguir', async () => {
    ctx = setup();
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => candleEvents(ctx.events).length === 1);
    let release!: () => void;
    ctx.fake.gate = new Promise<void>((r) => { release = r; });
    ctx.fake.fetchImpl = (since) => [1, 2, 3].map((k) => row(T0 + k * MIN, 10, 1)).filter((r) => r[0] > (since ?? 0));
    ctx.fake.push([row(T0 + 3 * MIN, 10, 1)]); // salto A (T0 → T0+3): a recuperação arranca e fica presa no REST
    await until(() => ctx.fake.fetches.length >= 1 && ctx.fake.fetches.some((f) => (f.since ?? 0) >= T0 - 1));
    ctx.fake.fetchImpl = (since) => [1, 2, 3, 4, 5, 6].map((k) => row(T0 + k * MIN, 10, 1)).filter((r) => r[0] > (since ?? 0));
    ctx.fake.push([row(T0 + 6 * MIN, 10, 1)]); // salto B (T0+3 → T0+6) enquanto a recuperação A ainda corre
    await wait(30);
    release();
    await until(() => ctx.store.getCandles(inst.key, '1m', { limit: 20 }).length >= 7);
    expect(ctx.store.getCandles(inst.key, '1m', { limit: 20 }).map((c) => c.ts)).toEqual([0, 1, 2, 3, 4, 5, 6].map((k) => T0 + k * MIN));
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([]);
  });

  it('o histórico não fabrica velas: períodos ausentes na exchange continuam ausentes', async () => {
    ctx = setup();
    const base = T0 - 20 * MIN;
    ctx.fake.fetchImpl = () => [row(base, 1), row(base + MIN, 1), row(base + 5 * MIN, 1)];
    const w = await ctx.history.latest(inst, '1m', 10);
    expect(w.candles).toHaveLength(3);
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([{ from: base + 2 * MIN, to: base + 4 * MIN, missing: 3 }]);
  });

  it('snapshot de cache WS (ex.: Bitget devolve 500 velas) não gera centenas de eventos nem reconciliações', async () => {
    ctx = setup();
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    const snapshot = Array.from({ length: 500 }, (_, i) => row(T0 - (499 - i) * MIN, 10 + (i % 3), 1));
    snapshot[499] = row(T0, 11, 1);
    ctx.fake.push(snapshot);
    await until(() => candleEvents(ctx.events).length >= 1);
    await wait(80);
    expect(candleEvents(ctx.events).length).toBeLessThanOrEqual(2);
    expect(ctx.fake.fetches.length).toBeLessThanOrEqual(8); // sync inicial + reconciliação da única vela fechada (e retentativas); sem snapshot seriam centenas
  });

  it('mercado parado não é falha: com REST a confirmar que nada mudou o estado continua live', async () => {
    ctx = setup();
    const cfgStale = loadConfig({ CTL_HISTORY_CANDLES: '10', CTL_STALE_AFTER_MS: '1000' });
    ctx.collector = new CandleCollector({
      cfg: cfgStale, inst, timeframe: '1m', exchange: ctx.fake as unknown as PublicExchange, history: ctx.history, store: ctx.store, bus: ctx.bus, log: silentLogger,
      backoff: { baseMs: 10, maxMs: 30 }, reconcileDelayMs: 15,
    });
    const states: string[] = [];
    ctx.bus.subscribe({ types: ['status'] }, (e) => { if (e.type === 'status') states.push(e.status.state); });
    ctx.fake.fetchImpl = () => [row(T0, 11, 1)]; // REST: nada de novo (igual ao que o WS enviou)
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 11, 1)]);
    await until(() => states.includes('live'));
    await wait(1800); // > staleAfter: verificação REST confirma mercado parado
    expect(states).not.toContain('stale');
    expect(states.at(-1)).toBe('live');
    // Agora o REST mostra dados novos que o WS não entregou → é uma falha real.
    ctx.fake.fetchImpl = () => [row(T0, 15, 9)];
    await until(() => states.includes('stale'), 4000);
  });

  it('since exclusivo (Bitget): a vela que abre exatamente em `since` não se perde, nem no histórico nem no anterior', async () => {
    ctx = setup();
    const start = T0 - 3000 * MIN;
    const all: RawOhlcv[] = Array.from({ length: 3001 }, (_, i) => row(start + i * MIN, 10, 1));
    // Exclusivo: devolve só velas com ts > since e respeita o limite.
    ctx.fake.fetchImpl = (since = 0, limit = 1000) => all.filter((r) => r[0] > since).slice(0, limit);
    const latest = await ctx.history.latest(inst, '1m', 200);
    expect(latest.candles).toHaveLength(200);
    const older = await ctx.history.older(inst, '1m', latest.candles[0]!.ts, 300);
    expect(older.candles).toHaveLength(300);
    expect(older.candles.at(-1)!.ts).toBe(latest.candles[0]!.ts - MIN);
    expect(ctx.store.findGaps(inst.key, '1m')).toEqual([]);
  });

  it('Kraken: since=0 é recusado e o início do histórico é descoberto com um since antigo; hasMore passa a falso', async () => {
    ctx = setup();
    const first = T0 - 720 * MIN;
    const all: RawOhlcv[] = Array.from({ length: 721 }, (_, i) => row(first + i * MIN, 10, 1));
    ctx.fake.fetchImpl = (since = 0, limit = 1000) => {
      if (since === 0) throw new Error('kraken {"error":["EGeneral:Invalid arguments"]}');
      // Devolve sempre a janela mais recente de 721 velas quando `since` é anterior ao início acessível.
      return all.filter((r) => r[0] > Math.max(since, first - 1)).slice(0, limit);
    };
    const w = await ctx.history.latest(inst, '1m', 1000);
    expect(w.candles).toHaveLength(721);
    expect(w.hasMore).toBe(false);
    expect(ctx.store.getSyncState(inst.key, '1m').historyFloor).toBe(first);
  });

  it('429 da exchange: repete com recuo e acaba por obter os dados', async () => {
    ctx = setup();
    let calls = 0;
    ctx.fake.fetchImpl = () => { if (++calls <= 2) throw Object.assign(new Error('coinbase GET ... 429 Too Many Requests'), { name: 'RateLimitExceeded' }); return [row(T0, 10, 1)]; };
    const w = await ctx.history.latest(inst, '1m', 1);
    expect(w.candles).toHaveLength(1);
    expect(calls).toBeGreaterThanOrEqual(3);
  }, 15_000);

  it('REST instável logo após o fecho (KuCoin Futures): só confirma com duas leituras iguais e corrige os valores parciais', async () => {
    ctx = setup();
    let reads = 0;
    // 1.ª leitura parcial, a 2.ª já com mais volume e a 3.ª e 4.ª iguais.
    ctx.fake.fetchImpl = (since = 0) => {
      if (since > T0) return [];
      reads++;
      const v = reads === 1 ? [10, 148] : [20, 1811];
      return [[T0, 10, v[0]!, 10, v[0]!, v[1]!] as RawOhlcv, row(T0 + MIN, 10, 1)];
    };
    ctx.collector.start();
    await until(() => ctx.fake.waiter !== null);
    ctx.fake.push([row(T0, 13, 2)]);
    ctx.fake.push([row(T0 + MIN, 14, 1)]);
    await until(() => ctx.events.some((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled), 5000);
    const c = ctx.store.getCandles(inst.key, '1m', { limit: 10 }).find((x) => x.ts === T0)!;
    expect([c.high, c.volume, c.reconciled]).toEqual([20, 1811, true]); // não ficou nos valores parciais da 1.ª leitura
    expect(reads).toBeGreaterThanOrEqual(3);
  });
});
