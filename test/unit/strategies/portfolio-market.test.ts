import { describe, expect, it } from 'vitest';
import { Broker, SharedPool } from '../../../src/strategies/broker.ts';
import { GL_DEFAULTS } from '../../../src/strategies/galaxylevel-r24/params.ts';
import { obsDef } from '../../../src/strategies/obfvg-saidas/def.ts';
import { simulatePortfolioWith, type AssetEngine, type PortfolioAsset, type PortfolioStrategy } from '../../../src/strategies/portfolio-core.ts';
import { glPortfolio, obsPortfolio } from '../../../src/strategies/portfolio-strategies.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const day = { BTC: loadKlines('1d', 'BTCUSDT'), ETH: loadKlines('1d', 'ETHUSDT') };
const asset = (key: string, bars: typeof day.BTC): PortfolioAsset => ({ key, ticker: key, bars, tick: 0.01, amountStep: 0.00001 });
const bar = (t: number, o: number, c = o) => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c });
const mkBroker = (pool: SharedPool, slippagePct = 0) => new Broker({ initialCapital: 1000, commissionPct: 0.1, slippage: 0, slippagePct, tick: 0.01 }, pool);
const gl = (o: Record<string, unknown> = {}) => ({ ...GL_DEFAULTS, inicioEntradas: 0, initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, tipoStake: 'Valor fixo', stake: 1000, commissionPct: 0.1, slippageTicks: 0, ...o }) as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number };
const run = (assets: PortfolioAsset[], p: ReturnType<typeof gl>) => simulatePortfolioWith(glPortfolio, assets, day.BTC, p, '1d');
const identities = (pf: ReturnType<typeof simulatePortfolioWith>, capital: number) => {
  for (const d of pf.days) expect(Math.abs(d.equity - (d.cash + d.invested - d.debt)), `dia ${d.t}`).toBeLessThan(1e-6);
  const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
  expect(Math.abs(last.equity - (capital + realized + unreal))).toBeLessThan(1e-4);
};

