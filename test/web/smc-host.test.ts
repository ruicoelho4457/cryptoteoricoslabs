import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bar } from '../../src/indicators/index.ts';
import { fakeChart, registry, type FakeSeries } from './lwc-fake.ts';
import { deferred, installFetch, mountDom, tick } from './helpers.ts';

vi.mock('lightweight-charts', async () => (await import('./lwc-fake.ts')).lwcMock);

interface Case { name: string; timeframe: string; bars: Bar[] }
const BARS = (JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'smc.json'), 'utf8')) as Case[]).find((c) => c.name.startsWith('BTC 1h · perfil Auto'))!.bars;
const dto = (b: Bar, s: 'c' | 'f' = 'c') => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, s, r: true, src: 'rest' });

type Host = typeof import('../../web/src/indicators.ts');

describe('SMC no gráfico (host + vista)', () => {
  let host: Host; let candles: FakeSeries; let calls: string[]; let tfCtx = '1h'; let keyCtx = 'binance:spot:BTC/USDT'; let gate: Promise<unknown> | null = null; let history: ReturnType<typeof vi.fn>;
  const $ = (id: string) => document.getElementById(id)!;
  const prim = () => candles.primitives[0] as unknown as { model: { lines: unknown[]; labels: Array<{ text: string }>; boxes: unknown[]; status: string } };
  const toggle = () => document.querySelector<HTMLElement>('#ind-list [data-ind="smc"] [data-toggle]')!.click();
  const candlesOf = (n: number, off = 0) => ({ candles: Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000_000 + i * 86_400_000, o: 1, h: 10 + i + off, l: 1 + i / 10, c: 2, v: 1, s: i === n - 1 ? 'f' : 'c', r: true, src: 'rest' })), instrument: {}, timeframe: '1d', hasMore: false, gaps: [], source: {} });

  async function boot(saved?: unknown) {
    vi.resetModules(); mountDom();
    if (saved) localStorage.setItem('ctl.ui.v2', JSON.stringify(saved));
    calls = installFetch(async (u) => {
      if (u.pathname === '/api/candles') { const tf = u.searchParams.get('timeframe'); if (tf === '1M') throw new Error('sem 1M'); const off = u.searchParams.get('instrument')!.includes('ETH') ? 1000 : 0; if (gate) await gate; return candlesOf(3, off); }
      return {};
    });
    history = vi.fn(async () => {});
    host = await import('../../web/src/indicators.ts');
    registry.series = []; registry.markers = [];
    candles = fakeChart.addSeries('candles') as unknown as FakeSeries;
    host.initIndicators(fakeChart as never, candles as never, () => BARS, () => ({ key: keyCtx, timeframe: tfCtx }), history as never);
  }
  beforeEach(async () => { tfCtx = '1h'; keyCtx = 'binance:spot:BTC/USDT'; gate = null; await boot(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('o painel lista o SMC com os parâmetros agrupados por secção', () => {
    $('btn-ind').click();
    const row = document.querySelector('#ind-list [data-ind="smc"]')!;
    expect(row.textContent).toContain('SMC (Smart Money Concepts)');
    row.querySelector<HTMLElement>('[data-gear]')!.click();
    const groups = [...row.querySelectorAll('.ind-grp')].map((g) => g.textContent);
    expect(groups).toEqual(['Perfil', 'Estrutura interna', 'Estrutura swing', 'Order blocks', 'EQH / EQL', 'Fair value gaps', 'Máximos e mínimos anteriores', 'Premium / Discount']);
    expect(row.querySelectorAll('.ind-f').length).toBeGreaterThan(30);
  });

  it('ligar desenha o modelo (linhas, caixas, etiquetas) e a legenda mostra perfil e tendência; desligar remove o desenho', () => {
    $('btn-ind').click(); toggle();
    expect(candles.primitives).toHaveLength(1);
    const m = prim().model;
    expect(m.lines.length).toBeGreaterThan(5); expect(m.labels.some((l) => l.text === 'CHoCH')).toBe(true);
    const legend = host.legendAt(undefined);
    expect(legend).toContain('SMC · 1h'); expect(legend).toContain('swing 30'); expect(legend).toMatch(/tendência swing: (alta|baixa)/);
    toggle();
    expect(candles.primitives).toHaveLength(0);
    expect(host.legendAt(undefined)).toBe('');
  });

  it('níveis do período anterior vêm de velas D/W/M da exchange (o mensal em falta não parte nada)', async () => {
    $('btn-ind').click(); toggle();
    await vi.waitFor(() => expect(prim().model.labels.some((l) => l.text === 'PDH')).toBe(true));
    const tfs = calls.filter((c) => c.startsWith('/api/candles')).map((c) => new URL(c, 'http://x').searchParams.get('timeframe')).sort();
    expect(tfs).toEqual(['1d', '1w']);                     // perfil 1h: diário e semanal
    expect(prim().model.labels.map((l) => l.text)).toEqual(expect.arrayContaining(['PDH', 'PDL', 'PWH', 'PWL']));
    expect(prim().model.labels.some((l) => l.text === 'PMH')).toBe(false);
  });

  it('a vela em formação não redesenha nem recalcula; uma vela fechada nova sim', async () => {
    $('btn-ind').click(); toggle();
    await tick(20);
    const model = prim().model;
    const last = BARS.at(-1)!;
    host.onCandle(dto({ ...last, t: last.t + 3_600_000, c: last.c * 1.1, h: last.h * 1.1 }, 'f'));
    host.onCandle(dto({ ...last, t: last.t + 3_600_000, c: last.c * 0.9, l: last.l * 0.9 }, 'f'));
    expect(prim().model).toBe(model);                      // o mesmo objeto: nada foi redesenhado
    host.onCandle(dto({ ...last, t: last.t + 3_600_000 }, 'c'));
    expect(prim().model).not.toBe(model);                  // a vela fechou: estado e desenho atualizados
  });

  it('trocar de timeframe refaz o perfil (1h → 4h) ao recarregar as velas', () => {
    $('btn-ind').click(); toggle();
    expect(host.legendAt(undefined)).toContain('SMC · 1h');
    tfCtx = '4h';
    host.setBars(BARS);
    expect(host.legendAt(undefined)).toContain('SMC · 4h');
    expect(host.legendAt(undefined)).toContain('swing 25');
  });

  it('perfil explícito noutro timeframe: suspenso, sem desenho e com o aviso na legenda', () => {
    $('btn-ind').click(); toggle();
    document.querySelector<HTMLElement>('#ind-list [data-ind="smc"] [data-gear]')!.click();
    const sel = document.querySelector<HTMLSelectElement>('select[data-param="profile"]')!;
    sel.value = '4h'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const m = prim().model;
    expect(m.lines).toHaveLength(0); expect(m.labels).toHaveLength(0);
    expect(host.legendAt(undefined)).toContain('SUSPENSO');
  });

  it('parâmetros do modo Manual só contam em Manual; alterar um volta a calcular e fica guardado', () => {
    $('btn-ind').click(); toggle();
    const before = prim().model.lines.length;
    document.querySelector<HTMLElement>('#ind-list [data-ind="smc"] [data-gear]')!.click();
    const sel = document.querySelector<HTMLSelectElement>('select[data-param="profile"]')!;
    sel.value = 'Manual'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const len = document.querySelector<HTMLInputElement>('input[data-param="swingsLength"]')!;
    len.value = '12'; len.dispatchEvent(new Event('change', { bubbles: true }));
    expect(host.legendAt(undefined)).toContain('swing 12');
    expect(prim().model.lines.length).not.toBe(before);
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.indicators.smc.params).toMatchObject({ profile: 'Manual', swingsLength: 12 });
  });

  it('os níveis do instrumento anterior nunca aparecem no seguinte (nem por um instante nem se o pedido novo falhar)', async () => {
    $('btn-ind').click(); toggle();
    await vi.waitFor(() => expect(prim().model.labels.some((l) => l.text === 'PDH')).toBe(true));
    const slow = deferred<unknown>(); gate = slow.promise;
    keyCtx = 'binance:spot:NEAR/USDT';
    host.setBars(BARS);                                      // carregou outro instrumento
    expect(prim().model.labels.some((l) => /^P[DWM][HL]$/.test(l.text))).toBe(false); // ainda sem níveis: nada do BTC
    slow.resolve(undefined);
    await vi.waitFor(() => expect(prim().model.labels.some((l) => l.text === 'PDH')).toBe(true));
  });

  it('um pedido de níveis atrasado de outro instrumento é ignorado', async () => {
    const slow = deferred<unknown>(); gate = slow.promise;
    $('btn-ind').click(); toggle();                          // pedido do BTC fica pendente
    gate = null; keyCtx = 'binance:spot:ETH/USDT';
    host.setBars(BARS);                                      // o utilizador mudou para ETH; o pedido do ETH responde já
    await vi.waitFor(() => expect(prim().model.labels.some((l) => l.text === 'PDH')).toBe(true));
    const levels = () => JSON.stringify(prim().model.labels.filter((l) => /^P[DWM][HL]$/.test(l.text)).map((l) => [l.text, (l as unknown as { y: number }).y]));
    const before = levels();
    expect(before).toContain('1011');                        // preços do ETH (o mock soma 1000)
    slow.resolve(undefined); await tick(30);
    expect(levels()).toBe(before);                           // a resposta atrasada do BTC não os substitui
  });

  it('quando o período anterior muda pede-se de novo UMA vez (não a cada vela enquanto o pedido decorre)', async () => {
    $('btn-ind').click(); toggle();
    await vi.waitFor(() => expect(prim().model.labels.some((l) => l.text === 'PDH')).toBe(true));
    const slow = deferred<unknown>(); gate = slow.promise;
    const n0 = calls.filter((c) => c.includes('timeframe=1d')).length;
    const last = BARS.at(-1)!;
    for (let k = 1; k <= 6; k++) host.onCandle(dto({ ...last, t: last.t + k * 3_600_000 }, 'c'));
    await tick(10);
    expect(calls.filter((c) => c.includes('timeframe=1d')).length - n0).toBe(1);
    slow.resolve(undefined);
  });

  it('o SMC pede histórico suficiente (3000 velas): ao ligar e ao carregar; o Supertrend não', () => {
    expect(host.wantedHistory()).toBe(0);
    $('btn-ind').click(); toggle();
    expect(host.wantedHistory()).toBe(3000);
    expect(history).toHaveBeenCalledWith(3000);
    toggle();
    expect(host.wantedHistory()).toBe(0);
    document.querySelector<HTMLElement>('#ind-list [data-ind="supertrend"] [data-toggle]')!.click();
    expect(host.wantedHistory()).toBe(0);
  });
});

