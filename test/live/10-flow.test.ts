import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnv, until, type TestEnv } from './helpers.ts';

const MIN = 60_000;
const j = async (url: string) => { const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' } }); if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`); return r.json(); };

// REAL: as fórmulas do painel de fluxo contra as exchanges (independentes do CCXT).
describe('fluxo: Binance — kline nativo = soma das aggTrades do agressor comprador', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv(); });
  afterAll(async () => { await env.cleanup(); });

  it.each([
    ['spot', 'binance:spot:BTC/USDT', 'https://api.binance.com/api/v3/aggTrades?symbol=BTCUSDT'],
    ['linear', 'binance:swap:BTC/USDT:USDT', 'https://fapi.binance.com/fapi/v1/aggTrades?symbol=BTCUSDT'],
  ])('%s: Delta de uma vela fechada de 1 min coincide com as aggTrades', async (_n, key, aggUrl) => {
    const now = Date.now();
    const to = Math.floor(now / MIN) * MIN - 3 * MIN; // vela certamente fechada
    const res = await env.svc.flow.get(key, '1m', to - 5 * MIN, to);
    const row = res.rows.find((r) => r[0] === to)!;
    expect(row).toBeTruthy();
    const [, volume, buy, sell, delta] = row as number[];
    expect(buy! + sell!).toBeCloseTo(volume!, 4);
    expect(delta).toBeCloseTo(2 * buy! - volume!, 4);
    // independente: aggTrades do minuto; isBuyerMaker=false ⇒ o agressor comprou
    // Paginação por id (`fromId = último a + 1`): paginar por tempo perderia negociações que partilham o mesmo milissegundo.
    let agg = 0; let aggVol = 0;
    let rows = (await j(`${aggUrl}&startTime=${to}&endTime=${to + MIN - 1}&limit=1000`)) as Array<{ a: number; p: string; q: string; T: number; m: boolean }>;
    for (let guard = 0; guard < 60 && rows.length; guard++) {
      let last = 0;
      for (const t of rows) { if (t.T > to + MIN - 1) continue; last = t.a; const v = Number(t.p) * Number(t.q); aggVol += v; if (!t.m) agg += v; }
      if (rows.length < 1000 || rows[rows.length - 1]!.T > to + MIN - 1) break;
      rows = (await j(`${aggUrl}&fromId=${last + 1}&limit=1000`)) as typeof rows;
    }
    expect(aggVol).toBeGreaterThan(0);
    expect(Math.abs(aggVol - volume!) / volume!).toBeLessThan(1e-6);
    expect(Math.abs(agg - buy!) / buy!).toBeLessThan(1e-6);
  }, 60_000);

  it('COIN-M (inverso): volume em USD = contratos × tamanho do contrato', async () => {
    const key = 'binance:swap:BTC/USD:BTC';
    const inst = await env.svc.instrument(key);
    expect(inst.contractType).toBe('inverse');
    const to = Math.floor(Date.now() / MIN) * MIN - 3 * MIN;
    const raw = (await j(`https://dapi.binance.com/dapi/v1/klines?symbol=${inst.nativeId}&interval=1m&startTime=${to}&limit=1`)) as string[][];
    const res = await env.svc.flow.get(key, '1m', to, to);
    const row = res.rows[0] as number[];
    expect(res.unit).toBe('USD');
    expect(row[1]).toBeCloseTo(Number(raw[0]![5]) * (inst.contractSize ?? 1), 4);
    expect(row[2]).toBeCloseTo(Number(raw[0]![9]) * (inst.contractSize ?? 1), 4);
  }, 60_000);
});

// O volume gravado em direto tem de coincidir com o que a própria exchange publica (Bybit turnover, OKX volCcyQuote): valida unidades e completude.
describe('fluxo: Bybit/OKX — minutos gravados = volume publicado pela exchange', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv(); });
  afterAll(async () => { await env.cleanup(); });

  const cases: Array<[string, string, (start: number) => Promise<Map<number, number>>]> = [
    ['bybit:swap:BTC/USDT:USDT', 'bybit perpétuo', async (s) => new Map(((await j(`https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=1&start=${s}&limit=20`)).result.list as string[][]).map((r) => [Number(r[0]), Number(r[6])]))],
    ['okx:swap:BTC/USDT:USDT', 'okx perpétuo (contratos)', async (s) => new Map(((await j(`https://www.okx.com/api/v5/market/history-candles?instId=BTC-USDT-SWAP&bar=1m&after=${s + 20 * MIN}&limit=30`)).data as string[][]).map((r) => [Number(r[0]), Number(r[7])]))],
  ];

  it.each(cases)('%s (%s)', async (key, _label, published) => {
    const t0 = Math.floor(Date.now() / MIN) * MIN;
    const get = () => env.svc.flow.get(key, '1m', t0, t0 + 6 * MIN);
    await get(); // arranca a gravação
    const complete = async () => (await get()).rows.filter((r) => r[1] !== null && r[9] === 0);
    await until(() => { void get(); return env.store.getFlowMinutes(key, t0, t0 + 10 * MIN).filter((m) => m.tradesComplete).length >= 2; }, 200_000, 'dois minutos completos gravados');
    const rows = await complete();
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const ex = await published(t0);
    for (const r of rows) {
      const e = ex.get(r[0] as number);
      if (e === undefined) continue; // a exchange ainda pode não ter publicado
      expect(Math.abs((r[1] as number) - e) / e, `${new Date(r[0] as number).toISOString()} gravado=${r[1]} exchange=${e}`).toBeLessThan(0.005);
      expect(r[4]).toBeCloseTo((r[2] as number) - (r[3] as number), 4);
    }
  }, 280_000);
});
