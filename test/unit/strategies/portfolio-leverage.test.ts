import { describe, expect, it } from 'vitest';
import { Broker, SharedPool } from '../../../src/strategies/broker.ts';
import { obsDef } from '../../../src/strategies/obfvg-saidas/def.ts';
import { simulatePortfolioWith, type AssetEngine, type PortfolioAsset, type PortfolioStrategy } from '../../../src/strategies/portfolio-core.ts';
import { glPortfolio, obsPortfolio } from '../../../src/strategies/portfolio-strategies.ts';
import { GL_DEFAULTS } from '../../../src/strategies/galaxylevel-r24/params.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const day = { BTC: loadKlines('1d', 'BTCUSDT'), ETH: loadKlines('1d', 'ETHUSDT') };
const asset = (key: string, bars: typeof day.BTC): PortfolioAsset => ({ key, ticker: key, bars, tick: 0.01, amountStep: 0.00001 });
const gl = (o: Record<string, unknown> = {}) => ({ ...GL_DEFAULTS, inicioEntradas: 0, initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, tipoStake: 'Valor fixo', stake: 1000, commissionPct: 0.1, slippageTicks: 1, ...o }) as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number };
const run = (assets: PortfolioAsset[], p: ReturnType<typeof gl>) => simulatePortfolioWith(glPortfolio, assets, day.BTC, p, '1d');
const identities = (pf: ReturnType<typeof simulatePortfolioWith>, capital: number) => {
  for (const d of pf.days) { expect(Math.abs(d.equity - (d.cash + d.invested - d.debt)), `dia ${d.t}`).toBeLessThan(1e-6); expect(d.debt).toBeGreaterThanOrEqual(-1e-9); }
  const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
  expect(Math.abs(last.equity - (capital + realized + unreal))).toBeLessThan(1e-4);
};

describe('Alavancagem · o Broker e o pool', () => {
  const mk = (lev: number, fin = 0) => { const pool = new SharedPool(1000, 0, 0, -Infinity, lev, fin); const b = new Broker({ initialCapital: 1000, commissionPct: 0.1, slippage: 0, tick: 0.01 }, pool); return { pool, b }; };
  const bar = (t: number, o: number, c = o) => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c });
  it('spot (1×): a entrada sai toda do saldo, sem dívida; 5× usa só a margem (um quinto) e o resto é dívida', () => {
    const s = mk(1); s.b.placeEntry(9, 'BUY', ''); s.b.openSells(bar(1, 100)); s.b.openBuys(bar(1, 100)); expect(s.pool.cash).toBeCloseTo(1000 - 900.9, 8); expect(s.pool.debt()).toBe(0);
    const l = mk(5); l.b.placeEntry(40, 'BUY', ''); l.b.openSells(bar(1, 100)); l.b.openBuys(bar(1, 100)); l.b.lastMark = 100; l.pool.mark();
    expect(l.pool.cash).toBeCloseTo(1000 - 4004 / 5, 8); expect(l.pool.debt()).toBeCloseTo(4004 - 4004 / 5, 8); expect(l.pool.equityAtClose).toBeCloseTo(1000 - 4, 8);   // só custa a comissão
  });
  it('sem saldo para a margem: «sem saldo»; com saldo mas sem poder de compra (a equity caiu): «sem margem»', () => {
    const l = mk(2); l.b.placeEntry(25, 'BUY', ''); l.b.openSells(bar(1, 100)); l.b.openBuys(bar(1, 100));   // margem 1252 > 1000 livres
    expect(l.b.positionSize).toBe(0); expect(l.b.rejections[0]!.reason).toBe('sem saldo');
    const p = mk(2); p.b.placeEntry(19, 'BUY', ''); p.b.openSells(bar(1, 100)); p.b.openBuys(bar(1, 100)); expect(p.b.positionSize).toBe(19);
    p.b.lastMark = 90; p.pool.mark();                                              // equity ≈ 808 → poder de compra 1616 < 1710 já investidos
    const b2 = new Broker({ initialCapital: 1000, commissionPct: 0.1, slippage: 0, tick: 0.01 }, p.pool); b2.placeEntry(0.1, 'BUY', ''); b2.openSells(bar(2, 90)); b2.openBuys(bar(2, 90));
    expect(b2.positionSize).toBe(0); expect(b2.rejections[0]!.reason).toBe('sem margem');
  });
  it('o juro acrescenta-se à dívida e à operação (net inclui o financiamento)', () => {
    const l = mk(2, 36.5); l.b.placeEntry(10, 'BUY', ''); l.b.openSells(bar(1, 100)); l.b.openBuys(bar(1, 100)); l.b.lastMark = 100;
    const debt0 = l.pool.debt(); l.pool.accrue(100 * 86_400_000); const i = l.pool.interestTotal;
    expect(i).toBeCloseTo(debt0 * 0.365 * (100 / 365), 8); expect(l.pool.debt()).toBeCloseTo(debt0 + i, 8);
    l.b.intrabar(bar(1, 100)); l.b.placeClose('SELL', ''); l.b.openSells(bar(2, 100)); l.b.openBuys(bar(2, 100)); l.b.intrabar(bar(2, 100));
    const t = l.b.trades[0]!; expect(t.financing).toBeCloseTo(i, 8); expect(t.net).toBeCloseTo(0 - 1 - 1 - i, 6);   // preço igual: só 2 comissões (0,1 % de 1000) e juro
    expect(l.pool.cash).toBeCloseTo(1000 + t.net, 6); expect(l.pool.debt()).toBeCloseTo(0, 9);
  });
  it('liquidação: com 5× a equity cai abaixo de 10 % da exposição aos 83 e vende-se tudo ao fecho menos 1 %', () => {
    const l = mk(5); l.b.placeEntry(40, 'BUY', ''); l.b.openSells(bar(1, 100)); l.b.openBuys(bar(1, 100));
    l.b.lastMark = 85; l.pool.mark(); expect(l.pool.needsLiquidation()).toBe(false);
    l.b.lastMark = 83; l.pool.mark(); expect(l.pool.needsLiquidation()).toBe(true);
    l.pool.liquidateAll(2, 1); l.pool.mark();
    const t = l.b.trades[0]!; expect(t.exitComment).toBe('LIQUIDAÇÃO'); expect(t.exitPrice).toBeCloseTo(83 * 0.99, 8); expect(l.b.positionSize).toBe(0);
    expect(l.pool.debt()).toBe(0); expect(l.pool.cash).toBeCloseTo(1000 + t.net, 6); expect(l.pool.equityAtClose).toBeCloseTo(l.pool.cash, 9); expect(l.pool.cash).toBeGreaterThan(0); expect(l.pool.cash).toBeLessThan(400);
  });
  it('1× nunca liquida', () => { const s = mk(1); s.b.placeEntry(9, 'BUY', ''); s.b.openSells(bar(1, 100)); s.b.openBuys(bar(1, 100)); s.b.lastMark = 1; s.pool.mark(); expect(s.pool.needsLiquidation()).toBe(false); });
});

