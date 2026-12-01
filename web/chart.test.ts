import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandleDto, CandlesResponse } from '../../web/src/api.ts';
import { deferred, FakeWebSocket, HttpErr, installFetch, installWebSocket, mountDom, tick } from './helpers.ts';

// Lightweight Charts precisa de canvas: aqui entra um duplo que respeita as regras de dados do original
// (update de vela anterior à última só com historicalUpdate; anterior à primeira lança erro) e regista tudo o que lhe é entregue.
const lwc = vi.hoisted(() => {
  type Bar = { time: number; [k: string]: unknown };
  class FakeSeries {
    data: Bar[] = []; options: Record<string, unknown> = {}; setDataCalls = 0;
    setData(d: Bar[]) {
      for (let i = 1; i < d.length; i++) if (d[i]!.time <= d[i - 1]!.time) throw new Error('Assertion failed: data must be asc ordered by time'); // como o original
      this.data = [...d]; this.setDataCalls++;
    }
    update(bar: Bar, historical = false) {
      const first = this.data[0]?.time; const last = this.data.at(-1)?.time;
      if (first !== undefined && bar.time < first) throw new Error(`Cannot update oldest data, last time=${last}, new time=${bar.time}`);
      if (last !== undefined && bar.time < last && !historical) throw new Error(`Cannot update oldest data, last time=${last}, new time=${bar.time}`);
      const i = this.data.findIndex((d) => d.time === bar.time);
      if (i >= 0) this.data[i] = bar; else if (last === undefined || bar.time > last) this.data.push(bar); else throw new Error('historical update sem ponto existente');
    }
    applyOptions(o: Record<string, unknown>) { Object.assign(this.options, o); }
    priceScale() { return { applyOptions: (o: Record<string, unknown>) => { this.options['scale'] = { ...(this.options['scale'] as object), ...o }; } }; }
  }
  const state = { candles: null as FakeSeries | null, volume: null as FakeSeries | null, range: { from: 0, to: 0 } as { from: number; to: number } | null, rangeCb: null as null | ((r: { from: number; to: number } | null) => void) };
  const chart = {
    addSeries: () => { const s = new FakeSeries(); if (!state.candles) state.candles = s; else state.volume = s; return s; },
    applyOptions: () => {}, subscribeCrosshairMove: () => {}, resize: () => {}, takeScreenshot: () => ({ toDataURL: () => '' }),
    priceScale: () => ({ applyOptions: () => {} }),
    timeScale: () => ({
      subscribeVisibleLogicalRangeChange: (cb: (r: { from: number; to: number } | null) => void) => { state.rangeCb = cb; },
      setVisibleLogicalRange: (r: { from: number; to: number }) => { state.range = r; },
      getVisibleLogicalRange: () => state.range, scrollPosition: () => 0, scrollToRealTime: () => {}, logicalToCoordinate: () => null, applyOptions: () => {},
    }),
  };
  return { state, createChart: () => { state.candles = null; state.volume = null; return chart; }, CandlestickSeries: 'c', HistogramSeries: 'h', ColorType: { Solid: 'solid' }, CrosshairMode: { Normal: 0 } };
});
vi.mock('lightweight-charts', () => lwc);

const KEY = 'binance:spot:NEAR/USDT';
const MIN = 60_000;
const T0 = 1_700_000_040_000; // múltiplo de 1 min
const cd = (i: number, over: Partial<CandleDto> = {}): CandleDto => ({ t: T0 + i * MIN, o: 3.9 + i / 100, h: 4 + i / 100, l: 3.8 + i / 100, c: 3.95 + i / 100, v: 10 + i, s: 'c', r: true, src: 'rest', ...over });
const inst = { key: KEY, exchange: 'binance', marketType: 'spot' as const, contractType: 'spot', symbol: 'NEAR/USDT', base: 'NEAR', quote: 'USDT', volumeUnit: 'base' as const };
const resp = (candles: CandleDto[], over: Partial<CandlesResponse> = {}): CandlesResponse => ({ instrument: inst, timeframe: '1m', hasMore: false, gaps: [], source: { exchange: 'Binance', history: 'rest', live: 'ws', marketsSource: 'rest' }, candles, ...over });

type Chart = typeof import('../../web/src/chart.ts');
type State = typeof import('../../web/src/state.ts');
type FeedMod = typeof import('../../web/src/feed.ts');

