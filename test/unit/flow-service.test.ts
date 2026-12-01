import { describe, expect, it } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { FlowService, flowSupport } from '../../src/flow/service.ts';
import { FLOW_GRACE_MS } from '../../src/flow/recorder.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import { loadConfig } from '../../src/config.ts';
import type { ConnectionStatus, Instrument, MarketTrade } from '../../src/contracts/index.ts';

const H = 3_600_000;
const M = 60_000;
const T0 = Date.UTC(2026, 10, 6, 0, 0, 0);

const inst = (exchange: string, o: Partial<Instrument> = {}): Instrument => ({ key: `${exchange}:swap:BTC/USDT:USDT`, exchange, marketType: 'swap', contractType: 'linear', symbol: 'BTC/USDT:USDT', nativeId: 'BTCUSDT', base: 'BTC', quote: 'USDT', settle: 'USDT', active: true, volumeUnit: 'base', contractSize: 1, ...o });

describe('flowSupport', () => {
  it('Binance: Delta exato por klines em todos os mercados; liquidações só em derivados', () => {
    expect(flowSupport(inst('binance', { marketType: 'spot', contractType: 'spot', key: 'binance:spot:BTC/USDT' }))).toMatchObject({ delta: 'binance-klines', liquidations: false, unit: 'USDT' });
    expect(flowSupport(inst('binance'))).toMatchObject({ delta: 'binance-klines', liquidations: true, kind: 'quote' });
    expect(flowSupport(inst('binance', { contractType: 'inverse', quote: 'USD', settle: 'BTC' }))).toMatchObject({ delta: 'binance-klines', kind: 'inverse', unit: 'USD' });
  });
  it('Bybit/OKX lineares: gravado; inversos e restantes exchanges: sem Delta (nunca estimado)', () => {
    expect(flowSupport(inst('bybit')).delta).toBe('recorded-trades');
    expect(flowSupport(inst('okx')).delta).toBe('recorded-trades');
    expect(flowSupport(inst('bybit', { contractType: 'inverse', quote: 'USD' })).delta).toBeNull();
    for (const ex of ['coinbase', 'kraken', 'kucoin', 'hyperliquid', 'bitget']) expect(flowSupport(inst(ex)).delta).toBeNull();
    expect(flowSupport(inst('kucoin')).liquidations).toBe(false);
  });
});

function kline(t: number, tfMs: number, vol: number, buy: number, now: number) {
  // [open, o,h,l,c, vol base, closeTime, quote vol, trades, taker buy base, taker buy quote, ignore]
  return [t, '1', '1', '1', '1', '1', t + tfMs - 1, String(vol), 1, '1', String(buy), '0'];
}

function rigBinance() {
  let now = T0 + 10 * H + 30 * M; // 10:30
  const calls: Array<{ startTime?: number; endTime?: number }> = [];
  const i = inst('binance', { marketType: 'spot', contractType: 'spot', key: 'binance:spot:BTC/USDT' });
  const exchange = {
    timeframes: ['1h'],
    fetchBinanceKlines: async (a: { startTime?: number; endTime?: number; limit?: number }) => {
      calls.push({ startTime: a.startTime, endTime: a.endTime });
      const out: ReturnType<typeof kline>[] = [];
      for (let t = Math.ceil(a.startTime! / H) * H; t <= Math.min(a.endTime!, now) && out.length < (a.limit ?? 1000); t += H) {
        const k = t / H; out.push(kline(t, H, 1000 + k, 400 + (k % 5) * 100, now));
      }
      return out;
    },
  };
  const svc = { bus: new MarketDataBus(silentLogger), store: new MarketStore(':memory:'), cfg: loadConfig({}), instrument: async () => i, registry: { forInstrument: () => exchange }, collectorStatuses: () => [], acquire: async () => ({ release() {} }) };
  const flow = new FlowService(svc as never, silentLogger, () => now);
  return { flow, calls, setNow: (t: number) => { now = t; }, key: i.key };
}