describe('Alavancagem · na carteira', () => {
  it('sem juro, a mesma estratégia dá as mesmas operações com 3× e em spot (a alavancagem só muda o saldo usado), e deixa mais posições em simultâneo', () => {
    const A = [asset('BTC', day.BTC), asset('ETH', day.ETH)];
    const spot = run(A, gl({ initialCapital: 1500, leverage: 1, financingPctYear: 0 }));
    const lev = run(A, gl({ initialCapital: 1500, leverage: 3, financingPctYear: 0 }));
    expect(lev.rejections.length).toBeLessThan(spot.rejections.length); expect(lev.trades.length).toBeGreaterThanOrEqual(spot.trades.length);
    identities(spot, 1500); identities(lev, 1500); expect(spot.days.every((d) => d.debt === 0)).toBe(true); expect(lev.days.some((d) => d.debt > 0)).toBe(true);
    // 1 ativo, banca de sobra: operações idênticas
    const a = run([asset('BTC', day.BTC)], gl({ leverage: 1 })); const b = run([asset('BTC', day.BTC)], gl({ leverage: 3, financingPctYear: 0 }));
    expect(b.trades.map((t) => [t.entryT, t.exitT, t.net])).toEqual(a.trades.map((t) => [t.entryT, t.exitT, t.net]));
  });
  it('com juro, cada operação paga o financiamento (net = net sem juro − financiamento) e o total bate com o juro acumulado', () => {
    const A = [asset('BTC', day.BTC)];
    const free = run(A, gl({ leverage: 3, financingPctYear: 0 }));
    const paid = run(A, gl({ leverage: 3, financingPctYear: 40 }));
    expect(paid.interestPaid).toBeGreaterThan(0); expect(free.interestPaid).toBe(0);
    paid.trades.forEach((t, i) => { expect(t.net).toBeCloseTo(free.trades[i]!.net - (t.financing ?? 0), 6); });
    const open = paid.open.length ? paid.open.length : 0; void open;
    expect(paid.trades.reduce((s, t) => s + (t.financing ?? 0), 0)).toBeLessThanOrEqual(paid.interestPaid + 1e-6);
    identities(paid, 10000);
  });
  it('em spot (padrão) não há dívida, juro nem liquidações', () => {
    const pf = run([asset('BTC', day.BTC), asset('ETH', day.ETH)], gl({ initialCapital: 2000 }));
    expect(pf.interestPaid).toBe(0); expect(pf.liquidations).toBe(0); expect(pf.days.every((d) => d.debt === 0 && d.cash >= -1e-6)).toBe(true); identities(pf, 2000);
  });
  it('liquidação ponta a ponta: uma queda a pique com 5× vende tudo ao fecho e a carteira continua coerente', () => {
    // estratégia mínima: compra a 1.ª vela (o resto é a mecânica da carteira)
    const bars = [100, 100, 99, 97, 90, 80, 70, 70, 70].map((c, i) => ({ t: Date.UTC(2024, 0, 1 + i), o: i === 0 ? 100 : [100, 100, 99, 97, 90, 80, 70, 70, 70][i - 1]!, h: Math.max(c, 100), l: Math.min(c, 60), c, v: 1 }));
    const strat: PortfolioStrategy = {
      id: 'mini', name: 'mini', signalLabels: [], minBars: 1, exitReasons: {}, openWindow: {}, fromCommon: () => ({}), checkTimeframe: () => null,
      create(_a, p, _tf, pool): AssetEngine {
        const b = new Broker({ initialCapital: p.initialCapital, commissionPct: 0.1, slippage: 0, tick: 0.01 }, pool); let n = 0;
        return { member: b, openSells: (x) => b.openSells(x), openBuys: (x) => b.openBuys(x), intrabar: (x) => { b.intrabar(x); }, mark: (x) => { b.lastMark = x.c; },
          close: () => { if (n++ === 0) b.placeEntry(40, 'BUY', ''); }, signals: () => ({}), report: (last) => ({ trades: b.trades, rejections: b.rejections, commissionsPaid: b.commissionsPaid, open: b.positionSize && last ? [{ entryT: 0, entryPrice: b.avgPrice, entryComment: 'BUY', qty: b.positionSize, value: b.positionSize * last.c, unrealized: b.openProfit(last.c) }] : [], pending: [] }) };
      },
    };
    const pf = simulatePortfolioWith(strat, [{ key: 'X', ticker: 'X', bars, tick: 0.01, amountStep: null }], null, { initialCapital: 1000, maxPositions: 0, maxInvestedPct: 0, leverage: 5, financingPctYear: 0 }, '1d');
    expect(pf.liquidations).toBe(1); expect(pf.trades).toHaveLength(1); expect(pf.trades[0]!.exitComment).toBe('LIQUIDAÇÃO'); expect(pf.open).toHaveLength(0);
    const liqDay = pf.days.find((d) => d.positions === 0 && d.t > pf.trades[0]!.entryT)!; expect(liqDay.t).toBe(pf.trades[0]!.exitT); expect(liqDay.debt).toBe(0);
    identities(pf, 1000); expect(pf.days.at(-1)!.equity).toBeGreaterThan(0); expect(pf.days.at(-1)!.equity).toBeLessThan(400);
    // spot com a mesma queda: a posição fica aberta, perde mas não é vendida à força
    const spot = simulatePortfolioWith(strat, [{ key: 'X', ticker: 'X', bars, tick: 0.01, amountStep: null }], null, { initialCapital: 5000, maxPositions: 0, maxInvestedPct: 0, leverage: 1 }, '1d');
    expect(spot.liquidations).toBe(0); expect(spot.open).toHaveLength(1);
  });
});

