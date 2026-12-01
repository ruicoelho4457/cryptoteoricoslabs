import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { loadKlines } from '../obfvg/fixtures.ts';
import { GalaxylevelR24, btcContext } from '../../../src/strategies/galaxylevel-r24/engine.ts';
import { GL_DEFAULTS } from '../../../src/strategies/galaxylevel-r24/params.ts';
import { simulatePortfolioWith } from '../../../src/strategies/portfolio-core.ts';
import { glPortfolio } from '../../../src/strategies/portfolio-strategies.ts';
import { simulatePortfolio, type PortfolioAsset, type PortfolioParams } from '../../../src/strategies/galaxylevel-r24/portfolio.ts';
import { naive, type Bars } from './gl-naive.ts';

const TICK = 0.01; const STEP = 0.00001;
const btc = loadKlines('1d', 'BTCUSDT') as Bars; const eth = loadKlines('1d', 'ETHUSDT') as Bars;
const P = (over: Partial<PortfolioParams> = {}): PortfolioParams => ({ ...GL_DEFAULTS, maxPositions: 0, maxInvestedPct: 0, ...over });
const asset = (key: string, bars: Bars): PortfolioAsset => ({ key, ticker: key, bars, tick: TICK, amountStep: STEP });
/** Ativo sintético: os preços do BTC a outra escala e com volume diferente, com os mesmos sinais mas de outro tamanho (para haver posições em simultâneo). */
const r2 = (x: number): number => Math.round(x * 100) / 100;   // preços na grelha do tick, como os reais
const scaled = (f: number, vf: number): Bars => btc.map((b) => ({ t: b.t, o: r2(b.o * f), h: r2(b.h * f), l: r2(b.l * f), c: r2(b.c * f), v: b.v * vf }));
void readFileSync; void join; void gunzipSync;

describe('Carteira · um ativo = o backtest do ativo (a prova principal)', () => {
  it('as operações, o saldo e a equity diária coincidem exatamente com o motor de um só ativo', () => {
    const single = new GalaxylevelR24(GL_DEFAULTS, TICK, STEP, '1d'); const ctx = btcContext(btc); for (const k of btc) single.step(k, ctx.get(k.t));
    const pf = simulatePortfolio([asset('BTC', btc)], btc, P());
    expect(pf.trades).toHaveLength(single.broker.trades.length); expect(pf.trades.length).toBeGreaterThan(5);
    pf.trades.forEach((t, i) => { const s = single.broker.trades[i]!; expect([t.entryT, t.exitT, t.entryPrice, t.exitPrice, t.qty, t.entryComment]).toEqual([s.entryT, s.exitT, s.entryPrice, s.exitPrice, s.qty, s.entryComment]); expect(Math.abs(t.net - s.net)).toBeLessThan(1e-9); });
    expect(pf.days).toHaveLength(btc.length);
    pf.days.forEach((d, i) => expect(Math.abs(d.equity - single.recs[i]!.equity), `dia ${i}`).toBeLessThan(1e-7));
    expect(pf.rejections).toHaveLength(0);
  });
});