describe('flowSupport — contratos sem tamanho conhecido', () => {
  it('OKX derivados sem contractSize: sem Delta gravado (a quantidade das transações não se consegue converter)', () => {
    expect(flowSupport(inst('okx'))).toMatchObject({ delta: 'recorded-trades' }); // inst() traz contractSize 1
    const f = flowSupport({ ...inst('okx'), contractSize: undefined });
    expect(f).toMatchObject({ delta: null });
    expect(f.notes.join(' ')).toMatch(/tamanho do contrato/);
    expect(flowSupport({ ...inst('okx', { marketType: 'spot', contractType: 'spot' }), contractSize: undefined }).delta).toBe('recorded-trades'); // spot não precisa
    expect(flowSupport({ ...inst('bybit'), contractSize: undefined }).delta).toBe('recorded-trades');
  });
});

describe('FlowService — Binance (klines nativos)', () => {
  it('Delta = 2·taker buy − volume por vela; CVD = soma acumulada; vela aberta marcada como em formação', async () => {
    const r = rigBinance();
    const from = T0 + 5 * H; const to = T0 + 10 * H;
    const res = await r.flow.get(r.key, '1h', from, to);
    expect(res.columns).toEqual(['t', 'volume', 'buy', 'sell', 'delta', 'cvd', 'liqBuy', 'liqSell', 'liqDelta', 'forming']);
    expect(res.unit).toBe('USDT');
    expect(res.rows).toHaveLength(6);
    let cvd = 0;
    for (const row of res.rows) {
      const k = (row[0] as number) / H; const vol = 1000 + k; const buy = 400 + (k % 5) * 100;
      expect(row.slice(1, 5)).toEqual([vol, buy, vol - buy, 2 * buy - vol]);
      cvd += 2 * buy - vol;
      expect(row[5]).toBeCloseTo(cvd, 9);
      expect(row.slice(6, 9)).toEqual([null, null, null]); // spot: sem liquidações
    }
    expect(res.rows.map((x) => x[9])).toEqual([0, 0, 0, 0, 0, 1]); // 10:00 ainda aberta às 10:30
  });

  it('só volta a pedir à exchange o que falta (esquerda/direita) e refaz a vela em formação', async () => {
    const r = rigBinance();
    await r.flow.get(r.key, '1h', T0 + 5 * H, T0 + 10 * H);
    const n1 = r.calls.length;
    await r.flow.get(r.key, '1h', T0 + 5 * H, T0 + 10 * H); // imediatamente: tudo em cache (TTL da vela em formação)
    expect(r.calls.length).toBe(n1);
    await r.flow.get(r.key, '1h', T0 + 2 * H, T0 + 10 * H); // mais velho
    expect(r.calls.at(-1)).toEqual({ startTime: T0 + 2 * H, endTime: T0 + 5 * H - 1 });
    r.setNow(T0 + 11 * H + 5_000); // 10:00 fechou e abriu a 11:00
    const res = await r.flow.get(r.key, '1h', T0 + 2 * H, T0 + 11 * H);
    expect(res.rows.at(-1)![0]).toBe(T0 + 11 * H);
    expect(res.rows.map((x) => x[9])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1]); // 02:00..11:00 = 10 velas
    expect(r.calls.at(-1)!.startTime).toBe(T0 + 9 * H + 1); // só a cauda: logo a seguir à última vela já fechada (09:00)
  });

  it('pedido depois de uma longa pausa recomeça na janela pedida (não avança página a página desde a cobertura antiga)', async () => {
    const r = rigBinance();
    await r.flow.get(r.key, '1h', T0 + 5 * H, T0 + 8 * H);
    r.setNow(T0 + 30 * 24 * H);
    const res = await r.flow.get(r.key, '1h', T0 + 29 * 24 * H, T0 + 30 * 24 * H);
    expect(r.calls.at(-1)!.startTime).toBe(T0 + 29 * 24 * H);
    expect(res.rows[0]![0]).toBe(T0 + 29 * 24 * H);
    expect(res.rows).toHaveLength(25);
  });

  it('rejeita intervalos inválidos e timeframes que a exchange não tem', async () => {
    const r = rigBinance();
    await expect(r.flow.get(r.key, '1h', 10, 5)).rejects.toThrow(/from\/to/);
    await expect(r.flow.get(r.key, '7m', 1, 2)).rejects.toThrow(/Timeframe não suportado/);
  });
});

