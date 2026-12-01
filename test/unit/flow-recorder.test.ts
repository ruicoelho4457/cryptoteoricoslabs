import { describe, expect, it, vi } from 'vitest';
import { MarketDataBus } from '../../src/bus/event-bus.ts';
import { FlowRecorder, FLOW_GRACE_MS } from '../../src/flow/recorder.ts';
import { aggregateMinutes } from '../../src/flow/formulas.ts';
import { silentLogger } from '../../src/logger.ts';
import { MarketStore } from '../../src/store/market-store.ts';
import type { CollectorKind, ConnectionState, MarketTrade } from '../../src/contracts/index.ts';

const M = 60_000;
const KEY = 'bybit:swap:BTC/USDT:USDT';
const T0 = Date.UTC(2026, 10, 6, 10, 0, 0); // 10:00:00

function rig(kind: 'quote' | 'inverse' = 'quote', contractSize = 1) {
  let now = T0 + 20_000; // 10:00:20
  let mono = 0;
  const bus = new MarketDataBus(silentLogger);
  const store = new MarketStore(':memory:');
  const rec = new FlowRecorder({ bus, store, log: silentLogger, now: () => now, mono: () => mono });
  rec.start();
  rec.track({ key: KEY, kind, contractSize, trades: true, liquidations: true });
  const status = (k: CollectorKind, state: ConnectionState, lastDataTs?: number) => bus.publish({ type: 'status', status: { exchange: 'bybit', instrumentKey: KEY, kind: k, state, method: 'x', since: now, attempt: 0, lastDataTs } });
  let n = 0;
  const trade = (ts: number, price: number, amount: number, side?: 'buy' | 'sell') => bus.publish({ type: 'trade', trade: { exchange: 'bybit', instrumentKey: KEY, ts, price, amount, side, origin: 'websocket', receivedTs: ts, dedupKey: `t${n++}`, quality: { method: 'x' } } as MarketTrade });
  const liq = (ts: number, price: number, amount: number, side?: 'buy' | 'sell') => bus.publish({ type: 'liquidation', liquidation: { exchange: 'bybit', instrumentKey: KEY, ts, price, amount, quoteValue: price * amount, orderSide: side, origin: 'websocket', receivedTs: ts, dedupKey: `l${n++}`, quality: { method: 'x' } } });
  const at = (t: number) => { now = t; rec.tick(); };
  const rows = (from = T0, to = T0 + 60 * M) => store.getFlowMinutes(KEY, from, to);
  return { rec, bus, store, status, trade, liq, at, rows, setNow: (t: number) => { now = t; }, setMono: (t: number) => { mono = t; } };
}

describe('FlowRecorder — integridade (auditoria 2026-11-08)', () => {
  it('canal que fica mudo SEM fechar: o minuto onde caiu o último dado já gravado deixa de ser «completo»', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + M + 1_000, 100, 1, 'buy'); r.trade(T0 + M + 30_000, 100, 1, 'sell'); // minuto 10:01: dados só até aos 30 s
    r.at(T0 + 2 * M + 6_000); // o relógio fecha 10:01 (tolerância de 5 s) — a deteção de silêncio ainda não aconteceu
    expect(r.rows().find((x) => x.t === T0 + M)).toMatchObject({ tradesComplete: true });
    r.setNow(T0 + 2 * M + 40_000);
    r.status('trades', 'stale', T0 + M + 30_000); // só agora se deteta o silêncio; o último dado foi aos 10:01:30
    expect(r.rows().find((x) => x.t === T0 + M)).toMatchObject({ tradesComplete: false });
  });
  it('um paragem limpa (stop) não invalida minutos já gravados', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + M + 1_000, 100, 1, 'buy');
    r.at(T0 + 2 * M + 6_000);
    r.rec.stop();
    expect(r.rows().find((x) => x.t === T0 + M)).toMatchObject({ tradesComplete: true, buy: 100 });
  });
  it('relógio local atrasado mais de 2 min: os negócios «do futuro» não viram minutos completos a zero', () => {
    const r = rig();
    r.status('trades', 'live');
    r.setNow(T0 + M + 10_000); // dentro do minuto 10:01 (o 1.º minuto gravado)
    r.trade(T0 + M + 10_000 + 150_000, 100, 1, 'buy'); // 2,5 min à frente do relógio local
    r.at(T0 + 2 * M + 6_000);
    expect(r.rec.futureDropped).toBe(1);
    expect(r.rows().filter((x) => x.tradesComplete && x.buy === 0 && x.sell === 0)).toEqual([]); // nenhum zero fabricado
  });
  it('o mesmo vale para liquidações «do futuro»', () => {
    const r = rig();
    r.status('liquidations', 'live');
    r.setNow(T0 + M + 10_000);
    r.liq(T0 + M + 10_000 + 150_000, 100, 1, 'buy');
    r.at(T0 + 2 * M + 6_000);
    expect(r.rows().filter((x) => x.liqComplete && x.liqBuy === 0 && x.liqSell === 0)).toEqual([]);
  });
});

