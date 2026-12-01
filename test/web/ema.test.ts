import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAll, ema, type Bar, type EmaParams } from '../../src/indicators/index.ts';
import { fakeChart, registry, type FakeSeries } from './lwc-fake.ts';
import { mountDom } from './helpers.ts';

vi.mock('lightweight-charts', async () => (await import('./lwc-fake.ts')).lwcMock);

const ALL: Bar[] = (JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'ema.json'), 'utf8')) as Record<string, { bars: Bar[] }>)['BTCUSDT_1h']!.bars;
const BARS = ALL.slice(0, 300);
const dto = (b: Bar, s: 'c' | 'f' = 'c') => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, s, r: true, src: 'rest' });
const COLORS = ['#FF5252', '#FF9800', '#00BCD4', '#2196F3', '#9C27B0', '#4CAF50'];

type Host = typeof import('../../web/src/indicators.ts');

describe('EMA no gráfico', () => {
  let host: Host; let candles: FakeSeries; let history: ReturnType<typeof vi.fn>;
  const $ = (id: string) => document.getElementById(id)!;
  const lines = () => registry.series.filter((s) => s.kind === 'line' && !s.removed);
  const exp = (over: Record<string, unknown> = {}, bars: Bar[] = BARS) => computeAll(ema, ema.normalize(over), bars);
  const toggle = () => document.querySelector<HTMLElement>('#ind-list [data-ind="ema"] [data-toggle]')!.click();
  const gear = () => document.querySelector<HTMLElement>('#ind-list [data-ind="ema"] [data-gear]')!.click();
  const field = (k: string) => document.querySelector<HTMLElement>(`#ind-list [data-ind="ema"] [data-param="${k}"]`)!;
  const setNum = (k: string, v: string) => { const i = field(k) as HTMLInputElement; i.value = v; i.dispatchEvent(new Event('change', { bubbles: true })); };

  async function boot(saved?: unknown) {
    vi.resetModules(); mountDom();
    if (saved) localStorage.setItem('ctl.ui.v2', JSON.stringify(saved));
    history = vi.fn(async () => {});
    host = await import('../../web/src/indicators.ts');
    registry.series = []; registry.markers = [];
    candles = fakeChart.addSeries('candles') as unknown as FakeSeries;
    host.initIndicators(fakeChart as never, candles as never, () => BARS, () => ({ key: 'binance:spot:BTC/USDT', timeframe: '1h' }), history as never);
  }
  beforeEach(() => boot());
  afterEach(() => { vi.unstubAllGlobals(); });

  it('o painel lista as 6 linhas com período e "Mostrar", pelos valores do script (20/50/100/200)', () => {
    $('btn-ind').click(); gear();
    const row = document.querySelector('#ind-list [data-ind="ema"]')!;
    expect([...row.querySelectorAll('.ind-grp')].map((g) => g.textContent)).toEqual(['Linha 1', 'Linha 2', 'Linha 3', 'Linha 4', 'Linha 5', 'Linha 6']);
    expect(['p1', 'p2', 'p3', 'p4'].map((k) => (field(k) as HTMLInputElement).value)).toEqual(['20', '50', '100', '200']);
    expect(['s1', 's2', 's3', 's4', 's5', 's6'].map((k) => field(k).getAttribute('aria-checked'))).toEqual(['true', 'true', 'true', 'true', 'false', 'false']);
  });

  it('ligar cria 4 linhas (cores do Pine) com os valores do motor; desligar remove-as', () => {
    $('btn-ind').click(); toggle();
    expect(lines()).toHaveLength(4);
    const e = exp();
    lines().forEach((s, k) => {
      expect(s.options['color']).toBe(COLORS[k]);
      expect(s.data).toHaveLength(BARS.length);
      s.data.forEach((p, i) => expect(p.value).toBeCloseTo(e[i]!.v[k]!, 9));
      expect(s.data.map((p) => p.time)).toEqual(BARS.map((b) => b.t / 1000));
    });
    const all = [...lines()];
    toggle();
    expect(all.every((s) => s.removed)).toBe(true);
    expect(host.legendAt(undefined)).toBe('');
  });

  it('mudar o período recalcula; esconder/mostrar linhas cria/remove séries; as linhas extra aparecem com as cores 5 e 6', () => {
    $('btn-ind').click(); toggle(); gear();
    setNum('p1', '9');
    const e1 = exp({ p1: 9 });
    expect(lines()[0]!.data.at(-1)!.value).toBeCloseTo(e1.at(-1)!.v[0]!, 9);
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.indicators.ema.params).toMatchObject({ p1: 9 });
    field('s2').click();                                    // esconde a linha 2
    expect(lines()).toHaveLength(3);
    field('s5').click(); field('s6').click();               // mostra as extra
    expect(lines()).toHaveLength(5);
    expect(lines().map((s) => s.options['color'])).toEqual([COLORS[0], COLORS[2], COLORS[3], COLORS[4], COLORS[5]]);
    setNum('p5', '144');
    const e2 = exp({ p1: 9, s2: false, s5: true, p5: 144, s6: true });
    expect(lines().at(-2)!.data.at(-1)!.value).toBeCloseTo(e2.at(-1)!.v[4]!, 9);
    expect(lines().at(-1)!.data.at(-1)!.value).toBeCloseTo(e2.at(-1)!.v[5]!, 9);
  });

  it('valores inválidos são corrigidos (período 0 → 1; 5000 → 1000) e o painel mostra o valor corrigido', () => {
    $('btn-ind').click(); toggle(); gear();
    setNum('p1', '0');
    expect((field('p1') as HTMLInputElement).value).toBe('1');
    setNum('p2', '5000');
    expect((field('p2') as HTMLInputElement).value).toBe('1000');
  });

  it('tempo real: a vela em formação atualiza só o último ponto de cada linha; vela nova acrescenta; correção antiga recalcula', () => {
    $('btn-ind').click(); toggle();
    const base = lines().map((s) => s.setDataCalls);
    const last = BARS.at(-1)!;
    host.onCandle(dto({ ...last, c: last.c * 1.01 }, 'f'));
    expect(lines().map((s) => s.setDataCalls)).toEqual(base);
    expect(lines()[0]!.data.at(-1)!.value).toBeCloseTo(exp({}, [...BARS.slice(0, -1), { ...last, c: last.c * 1.01 }]).at(-1)!.v[0]!, 9);
    const next = ALL[BARS.length]!;
    host.onCandle(dto(next));
    expect(lines()[0]!.data).toHaveLength(BARS.length + 1);
    host.onCandle(dto({ ...BARS[100]!, c: BARS[100]!.c * 1.2 }));
    expect(lines()[0]!.setDataCalls).toBe(base[0]! + 1);
  });

  it('legenda com período e valor de cada linha visível, na vela pedida', () => {
    $('btn-ind').click(); toggle();
    const h = host.legendAt(BARS[150]!.t);
    expect(h).toContain('EMA 20'); expect(h).toContain('EMA 200'); expect(h).not.toContain('EMA 9');
    expect(h.match(/<b>/g)).toHaveLength(4);
    expect(h).toContain('#FF5252');
  });

  it('o histórico pedido cresce com o período maior e só conta linhas visíveis', () => {
    expect(host.wantedHistory()).toBe(0);
    $('btn-ind').click(); toggle();
    expect(host.wantedHistory()).toBe(1000);
    expect(history).toHaveBeenCalledWith(1000);
    gear(); setNum('p4', '500');
    expect(host.wantedHistory()).toBe(2500);
    expect(history).toHaveBeenLastCalledWith(2500);        // ao aumentar o período pede-se logo o histórico que falta (não só no próximo carregamento)
    field('s4').click();                                    // a de 500 deixa de contar
    expect(host.wantedHistory()).toBe(1000);
  });

  it('a escolha ligada e os períodos sobrevivem a recarregar a página', async () => {
    $('btn-ind').click(); toggle(); gear(); setNum('p1', '12');
    await boot(JSON.parse(localStorage.getItem('ctl.ui.v2')!));
    expect(host.activeIds()).toEqual(['ema']);
    expect(lines()).toHaveLength(4);
    expect(lines()[0]!.data.at(-1)!.value).toBeCloseTo(exp({ p1: 12 }).at(-1)!.v[0]!, 9);
  });
});