describe('FlowService — Binance: kline recém-fechado pode vir desatualizado', () => {
  it('um kline lido nos primeiros segundos depois de fechar NÃO fica em cache como definitivo: volta a ser pedido e assenta no valor final', async () => {
    let now = T0 + 11 * H + 2_000; // 11:00:02 — a vela das 10:00 fechou há 2 s
    const key = 'binance:spot:BTC/USDT';
    const i = inst('binance', { marketType: 'spot', contractType: 'spot', key });
    // medido: nos primeiros segundos o REST dos futuros devolveu um valor antigo (1 368 098) e só depois o final (1 368 704)
    const exchange = { timeframes: ['1h'], fetchBinanceKlines: async (a: { startTime?: number }) => { const t = Math.ceil(a.startTime! / H) * H; const age = now - (t + H); return [kline(t, H, age < 15_000 ? 1000 : 1010, 400, now)]; } };
    const svc = { bus: new MarketDataBus(silentLogger), store: new MarketStore(':memory:'), cfg: loadConfig({}), instrument: async () => i, registry: { forInstrument: () => exchange }, collectorStatuses: () => [], acquire: async () => ({ release() {} }) };
    const flow = new FlowService(svc as never, silentLogger, () => now);
    const first = await flow.get(key, '1h', T0 + 10 * H, T0 + 10 * H);
    expect(first.rows[0]![1]).toBe(1000); // valor provisório
    now = T0 + 11 * H + 20_000;           // 20 s depois: o kline já assentou
    const second = await flow.get(key, '1h', T0 + 10 * H, T0 + 10 * H);
    expect(second.rows[0]![1]).toBe(1010);
    now = T0 + 11 * H + 40_000;
    expect((await flow.get(key, '1h', T0 + 10 * H, T0 + 10 * H)).rows[0]![1]).toBe(1010); // e agora sim fica em cache
  });
});

describe('FlowService — Bybit (transações gravadas)', () => {
  it('Delta só nas velas em que o gravador esteve ligado a vela inteira; antes disso null (nunca zero)', async () => {
    let now = T0 + 10 * H + 17 * M + 20_000; // 10:17:20
    const i = inst('bybit');
    const bus = new MarketDataBus(silentLogger);
    const status = (kind: 'trades' | 'liquidations'): ConnectionStatus => ({ exchange: 'bybit', instrumentKey: i.key, kind, state: 'live', method: 'x', since: now, attempt: 0 });
    const svc = { bus, store: new MarketStore(':memory:'), cfg: loadConfig({}), instrument: async () => i, registry: { forInstrument: () => ({ timeframes: ['5m'] }) }, collectorStatuses: () => [status('trades'), status('liquidations')], acquire: async () => ({ release() {} }) };
    const flow = new FlowService(svc as never, silentLogger, () => now);
    const get = () => flow.get(i.key, '5m', T0 + 10 * H + 10 * M, T0 + 10 * H + 25 * M);

    await get(); // 1.º pedido: arranca a gravação (canal considerado ligado a 10:17:20)
    let n = 0;
    const trade = (ts: number, price: number, amount: number, side: 'buy' | 'sell') => bus.publish({ type: 'trade', trade: { exchange: 'bybit', instrumentKey: i.key, ts, price, amount, side, origin: 'websocket', receivedTs: ts, dedupKey: `t${n++}`, quality: { method: 'x' } } as MarketTrade });
    now = T0 + 10 * H + 18 * M + 1_000; trade(now, 100, 2, 'buy'); // 200 (10:15–10:20: vela incompleta)
    now = T0 + 10 * H + 19 * M + 1_000; trade(now, 100, 1, 'sell'); // 100
    now = T0 + 10 * H + 21 * M + 1_000; trade(now, 100, 3, 'buy'); // 300
    bus.publish({ type: 'liquidation', liquidation: { exchange: 'bybit', instrumentKey: i.key, ts: T0 + 10 * H + 18 * M + 2_000, price: 100, amount: 1, quoteValue: 100, orderSide: 'sell', origin: 'websocket', receivedTs: 1, dedupKey: 'l1', quality: { method: 'x' } } });
    now = T0 + 10 * H + 26 * M;
    flow.recorder.tick();
    const res = await get();
    const byT = new Map(res.rows.map((x) => [x[0] as number, x]));
    const bar = (m: number) => byT.get(T0 + 10 * H + m * M)!;
    expect(bar(10).slice(1, 5)).toEqual([null, null, null, null]); // antes de a gravação começar
    expect(bar(15).slice(1, 5)).toEqual([null, null, null, null]); // começou a meio desta vela (10:17:20) → incompleta
    expect(bar(20).slice(1, 5)).toEqual([300, 300, 0, 300]); // 10:20..10:25 completos: só a compra de 300
    // liquidações: a vela 10:15 também está incompleta (começaram a 10:17:20); 10:20 completa e sem liquidações = 0 real
    expect(bar(15).slice(6, 9)).toEqual([null, null, null]);
    expect(bar(20).slice(6, 9)).toEqual([0, 0, 0]);
    // vela em formação (10:25–10:30, agora 10:26:00): só conta o minuto corrente, que está completo e sem negócios
    expect(bar(25)[9]).toBe(1); expect(bar(25).slice(1, 5)).toEqual([0, 0, 0, 0]);
    expect(bar(20)[9]).toBe(0);
    expect(res.recording).toEqual({ trades: true, liquidations: true });
    flow.stop();
  });
});