describe('Carteira · vários ativos, um só saldo', () => {
  const assets = [asset('BTC', btc), asset('ETH', eth), asset('BTCx0.07', scaled(0.07, 3)), asset('BTCx12', scaled(12, 0.5))];
  const params = P({ pesoEstrela: 30, pesoRutura: 15 });   // pesos altos: o saldo esgota-se e há recusas
  const pf = simulatePortfolio(assets, btc, params);
  it('o saldo nunca fica negativo, a equity é saldo + posições, e o lucro bate com as operações', () => {
    for (const d of pf.days) { expect(d.cash).toBeGreaterThanOrEqual(-1e-6); expect(Math.abs(d.equity - (d.cash + d.invested))).toBeLessThan(1e-6); expect(d.positions).toBeLessThanOrEqual(assets.length); }
    const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
    expect(Math.abs(last.equity - (10000 + realized + unreal))).toBeLessThan(1e-6);
    expect(Math.max(...pf.days.map((d) => d.positions))).toBeGreaterThan(1);                  // houve posições em simultâneo
    expect(pf.rejections.length).toBeGreaterThan(0); expect(pf.rejections.every((r) => ['sem saldo', 'quantidade nula'].includes(r.reason))).toBe(true);
    expect(pf.summary.netProfit).toBeCloseTo(realized, 6); expect(pf.summary.totalTrades).toBe(pf.trades.length);
  });
  it('o lucro realizado conta para dimensionar: com a mesma lista, mais capital não reduz as entradas e as operações crescem com a equity', () => {
    const one = simulatePortfolio([asset('BTC', btc)], btc, P());
    const sizes = one.trades.map((t) => t.entryPrice * t.qty); let eq = 10000; const w = (c: string): number => (c === 'BUY ★' ? 3.75 : 1.875) / 100;
    one.trades.forEach((t, i) => { expect(Math.abs(sizes[i]! - eq * w(t.entryComment)) / sizes[i]!).toBeLessThan(0.01); eq += t.net; });   // cada entrada ≈ peso × (capital + lucro já realizado)
  });
  it('limites opcionais: máximo de posições e de exposição', () => {
    const a = simulatePortfolio(assets, btc, { ...params, maxPositions: 2 }); expect(Math.max(...a.days.map((d) => d.positions))).toBeLessThanOrEqual(2); expect(a.rejections.some((r) => r.reason === 'limite de posições')).toBe(true);
    const b = simulatePortfolio(assets, btc, { ...params, maxInvestedPct: 40 }); expect(b.rejections.some((r) => r.reason === 'limite de exposição')).toBe(true);
    for (const d of b.days) expect((100 * d.invested) / d.equity).toBeLessThan(100);
  });
  it('resumo por ativo: operações e lucro somam o total', () => {
    expect(pf.assets.reduce((s, a) => s + a.trades, 0)).toBe(pf.trades.length); expect(pf.assets.reduce((s, a) => s + a.netProfit, 0)).toBeCloseTo(pf.summary.netProfit, 6);
    expect(new Set(pf.trades.map((t) => t.asset))).toEqual(new Set(pf.assets.filter((a) => a.trades > 0).map((a) => a.key)));
  });
});

/** Simulador INGÉNUO da carteira (sinais por ativo da referência independente; saldo, filas e limites escritos à parte). */
function naivePortfolio(assets: Array<{ key: string; bars: Bars }>, p: PortfolioParams): { trades: Array<{ asset: string; ei: number; xi: number; ep: number; xp: number; qty: number; net: number }>; equity: number[]; rejected: number } {
  const S = assets.map((a) => naive(a.bars, btc, p)); const idx = assets.map((a) => new Map(a.bars.map((b, i) => [b.t, i])));
  const times = [...new Set(assets.flatMap((a) => a.bars.map((b) => b.t)))].sort((x, y) => x - y);
  type Pos = { ei: number; ep: number; qty: number; fee: number; atr0: number; hi: number; mark: number; id: string };
  const pos: Array<Pos | null> = assets.map(() => null); const pend: Array<{ k: 'buy'; qty: number; id: string; atr0: number } | { k: 'sell' } | null> = assets.map(() => null); const prolong = assets.map(() => false);
  const trades: Array<{ asset: string; ei: number; xi: number; ep: number; xp: number; qty: number; net: number }> = []; const equity: number[] = []; let cash = p.initialCapital; let rejected = 0;
  const invested = (): number => pos.reduce((s, x) => s + (x ? x.qty * x.mark : 0), 0);
  for (const t of times) {
    const present = assets.map((_, k) => k).filter((k) => idx[k]!.has(t));
    const sells = present.filter((k) => pend[k]?.k === 'sell' && pos[k]); const buys = present.filter((k) => pend[k]?.k === 'buy' && !pos[k]);
    for (const k of sells) { const i = idx[k]!.get(t)!; const q = pos[k]!; const xp = assets[k]!.bars[i]!.o; const fee = (xp * q.qty * p.commissionPct) / 100; cash += xp * q.qty - fee; trades.push({ asset: assets[k]!.key, ei: q.ei, xi: i, ep: q.ep, xp, qty: q.qty, net: (xp - q.ep) * q.qty - q.fee - fee }); pos[k] = null; }
    for (const k of buys) {
      const i = idx[k]!.get(t)!; const pd = pend[k] as { k: 'buy'; qty: number; id: string; atr0: number }; const ep = assets[k]!.bars[i]!.o; const fee = (ep * pd.qty * p.commissionPct) / 100; const cost = ep * pd.qty + fee;
      const open = pos.filter(Boolean).length; const now = cash + invested();
      const limit = (p.maxPositions > 0 && open >= p.maxPositions) || (p.maxInvestedPct > 0 && ((invested() + cost) / now) * 100 > p.maxInvestedPct + 1e-9);
      if (cost <= cash + 1e-9 && !limit) { cash -= cost; pos[k] = { ei: i, ep, qty: pd.qty, fee, atr0: pd.atr0, hi: -Infinity, mark: ep, id: pd.id }; } else rejected++;
    }
    for (const k of present) pend[k] = null;
    for (const k of present) if (pos[k]) pos[k]!.mark = assets[k]!.bars[idx[k]!.get(t)!]!.c;
    const eq = cash + invested(); equity.push(eq);
    for (const k of present) {
      const i = idx[k]!.get(t)!; const B = assets[k]!.bars; const s = S[k]!; const q = pos[k];
      if (q) { const velas = i - q.ei + 1; q.hi = Math.max(q.hi, B[i]!.h); if (velas === 20) { prolong[k] = q.hi >= q.ep + 3 * q.atr0 && B[i]!.c >= q.ep + 1.5 * q.atr0 && B[i]!.c >= s.e21[i]!; if (!prolong[k]) pend[k] = { k: 'sell' }; } else if (velas === 40 && prolong[k]) pend[k] = { k: 'sell' }; }
      else {
        prolong[k] = false; const est = s.sigS[i]! && p.modoEntradas !== 'Só BUY ★★'; const rut = s.r24[i]! && p.modoEntradas !== 'Só BUY ★';
        if (B[i]!.t >= p.inicioEntradas && B[i]!.t <= p.fimEntradas && (est || rut) && eq > 0) { const val = p.tipoStake === 'Valor fixo' ? p.stake : eq * ((est ? p.pesoEstrela : p.pesoRutura) / 100); const qb = val / B[i]!.c; const qq = Math.floor(qb / STEP) * STEP; if (qq > 0) pend[k] = { k: 'buy', qty: qq, id: est ? 'BUY ★' : 'BUY ★★', atr0: s.at14[i]! }; }
      }
    }
  }
  return { trades, equity, rejected };
}

