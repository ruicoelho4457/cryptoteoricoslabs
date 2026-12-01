import { afterEach, describe, expect, it } from 'vitest';
import type { MarketCandle, MarketDataEvent } from '../../src/contracts/index.ts';
import { PERP, SPOT, makeEnv, rawKlines, until, wait, type TestEnv } from './helpers.ts';

// TESTES REAIS (WebSocket da Binance via CCXT Pro). Requerem Internet. Sem chaves.
const candlesOf = (events: MarketDataEvent[], key: string, tf: string) =>
  events.flatMap((e) => (e.type === 'candle' && e.candle.instrumentKey === key && e.candle.timeframe === tf ? [e.candle] : []));
const sig = (c: MarketCandle) => `${c.ts}|${c.open}|${c.high}|${c.low}|${c.close}|${c.volume}|${c.state}|${c.reconciled}`;
const statesOf = (events: MarketDataEvent[], key: string) => events.flatMap((e) => (e.type === 'status' && e.status.instrumentKey === key && e.status.kind === 'candles' ? [e.status.state] : []));

describe('tempo real (Binance, watchOHLCV via CCXT Pro)', () => {
  let env: TestEnv;
  afterEach(async () => { await env?.cleanup(); });

  it('5/6/10. atualiza em tempo real, fecha a vela, reconcilia com a fonte oficial e não duplica eventos', async () => {
    env = makeEnv();
    const lease = await env.svc.acquire('candles', SPOT, '1m');
    await until(() => statesOf(env.events, SPOT).includes('live'), 30_000, 'estado live');
    await until(() => candlesOf(env.events, SPOT, '1m').length >= 3, 30_000, '3 atualizações');
    // Espera pelo fecho de uma vela e pela sua reconciliação REST (no máximo ~75 s).
    await until(() => env.events.some((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled), 100_000, 'reconciliação confirmada');
    lease.release();

    const cs = candlesOf(env.events, SPOT, '1m');
    // Sem duplicados exatos consecutivos (mesma vela, mesmo estado/valores).
    for (let i = 1; i < cs.length; i++) expect(sig(cs[i]!)).not.toBe(sig(cs[i - 1]!));
    // Dentro da mesma vela em formação o volume nunca desce.
    const forming = cs.filter((c) => c.state === 'forming');
    for (let i = 1; i < forming.length; i++) if (forming[i]!.ts === forming[i - 1]!.ts) expect(forming[i]!.volume).toBeGreaterThanOrEqual(forming[i - 1]!.volume);
    expect(cs.every((c) => c.origin === 'websocket')).toBe(true);
    expect(cs.every((c) => c.receivedTs >= c.ts)).toBe(true);

    // A vela fechada reconciliada coincide com os klines da API pública da Binance (leitura HTTP independente).
    const batch = env.events.find((e) => e.type === 'candle-batch' && e.reason === 'reconcile' && e.candles[0]!.reconciled) as Extract<MarketDataEvent, { type: 'candle-batch' }>;
    const official = batch.candles[0]!;
    expect(official.state).toBe('closed');
    expect(official.reconciled).toBe(true);
    const [k] = await rawKlines('spot', 'BTCUSDT', '1m', official.ts, 1);
    expect([official.open, official.high, official.low, official.close, official.volume]).toEqual([k![1], k![2], k![3], k![4], k![5]]);
    // E ficou persistida como definitiva.
    const stored = env.store.getCandles(SPOT, '1m', { limit: 50 }).find((c) => c.ts === official.ts)!;
    expect([stored.state, stored.reconciled]).toEqual(['closed', true]);
    expect(env.store.getCandles(SPOT, '1m', { limit: 500 }).filter((c) => c.ts === official.ts)).toHaveLength(1);
  }, 150_000);

  it('8/9. troca de ativo e timeframe: coletores independentes, subscrição antiga libertada', async () => {
    env = makeEnv();
    const a = await env.svc.acquire('candles', SPOT, '1m');
    await until(() => candlesOf(env.events, SPOT, '1m').length >= 1, 30_000, 'dados spot 1m');
    const b = await env.svc.acquire('candles', PERP, '5m');
    await until(() => candlesOf(env.events, PERP, '5m').length >= 1, 30_000, 'dados perp 5m');
    expect(env.svc.collectorStatuses().map((s) => `${s.instrumentKey}|${s.timeframe}`).sort()).toEqual([`${PERP}|5m`, `${SPOT}|1m`].sort());
    expect(candlesOf(env.events, PERP, '5m').every((c) => c.instrumentKey === PERP && c.timeframe === '5m')).toBe(true);
    const ex = env.svc.registry.get('binance');
    expect(ex.openSockets).toBeGreaterThanOrEqual(2); // spot e futuros: ligações distintas reutilizadas
    a.release();
    await until(() => env.svc.collectorStatuses().length === 1, 10_000, 'coletor spot parado');
    const spotCount = candlesOf(env.events, SPOT, '1m').length;
    await wait(3000);
    expect(candlesOf(env.events, SPOT, '1m').length).toBe(spotCount); // já não chegam eventos do ativo abandonado
    b.release();
    await until(() => env.svc.collectorStatuses().length === 0, 10_000, 'todos parados');
  }, 90_000);

  it('9. recuperação após falha de ligação (WebSocket real fechado à força)', async () => {
    env = makeEnv();
    const lease = await env.svc.acquire('candles', PERP, '1m');
    await until(() => statesOf(env.events, PERP).includes('live'), 30_000, 'live');
    await until(() => candlesOf(env.events, PERP, '1m').length >= 3, 30_000, 'dados');
    const before = candlesOf(env.events, PERP, '1m').length;
    const stateMark = statesOf(env.events, PERP).length;
    const ex = env.svc.registry.get('binance');
    const dropped = await ex.dropConnectionsForDiagnostics();
    expect(dropped).toBeGreaterThan(0);
    // Depois da queda têm de voltar a chegar atualizações reais e o estado tem de acabar em live.
    await until(() => candlesOf(env.events, PERP, '1m').length > before + 2, 45_000, 'dados após a queda');
    await until(() => statesOf(env.events, PERP).at(-1) === 'live', 45_000, 'estado live após recuperação');
    const cs = candlesOf(env.events, PERP, '1m');
    for (let i = 1; i < cs.length; i++) expect(sig(cs[i]!)).not.toBe(sig(cs[i - 1]!));
    // O registo de estados mostra a falha (ou, no mínimo, o regresso a live depois dela).
    const after = statesOf(env.events, PERP).slice(stateMark);
    // eslint-disable-next-line no-console
    console.log('estados após a queda:', after.join(' → ') || '(ligação recuperada internamente pelo CCXT, sem erro visível)');
    expect(env.store.findGaps(PERP, '1m', { from: Date.now() - 10 * 60_000 })).toEqual([]);
    lease.release();
  }, 120_000);

  it('9b. falha injetada no método watch (recuperação do nosso ciclo, contra a exchange real)', async () => {
    env = makeEnv();
    const ex = env.svc.registry.get('binance');
    const orig = ex.watchOHLCV.bind(ex);
    let calls = 0;
    // Injeta UMA falha de rede; o resto são chamadas reais ao CCXT Pro.
    ex.watchOHLCV = (s, t) => (++calls === 3 ? Promise.reject(new Error('falha injetada: ECONNRESET')) : orig(s, t));
    const lease = await env.svc.acquire('candles', SPOT, '1m');
    await until(() => statesOf(env.events, SPOT).includes('recovering'), 60_000, 'estado recovering');
    const idx = statesOf(env.events, SPOT).indexOf('recovering');
    await until(() => statesOf(env.events, SPOT).slice(idx).includes('live'), 30_000, 'regresso a live');
    const rest = env.events.filter((e) => e.type === 'candle-batch' && e.reason === 'backfill');
    expect(rest.length).toBeGreaterThanOrEqual(1); // recuperação REST após a falha
    lease.release();
  }, 120_000);

  it('transações: watchTrades real, sem duplicados, persistência com retenção', async () => {
    env = makeEnv({ CTL_TRADES_PERSIST: '1', CTL_TRADES_KEEP_RAW: '1', CTL_TRADES_MAX_RAW_ROWS: '100' });
    const lease = await env.svc.acquire('trades', SPOT, undefined, { persist: true });
    await until(() => env.events.filter((e) => e.type === 'trade').length >= 30, 40_000, '30 transações');
    lease.release();
    await until(() => env.svc.collectorStatuses().length === 0, 10_000, 'parado');
    await wait(3000); // o stop liberta a subscrição e faz o último flush de forma assíncrona
    const trades = env.events.flatMap((e) => (e.type === 'trade' ? [e.trade] : []));
    expect(new Set(trades.map((t) => t.dedupKey)).size).toBe(trades.length); // sem duplicados
    expect(trades.every((t) => t.price > 0 && t.amount > 0 && Math.abs(Date.now() - t.ts) < 60_000)).toBe(true);
    expect(trades.every((t) => t.side === 'buy' || t.side === 'sell')).toBe(true);
    expect(trades.every((t) => t.tradeId !== undefined)).toBe(true);
    const stored = env.store.getTrades(SPOT, { limit: 10_000 });
    expect(stored.length).toBe(trades.length);
    expect(env.store.countTrades()).toBe(trades.length);
  }, 90_000);

  it('modos alternativos de velas: construídas de watchTrades e sondagem REST', async () => {
    env = makeEnv({ CTL_LIVE_MODE: 'watchTrades' });
    const l1 = await env.svc.acquire('candles', SPOT, '1m');
    await until(() => candlesOf(env.events, SPOT, '1m').length >= 5, 40_000, 'velas construídas de trades');
    const built = candlesOf(env.events, SPOT, '1m');
    expect(built.every((c) => c.origin === 'derived' && c.quality.method === 'watchTrades→candle')).toBe(true);
    expect(built.some((c) => c.volume > 0)).toBe(true);
    l1.release();
    await env.cleanup();

    env = makeEnv({ CTL_LIVE_MODE: 'poll', CTL_POLL_INTERVAL_MS: '1500' });
    const l2 = await env.svc.acquire('candles', SPOT, '1m');
    await until(() => candlesOf(env.events, SPOT, '1m').length >= 2, 30_000, 'sondagem REST');
    expect(candlesOf(env.events, SPOT, '1m').every((c) => c.quality.method === 'fetchOHLCV-poll')).toBe(true);
    l2.release();
  }, 120_000);
});