describe('FlowService — falha a ligar as transações', () => {
  it('se `acquire` falhar a recolha volta a tentar no pedido seguinte (o watch não fica «ligado» para sempre)', async () => {
    const i = inst('bybit');
    let fail = true; const acquired: string[] = [];
    const svc = { bus: new MarketDataBus(silentLogger), store: new MarketStore(':memory:'), cfg: loadConfig({}), instrument: async () => i, registry: { forInstrument: () => ({ timeframes: ['5m'] }) }, collectorStatuses: () => [], acquire: async (k: string) => { acquired.push(k); if (fail) throw new Error('limite de coletores'); return { release() {} }; } };
    const flow = new FlowService(svc as never, silentLogger, () => T0 + 30 * M);
    await flow.get(i.key, '5m', T0, T0);
    fail = false;
    await flow.get(i.key, '5m', T0, T0);
    expect(acquired).toEqual(['trades', 'liquidations', 'trades', 'liquidations']);
    flow.stop();
  });
});

describe('FlowService — Binance perpétuo: Delta por klines + Liq Δ gravado', () => {
  it('liqBuy = compras forçadas (shorts), liqSell = vendas forçadas (longs), Liq Δ = liqBuy − liqSell', async () => {
    let now = T0 + 10 * H; // 10:00:00 — o gravador liga-se exatamente à abertura da vela de 1 h
    const i = inst('binance');
    const bus = new MarketDataBus(silentLogger);
    const exchange = { timeframes: ['1h'], fetchBinanceKlines: async (a: { startTime?: number }) => [kline(Math.ceil(a.startTime! / H) * H, H, 5000, 3000, now)] };
    const live = (): ConnectionStatus => ({ exchange: 'binance', instrumentKey: i.key, kind: 'liquidations', state: 'live', method: 'x', since: now, attempt: 0 });
    const svc = { bus, store: new MarketStore(':memory:'), cfg: loadConfig({}), instrument: async () => i, registry: { forInstrument: () => exchange }, collectorStatuses: () => [live()], acquire: async () => ({ release() {} }) };
    const flow = new FlowService(svc as never, silentLogger, () => now);
    const get = () => flow.get(i.key, '1h', T0 + 10 * H, T0 + 10 * H);
    await get();
    const liq = (ts: number, price: number, amount: number, side: 'buy' | 'sell') => bus.publish({ type: 'liquidation', liquidation: { exchange: 'binance', instrumentKey: i.key, ts, price, amount, quoteValue: price * amount, orderSide: side, origin: 'websocket', receivedTs: ts, dedupKey: `${ts}${side}`, quality: { method: 'x' } } });
    now = T0 + 10 * H + 5 * M; liq(now, 100, 3, 'sell'); // long liquidado: 300
    now = T0 + 10 * H + 6 * M; liq(now, 100, 1, 'buy'); // short liquidado: 100
    now = T0 + 10 * H + 30 * M; flow.recorder.tick();
    const [row] = (await get()).rows;
    // Delta vem dos klines (2·3000 − 5000), Liq Δ das liquidações gravadas até ao minuto corrente
    expect(row!.slice(1, 5)).toEqual([5000, 3000, 2000, 1000]);
    expect(row!.slice(6, 9)).toEqual([100, 300, -200]);
    flow.stop();
  });
});