describe('gráfico: dados entregues ao Lightweight Charts', () => {
  let c: Chart; let st: State; let ws: FakeWebSocket; let feedMod: FeedMod;
  let handler: (u: URL) => unknown; let calls: string[];
  const series = () => ({ candles: lwc.state.candles!, volume: lwc.state.volume! });
  const times = (s: { data: Array<{ time: number }> }) => s.data.map((d) => d.time);

  beforeEach(async () => {
    vi.resetModules();
    mountDom(); installWebSocket();
    document.documentElement.style.setProperty('--up-vol', 'rgb(0, 200, 0)');
    document.documentElement.style.setProperty('--down-vol', 'rgb(200, 0, 0)');
    handler = () => resp([cd(0), cd(1), cd(2)]);
    calls = installFetch((u) => handler(u));
    st = await import('../../web/src/state.ts');
    c = await import('../../web/src/chart.ts');
    feedMod = await import('../../web/src/feed.ts');
    c.initChart();
    feedMod.feed.connect(); ws = FakeWebSocket.last; ws.open();
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const live = (m: Record<string, unknown>) => ws.receive({ id: 'chart', i: KEY, tf: '1m', ...m });

  it('entrega velas e volumes alinhados no tempo (segundos UTC), com a cor do volume pela direção da vela', async () => {
    handler = () => resp([cd(0, { o: 4, c: 5 }), cd(1, { o: 5, c: 4 })]);
    await c.load(KEY, '1m');
    const { candles, volume } = series();
    expect(times(candles)).toEqual([T0 / 1000, T0 / 1000 + 60]);
    expect(candles.data[0]).toMatchObject({ open: 4, high: 4, low: 3.8, close: 5 });
    expect(times(volume)).toEqual(times(candles));
    expect(volume.data.map((v) => v['value'])).toEqual([10, 11]);
    expect(volume.data[0]!['color']).not.toEqual(volume.data[1]!['color']); // alta vs baixa
  });

  it('períodos em falta ficam como pontos vazios (sem valores) e nunca ocupam o lugar de uma vela', async () => {
    handler = () => resp([cd(0), cd(3)], { gaps: [{ from: T0 + MIN, to: T0 + 2 * MIN, missing: 2 }] });
    await c.load(KEY, '1m');
    const d = series().candles.data;
    expect(times({ data: d })).toEqual([0, 1, 2, 3].map((i) => T0 / 1000 + i * 60));
    expect(d.filter((x) => 'open' in x).map((x) => x.time)).toEqual([T0 / 1000, T0 / 1000 + 180]);
    expect(Object.keys(d[1]!)).toEqual(['time']);
  });

  it('precisão do eixo = maior nº de casas decimais dos preços recentes (3,895 → 3; 0,0048735 → 7)', async () => {
    handler = () => resp([cd(0, { o: 3.895, h: 3.9, l: 3.89, c: 3.895 })]);
    await c.load(KEY, '1m');
    expect(st.ui.pricePrec).toBe(3);
    handler = () => resp([cd(0, { o: 0.0048735, h: 0.005, l: 0.0048, c: 0.0048735 })]);
    await c.load(KEY, '1m');
    expect(st.ui.pricePrec).toBe(7);
  });

  it('a legenda mostra abertura, máx, mín, fecho, variação e volume da vela', async () => {
    handler = () => resp([cd(0, { o: 100, h: 110, l: 95, c: 105, v: 7.5 })]);
    await c.load(KEY, '1m');
    const t = document.getElementById('legend')!.textContent!;
    expect(t).toMatch(/A100M110m95F105/); // abertura, máximo, mínimo, fecho (sem casas inventadas: os preços não as têm)
    expect(t).toContain('+5,00%');
    expect(t).toContain('7,5000');
    expect(t).toContain('NEAR');
  });

  it('vela nova acrescenta; a mesma vela substitui; reconciliação de vela anterior atualiza no sítio', async () => {
    await c.load(KEY, '1m');
    live({ type: 'candle', candle: cd(3), isNewBar: true });
    expect(series().candles.data).toHaveLength(4);
    live({ type: 'candle', candle: cd(3, { c: 9 }), isNewBar: false });
    expect(series().candles.data).toHaveLength(4);
    expect(series().candles.data.at(-1)!['close']).toBe(9);
    live({ type: 'candles', reason: 'reconcile', candles: [cd(1, { c: 7.77, r: true })] });
    expect(series().candles.data).toHaveLength(4);
    expect(series().candles.data[1]!['close']).toBe(7.77);
    expect(series().volume.data).toHaveLength(4);
  });

  it('uma vela anterior ao início dos dados carregados é ignorada sem rebentar nem parar o lote', async () => {
    await c.load(KEY, '1m');
    const errs = vi.spyOn(console, 'warn').mockImplementation(() => {});
    live({ type: 'candles', reason: 'backfill', candles: [cd(-5), cd(3)] });
    expect(series().candles.data).toHaveLength(4); // a vela -5 não entrou; a 3 entrou
    errs.mockRestore();
  });

  it('o preço do cabeçalho só é emitido quando o fecho muda', async () => {
    await c.load(KEY, '1m');
    const prices: number[] = [];
    (await import('../../web/src/state.ts')).events.on('price', (p) => prices.push((p as { last: number }).last));
    live({ type: 'candle', candle: cd(2), isNewBar: false });                    // mesmo fecho que o último carregado
    live({ type: 'candle', candle: cd(2, { c: 4.5 }), isNewBar: false });
    live({ type: 'candle', candle: cd(2, { c: 4.5 }), isNewBar: false });
    expect(prices).toEqual([4.5]);
  });

  it('trocar de ativo: a resposta atrasada do anterior é ignorada e as velas do anterior que chegam tarde também', async () => {
    const slow = deferred<unknown>();
    const first = c.load(KEY, '1m');
    handler = () => slow.promise; // não deveria ser usada; a 1.ª chamada já usou o handler antigo
    await first;
    // 2.ª e 3.ª cargas em corrida: a primeira resolve depois da segunda
    const gate = deferred<unknown>(); const queue = [gate.promise, Promise.resolve(resp([cd(10, { o: 77_000, h: 77_100, l: 76_900, c: 77_050 })]))];
    handler = () => queue.shift()!;
    const a = c.load('binance:spot:AAA/USDT', '1m'); const b = c.load('binance:spot:BTC/USDT', '1m');
    await b;
    gate.resolve(resp([cd(20, { o: 1, h: 1, l: 1, c: 1 })]));
    expect(await a).toBeNull();
    expect(series().candles.data).toHaveLength(1);
    expect(series().candles.data[0]!['close']).toBe(77_050);
    // uma vela do instrumento anterior com o mesmo id de subscrição é descartada pelo cliente WS
    ws.receive({ id: 'chart', i: 'binance:spot:AAA/USDT', tf: '1m', type: 'candle', candle: cd(11, { c: 1 }), isNewBar: true });
    expect(series().candles.data).toHaveLength(1);
  });

  it('erro da API: mostra o estado de erro e não deixa dados do ativo anterior no gráfico', async () => {
    await c.load(KEY, '1m');
    handler = () => { throw new HttpErr(502, 'exchange em baixo'); };
    const states: string[] = [];
    st.events.on('chart-state', (s) => states.push((s as { state: string }).state));
    expect(await c.load('binance:spot:ETH/USDT', '1m')).toBeNull();
    expect(states).toEqual(['loading', 'error']);
    expect(series().candles.data).toHaveLength(0);
  });

  it('histórico anterior: junta sem duplicar, ordena e mantém a posição visível', async () => {
    handler = (u) => (u.searchParams.has('before')
      ? resp([cd(-2), cd(-1), cd(0)], { hasMore: false }) // repete a vela 0 de propósito (sobreposição)
      : resp([cd(0), cd(1), cd(2)], { hasMore: true }));
    await c.load(KEY, '1m');
    await tick(120); // a deteção de "intervalo pronto" espera por 2 frames
    lwc.state.range = { from: 5, to: 20 };
    lwc.state.rangeCb!({ from: 5, to: 20 });
    const loaded = () => times(series().candles);
    await vi.waitFor(() => expect(loaded()).toHaveLength(5));
    expect(loaded()).toEqual([-2, -1, 0, 1, 2].map((i) => T0 / 1000 + i * 60));
    expect(lwc.state.range!.from).toBe(5 + 2); // deslocada pelas 2 velas acrescentadas à esquerda
    expect(calls.some((x) => x.includes(`before=${T0}`))).toBe(true);
  });

  it('a cauda é pedida de novo quando a recolha fica live e corrige o que faltou entre o histórico e a ligação', async () => {
    handler = (u) => (u.searchParams.get('limit') === '5'
      ? resp([cd(1), cd(2, { c: 6 }), cd(3, { c: 6.5, s: 'f', r: false })])  // o que aconteceu entretanto
      : resp([cd(0), cd(1), cd(2)]));
    await c.load(KEY, '1m');
    expect(series().candles.data.at(-1)!['close']).toBe(cd(2).c);
    live({ type: 'subscribed', status: { state: 'connecting' } });
    await tick(5);
    expect(calls.filter((x) => x.includes('limit=5'))).toHaveLength(0); // ainda não está live
    live({ type: 'status', status: { state: 'live' } });
    await vi.waitFor(() => expect(series().candles.data).toHaveLength(4));
    expect(series().candles.data[2]!['close']).toBe(6);
    expect(series().candles.data[3]!['close']).toBe(6.5);
    live({ type: 'status', status: { state: 'live' } }); // só uma vez por carga
    await tick(10);
    expect(calls.filter((x) => x.includes('limit=5'))).toHaveLength(1);
  });
});