describe('FlowRecorder — suspensão do computador', () => {
  it('um salto do relógio de parede sem o monotónico (Mac adormecido) não grava minutos «completos» a zero: o que não foi observado fica por gravar', () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      r.status('trades', 'live');
      r.trade(T0 + M + 5_000, 100, 1, 'buy'); // minuto 10:01
      vi.advanceTimersByTime(1_000);
      r.setNow(T0 + 2 * M + 10_000); r.setMono(110_000); // tempo normal: parede e monotónico avançam juntos
      vi.advanceTimersByTime(1_000); // 10:02:10 — o minuto 10:01 fecha (com o negócio)
      const sleepStart = T0 + 2 * M + 10_000;
      r.setNow(sleepStart + 3 * 3_600_000); r.setMono(111_000); // 3 h de parede, 1 s monotónico
      vi.advanceTimersByTime(1_000);
      r.setNow(sleepStart + 3 * 3_600_000 + 3 * M); r.setMono(111_000 + 3 * M);
      vi.advanceTimersByTime(1_000);
      const rows = r.store.getFlowMinutes(KEY, T0, T0 + 5 * 3_600_000);
      expect(rows.filter((x) => x.t >= T0 + 2 * M && x.t < sleepStart + 3 * 3_600_000 - M)).toHaveLength(0); // nada inventado durante o sono
      expect(rows.find((x) => x.t === T0 + M)).toMatchObject({ buy: 100, tradesComplete: true });
      r.rec.stop();
    } finally { vi.useRealTimers(); }
  });
});