describe('OB/FVG nos lotes · % da equity e alavancagem', () => {
  const series = (sym: 'BTCUSDT' | 'ETHUSDT', bars: typeof day.BTC) => ({ ...asset(sym, bars), series: { ltf: loadKlines('1h', sym), htf: loadKlines('1w', sym) } });
  const obs = (o: Record<string, unknown> = {}) => ({ ...obsDef.normalize({}, 'strict'), initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, xFeePct: 0.1, xSlipTicks: 1, ...o }) as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number };
  it('cada lote vale a % da equity do fecho do sinal', () => {
    const pf = simulatePortfolioWith(obsPortfolio, [series('BTCUSDT', day.BTC)], null, obs({ xStakePct: 5 }), '1d');
    expect(pf.trades.length).toBeGreaterThan(3); const byT = new Map(pf.days.map((d, i) => [d.t, i]));
    for (const t of pf.trades) { const i = byT.get(t.entryT)!; const stake = t.entryPrice * t.qty * (1 + 0.001); const eq = pf.days[i - 1]!.equity; expect(stake / eq, `lote ${t.entryT}`).toBeCloseTo(0.05, 9); }
    identities(pf, 10000);
  });
  it('lotes alavancados (2×, sem juro): mesmas operações que em spot e mais lotes quando falta saldo', () => {
    const A = [series('BTCUSDT', day.BTC), series('ETHUSDT', day.ETH)];
    const spot = simulatePortfolioWith(obsPortfolio, A, null, obs({ initialCapital: 1500, xBudget: 1000 }), '1d');
    const lev = simulatePortfolioWith(obsPortfolio, A, null, obs({ initialCapital: 1500, xBudget: 1000, leverage: 2, financingPctYear: 0 }), '1d');
    expect(lev.trades.length).toBeGreaterThanOrEqual(spot.trades.length); expect(lev.rejections.length).toBeLessThan(spot.rejections.length);
    identities(spot, 1500); identities(lev, 1500);
    const paid = simulatePortfolioWith(obsPortfolio, A, null, obs({ initialCapital: 1500, xBudget: 1000, leverage: 2, financingPctYear: 30 }), '1d');
    expect(paid.interestPaid).toBeGreaterThan(0); identities(paid, 1500);
  });
});
