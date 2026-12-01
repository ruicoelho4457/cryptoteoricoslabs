import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAll, utbot, type Bar, type UtBotOut } from '../../src/indicators/index.ts';
import { fakeChart, registry, type FakeSeries } from './lwc-fake.ts';
import { FakeWebSocket, installFetch, installWebSocket, mountDom } from './helpers.ts';

vi.mock('lightweight-charts', async () => (await import('./lwc-fake.ts')).lwcMock);

const BARS: Bar[] = (JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'utbot.json'), 'utf8')) as Record<string, { bars: Bar[] }>)['BTCUSDT_1h']!.bars.slice(0, 220);
const KEY = 'binance:spot:BTC/USDT';
const GREEN = '#4CAF50'; const RED = '#FF5252';
const dto = (b: Bar, s: 'c' | 'f' = 'c') => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, s, r: true, src: 'rest' });
const inst = { key: KEY, exchange: 'binance', marketType: 'spot', contractType: 'spot', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', volumeUnit: 'base' };
const expected = (bars: Bar[] = BARS, over = {}): UtBotOut[] => computeAll(utbot, utbot.normalize(over), bars);

type Chart = typeof import('../../web/src/chart.ts');
type Host = typeof import('../../web/src/indicators.ts');

describe('UT Bot no gráfico: cor das velas, etiquetas e stop', () => {
  let chart: Chart; let host: Host; let ws: { open(): void; receive(m: unknown): void };
  const candles = () => registry.series.find((s) => s.kind === 'candles')!;
  const data = () => candles().data as Array<{ time: number; open?: number; color?: string; borderColor?: string; wickColor?: string }>;
  const colors = () => data().filter((d) => 'open' in d).map((d) => d.color ?? null);
  const expectedColors = (o: UtBotOut[]) => o.map((x) => (x.barBuy ? GREEN : x.barSell ? RED : null));
  const $ = (id: string) => document.getElementById(id)!;
  const toggle = () => document.querySelector<HTMLElement>('#ind-list [data-ind="utbot"] [data-toggle]')!.click();
  const param = (k: string) => document.querySelector<HTMLElement>(`#ind-list [data-ind="utbot"] [data-param="${k}"]`)!;

  async function boot(saved: unknown = { settings: { indicators: { utbot: { on: true, params: {} } } } }) {
    vi.resetModules(); mountDom(); installWebSocket();
    document.documentElement.style.setProperty('--up-vol', '#0a0'); document.documentElement.style.setProperty('--down-vol', '#a00');
    if (saved) localStorage.setItem('ctl.ui.v2', JSON.stringify(saved));
    installFetch((u) => (u.pathname === '/api/candles' ? { instrument: inst, timeframe: '1h', hasMore: false, gaps: [], source: { exchange: 'B', history: 'REST', live: 'WS', marketsSource: 'rest' }, candles: [...BARS.slice(0, -1).map((b) => dto(b)), dto(BARS.at(-1)!, 'f')] } : {}));
    registry.series = []; registry.markers = [];
    host = await import('../../web/src/indicators.ts');
    chart = await import('../../web/src/chart.ts');
    chart.initChart();
    const { feed } = await import('../../web/src/feed.ts'); feed.connect();
    ws = FakeWebSocket.last; ws.open();
    await chart.load(KEY, '1h');
  }
  beforeEach(() => boot());
  afterEach(() => { vi.unstubAllGlobals(); });

  it('com o indicador ligado, cada vela traz a cor do script (verde acima do stop, vermelha abaixo); sem cor durante o aquecimento', () => {
    const exp = expected();
    expect(colors()).toEqual(expectedColors(exp));
    expect(colors().filter((c) => c === GREEN).length).toBeGreaterThan(20); expect(colors().filter((c) => c === RED).length).toBeGreaterThan(20);
    expect(colors()[0]).toBeNull();                        // sem ATR ainda: cor normal
    const d = data().find((x) => x.color)!; expect(d.borderColor).toBe(d.color); expect(d.wickColor).toBe(d.color);
  });

  it('as etiquetas Buy/Sell correspondem aos sinais do motor', () => {
    const exp = expected();
    const prim = candles().primitives.find((p) => 'signals' in p) as unknown as { signals: Array<{ side: string; time: number }> };
    expect(prim.signals.filter((s) => s.side === 'buy')).toHaveLength(exp.filter((o) => o.buy).length);
    expect(prim.signals.filter((s) => s.side === 'sell')).toHaveLength(exp.filter((o) => o.sell).length);
    expect(prim.signals.length).toBeGreaterThan(5);
  });

  it('desligado, as velas ficam com as cores normais (sem cor por vela)', async () => {
    await boot(null);
    expect(colors().every((c) => c === null)).toBe(true);
    $('btn-ind').click(); toggle();
    expect(colors()).toEqual(expectedColors(expected()));    // ligar pinta
    expect(candles().primitives.some((p) => 'signals' in p)).toBe(true);
    toggle();
    expect(colors().every((c) => c === null)).toBe(true);    // desligar repõe
    expect(candles().primitives.some((p) => 'signals' in p)).toBe(false); // e tira as etiquetas
  });

  it('"Colorir as velas" desligado tira as cores mas mantém as etiquetas', () => {
    $('btn-ind').click();
    document.querySelector<HTMLElement>('#ind-list [data-ind="utbot"] [data-gear]')!.click();
    param('colorBars').click();
    expect(colors().every((c) => c === null)).toBe(true);
    const prim = candles().primitives.find((p) => 'signals' in p) as unknown as { signals: unknown[] };
    expect(prim.signals.length).toBeGreaterThan(5);
    param('colorBars').click();
    expect(colors()).toEqual(expectedColors(expected()));
  });

  it('mudar os parâmetros repinta com o cálculo novo', () => {
    $('btn-ind').click();
    document.querySelector<HTMLElement>('#ind-list [data-ind="utbot"] [data-gear]')!.click();
    const input = param('keyValue') as HTMLInputElement; input.value = '3'; input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(colors()).toEqual(expectedColors(expected(BARS, { keyValue: 3 })));
    const ha = param('heikinAshi'); ha.click();
    expect(colors()).toEqual(expectedColors(expected(BARS, { keyValue: 3, heikinAshi: true })));
  });

  it('tempo real: a vela em formação muda de cor quando o fecho cruza o stop; uma vela antiga corrigida repinta tudo', () => {
    const exp = expected(); const last = BARS.at(-1)!;
    const stop = exp.at(-1)!.stop!;
    // fecho muito acima e depois muito abaixo do stop
    ws.receive({ id: 'chart', i: KEY, tf: '1h', type: 'candle', candle: dto({ ...last, c: stop * 1.5, h: stop * 1.6 }, 'f'), isNewBar: false });
    expect(data().at(-1)!.color).toBe(GREEN);
    ws.receive({ id: 'chart', i: KEY, tf: '1h', type: 'candle', candle: dto({ ...last, c: stop * 0.5, l: stop * 0.4 }, 'f'), isNewBar: false });
    expect(data().at(-1)!.color).toBe(RED);
    // reconciliação de uma vela antiga com valores muito diferentes: as cores seguintes mudam
    const k = 100; const altered = { ...BARS[k]!, c: BARS[k]!.c * 1.2, h: BARS[k]!.h * 1.25 };
    ws.receive({ id: 'chart', i: KEY, tf: '1h', type: 'candles', reason: 'reconcile', candles: [dto(altered)] });
    const bars2 = BARS.map((b, i) => (i === k ? altered : i === BARS.length - 1 ? { ...last, c: stop * 0.5, l: stop * 0.4 } : b));
    expect(colors()).toEqual(expectedColors(expected(bars2)));
  });

  it('legenda do indicador e stop opcional (só existe se a opção estiver ligada)', () => {
    expect(host.legendAt(undefined)).toContain('UT Bot (1, 10)');
    expect(registry.series.filter((s) => s.kind === 'line')).toHaveLength(0);
    $('btn-ind').click();
    document.querySelector<HTMLElement>('#ind-list [data-ind="utbot"] [data-gear]')!.click();
    param('showStop').click();
    const line = registry.series.find((s) => s.kind === 'line' && !s.removed)!;
    const exp = expected();
    expect(line.data).toHaveLength(BARS.length);
    line.data.forEach((p, i) => { const o = exp[i]!; if (o.stop === null) expect('value' in p).toBe(false); else expect(p.value).toBeCloseTo(o.stop, 9); });
    param('showStop').click();
    expect(line.removed).toBe(true);
  });
});