describe('Carteira · contra um simulador ingénuo da carteira', () => {
  const list = [{ key: 'BTC', bars: btc }, { key: 'ETH', bars: eth }, { key: 'BTCx0.07', bars: scaled(0.07, 3) }, { key: 'BTCx12', bars: scaled(12, 0.5) }];
  const CONFIGS: Array<[string, Partial<PortfolioParams>]> = [['pesos altos (recusas por saldo)', { pesoEstrela: 30, pesoRutura: 15 }], ['stake fixa 1500/700 (recusas por saldo)', { tipoStake: 'Valor fixo', stake: 1500 }], ['stake fixa 300/150, máx. 2 posições', { tipoStake: 'Valor fixo', stake: 300, maxPositions: 2 }], ['predefinido', {}], ['máx. 2 posições', { pesoEstrela: 30, pesoRutura: 15, maxPositions: 2 }], ['exposição máx. 40 %', { pesoEstrela: 30, pesoRutura: 15, maxInvestedPct: 40 }], ['capital 3000, janela 2021–2023', { initialCapital: 3000, pesoEstrela: 20, inicioEntradas: Date.UTC(2021, 0, 1), fimEntradas: Date.UTC(2023, 11, 31, 23, 59) }]];
  it.each(CONFIGS)('%s: as mesmas operações, equity diária e recusas', (_n, over) => {
    const p = P(over); const pf = simulatePortfolio(list.map((a) => asset(a.key, a.bars)), btc, p); const ref = naivePortfolio(list, p);
    expect(pf.trades.length, 'nº de operações').toBe(ref.trades.length); expect(ref.trades.length).toBeGreaterThan(3);
    const key = (x: { asset: string; ei: number; xi: number }): string => `${x.asset}|${x.ei}|${x.xi}`;
    const mine = pf.trades.map((t) => { const a = list.find((x) => x.key === t.asset)!; const ix = new Map(a.bars.map((b, i) => [b.t, i])); return { asset: t.asset, ei: ix.get(t.entryT)!, xi: ix.get(t.exitT)!, ep: t.entryPrice, xp: t.exitPrice, qty: t.qty, net: t.net }; });
    const refSorted = [...ref.trades].sort((x, y) => key(x).localeCompare(key(y))); const mineSorted = [...mine].sort((x, y) => key(x).localeCompare(key(y)));
    mineSorted.forEach((t, i) => { const r = refSorted[i]!; expect(key(t), `op ${i}`).toBe(key(r)); expect(t.ep).toBe(r.ep); expect(t.xp).toBe(r.xp); expect(t.qty).toBeCloseTo(r.qty, 12); expect(Math.abs(t.net - r.net)).toBeLessThan(1e-7); });
    expect(pf.days).toHaveLength(ref.equity.length); pf.days.forEach((d, i) => expect(Math.abs(d.equity - ref.equity[i]!), `dia ${i}`).toBeLessThan(1e-6));
    expect(pf.rejections.length).toBe(ref.rejected);
  });
});