describe('Limites da banca no pool: global, por ativo e reserva', () => {
  const enter = (pool: SharedPool, qty: number, price = 100) => { const b = mkBroker(pool); b.placeEntry(qty, 'BUY', ''); b.openSells(bar(1, price)); b.openBuys(bar(1, price)); b.lastMark = price; return b; };
  it('exposição global em % da equity: recusa o que a faria passar (e só então)', () => {
    const pool = new SharedPool(1000, 0, 51); const a = enter(pool, 4); expect(a.positionSize).toBe(4); pool.mark();                 // 400 de ~1000 = 40 %
    const b = mkBroker(pool); b.placeEntry(2, 'BUY', ''); b.openSells(bar(2, 100)); b.openBuys(bar(2, 100));                              // +200 → 60 % > 51 %
    expect(b.positionSize).toBe(0); expect(b.rejections[0]!.reason).toBe('limite de exposição');
    const c = mkBroker(pool); c.placeEntry(1, 'BUY', ''); c.openSells(bar(2, 100)); c.openBuys(bar(2, 100)); expect(c.positionSize).toBe(1);   // +100 → 50 % ≤ 51 %
  });
  it('em derivados a exposição global pode passar de 100 % da equity (150 % com 2×)', () => {
    const pool = new SharedPool(1000, 0, 150, -Infinity, 2); const a = mkBroker(pool); a.placeEntry(14, 'BUY', ''); a.openSells(bar(1, 100)); a.openBuys(bar(1, 100)); a.lastMark = 100; pool.mark();
    expect(a.positionSize).toBe(14);                                                                                                   // 1400 = 140 % da equity
    const b = mkBroker(pool); b.placeEntry(2, 'BUY', ''); b.openSells(bar(2, 100)); b.openBuys(bar(2, 100)); expect(b.rejections[0]!.reason).toBe('limite de exposição');   // 1600 > 150 %
  });
  it('exposição por ativo: soma da exposição do próprio ativo, não da carteira', () => {
    const pool = new SharedPool(1000, 0, 0, -Infinity, 1, 0, { maxPerAssetPct: 30 }); const a = enter(pool, 2); pool.mark();           // 200 = 20 %
    a.placeEntry(2, 'BUY', ''); a.intrabar(bar(1, 100)); a.placeClose('X', ''); // sem efeito: o broker tem 1 posição; testa-se com outro ativo
    const other = mkBroker(pool); other.placeEntry(2.5, 'BUY', ''); other.openSells(bar(2, 100)); other.openBuys(bar(2, 100)); expect(other.positionSize).toBe(2.5);   // outro ativo: 25 % ≤ 30 %
    const big = mkBroker(pool); big.placeEntry(3.2, 'BUY', ''); big.openSells(bar(2, 100)); big.openBuys(bar(2, 100)); expect(big.rejections[0]!.reason).toBe('limite por ativo');   // 32 % > 30 %
  });
  it('reserva mínima: o saldo livre depois da entrada não pode ficar abaixo de % da equity', () => {
    const pool = new SharedPool(1000, 0, 0, -Infinity, 1, 0, { reservePct: 20 });
    const a = mkBroker(pool); a.placeEntry(7.9, 'BUY', ''); a.openSells(bar(1, 100)); a.openBuys(bar(1, 100)); expect(a.positionSize).toBe(7.9);   // sobram ~209 ≥ 200
    pool.mark(); const b = mkBroker(pool); b.placeEntry(0.2, 'BUY', ''); b.openSells(bar(2, 100)); b.openBuys(bar(2, 100)); expect(b.rejections[0]!.reason).toBe('reserva mínima');
  });
  it('ordem das razões: saldo, posições, exposição global, por ativo, reserva', () => {
    const pool = new SharedPool(100, 1, 0);
    const a = mkBroker(pool); a.placeEntry(0.5, 'BUY', ''); a.openSells(bar(1, 100)); a.openBuys(bar(1, 100)); const b = mkBroker(pool); b.placeEntry(0.1, 'BUY', ''); b.openSells(bar(2, 100)); b.openBuys(bar(2, 100)); expect(b.rejections[0]!.reason).toBe('limite de posições');
    const c = mkBroker(pool); c.placeEntry(5, 'BUY', ''); c.openSells(bar(2, 100)); c.openBuys(bar(2, 100)); expect(c.rejections[0]!.reason).toBe('sem saldo');
  });
});

describe('Dimensionamento: base e reinvestimento', () => {
  it('% do saldo livre usa o saldo livre; % da equity usa a equity (com posições abertas dão tamanhos diferentes)', () => {
    const A = [asset('BTC', day.BTC), asset('ETH', day.ETH)];
    const eq = run(A, gl({ tipoStake: '% da equity', sizingPct: 0, pesoEstrela: 10, pesoRutura: 10, maxPositions: 0 })); const cash = run(A, gl({ tipoStake: '% do saldo livre', pesoEstrela: 10, pesoRutura: 10 }));
    expect(eq.trades.length).toBeGreaterThan(5); expect(cash.trades.length).toBeGreaterThan(5);
    const byT = new Map(cash.days.map((d, i) => [d.t, i]));
    for (const t of cash.trades) { const i = byT.get(t.entryT)!; const prev = cash.days[i - 1]!; const value = t.entryPrice * t.qty; expect(value).toBeLessThanOrEqual(prev.cash * 0.1 * 1.0000001 + 1); }   // nunca mais de 10 % do saldo livre
    expect(eq.trades.some((t, i) => cash.trades[i] && Math.abs(t.qty - cash.trades[i]!.qty) > 1e-9)).toBe(true);
    identities(eq, 10000); identities(cash, 10000);
  });
  it('sem reinvestimento a base nunca passa do capital inicial; com reinvestimento acompanha a equity', () => {
    const A = [asset('BTC', day.BTC)]; const p = (o: Record<string, unknown>) => gl({ tipoStake: '% da equity', pesoEstrela: 10, pesoRutura: 10, ...o });
    const on = run(A, p({ reinvest: true })); const off = run(A, p({ reinvest: false }));
    expect(on.summary.netProfit).toBeGreaterThan(0); const bigOn = Math.max(...on.trades.map((t) => t.entryPrice * t.qty)); const bigOff = Math.max(...off.trades.map((t) => t.entryPrice * t.qty));
    expect(bigOff).toBeLessThanOrEqual(10000 * 0.1 * 1.02);   // a entrada executa-se na abertura seguinte (pequeno desvio do fecho do sinal) expect(bigOn).toBeGreaterThan(10000 * 0.1 + 1);
    const byT = new Map(off.days.map((d, i) => [d.t, i])); for (const t of off.trades) { const eq = off.days[byT.get(t.entryT)! - 1]!.equity; expect(t.entryPrice * t.qty).toBeLessThanOrEqual(Math.min(eq, 10000) * 0.1 * 1.02); }   // base = min(equity, capital)
    identities(off, 10000);
  });
});