describe('FlowRecorder', () => {
  it('só grava minutos completos: o minuto em que a ligação nasceu (10:00) fica de fora', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + 25_000, 100, 1, 'buy'); // minuto 10:00 — anterior ao início do 1.º minuto inteiro
    r.trade(T0 + M + 5_000, 100, 2, 'buy');
    r.trade(T0 + M + 30_000, 50, 4, 'sell');
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()).toEqual([{ t: T0 + M, buy: 200, sell: 200, liqBuy: 0, liqSell: 0, tradesComplete: true, liqComplete: false }]);
  });

  it('minuto sem negócios com o canal ligado grava zero (valor real), não falta', () => {
    const r = rig();
    r.status('trades', 'live');
    r.at(T0 + 3 * M + FLOW_GRACE_MS);
    const rows = r.rows();
    expect(rows.map((x) => x.t)).toEqual([T0 + M, T0 + 2 * M]);
    expect(rows.every((x) => x.tradesComplete && x.buy === 0 && x.sell === 0)).toBe(true);
  });

  it('espera o período de tolerância antes de fechar um minuto', () => {
    const r = rig();
    r.status('trades', 'live');
    r.at(T0 + 2 * M + FLOW_GRACE_MS - 1);
    expect(r.rows()).toHaveLength(0);
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()).toHaveLength(1);
  });

  it('ligação em baixo: nada depois do último dado recebido (menos a tolerância) é gravado; ao voltar só conta a partir do minuto seguinte', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + M + 1_000, 10, 1, 'buy');
    r.setNow(T0 + 4 * M + 30_000);
    r.status('trades', 'stale', T0 + 2 * M + 10_000); // mudo desde 10:02:10
    expect(r.rows().map((x) => x.t)).toEqual([T0 + M]); // 10:02 não termina antes de 10:02:10 − tolerância
    r.setNow(T0 + 6 * M + 10_000);
    r.status('trades', 'live'); // volta às 10:06:10
    r.trade(T0 + 7 * M + 1_000, 10, 1, 'sell');
    r.at(T0 + 8 * M + FLOW_GRACE_MS);
    expect(r.rows().map((x) => x.t)).toEqual([T0 + M, T0 + 7 * M]); // 10:06 (parcial) não existe
  });

  it('transação sem lado (ou valor inválido) invalida o minuto em vez de o falsear', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + M + 1, 10, 1, 'buy');
    r.trade(T0 + M + 2, 10, 1, undefined);
    r.trade(T0 + 2 * M + 1, 10, 1, 'buy');
    r.at(T0 + 3 * M + FLOW_GRACE_MS);
    expect(r.rows().map((x) => x.t)).toEqual([T0 + 2 * M]);
  });

  it('transação tardia num minuto já gravado marca-o como não fiável', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + M + 1, 10, 1, 'buy');
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()[0]!.tradesComplete).toBe(true);
    r.trade(T0 + M + 59_000, 10, 5, 'buy'); // chegou depois do fecho
    expect(r.rows()[0]!.tradesComplete).toBe(false);
    expect(r.rec.lateTrades).toBe(1);
  });

  it('liquidações: canal independente; lado da ordem buy/sell → liqBuy/liqSell; Liq Δ = liqBuy − liqSell', () => {
    const r = rig();
    r.status('liquidations', 'live');
    r.liq(T0 + M + 1_000, 100, 3, 'sell'); // long liquidado
    r.liq(T0 + M + 2_000, 100, 1, 'buy'); // short liquidado
    r.liq(T0 + M + 3_000, 200, 1, 'sell');
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    const [row] = r.rows();
    expect(row).toMatchObject({ liqBuy: 100, liqSell: 500, liqComplete: true, tradesComplete: false });
    const agg = aggregateMinutes(new Map([[row!.t, row!]]), T0 + M, T0 + 2 * M);
    expect(agg.liqDelta).toBe(-400);
    expect(agg.delta).toBeNull(); // transações nunca estiveram ligadas
  });

  it('liquidação sem lado invalida o minuto de liquidações', () => {
    const r = rig();
    r.status('liquidations', 'live');
    r.liq(T0 + M + 1, 100, 1, undefined);
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()).toHaveLength(0);
  });

  it('instrumento inverso: a quantidade chega já em moeda base (o normalizador converte contratos × tamanho ÷ preço) e o valor é preço × quantidade', () => {
    const r = rig('inverse', 100);
    r.status('trades', 'live');
    r.trade(T0 + M + 1, 76_000, 300 / 76_000, 'buy'); // 3 contratos de 100 USD
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()[0]!.buy).toBeCloseTo(300, 9);
  });

  it('a quantidade das transações do bus já está em moeda base (a conversão de contratos é só do normalizador): valor = preço × quantidade', () => {
    const r = rig('quote', 0.01);
    r.status('trades', 'live');
    r.trade(T0 + M + 1, 76_000, 3, 'buy'); // 300 contratos OKX × 0,01 = 3 BTC, já convertidos
    r.trade(T0 + M + 2, 76_000, 1, 'sell');
    r.at(T0 + 2 * M + FLOW_GRACE_MS);
    expect(r.rows()[0]).toMatchObject({ buy: 228_000, sell: 76_000 });
  });

  it('pending(): minutos ainda abertos, completos só se o canal esteve ligado desde o início do minuto', () => {
    const r = rig();
    r.status('trades', 'live'); // 10:00:20
    r.trade(T0 + M + 1_000, 10, 1, 'buy');
    r.setNow(T0 + M + 30_000);
    const p = r.rec.pending(KEY, T0, T0 + 5 * M);
    expect(p.get(T0)).toBeUndefined(); // 10:00 não é elegível (ligou a meio)
    expect(p.get(T0 + M)).toMatchObject({ buy: 10, tradesComplete: true });
    expect(p.get(T0 + 2 * M)).toBeUndefined(); // futuro
  });

  it('ignora instrumentos não registados e datas absurdas no futuro', () => {
    const r = rig();
    r.status('trades', 'live');
    r.trade(T0 + 100 * M, 10, 1, 'buy');
    expect(r.rec.futureDropped).toBe(1);
    r.rec.untrack(KEY);
    r.trade(T0 + M + 1, 10, 1, 'buy');
    r.at(T0 + 5 * M);
    expect(r.rows()).toHaveLength(0);
  });
});
