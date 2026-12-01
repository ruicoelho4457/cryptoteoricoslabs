import { describe, expect, it } from 'vitest';
import { obsDef } from '../../../src/strategies/obfvg-saidas/def.ts';
import { obsRunner } from '../../../src/strategies/obfvg-saidas/runner.ts';
import { simulatePortfolioWith, type PortfolioAsset } from '../../../src/strategies/portfolio-core.ts';
import { glPortfolio, obsPortfolio } from '../../../src/strategies/portfolio-strategies.ts';
import { GalaxylevelR24, btcContext } from '../../../src/strategies/galaxylevel-r24/engine.ts';
import { GL_DEFAULTS } from '../../../src/strategies/galaxylevel-r24/params.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const common = (o: Record<string, unknown> = {}) => ({ initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, ...o });
const SYMS = ['BTCUSDT', 'ETHUSDT'] as const;
const day = Object.fromEntries(SYMS.map((s) => [s, loadKlines('1d', s)])) as Record<string, ReturnType<typeof loadKlines>>;
const shifted = (bars: ReturnType<typeof loadKlines>, days: number) => bars.map((b) => ({ ...b, t: b.t + days * 86_400_000 }));
const plain = (key: string, bars: ReturnType<typeof loadKlines>): PortfolioAsset => ({ key, ticker: key, bars, tick: 0.01, amountStep: 0.00001 });
const withSeries = (key: string, sym: string, dayBars = day[sym]!): PortfolioAsset => ({ ...plain(key, dayBars), series: { ltf: loadKlines('1h', sym), htf: loadKlines('1w', sym) } });
const checkInvariants = (pf: ReturnType<typeof simulatePortfolioWith>, capital: number) => {
  for (const d of pf.days) { expect(d.cash).toBeGreaterThanOrEqual(-1e-6); expect(Math.abs(d.equity - (d.cash + d.invested))).toBeLessThan(1e-6); }
  const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
  expect(Math.abs(last.equity - (capital + realized + unreal))).toBeLessThan(1e-4);
};

describe('Carteira genérica · OB/FVG SAÍDAS CONSOLIDADAS (lotes)', () => {
  const pOf = (o: Record<string, unknown> = {}) => ({ ...obsDef.normalize({}, 'strict'), ...common(o) }) as Record<string, any> & ReturnType<typeof common>;
  it('um ativo = a estratégia de um ativo (lotes, preços e equity)', () => {
    const all = obsDef.normalize({}, 'strict') as Record<string, any>;
    const single = obsRunner.run({ bars: day['BTCUSDT']!, params: all, tick: 0.01, amountStep: 0.00001, tf: '1d', ticker: 'BTCUSDT', context: null, series: withSeries('x', 'BTCUSDT').series });
    const pf = simulatePortfolioWith(obsPortfolio, [withSeries('BTC', 'BTCUSDT')], null, pOf({ initialCapital: all['xBank'] }), '1d');
    expect(pf.trades).toHaveLength(single.broker.trades.length); expect(pf.trades.length).toBeGreaterThan(3);
    const ref = [...single.broker.trades].sort((x, y) => x.exitT - y.exitT || x.entryT - y.entryT);   // a carteira ordena as operações por saída e entrada
    pf.trades.forEach((t, i) => { const s = ref[i]!; expect([t.entryT, t.exitT, t.entryComment, t.exitComment]).toEqual([s.entryT, s.exitT, s.entryComment, s.exitComment]); expect(t.net).toBeCloseTo(s.net, 8); expect(t.entryPrice).toBeCloseTo(s.entryPrice, 8); expect(t.exitPrice).toBeCloseTo(s.exitPrice, 8); });
    pf.days.forEach((d, i) => expect(Math.abs(d.equity - single.equity[i]!), `dia ${i}`).toBeLessThan(1e-7));
    checkInvariants(pf, all['xBank']);
  });
  it('com banca de sobra, cada ativo da carteira faz exatamente os lotes que faria sozinho (stake fixa: o saldo não muda o tamanho)', () => {
    const bank = 1_000_000; const assets = [withSeries('BTC', 'BTCUSDT'), withSeries('ETH', 'ETHUSDT')];
    const pf = simulatePortfolioWith(obsPortfolio, assets, null, pOf({ initialCapital: bank }), '1d');
    expect(pf.rejections).toHaveLength(0);
    for (const [key, sym] of [['BTC', 'BTCUSDT'], ['ETH', 'ETHUSDT']] as const) {
      const one = simulatePortfolioWith(obsPortfolio, [withSeries(key, sym)], null, pOf({ initialCapital: bank }), '1d');
      const mine = pf.trades.filter((t) => t.asset === key); expect(mine).toHaveLength(one.trades.length); expect(mine.length).toBeGreaterThan(2);
      mine.forEach((t, i) => { const s = one.trades[i]!; expect([t.entryT, t.exitT, t.entryPrice, t.exitPrice]).toEqual([s.entryT, s.exitT, s.entryPrice, s.exitPrice]); expect(t.net).toBeCloseTo(s.net, 8); });
    }
    checkInvariants(pf, bank);
  });
  it('banca curta: lotes recusados «sem saldo» (e registados), saldo nunca negativo; limite de lotes em simultâneo', () => {
    const assets = [withSeries('BTC', 'BTCUSDT'), withSeries('ETH', 'ETHUSDT'), withSeries('BTC2', 'BTCUSDT', shifted(day['BTCUSDT']!, 2))];
    // ETH usa as velas de BTC desfasadas: as séries de 1h/1w seguem o instrumento (só interessa haver lotes em simultâneo)
    const small = simulatePortfolioWith(obsPortfolio, assets, null, pOf({ initialCapital: 1500 }), '1d'); checkInvariants(small, 1500);
    expect(small.rejections.length).toBeGreaterThan(0); expect(small.rejections.every((r) => ['sem saldo', 'SL/TP inválidos'].includes(r.reason))).toBe(true);
    const one = simulatePortfolioWith(obsPortfolio, assets, null, pOf({ initialCapital: 100000, maxPositions: 1 }), '1d'); checkInvariants(one, 100000);
    expect(Math.max(...one.days.map((d) => d.positions))).toBe(1); expect(one.rejections.some((r) => r.reason === 'limite de posições')).toBe(true);
  });
});