describe('Custos: comissões maker/taker e derrapagem', () => {
  it('derrapagem em %: entrada = abertura × (1 + %), saída = abertura × (1 − %), uma só vez em cada execução', () => {
    const pool = new SharedPool(10000); const b = mkBroker(pool, 0.5); b.placeEntry(10, 'BUY', ''); b.openSells(bar(1, 100)); b.openBuys(bar(1, 100)); b.intrabar(bar(1, 100));
    expect(b.avgPrice).toBeCloseTo(100.5, 8); b.placeClose('SELL', ''); b.openSells(bar(2, 200)); b.openBuys(bar(2, 200)); b.intrabar(bar(2, 200));
    const t = b.trades[0]!; expect(t.exitPrice).toBeCloseTo(199, 8); expect(t.entryCommission).toBeCloseTo(100.5 * 10 * 0.001, 8); expect(t.exitCommission).toBeCloseTo(199 * 10 * 0.001, 8);
    expect(t.net).toBeCloseTo((199 - 100.5) * 10 - t.entryCommission - t.exitCommission, 8);   // cada custo conta uma vez
  });
  it('derrapagem em ticks e em % somam-se quando as duas existem (a carteira só passa uma delas)', () => {
    const b = new Broker({ initialCapital: 1000, commissionPct: 0, slippage: 0.02, slippagePct: 0.1, tick: 0.01 }, new SharedPool(1000)); b.placeEntry(1, 'BUY', ''); b.openSells(bar(1, 100)); b.openBuys(bar(1, 100));
    expect(b.avgPrice).toBeCloseTo(100 + 0.02 + 0.1, 8);
  });
  it('maker só nas saídas por ordem limite (o TP parcial do OB/FVG): menor comissão só aí, entradas e outras saídas a taker', () => {
    const series = (sym: 'BTCUSDT' | 'ETHUSDT', bars: typeof day.BTC): PortfolioAsset => ({ ...asset(sym, bars), series: { ltf: loadKlines('1h', sym), htf: loadKlines('1w', sym) } });
    const obs = (o: Record<string, unknown>) => ({ ...obsDef.normalize({ xMode: '1 — 50% no TP' }, 'strict'), initialCapital: 100000, maxPositions: 0, maxInvestedPct: 0, xFeePct: 0.2, xSlipTicks: 1, ...o }) as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number };
    const same = simulatePortfolioWith(obsPortfolio, [series('BTCUSDT', day.BTC)], null, obs({ xMakerPct: 0.2 }), '1d'); const mk = simulatePortfolioWith(obsPortfolio, [series('BTCUSDT', day.BTC)], null, obs({ xMakerPct: 0.05 }), '1d');
    expect(mk.trades.length).toBe(same.trades.length); let withTp = 0;
    mk.trades.forEach((t, i) => {
      const s = same.trades[i]!; expect(t.entryCommission).toBeCloseTo(s.entryCommission, 9);
      if (t.exitComment.startsWith('TP50')) { withTp++; expect(t.exitCommission).toBeLessThan(s.exitCommission); expect(t.net).toBeGreaterThan(s.net); } else { expect(t.exitCommission).toBeCloseTo(s.exitCommission, 9); expect(t.net).toBeCloseTo(s.net, 9); }
    });
    expect(withTp).toBeGreaterThan(0);
  });
});