describe('Carteira · as vendas do dia libertam saldo antes das compras desse dia', () => {
  const DAY = 86_400_000;
  const shifted = (k: number): Bars => btc.map((b) => ({ ...b, t: b.t + k * DAY }));
  it.each([1, 7, 19, 20, 21, 22, 40])('ativo desfasado %i dias, quase todo o saldo investido: igual ao simulador ingénuo', (k) => {
    const list = [{ key: 'A', bars: btc }, { key: 'B', bars: shifted(k) }]; const p = P({ pesoEstrela: 92, pesoRutura: 92 });
    const pf = simulatePortfolio(list.map((a) => asset(a.key, a.bars)), btc, p); const ref = naivePortfolio(list, p);
    expect(pf.trades.length).toBe(ref.trades.length); expect(pf.rejections.length).toBe(ref.rejected);
    pf.days.forEach((d, i) => expect(Math.abs(d.equity - ref.equity[i]!)).toBeLessThan(1e-6));
  });
});

describe('Carteira · o período (início e fim) manda', () => {
  const FROM = Date.UTC(2021, 0, 1); const TO = Date.UTC(2023, 5, 30, 23, 59);
  const run = (over: Record<string, unknown> = {}) => simulatePortfolioWith(glPortfolio, [asset('BTC', btc), asset('ETH', eth)], btc, { ...GL_DEFAULTS, inicioEntradas: 0, fimEntradas: Date.UTC(2099, 11, 31), maxPositions: 0, maxInvestedPct: 0, periodFrom: FROM, periodTo: TO, ...over } as never, '1d');
  it('os dias e a equity só existem dentro do período; começa com o capital; pára no fecho do último dia', () => {
    const pf = run();
    expect(pf.days[0]!.t).toBeGreaterThanOrEqual(FROM); expect(pf.days.at(-1)!.t).toBeLessThanOrEqual(TO); expect(pf.days.every((d) => d.t >= FROM && d.t <= TO)).toBe(true);
    expect(pf.days[0]!.t - FROM).toBeLessThan(86_400_000); expect(TO - pf.days.at(-1)!.t).toBeLessThan(86_400_000);
    expect(pf.days[0]!.equity).toBe(10000);
  });
  it('nenhuma entrada antes do início nem saída depois do fim; o que fica aberto marca-se ao fecho do último dia (não se vende)', () => {
    const pf = run();
    expect(pf.trades.length).toBeGreaterThan(2);
    for (const t of pf.trades) { expect(t.entryT).toBeGreaterThanOrEqual(FROM); expect(t.exitT).toBeLessThanOrEqual(TO); }
    const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
    expect(Math.abs(last.equity - (10000 + realized + unreal))).toBeLessThan(1e-6);
    for (const o of pf.open) { const ix = (o.asset === 'BTC' ? btc : eth).findLast((b) => b.t <= TO)!; expect(o.value).toBeCloseTo(o.qty * ix.c, 6); }   // ao fecho do fim do período, não da última vela do histórico
    expect(pf.rejections.every((r) => r.t >= FROM && r.t <= TO)).toBe(true);
  });
  it('os sinais contados são só os do período (contados à parte, no back-test do ativo)', () => {
    const part = run(); const ctx = btcContext(btc); const single = new GalaxylevelR24(GL_DEFAULTS, TICK, STEP, '1d'); for (const k of btc) single.step(k, ctx.get(k.t));
    const inWin = single.recs.filter((r) => r.t >= FROM && r.t <= TO); const a = part.assets.find((x) => x.key === 'BTC')!;
    expect(a.signals['star']).toBe(inWin.filter((r) => r.sigS === 1).length); expect(a.signals['rutura']).toBe(inWin.filter((r) => r.r24Breakout === 1).length);
    expect(a.signals['star']! + a.signals['rutura']!).toBeGreaterThan(0);
  });
  it('«Investido (média)» só conta os dias do período', () => {
    const pf = run(); const frac = pf.days.filter((d) => d.equity > 0).map((d) => (100 * d.invested) / d.equity);
    expect(pf.avgInvestedPct).toBeCloseTo(frac.reduce((a, b) => a + b, 0) / frac.length, 9);
  });
  it('sem período = todo o histórico (como antes)', () => {
    const pf = run({ periodFrom: undefined, periodTo: undefined }); expect(pf.days).toHaveLength(Math.max(btc.length, eth.length));
  });
});
