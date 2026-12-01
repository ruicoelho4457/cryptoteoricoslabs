import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandleDto, FlowResponse } from '../../web/src/api.ts';
import { HttpErr, installFetch, mountDom } from './helpers.ts';

const MIN = 60_000;
const T0 = 1_700_000_040_000;
const N = 400;
const KEY = 'binance:spot:BTC/USDT';
const cols = ['t', 'volume', 'buy', 'sell', 'delta', 'cvd', 'liqBuy', 'liqSell', 'liqDelta', 'forming'];
const support = (over: Partial<FlowResponse['support']> = {}): FlowResponse['support'] => ({ delta: 'binance-klines', liquidations: false, kind: 'quote', unit: 'USDT', notes: [], ...over });

/** Resposta do servidor para as velas de 1 min em [from, to]: delta = (i % 5) − 2 (valores simples de verificar à mão). */
function flowFor(url: URL, over: Partial<FlowResponse> = {}): FlowResponse {
  const from = Number(url.searchParams.get('from')); const to = Number(url.searchParams.get('to'));
  const rows: Array<Array<number | null>> = [];
  for (let t = from; t <= to; t += MIN) { const i = (t - T0) / MIN; const delta = (i % 5) - 2; rows.push([t, 100, 50 + delta / 2, 50 - delta / 2, delta, null, null, null, null, i === N - 1 ? 1 : 0]); }
  return { instrument: KEY, timeframe: '1m', unit: 'USDT', support: support(), recording: { trades: false, liquidations: false }, columns: cols, rows, ...over };
}

function fakeChart(range: { from: number; to: number }) {
  const st = { range, step: 50, spacing: [] as number[], scrolled: false, rangeCb: null as null | (() => void), crosshair: null as null | ((p: { time?: number }) => void) };
  const chart = {
    timeScale: () => ({ subscribeVisibleLogicalRangeChange: (cb: () => void) => { st.rangeCb = cb; }, getVisibleLogicalRange: () => st.range, logicalToCoordinate: (i: number) => i * st.step, applyOptions: (o: { barSpacing?: number }) => { if (o.barSpacing) st.spacing.push(o.barSpacing); }, scrollToRealTime: () => { st.scrolled = true; } }),
    priceScale: () => ({ width: () => 60 }),
    subscribeCrosshairMove: (cb: (p: { time?: number }) => void) => { st.crosshair = cb; },
  };
  return { chart, st };
}

async function setup(handler: (u: URL) => unknown = (u) => flowFor(u), range = { from: N - 60, to: N + 8 }, before?: () => Promise<void>) {
  const size = { n: N };
  vi.resetModules();
  mountDom();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  const calls = installFetch(handler);
  await before?.();
  const mod = await import('../../web/src/flow.ts');
  const { chart, st } = fakeChart(range);
  const candle = (t: number): CandleDto => ({ t, o: 1, h: 1, l: 1, c: 1, v: 5, s: 'c', r: true, src: 'x' });
  mod.initFlow({ chart: chart as never, count: () => size.n, timeAt: (i) => (i >= 0 && i < size.n ? T0 + i * MIN : null), candleAt: candle, ctx: () => ({ key: KEY, tf: '1m', inst: null }) });
  const flush = async (ms = 200) => { await vi.advanceTimersByTimeAsync(ms); };
  return { mod, calls, st, flush, size, chartApi: st };
}
const range = (u: string) => { const p = new URL(u, 'http://x').searchParams; return [(Number(p.get('from')) - T0) / MIN, (Number(p.get('to')) - T0) / MIN]; };