describe('Derivados: margem isolada, funding e vencimento', () => {
  it('margem isolada: só a posição que perdeu a sua margem é liquidada; em cruzada a outra salva a primeira', () => {
    const mk = (mode: string) => {
      const pool = new SharedPool(2000, 0, 0, -Infinity, 5, 0, { marginMode: mode }); const a = mkBroker(pool); const b = mkBroker(pool);
      a.placeEntry(20, 'BUY', ''); a.openSells(bar(1, 100)); a.openBuys(bar(1, 100)); b.placeEntry(20, 'BUY', ''); b.openSells(bar(1, 100)); b.openBuys(bar(1, 100));
      a.lastMark = 82; b.lastMark = 130; pool.mark(); return { pool, a, b };
    };
    const iso = mk('Isolada'); expect(iso.pool.needsLiquidation()).toBe(false); expect(iso.pool.liquidateIsolated(2, 1)).toBe(1); expect(iso.a.positionSize).toBe(0); expect(iso.b.positionSize).toBe(20); expect(iso.a.trades[0]!.exitComment).toBe('LIQUIDAÇÃO');
    const cross = mk('Cruzada'); expect(cross.pool.needsLiquidation()).toBe(false); expect(cross.pool.liquidateIsolated(2, 1)).toBe(0); expect(cross.a.positionSize).toBe(20);
  });
  it('margem isolada ponta a ponta: a carteira liquida a posição que caiu e deixa a outra; em cruzada não liquida nenhuma', () => {
    const t0 = Date.UTC(2024, 0, 1); const mk = (closes: number[]) => closes.map((c, i) => ({ t: t0 + i * 86_400_000, o: i === 0 ? 100 : closes[i - 1]!, h: Math.max(c, 100), l: Math.min(c, closes[i - 1] ?? c), c, v: 1 }));
    const strat: PortfolioStrategy = {
      id: 'mini', name: 'mini', signalLabels: [], minBars: 1, exitReasons: {}, openWindow: {}, fromCommon: () => ({}), checkTimeframe: () => null,
      create(_a, p, _tf, pool): AssetEngine {
        const b = new Broker({ initialCapital: p.initialCapital, commissionPct: 0, slippage: 0, tick: 0.01 }, pool); let n = 0;
        return { member: b, openSells: (x) => b.openSells(x), openBuys: (x) => b.openBuys(x), intrabar: (x) => { b.intrabar(x); }, mark: (x) => { b.lastMark = x.c; }, close: () => { if (n++ === 0) b.placeEntry(20, 'BUY', ''); }, signals: () => ({}),
          report: (last) => ({ trades: b.trades, rejections: b.rejections, commissionsPaid: 0, open: b.positionSize && last ? [{ entryT: 0, entryPrice: b.avgPrice, entryComment: 'BUY', qty: b.positionSize, value: b.positionSize * last.c, unrealized: b.openProfit(last.c) }] : [], pending: [] }) };
      },
    };
    const A = [{ key: 'CAI', ticker: 'C', bars: mk([100, 100, 95, 90, 85, 82, 82]), tick: 0.01, amountStep: null }, { key: 'SOBE', ticker: 'S', bars: mk([100, 100, 110, 120, 130, 140, 150]), tick: 0.01, amountStep: null }];
    const base = { initialCapital: 2000, maxPositions: 0, maxInvestedPct: 0, leverage: 5, financingPctYear: 0 };
    const iso = simulatePortfolioWith(strat, A, null, { ...base, marginMode: 'Isolada' }, '1d'); const cross = simulatePortfolioWith(strat, A, null, { ...base, marginMode: 'Cruzada' }, '1d');
    expect(iso.liquidations).toBe(1); expect(iso.trades).toHaveLength(1); expect(iso.trades[0]!.asset).toBe('CAI'); expect(iso.trades[0]!.exitComment).toBe('LIQUIDAÇÃO'); expect(iso.open.map((o) => o.asset)).toEqual(['SOBE']);
    expect(cross.liquidations).toBe(0); expect(cross.open.map((o) => o.asset).sort()).toEqual(['CAI', 'SOBE']);
    identities(iso, 2000); identities(cross, 2000);
  });
  it('funding dos perpétuos: custo sobre o nocional proporcional ao tempo, incluído no lucro da operação; sem funding em spot', () => {
    const pool = new SharedPool(1000, 0, 0, -Infinity, 2, 0, { fundingPct8h: 0.01 }); const b = mkBroker(pool); b.placeEntry(10, 'BUY', ''); b.openSells(bar(1, 100)); b.openBuys(bar(1, 100)); b.intrabar(bar(1, 100)); b.lastMark = 100;
    pool.accrue(24 * 3_600_000);   // 3 períodos de 8 h
    expect(pool.interestTotal).toBeCloseTo(1000 * 0.0001 * 3, 8); expect(pool.debt()).toBeCloseTo(500.5 + 0.3, 6);
    b.placeClose('S', ''); b.openSells(bar(2, 100)); b.openBuys(bar(2, 100)); b.intrabar(bar(2, 100));
    expect(b.trades[0]!.financing).toBeCloseTo(0.3, 8); expect(b.trades[0]!.net).toBeCloseTo(-1 - 1 - 0.3, 6); expect(pool.cash).toBeCloseTo(1000 + b.trades[0]!.net, 6);
    const spot = new SharedPool(1000); const s = mkBroker(spot); s.placeEntry(1, 'BUY', ''); s.openSells(bar(1, 100)); s.openBuys(bar(1, 100)); s.lastMark = 100; spot.accrue(86_400_000); expect(spot.interestTotal).toBe(0);
  });
  it('vencimento (Futuros): no fim das velas de um contrato a posição aberta liquida-se ao último fecho dele; noutros mercados fica aberta', () => {
    const t0 = Date.UTC(2024, 0, 1); const mkBars = (n: number) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * 86_400_000, o: 100 + i, h: 110 + i, l: 90 + i, c: 100 + i + 0.5, v: 1 }));
    const strat: PortfolioStrategy = {
      id: 'mini', name: 'mini', signalLabels: [], minBars: 1, exitReasons: {}, openWindow: {}, fromCommon: () => ({}), checkTimeframe: () => null,
      create(_a, p, _tf, pool): AssetEngine {
        const b = new Broker({ initialCapital: p.initialCapital, commissionPct: 0, slippage: 0, tick: 0.01 }, pool); let n = 0;
        return { member: b, openSells: (x) => b.openSells(x), openBuys: (x) => b.openBuys(x), intrabar: (x) => { b.intrabar(x); }, mark: (x) => { b.lastMark = x.c; }, close: () => { if (n++ === 0) b.placeEntry(1, 'BUY', ''); }, signals: () => ({}),
          report: (last) => ({ trades: b.trades, rejections: b.rejections, commissionsPaid: 0, open: b.positionSize && last ? [{ entryT: 0, entryPrice: b.avgPrice, entryComment: 'BUY', qty: b.positionSize, value: b.positionSize * last.c, unrealized: b.openProfit(last.c) }] : [], pending: [] }) };
      },
    };
    const A = [{ key: 'EXPIRA', ticker: 'E', bars: mkBars(5), tick: 0.01, amountStep: null }, { key: 'VIVO', ticker: 'V', bars: mkBars(12), tick: 0.01, amountStep: null }];
    const fut = simulatePortfolioWith(strat, A, null, { initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, market: 'Futuros' }, '1d');
    const e = fut.trades.find((t) => t.asset === 'EXPIRA')!; expect(e.exitComment).toBe('VENCIMENTO'); expect(e.exitT).toBe(A[0]!.bars[4]!.t); expect(e.exitPrice).toBeCloseTo(104.5, 8);
    expect(fut.open.map((o) => o.asset)).toEqual(['VIVO']);                                  // o contrato que continua a negociar fica aberto
    identities(fut, 10000);
    const spot = simulatePortfolioWith(strat, A, null, { initialCapital: 10000, maxPositions: 0, maxInvestedPct: 0, market: 'Spot' }, '1d');
    expect(spot.trades).toHaveLength(0); expect(spot.open.map((o) => o.asset).sort()).toEqual(['EXPIRA', 'VIVO']);
  });
});