describe('Carteira · só o que serve para configurar a banca', () => {
  it('os mesmos campos, com os mesmos padrões de spot, em todas as estratégias; o resto vem da configuração da estratégia', async () => {
    const { portfolioSpecSplit, portfolioSpecs, BANK_SPECS } = await import('../../../src/strategies/portfolio-spec.ts'); const { getStrategy, listStrategies } = await import('../../../src/strategies/index.ts');
    const ref = JSON.stringify(BANK_SPECS);
    for (const d of listStrategies()) {
      const sp = portfolioSpecSplit(d.id, getStrategy(d.id)!);
      expect(JSON.stringify(sp.main)).toBe(ref);                                                         // exatamente os mesmos campos e padrões
      expect(sp.main.length + sp.advanced.length).toBe(portfolioSpecs(d).length);
      const taken = ['periodFrom', 'periodTo', 'initialCapital', 'maxPositions', 'maxInvestedPct', 'sizingMode', 'sizingPct', 'sizingFixed', 'leverage', 'financingPctYear', 'commissionPct', 'slippageTicks'];
      expect(sp.advanced.some((x) => taken.includes(x.key))).toBe(false);
      for (const own of ['inicioEntradas', 'fimEntradas', 'useDateFilter', 'startDate', 'endDate', 'xUseFrom', 'xFrom', 'tipoStake', 'pesoEstrela', 'pesoRutura', 'stake', 'sizeMode', 'equityPct', 'fixedStake', 'xBudget', 'xFeePct', 'xSlipTicks', 'xBank']) expect(sp.advanced.some((x) => x.key === own), own).toBe(false);
    }
    const adv = (id: string) => portfolioSpecSplit(id, getStrategy(id)!).advanced.map((x) => x.key);
    expect(adv('obfvg_saidas')).toContain('xMode'); expect(adv('galaxylevel_r24')).toContain('btcSym');
  });
  it('padrões de cada mercado (os da tabela do utilizador) e campos por mercado', async () => {
    const { portfolioSpecs, FIELD_META } = await import('../../../src/strategies/portfolio-spec.ts'); const { getStrategy } = await import('../../../src/strategies/index.ts');
    const dflt = (m: 'Spot' | 'Futuros' | 'Perpétuos') => Object.fromEntries(portfolioSpecs(getStrategy('galaxylevel_r24')!, m).map((x) => [x.key, x.default]));
    expect(dflt('Spot')).toMatchObject({ market: 'Spot', initialCapital: 10000, maxPositions: 8, sizingMode: '% da equity', sizingPct: 10, maxInvestedPct: 90, maxPerAssetPct: 20, reservePct: 5, leverage: 1, slippageMode: 'Percentagem', slippagePct: 0.1, reinvest: true, marginMode: 'Cruzada', financingPctYear: 0, fundingPct8h: 0 });
    for (const m of ['Futuros', 'Perpétuos'] as const) expect(dflt(m)).toMatchObject({ initialCapital: 10000, maxPositions: 6, sizingPct: 20, maxInvestedPct: 150, maxPerAssetPct: 30, reservePct: 25, leverage: 2, slippagePct: 0.1, financingPctYear: 0 });
    expect(dflt('Spot')['fundingPct8h']).toBe(0); expect(dflt('Futuros')['fundingPct8h']).toBe(0); expect(dflt('Perpétuos')['fundingPct8h']).toBeGreaterThan(0);
    expect(FIELD_META['leverage']!.markets).toEqual(['Futuros', 'Perpétuos']); expect(FIELD_META['fundingPct8h']!.markets).toEqual(['Perpétuos']);
  });
});

