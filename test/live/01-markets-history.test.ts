import { rmSync } from 'node:fs';
import ccxt from 'ccxt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERP, SPOT, makeEnv, rawKlines, type TestEnv } from './helpers.ts';

// TESTES REAIS contra a API pública da Binance (sem chaves). Requerem Internet.
describe('CCXT Pro e dados públicos reais da Binance', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv(); });
  afterAll(async () => { await env.cleanup(); });

  it('1. importa o CCXT Pro oficial e instancia a Binance', () => {
    expect(ccxt.version).toMatch(/^4\./);
    expect(typeof ccxt.pro.binance).toBe('function');
    const ex = new ccxt.pro.binance({ enableRateLimit: true });
    expect(ex.has['watchOHLCV']).toBe(true);
  });

  it('2-3. liga à exchange e recupera a lista de mercados (spot e perpétuos distintos)', async () => {
    const spot = await env.svc.instruments('binance', { marketType: 'spot', q: 'BTC/USDT', limit: 5 });
    const perp = await env.svc.instruments('binance', { marketType: 'swap', q: 'BTC/USDT', limit: 5 });
    expect(spot.source).toBe('rest');
    expect(spot.total).toBeGreaterThan(0);
    const s = spot.instruments.find((i) => i.key === SPOT)!;
    const p = perp.instruments.find((i) => i.key === PERP)!;
    expect(s.marketType).toBe('spot');
    expect(p.marketType).toBe('swap');
    expect(p.contractType).toBe('linear');
    expect(p.settle).toBe('USDT');
    expect(s.key).not.toBe(p.key);
    const all = await env.svc.instruments('binance', { limit: 500 });
    expect(all.total).toBeGreaterThan(1000);
  });

  it('4/6/7. OHLCV histórico: contíguo, coerente e igual ao da API REST da Binance', async () => {
    const r = await env.svc.candles(SPOT, '1m', { limit: 200 });
    expect(r.candles).toHaveLength(200);
    const ts = r.candles.map((c) => c.ts);
    expect(new Set(ts).size).toBe(200);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
    expect(ts.every((t) => t % 60_000 === 0)).toBe(true);
    expect(r.gaps).toEqual([]);
    for (const c of r.candles) {
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close));
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close));
      expect(c.volume).toBeGreaterThanOrEqual(0);
    }
    const closed = r.candles.filter((c) => c.state === 'closed');
    expect(closed.length).toBeGreaterThanOrEqual(199);
    expect(closed.every((c) => c.origin === 'rest')).toBe(true);
    // Velas fechadas há mais de 60 s estão confirmadas; a que acabou de fechar pode ainda estar "a assentar".
    expect(closed.filter((c) => c.ts + 60_000 < Date.now() - 60_000).every((c) => c.reconciled)).toBe(true);
    // Comparação independente (HTTP direto, sem CCXT) das velas fechadas.
    const raw = await rawKlines('spot', 'BTCUSDT', '1m', closed[0]!.ts, 100);
    const byTs = new Map(closed.map((c) => [c.ts, c]));
    let compared = 0;
    for (const k of raw) {
      const c = byTs.get(k[0]);
      if (!c || k[0] + 60_000 > Date.now() - 45_000) continue;
      expect([c.open, c.high, c.low, c.close, c.volume]).toEqual([k[1], k[2], k[3], k[4], k[5]]);
      compared++;
    }
    expect(compared).toBeGreaterThan(50);
    expect(r.source.history).toContain('fetchOHLCV');
  });

  it('paginação: 2500 velas de 1m sem duplicados nem lacunas (3 páginas)', async () => {
    const r = await env.svc.candles(PERP, '1m', { limit: 2500 });
    expect(r.candles.length).toBeGreaterThanOrEqual(2499);
    expect(new Set(r.candles.map((c) => c.ts)).size).toBe(r.candles.length);
    expect(r.gaps).toEqual([]);
  }, 60_000);

  it('carrega histórico anterior (scroll para trás) contíguo ao já carregado', async () => {
    const first = await env.svc.candles(SPOT, '5m', { limit: 300 });
    const oldest = first.candles[0]!.ts;
    const older = await env.svc.candles(SPOT, '5m', { limit: 400, before: oldest });
    expect(older.candles).toHaveLength(400);
    expect(older.candles.at(-1)!.ts).toBe(oldest - 300_000);
    expect(older.hasMore).toBe(true);
    const merged = await env.svc.candles(SPOT, '5m', { limit: 700 });
    expect(merged.candles).toHaveLength(700);
    expect(merged.gaps).toEqual([]);
  }, 60_000);

  it('identifica o fim do histórico de um par recente em vez de pedir indefinidamente', async () => {
    const list = await env.svc.instruments('binance', { marketType: 'spot', q: 'USDT', limit: 500 });
    // Escolhe o instrumento spot ativo com timeframe 1d e vê se o servidor sinaliza hasMore=false ao esgotar o histórico.
    const inst = list.instruments.find((i) => i.symbol === 'BTC/USDT')!;
    const r = await env.svc.candles(inst.key, '1M', { limit: 500 }); // BTC/USDT mensal tem poucas dezenas de velas
    expect(r.candles.length).toBeLessThan(500);
    expect(r.candles.length).toBeGreaterThan(50);
    expect(r.hasMore).toBe(false);
  }, 60_000);

  it('11. persistência: após reabrir a base de dados, o histórico recupera sem repetir o carregamento completo', async () => {
    const e2 = makeEnv({}, undefined);
    let e3: TestEnv | undefined;
    try {
      const a = await e2.svc.candles(SPOT, '1m', { limit: 300 });
      await e2.svc.shutdown();
      e2.store.close();
      // Novo processo (nova store sobre o mesmo ficheiro).
      e3 = makeEnv({}, e2.dbPath, e2.dir);
      {
        expect(e3.store.getCandles(SPOT, '1m', { limit: 300 }).length).toBe(a.candles.length);
        const ex = e3.svc.registry.get('binance');
        const calls: Array<{ since?: number; limit?: number }> = [];
        const orig = ex.fetchOHLCV.bind(ex);
        ex.fetchOHLCV = (s, t, since, limit) => { calls.push({ since, limit }); return orig(s, t, since, limit); };
        const b = await e3.svc.candles(SPOT, '1m', { limit: 300 });
        expect(b.candles).toHaveLength(300);
        expect(calls.length).toBeGreaterThan(0);
        // Só pede o intervalo em falta: começa na última vela já coberta, não 300 velas atrás.
        expect(calls[0]!.since!).toBeGreaterThanOrEqual(a.candles.at(-1)!.ts - 1); // recua 1 ms (since exclusivo em algumas exchanges)
      }
    } finally {
      await e3?.cleanup();
      rmSync(e2.dir, { recursive: true, force: true });
    }
  }, 60_000);
});