describe('Banca rebentada: a simulação termina nesse dia', () => {
  const t0 = Date.UTC(2024, 0, 1);
  const mkBars = (closes: number[]) => closes.map((c, i) => ({ t: t0 + i * 86_400_000, o: i === 0 ? 100 : closes[i - 1]!, h: Math.max(c, closes[i - 1] ?? c), l: Math.min(c, closes[i - 1] ?? c), c, v: 1 }));
  const strat: PortfolioStrategy = {
    id: 'mini', name: 'mini', signalLabels: [], minBars: 1, exitReasons: {}, openWindow: {}, fromCommon: () => ({}), checkTimeframe: () => null,
    create(_a, p, _tf, pool): AssetEngine {
      const b = new Broker({ initialCapital: p.initialCapital, commissionPct: 0, slippage: 0, tick: 0.01 }, pool); let n = 0;
      return { member: b, openSells: (x) => b.openSells(x), openBuys: (x) => b.openBuys(x), intrabar: (x) => { b.intrabar(x); }, mark: (x) => { b.lastMark = x.c; }, close: () => { if (n++ === 0) b.placeEntry(100, 'BUY', ''); }, signals: () => ({}),
        report: (last) => ({ trades: b.trades, rejections: b.rejections, commissionsPaid: 0, open: b.positionSize && last ? [{ entryT: 0, entryPrice: b.avgPrice, entryComment: 'BUY', qty: b.positionSize, value: b.positionSize * last.c, unrealized: b.openProfit(last.c) }] : [], pending: [] }) };
    },
  };
  const A = (closes: number[]) => [{ key: 'X', ticker: 'X', bars: mkBars(closes), tick: 0.01, amountStep: null }];
  it('uma queda a pique com 5× (a equity passa a ≤ 0 num só fecho): avisa, liquida o que resta e para nesse dia', () => {
    const pf = simulatePortfolioWith(strat, A([100, 100, 70, 40, 20, 10]), null, { initialCapital: 2000, maxPositions: 0, maxInvestedPct: 0, leverage: 5, financingPctYear: 0 }, '1d');
    expect(pf.ruin).not.toBeNull(); expect(pf.ruin!.equity).toBeLessThanOrEqual(0); expect(pf.ruin!.t).toBe(t0 + 2 * 86_400_000);                 // o dia em que o preço caiu a 70
    expect(pf.days.at(-1)!.t).toBe(pf.ruin!.t); expect(pf.days).toHaveLength(3); expect(pf.open).toHaveLength(0); expect(pf.trades[0]!.exitComment).toBe('LIQUIDAÇÃO');
    expect(pf.days.at(-1)!.equity).toBeCloseTo(pf.ruin!.equity, 9); expect(pf.days.at(-1)!.positions).toBe(0);
  });
  it('sem rebentar (spot, ou queda que não zera a equity) não há aviso e a simulação corre até ao fim', () => {
    const spot = simulatePortfolioWith(strat, A([100, 100, 70, 40, 20, 10]), null, { initialCapital: 20000, maxPositions: 0, maxInvestedPct: 0 }, '1d');
    expect(spot.ruin).toBeNull(); expect(spot.days).toHaveLength(6); expect(spot.open).toHaveLength(1);                                    // perdeu muito mas a banca não zerou
    const lev = simulatePortfolioWith(strat, A([100, 100, 105, 110]), null, { initialCapital: 2000, maxPositions: 0, maxInvestedPct: 0, leverage: 5 }, '1d');
    expect(lev.ruin).toBeNull(); expect(lev.days).toHaveLength(4);
  });
});
