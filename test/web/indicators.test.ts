import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAll, supertrend, type Bar, type SupertrendOut } from '../../src/indicators/index.ts';
import { fakeChart, FakeSeries, registry, type FakeMarkers } from './lwc-fake.ts';
import { mountDom } from './helpers.ts';

vi.mock('lightweight-charts', async () => (await import('./lwc-fake.ts')).lwcMock);

const ALL: Bar[] = (JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'supertrend.json'), 'utf8')) as Record<string, { bars: Bar[] }>)['BTCUSDT_1h']!.bars;
const BARS = ALL.slice(0, 220);
const dto = (b: Bar) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, s: 'c' as const, r: true, src: 'rest' });

type Host = typeof import('../../web/src/indicators.ts');
type View = typeof import('../../web/src/ind-supertrend.ts');
type State = typeof import('../../web/src/state.ts');

describe('indicadores no gráfico (host + vista do Supertrend)', () => {
  let host: Host; let st: State; let candles: FakeSeries;
  const $ = (id: string) => document.getElementById(id)!;
  const lines = () => registry.series.filter((s) => s.kind === 'line');
  const up = () => lines()[0]!; const dn = () => lines()[1]!;
  const expected = (bars: Bar[] = BARS, over = {}) => computeAll(supertrend, supertrend.normalize(over), bars);
  const toggle = (id = 'supertrend') => document.querySelector<HTMLElement>(`#ind-list [data-ind="${id}"] [data-toggle]`)!.click();
  const open = () => $('btn-ind').click();

  async function boot(saved?: unknown) {
    vi.resetModules();
    mountDom();
    if (saved) localStorage.setItem('ctl.ui.v2', JSON.stringify(saved));
    host = await import('../../web/src/indicators.ts');
    st = await import('../../web/src/state.ts');
    registry.series = []; registry.markers = [];
    candles = fakeChart.addSeries('candles') as unknown as FakeSeries;
    host.initIndicators(fakeChart as never, candles as never, () => BARS, () => ({ key: 'binance:spot:BTC/USDT', timeframe: '1h' }));
  }
  beforeEach(() => boot());
  afterEach(() => { vi.unstubAllGlobals(); });

  it('desligado por omissão: nenhuma série é criada; o painel lista o Supertrend', () => {
    expect(lines()).toHaveLength(0);
    expect(host.activeIds()).toEqual([]);
    open();
    expect($('ind-list').textContent).toContain('Supertrend');
    expect(document.querySelector('#ind-list [data-toggle]')!.getAttribute('aria-checked')).toBe('false');
  });

  it('ligar cria as duas linhas com os valores do motor (linha só na tendência respetiva) e guarda a escolha', () => {
    open(); toggle();
    expect(lines()).toHaveLength(2);
    const exp = expected();
    expect(up().data).toHaveLength(BARS.length);
    up().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === 1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); else expect('value' in p).toBe(false); });
    dn().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === -1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); else expect('value' in p).toBe(false); });
    expect(up().data.map((p) => p.time)).toEqual(BARS.map((b) => b.t / 1000));
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.indicators.supertrend.on).toBe(true);
    expect(candles.primitives).toHaveLength(1); // realce da tendência
  });

  it('desligar remove séries, marcadores e realce; ligar de novo repõe', () => {
    open(); toggle();
    const [a, b] = [up(), dn()];
    toggle();
    expect(a.removed && b.removed).toBe(true);
    expect(registry.markers.every((m) => m.detached)).toBe(true);
    expect(candles.primitives).toHaveLength(0);
    expect(host.activeIds()).toEqual([]);
    toggle();
    expect(host.activeIds()).toEqual(['supertrend']);
    expect(lines().filter((s) => !s.removed)).toHaveLength(2);
  });

  it('a escolha ligada e os parâmetros sobrevivem a recarregar a página', async () => {
    open(); toggle();
    await boot(JSON.parse(localStorage.getItem('ctl.ui.v2')!));
    expect(host.activeIds()).toEqual(['supertrend']);
    expect(lines()).toHaveLength(2);
  });

  it('sinais: um círculo por viragem na linha respetiva e etiquetas Buy/Sell nas velas (só com "Mostrar sinais")', () => {
    open(); toggle();
    const exp = expected();
    const buys = exp.filter((o) => o.buy).length; const sells = exp.filter((o) => o.sell).length;
    expect(buys + sells).toBeGreaterThan(2);
    const bySeries = (s: FakeSeries): FakeMarkers => registry.markers.find((m) => m.series === s)!;
    expect(bySeries(up()).markers).toHaveLength(buys);
    expect(bySeries(dn()).markers).toHaveLength(sells);
    const labels = bySeries(candles);
    expect(labels.markers.filter((m) => m.text === 'Buy')).toHaveLength(buys);
    expect(labels.markers.filter((m) => m.text === 'Sell')).toHaveLength(sells);
    expect(labels.markers.every((m, i, a) => i === 0 || m.time >= a[i - 1]!.time)).toBe(true);
    // desligar os sinais mantém os círculos mas tira as etiquetas
    document.querySelector<HTMLElement>('[data-gear]')!.click();
    document.querySelector<HTMLElement>('[data-param="showSignals"]')!.click();
    expect(registry.markers.find((m) => m.series === candles && !m.detached)!.markers).toHaveLength(0);
    expect(registry.markers.find((m) => m.series === up() && !m.detached)!.markers).toHaveLength(buys);
  });

  it('tempo real: a vela em formação atualiza só o último ponto; vela nova acrescenta; vela antiga corrigida recalcula tudo', () => {
    open(); toggle();
    const base = up().setDataCalls;
    const last = BARS.at(-1)!;
    host.onCandle(dto({ ...last, c: last.c * 1.002, h: Math.max(last.h, last.c * 1.002) }));
    expect(up().setDataCalls).toBe(base);                   // sem recalcular a série inteira
    expect(up().updates.length).toBeGreaterThan(0);
    expect(up().data).toHaveLength(BARS.length);
    const next = ALL[BARS.length]!;
    host.onCandle(dto(next));
    expect(up().data).toHaveLength(BARS.length + 1);
    expect(up().data.at(-1)!.time).toBe(next.t / 1000);
    expect(up().setDataCalls).toBe(base);
    const k = 100;
    host.onCandle(dto({ ...BARS[k]!, c: BARS[k]!.c * 1.05, h: BARS[k]!.h * 1.06 }));
    expect(up().setDataCalls).toBe(base + 1);               // reconciliação de vela antiga: recalcular
    host.onCandle(dto(BARS[k]!));
    const exp = expected([...BARS, next]);
    up().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === 1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); });
  });

  it('a série ao vivo é sempre igual ao cálculo completo (todas as velas em sequência)', () => {
    open(); toggle();
    for (const b of ALL.slice(BARS.length, BARS.length + 60)) { host.onCandle(dto({ ...b, c: b.o })); host.onCandle(dto(b)); }
    const exp: SupertrendOut[] = expected(ALL.slice(0, BARS.length + 60));
    expect(up().data).toHaveLength(BARS.length + 60);
    up().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === 1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); else expect('value' in p).toBe(false); });
    dn().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === -1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); else expect('value' in p).toBe(false); });
  });

  it('parâmetros: alterar o período recalcula já, é guardado, e valores inválidos são corrigidos', () => {
    open(); toggle();
    document.querySelector<HTMLElement>('[data-gear]')!.click();
    const input = document.querySelector<HTMLInputElement>('input[data-param="period"]')!;
    input.value = '21'; input.dispatchEvent(new Event('change', { bubbles: true }));
    const exp = expected(BARS, { period: 21 });
    const v = up().data.find((p, i) => exp[i]!.trend === 1 && exp[i]!.line !== null && i > 60)!;
    expect(v.value).toBeCloseTo(exp[up().data.indexOf(v)]!.line!, 9);
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.indicators.supertrend.params).toMatchObject({ period: 21, multiplier: 3 });
    const input2 = document.querySelector<HTMLInputElement>('input[data-param="period"]')!;
    input2.value = '0'; input2.dispatchEvent(new Event('change', { bubbles: true }));
    expect(document.querySelector<HTMLInputElement>('input[data-param="period"]')!.value).toBe('1');
    document.querySelector<HTMLElement>('[data-reset]')!.click();
    expect(document.querySelector<HTMLInputElement>('input[data-param="period"]')!.value).toBe('10');
  });

  it('mudar a fonte e o método do ATR também recalcula', () => {
    open(); toggle();
    document.querySelector<HTMLElement>('[data-gear]')!.click();
    const sel = document.querySelector<HTMLSelectElement>('select[data-param="source"]')!;
    sel.value = 'close'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector<HTMLElement>('[data-param="rmaAtr"]')!.click();
    const exp = expected(BARS, { source: 'close', rmaAtr: false });
    up().data.forEach((p, i) => { const o = exp[i]!; if (o.trend === 1 && o.line !== null) expect(p.value).toBeCloseTo(o.line, 9); else expect('value' in p).toBe(false); });
  });

  it('o painel não fecha ao ligar/desligar (o painel redesenha-se) mas fecha com clique fora e com Escape', () => {
    open();
    expect(($('ind-pop') as HTMLElement).hidden).toBe(false);
    toggle();
    expect(($('ind-pop') as HTMLElement).hidden).toBe(false);
    document.body.click();
    expect(($('ind-pop') as HTMLElement).hidden).toBe(true);
    open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(($('ind-pop') as HTMLElement).hidden).toBe(true);
    expect($('btn-ind').getAttribute('aria-expanded')).toBe('false');
  });

  it('legenda: valor e direção na vela pedida (ou na última)', () => {
    open(); toggle();
    const exp = expected();
    const i = 150; const h = host.legendAt(BARS[i]!.t);
    expect(h).toContain('Supertrend (10, 3)');
    expect(h).toContain(exp[i]!.trend === 1 ? 'alta' : 'baixa');
    expect(host.legendAt(undefined)).toContain(exp.at(-1)!.trend === 1 ? 'alta' : 'baixa');
    expect(host.legendAt(0)).toContain('Supertrend'); // tempo desconhecido: cai na última, sem rebentar
    toggle();
    expect(host.legendAt(BARS[i]!.t)).toBe('');
  });

  it('trocar de instrumento (setBars vazio e depois novas velas) limpa e recalcula', () => {
    open(); toggle();
    host.resetBars();
    expect(up().data).toHaveLength(0);
    host.setBars(BARS.slice(0, 50));
    expect(up().data).toHaveLength(50);
    expect(dn().data).toHaveLength(50);
  });
});

describe('realce da tendência: troços', () => {
  it('um troço por tendência contínua; a falta de linha (aquecimento) corta', async () => {
    const { fillSegments } = (await import('../../web/src/ind-supertrend.ts')) as View;
    const pt = (time: number, line: number | null, trend: 1 | -1) => ({ time, mid: 10, line, trend });
    expect(fillSegments([pt(1, null, 1), pt(2, null, 1), pt(3, 9, 1), pt(4, 9, 1), pt(5, 11, -1), pt(6, 11, -1), pt(7, 9, 1)])).toEqual([
      { trend: 1, from: 2, to: 3 }, { trend: -1, from: 4, to: 5 }, { trend: 1, from: 6, to: 6 },
    ]);
    expect(fillSegments([])).toEqual([]);
  });
});