describe('painel de fluxo (frontend)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('ao carregar pede só as velas visíveis (mais margem) e junta as linhas; o CVD é recalculado sobre todas as velas carregadas', async () => {
    const { mod, calls, flush } = await setup();
    mod.flowOnData('loaded');
    await flush();
    expect(calls).toHaveLength(1);
    expect(range(calls[0]!)).toEqual([N - 60 - 80, N - 1]); // margem de 80 à esquerda; à direita limitado à última vela
    const bars = (window as never as { __flow: { bars: () => Map<number, { delta: number | null; cvd: number | null }> } }).__flow.bars();
    expect(bars.size).toBe(60 + 80); // 140 velas: margem + visíveis até à última
    const ts = [...bars.keys()].sort((a, b) => a - b);
    let acc = 0;
    for (const t of ts) { acc += bars.get(t)!.delta!; expect(bars.get(t)!.cvd).toBe(acc); }
  });

  it('arrastar para trás pede só o intervalo em falta à esquerda; a cauda tem a sua própria sondagem (últimas 3 velas)', async () => {
    const { mod, calls, st, flush } = await setup();
    mod.flowOnData('loaded'); await flush();
    st.range = { from: 100, to: 170 }; st.rangeCb!(); await flush();
    expect(calls).toHaveLength(2);
    const [a, b] = range(calls[1]!) as [number, number];
    expect(a).toBe(20); expect(Math.floor(b)).toBe(N - 60 - 80 - 1); // 100−80 .. início da cobertura anterior − 1 ms (nunca repete a vela já pedida)
    expect(b).toBeLessThan(N - 60 - 80);
    await flush(3000);
    expect(range(calls.at(-1)!)).toEqual([N - 3, N - 1]);
  });

  it('velas novas: volta a pedir desde a última vela já ASSENTE (as 3 últimas podem ter mudado), não desde a última em memória', async () => {
    const { mod, calls, st, size, flush } = await setup();
    mod.flowOnData('loaded'); await flush();
    size.n = N + 5; st.rangeCb!(); await flush(130);
    const last = calls.at(-1)!;
    expect(Math.floor(range(last)[0]!)).toBe(N - 4); // cobertura anterior terminava na vela N−4 (as últimas 3 são da sondagem da cauda)
    expect(range(last)[1]).toBe(N + 4);
  });

  it('erro da API: mostra a mensagem no cabeçalho, mantém os dados e recupera na sondagem seguinte', async () => {
    let fail = false;
    const { mod, calls, flush } = await setup((u) => { if (fail) throw new HttpErr(502, 'exchange indisponível'); return flowFor(u); });
    mod.flowOnData('loaded'); await flush();
    const f = (window as never as { __flow: { bars: () => Map<number, unknown> } }).__flow;
    const before = f.bars().size;
    fail = true; await flush(3000);
    expect(document.getElementById('flow-head')!.textContent).toContain('atualização falhou');
    expect(f.bars().size).toBe(before);
    fail = false; await flush(3000);
    expect(document.getElementById('flow-head')!.textContent).not.toContain('falhou');
    expect(calls.length).toBeGreaterThan(2);
  });

  it('se o primeiro pedido falha (API em baixo) tenta de novo sozinho, sem esperar que se mexa no gráfico', async () => {
    let n = 0;
    const { mod, flush } = await setup((u) => { if (n++ === 0) throw new HttpErr(502, 'em baixo'); return flowFor(u); });
    mod.flowOnData('loaded'); await flush();
    const f = (window as never as { __flow: { bars: () => Map<number, unknown> } }).__flow;
    expect(f.bars().size).toBe(0);
    await flush(3500);
    expect(f.bars().size).toBeGreaterThan(100);
  });

  it('mudar de instrumento descarta a resposta atrasada do anterior', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { mod, flush } = await setup(async (u) => { await gate; return flowFor(u); });
    mod.flowOnData('loaded'); await flush();
    mod.flowOnData('reset');
    release(); await flush();
    const f = (window as never as { __flow: { bars: () => Map<number, unknown> } }).__flow;
    expect(f.bars().size).toBe(0);
  });

  it('exchange sem Delta: o cabeçalho diz porquê (nunca uma linha vazia sem explicação)', async () => {
    const { mod, flush } = await setup((u) => flowFor(u, { support: support({ delta: null }) }));
    mod.flowOnData('loaded'); await flush();
    expect(document.getElementById('flow-head')!.textContent).toContain('sem Delta');
  });

  it('Volume: Binance usa o volume exato do servidor (cotação); sem Delta (ex.: Coinbase) usa o volume da própria vela — a linha nunca fica vazia', async () => {
    const a = await setup();
    a.mod.flowOnData('loaded'); await a.flush();
    expect(document.getElementById('flow-read')!.textContent).toMatch(/Vol 100 /); // volume do servidor (100)
    const b = await setup((u) => flowFor(u, { support: support({ delta: null }) }));
    b.mod.flowOnData('loaded'); await b.flush();
    expect(document.getElementById('flow-read')!.textContent).toMatch(/Vol 5 /); // volume da vela (5)
  });

  it('Delta gravado: indica se o gravador está ligado', async () => {
    const { mod, flush } = await setup((u) => flowFor(u, { support: support({ delta: 'recorded-trades' }), recording: { trades: true, liquidations: false } }));
    mod.flowOnData('loaded'); await flush();
    const head = document.getElementById('flow-head')!;
    expect(head.textContent).toContain('gravado');
    expect(head.querySelector('.fl-chip .fl-dot.ok')).toBeTruthy();
  });

  it('sem ligação do gravador o ponto fica de aviso (minutos em falta ficam em —)', async () => {
    const { mod, flush } = await setup((u) => flowFor(u, { support: support({ delta: 'recorded-trades' }), recording: { trades: false, liquidations: false } }));
    mod.flowOnData('loaded'); await flush();
    expect(document.getElementById('flow-head')!.querySelector('.fl-chip .fl-dot.warn')).toBeTruthy();
  });

  it('o histograma de volume do gráfico fica escondido enquanto a linha Volume do painel está visível — com zoom grande ou pequeno', async () => {
    const seen: boolean[] = [];
    let state!: typeof import('../../web/src/state.ts');
    const { mod, st, flush } = await setup(undefined, undefined, async () => { state = await import('../../web/src/state.ts'); state.events.on('flow-volume', (h) => seen.push(h === true)); });
    mod.flowOnData('loaded'); await flush();
    expect(seen).toEqual([true]);
    st.step = 8; st.rangeCb!(); await flush();         // zoom pequeno: continua escondido
    expect(seen).toEqual([true]);
    document.getElementById('btn-flow')!.click();      // painel desligado → o histograma volta
    expect(seen).toEqual([true, false]);
    document.getElementById('btn-flow')!.click();
    state.settings.flow = { ...state.settings.flow, volume: false }; st.rangeCb!(); await flush(); // linha Volume desligada → volta
    expect(seen.at(-1)).toBe(false);
  });

  it('com zoom pequeno o cabeçalho oferece «ver valores», que aumenta o espaçamento das velas', async () => {
    const { mod, flush, chartApi } = await setup();
    mod.flowOnData('loaded'); await flush();
    (document.getElementById('flow-zoom') as HTMLButtonElement).click();
    expect(chartApi.spacing.at(-1)).toBeGreaterThanOrEqual(50);
    expect(chartApi.scrolled).toBe(true);
  });

  it('as linhas e o painel desligam-se e a escolha fica guardada', async () => {
    const { mod, flush } = await setup();
    mod.flowOnData('loaded'); await flush();
    const panel = document.getElementById('flow-panel')!;
    expect(panel.hidden).toBe(false);
    document.getElementById('btn-flow')!.click();
    expect(panel.hidden).toBe(true);
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.flow.on).toBe(false);
  });
});