describe('Carteira genérica · o período dá exatamente as operações desse período', () => {
  it('Galaxylevel (stake fixa): período entre duas operações = essas operações do back-test completo', () => {
    const btc = day['BTCUSDT']!; const fixed = { ...GL_DEFAULTS, tipoStake: 'Valor fixo', stake: 1000 };
    const single = new GalaxylevelR24(fixed, 0.01, 0.00001, '1d'); const ctx = btcContext(btc); for (const k of btc) single.step(k, ctx.get(k.t));
    const tr = single.broker.trades; const k = 3; const m = 12;
    const from = tr[k]!.exitT + 86_400_000; const to = tr[m]!.exitT + 86_399_999;   // começa com o ativo fora do mercado e acaba no dia da saída
    const pf = simulatePortfolioWith(glPortfolio, [plain('BTC', btc)], btc, { ...fixed, inicioEntradas: 0, ...common({ periodFrom: from, periodTo: to }) } as never, '1d');
    const ref = tr.filter((t) => t.entryT >= from && t.exitT <= to);
    expect(pf.trades).toHaveLength(ref.length); expect(ref.length).toBeGreaterThan(5);
    pf.trades.forEach((t, i) => { const s = ref[i]!; expect([t.entryT, t.exitT, t.entryPrice, t.exitPrice, t.qty]).toEqual([s.entryT, s.exitT, s.entryPrice, s.exitPrice, s.qty]); });
    expect(pf.open).toHaveLength(0); expect(pf.days[0]!.t).toBe(from);
  });
  it('OB/FVG (lotes): início a meio = só os lotes abertos desde esse dia; fim a meio = nenhuma saída depois, o aberto fica marcado', () => {
    const p = (o: Record<string, unknown>) => ({ ...obsDef.normalize({}, 'strict'), ...common({ initialCapital: 1_000_000, ...o }) }) as Record<string, any> & ReturnType<typeof common>;
    const full = simulatePortfolioWith(obsPortfolio, [withSeries('BTC', 'BTCUSDT')], null, p({}), '1d');
    const from = full.trades[Math.floor(full.trades.length / 2)]!.entryT; const to = full.trades[Math.floor(full.trades.length * 0.75)]!.exitT;
    const pf = simulatePortfolioWith(obsPortfolio, [withSeries('BTC', 'BTCUSDT')], null, p({ periodFrom: from, periodTo: to }), '1d');
    expect(pf.trades.length).toBeGreaterThan(2);
    for (const t of pf.trades) { expect(t.entryT).toBeGreaterThanOrEqual(from); expect(t.exitT).toBeLessThanOrEqual(to); }
    // um lote que o histórico completo abriu depois de `from` e fechou até `to` tem de estar na carteira com o mesmo resultado
    const same = full.trades.filter((t) => t.entryT >= from && t.exitT <= to);
    for (const t of same) { const m = pf.trades.find((x) => x.entryT === t.entryT && x.exitT === t.exitT); expect(m, `lote ${t.entryT}`).toBeDefined(); expect(m!.net).toBeCloseTo(t.net, 8); }
    const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
    expect(Math.abs(last.equity - (1_000_000 + realized + unreal))).toBeLessThan(1e-4);
  });
});
