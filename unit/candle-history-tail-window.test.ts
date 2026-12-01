import { describe, expect, it } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { CandleHistory } from '../../src/collector/candle-history.ts';
import { loadConfig } from '../../src/config.ts';
import type { Instrument } from '../../src/contracts/index.ts';
import type { ExchangeRegistry } from '../../src/connector/registry.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';

// Regressão medida na Bitget (perpétuos): para janelas antigas o endpoint de histórico devolve no máximo 200 velas e, se o pedido
// (limit 1000) cobre mais do que isso, devolve as ÚLTIMAS 200 da janela e não as primeiras: o paginador saltava ~800 velas em cada
// página, sem erro. O histórico ficava com buracos (a API até os reportava como lacunas) e os indicadores calculavam por cima deles.
const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 1);
const inst: Instrument = { key: 'x:swap:A/B', exchange: 'x', marketType: 'swap', contractType: 'linear', symbol: 'A/B', nativeId: 'AB', base: 'A', quote: 'B', active: true, volumeUnit: 'base' } as Instrument;
const row = (t: number) => [t, 10, 11, 9, 10, 1] as [number, number, number, number, number, number];

/** Exchange que serve 6000 velas horárias a partir de T0; `tail`: com limit > cap devolve as últimas `cap` da janela (como a Bitget). */
function setup(mode: 'tail' | 'honest', cap = 200) {
  const total = 6000; const now = T0 + total * H;
  const calls: Array<{ since: number; limit: number }> = [];
  const fake = {
    has: { fetchOHLCV: true }, name: 'Fake', timeframes: ['1h'],
    async fetchOHLCV(_s: string, _tf: string, since = 0, limit = 1000) {
      calls.push({ since, limit });
      const first = Math.max(0, Math.ceil((since - T0) / H));
      let from = first; let to = Math.min(total - 1, first + limit - 1);
      if (limit > cap) { if (mode === 'tail') { from = Math.max(first, to - cap + 1); } else { to = Math.min(to, first + cap - 1); } }
      else to = Math.min(to, first + limit - 1);
      const rows = []; for (let i = from; i <= to; i++) rows.push(row(T0 + i * H));
      return rows;
    },
  };
  const registry = { get: () => fake, forInstrument: () => fake } as unknown as ExchangeRegistry;
  const cfg = loadConfig({ CTL_HISTORY_CANDLES: '1000' });
  const store = new MarketStore(':memory:');
  const history = new CandleHistory(cfg, store, new MarketDataBus(silentLogger), registry, silentLogger);
  return { history, store, calls, now, fake };
}
const holes = (ts: number[]) => ts.slice(1).filter((t, i) => t - ts[i]! !== H).length;

describe('CandleHistory: página que devolve a cauda da janela (Bitget) não deixa buracos', () => {
  it('older com 3000 velas: contínuo, sem duplicados, e a página encolhe para o limite real do endpoint', async () => {
    const { history, store, calls, now } = setup('tail');
    const w = await history.older(inst, '1h', now, 3000);
    const ts = w.candles.map((c) => c.ts);
    expect(ts.length).toBeGreaterThanOrEqual(2900);
    expect(holes(ts)).toBe(0);
    expect(new Set(ts).size).toBe(ts.length);
    expect(Math.min(...calls.map((c) => c.limit))).toBeLessThanOrEqual(200);   // adaptou-se
    expect(store.findGaps(inst.key, '1h')).toEqual([]);
  });
  it('exchange honesta (devolve as primeiras `cap`) continua a funcionar sem pedidos a mais', async () => {
    const { history, calls, now } = setup('honest');
    const w = await history.older(inst, '1h', now, 1500);
    expect(holes(w.candles.map((c) => c.ts))).toBe(0);
    expect(w.candles.length).toBeGreaterThanOrEqual(1400);
    expect(calls.every((c) => c.limit === 1000 || c.limit <= 200)).toBe(true);
  });
  it('exchange sem limite (1000 por página) não encolhe a página', async () => {
    const { history, calls, now } = setup('honest', 5000);
    await history.older(inst, '1h', now, 1500);                               // a 2.ª página é curta (fim dos dados)
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.limit === 1000)).toBe(true);
    expect(new Set(calls.map((c) => c.since)).size).toBe(calls.length);       // nenhum pedido repetido (o fim dos dados não conta como "cauda")
  });
});

describe('CandleHistory: buracos já guardados (de versões anteriores) são preenchidos uma vez', () => {
  const del = (store: MarketStore, from: number, to: number) =>
    (store as unknown as { db: { exec(sql: string): void } }).db.exec(`DELETE FROM candles WHERE instrument = '${inst.key}' AND timeframe = '1h' AND ts >= ${from} AND ts <= ${to}`);

  it('older com a cache com um buraco de 800 velas dentro da zona «coberta»: volta a pedir esse intervalo e fica contínuo', async () => {
    const { history, store, calls, now } = setup('honest', 5000);
    await history.older(inst, '1h', now, 1000);                 // cache correta
    const all = store.getCandles(inst.key, '1h', { limit: 5000 });
    expect(all.length).toBe(1000);
    const hole = all.slice(100, 900).map((c) => c.ts);
    del(store, hole[0]!, hole.at(-1)!);                         // simula a corrupção antiga: a cobertura continua a dizer «coberto»
    expect(store.findGaps(inst.key, '1h').some((g) => g.missing === 800)).toBe(true);
    calls.length = 0;
    const w = await history.older(inst, '1h', now, 1000);
    expect(holes(w.candles.map((c) => c.ts))).toBe(0);
    expect(w.candles.length).toBe(1000);
    expect(calls.some((c) => c.since >= hole[0]! - 2 * H && c.since <= hole[0]! + H)).toBe(true);   // pediu o intervalo do buraco
    calls.length = 0;
    await history.older(inst, '1h', now, 1000);
    expect(calls).toEqual([]);                                  // e não repete nada
  });

  it('uma lacuna real (a exchange não tem dados) é consultada uma única vez e continua assinalada', async () => {
    const { history, store, calls, now, fake } = setup('honest', 5000);
    await history.older(inst, '1h', now, 800);
    const all = store.getCandles(inst.key, '1h', { limit: 5000 });
    const dead = all.slice(100, 160).map((c) => c.ts);
    const orig = fake.fetchOHLCV.bind(fake);
    fake.fetchOHLCV = async (...a: Parameters<typeof orig>) => (await orig(...a)).filter((r) => r[0] < dead[0]! || r[0] > dead.at(-1)!);   // a «exchange» perdeu esse intervalo
    del(store, dead[0]!, dead.at(-1)!);
    calls.length = 0;
    const w1 = await history.older(inst, '1h', now, 800);
    expect(calls.length).toBeGreaterThan(0);                    // tentou preencher
    calls.length = 0;
    await history.older(inst, '1h', now, 800);
    expect(calls).toEqual([]);                                  // a 2.ª vez não repete
    expect(holes(w1.candles.map((c) => c.ts))).toBe(1);         // a lacuna real mantém-se
    expect(store.findGaps(inst.key, '1h').some((g) => g.missing === 60)).toBe(true);
  });
});
