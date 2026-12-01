import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnv, until, wait, type TestEnv } from './helpers.ts';

// A Coinbase não tem watchOHLCV: as velas são construídas de watchTrades(símbolo) — a MESMA stream do painel de negócios.
// Parar uma recolha não pode deixar a outra sem dados (o unWatch do CCXT cancela a stream para todos).
describe('coinbase: velas (via trades) e negócios partilham a stream; parar uma não cala a outra', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv({ CTL_STALE_AFTER_MS: '30000' }); });
  afterAll(async () => { await env.cleanup(); });

  it('depois de largar a recolha de negócios, as velas continuam a receber trades', async () => {
    const key = 'coinbase:spot:BTC/USD';
    const candles = await env.svc.acquire('candles', key, '1m');
    const trades = await env.svc.acquire('trades', key);
    await until(() => candles.collector.status().state === 'live' && trades.collector.status().state === 'live', 60_000, 'velas e negócios live');
    await until(() => env.events.some((e) => e.type === 'trade'), 30_000, 'primeiros negócios');
    trades.release(); // linger 0 → stop → unWatchTrades(símbolo)
    await wait(3_000);
    const before = candles.collector.status().lastDataTs ?? 0;
    await wait(20_000);
    const st = candles.collector.status();
    expect(st.state).toBe('live');
    expect(st.lastDataTs ?? 0).toBeGreaterThan(before); // continuam a chegar dados à construção de velas
    candles.release();
  }, 120_000);
});
