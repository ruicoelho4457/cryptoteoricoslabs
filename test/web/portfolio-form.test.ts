import { describe, expect, it } from 'vitest';
import { REDRAW_KEYS, applyPreset, formHtml, isVisible, marketIn, mergeRead, normPf, visibleFields } from '../../web/src/portfolio-form.ts';
import { portfolioQuery } from '../../web/src/portfolio.ts';

const S = 'galaxylevel_r24';
const keys = (v: Record<string, unknown>) => visibleFields(S, v).main.map((s) => s.key);
const adv = (v: Record<string, unknown>) => visibleFields(S, v).advanced.map((s) => s.key);
const mount = (v: Record<string, unknown>): HTMLElement => { const d = document.createElement('div'); d.innerHTML = formHtml(S, v); document.body.append(d); return d; };

describe('Carteira · formulário por mercado', () => {
  it('Spot: sem alavancagem, margem nem funding; os custos estão sempre; o valor da entrada é só o do método escolhido', () => {
    const v = normPf(S, {});
    expect(marketIn(v)).toBe('Spot'); const k = keys(v);
    expect(k).toEqual(expect.arrayContaining(['market', 'periodFrom', 'periodTo', 'initialCapital', 'maxPositions', 'maxInvestedPct', 'reservePct', 'sizingMode', 'sizingPct', 'makerPct', 'takerPct', 'slippageMode', 'slippagePct']));
    for (const hidden of ['leverage', 'marginMode', 'fundingPct8h', 'financingPctYear', 'sizingFixed', 'slippageTicks']) expect([...k, ...adv(v)]).not.toContain(hidden);
    expect(adv(v)).toEqual(expect.arrayContaining(['maxPerAssetPct', 'reinvest', 'feeSource']));
  });
  it('Futuros: alavancagem e margem (sem funding); Perpétuos: também o funding; juro extra só no Avançado', () => {
    const f = normPf(S, { market: 'Futuros' }); const p = normPf(S, { market: 'Perpétuos' });
    expect(keys(f)).toEqual(expect.arrayContaining(['leverage', 'marginMode'])); expect(keys(f)).not.toContain('fundingPct8h');
    expect(keys(p)).toEqual(expect.arrayContaining(['leverage', 'marginMode', 'fundingPct8h'])); expect(adv(p)).toContain('financingPctYear'); expect(keys(p)).not.toContain('financingPctYear');
  });
  it('o método de entrada e a unidade da derrapagem escolhem o campo de valor', () => {
    expect(keys(normPf(S, { sizingMode: 'Valor fixo' }))).toContain('sizingFixed'); expect(keys(normPf(S, { sizingMode: 'Valor fixo' }))).not.toContain('sizingPct');
    expect(keys(normPf(S, { sizingMode: '% do saldo livre' }))).toContain('sizingPct');
    expect(keys(normPf(S, { slippageMode: 'Ticks' }))).toContain('slippageTicks'); expect(keys(normPf(S, { slippageMode: 'Ticks' }))).not.toContain('slippagePct');
    expect(isVisible({ key: 'cenas' }, {})).toBe(true); expect(['market', 'sizingMode', 'slippageMode'].every((k) => REDRAW_KEYS.has(k))).toBe(true);
  });
  it('escolher o mercado carrega os valores predefinidos dele sem apagar o resto', () => {
    const v = applyPreset({ ...normPf(S, {}), initialCapital: 25000, sizingMode: 'Valor fixo' }, 'Futuros');
    expect(v).toMatchObject({ market: 'Futuros', maxPositions: 6, sizingPct: 20, maxInvestedPct: 150, maxPerAssetPct: 30, reservePct: 25, leverage: 2, takerPct: 0.05, makerPct: 0.02 });
    expect(v['initialCapital']).toBe(25000); expect(v['sizingMode']).toBe('Valor fixo');
  });
  it('o HTML mostra os campos do mercado; o Avançado fica recolhido; Spot diz que não há alavancagem', () => {
    const s = mount(normPf(S, {})); expect(s.querySelector('details.pf-adv')).not.toBeNull(); expect((s.querySelector('details.pf-adv') as HTMLDetailsElement).open).toBe(false);
    expect(s.querySelector('[data-param="leverage"]')).toBeNull(); expect(s.textContent).toMatch(/Spot: sem alavancagem \(1×\)/); expect(s.querySelector('[data-param="takerPct"]')).not.toBeNull();
    const p = mount(normPf(S, { market: 'Perpétuos' })); expect(p.querySelector('[data-param="leverage"]')).not.toBeNull(); expect(p.querySelector('[data-param="fundingPct8h"]')).not.toBeNull(); expect(p.textContent).toMatch(/funding/);
    const f = mount(normPf(S, { market: 'Futuros' })); expect(f.textContent).toMatch(/vencimento/i);
  });
  it('ler os campos conserva os valores dos campos que não estão à vista (outro modo)', () => {
    const old = { ...normPf(S, { sizingMode: '% da equity' }), sizingFixed: 777, slippageTicks: 4 };
    const d = mount(old); const r = mergeRead(d, S, old);
    expect(r['sizingFixed']).toBe(777); expect(r['slippageTicks']).toBe(4); expect(r['sizingPct']).toBe(10);
    (d.querySelector('[data-param="sizingPct"]') as HTMLInputElement).value = '12.5'; expect(mergeRead(d, S, old)['sizingPct']).toBe(12.5);
  });
  it('o pedido leva só o que difere dos padrões DO MERCADO (e o mercado); valores antigos continuam a ser aceites', () => {
    const q = (a: Record<string, unknown>) => JSON.parse(new URLSearchParams(portfolioQuery(['x:spot:A/B'], a, S, '1d').split('?')[1]).get('params') ?? '{}');
    expect(q(normPf(S, {}))).toEqual({});
    expect(q(normPf(S, { market: 'Futuros' }))).toEqual({ market: 'Futuros' });
    expect(q(normPf(S, { market: 'Futuros', leverage: 1, sizingPct: 10 }))).toEqual({ market: 'Futuros', leverage: 1, sizingPct: 10 });   // iguais ao Spot mas diferentes dos de Futuros
    expect(normPf(S, { commissionPct: 0.3, slippageTicks: 2 })).toMatchObject({ takerPct: 0.3, makerPct: 0.3, slippageMode: 'Ticks', slippageTicks: 2 });
    expect(normPf(S, { market: 'lixo', sizingPct: 9999 })).toMatchObject({ market: 'Spot', sizingPct: 500 });   // lenient: mercado inválido → Spot; fora do limite → o limite
  });
});
