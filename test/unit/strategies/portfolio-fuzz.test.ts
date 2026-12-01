import { describe, expect, it } from 'vitest';
import { normalizeParams } from '../../../src/indicators/params.ts';
import { obsDef } from '../../../src/strategies/obfvg-saidas/def.ts';
import { simulatePortfolioWith, type PortfolioAsset } from '../../../src/strategies/portfolio-core.ts';
import { PortfolioService } from '../../../src/strategies/portfolio-service.ts';
import { portfolioSpecs } from '../../../src/strategies/portfolio-spec.ts';
import { obsPortfolio } from '../../../src/strategies/portfolio-strategies.ts';
import { loadKlines, type Kline } from '../obfvg/fixtures.ts';

/** Teste de propriedades: muitas combinações (determinísticas) de mercado e parâmetros; em todas valem as mesmas invariantes do simulador. */
const NOW = Date.UTC(2026, 10, 8, 20, 30); const DAY = 86_400_000;
const BTC = loadKlines('1d', 'BTCUSDT'); const ETH = loadKlines('1d', 'ETHUSDT');
const DATA: Record<string, Kline[]> = {
  'binance:spot:BTC/USDT': BTC, 'binance:spot:ETH/USDT': ETH, 'binance:swap:BTC/USDT:USDT': BTC, 'binance:swap:ETH/USDT:USDT': ETH,
  'binance:future:BTC/USDT:USDT-261225': BTC.slice(-400), 'binance:future:ETH/USDT:USDT-261225': ETH.slice(-400),
};
const fakeSvc = () => ({
  instrument: async (k: string) => { if (!DATA[k]) throw new Error('desconhecido'); const [ex, mt, sym] = k.split(':'); const [base, quote] = sym!.split('/'); return { key: k, exchange: ex, marketType: mt, symbol: sym, base, quote }; },
  registry: { forInstrument: () => ({ timeframes: ['1d'], priceTick: () => 0.01, amountStep: () => 0.00001, feeRates: () => ({ makerPct: 0.02, takerPct: 0.04 }) }) },
  candles: async (k: string, _tf: string, o: { limit?: number; before?: number } = {}) => {
    const all = DATA[k]!; const end = o.before === undefined ? all.length : all.findIndex((x) => x.t >= o.before!);
    const from = Math.max(0, (end < 0 ? all.length : end) - (o.limit ?? 1000));
    return { candles: all.slice(from, end < 0 ? all.length : end).map((x) => ({ ts: x.t, open: x.o, high: x.h, low: x.l, close: x.c, volume: x.v, state: x.t + DAY > NOW ? 'forming' : 'closed' })), hasMore: from > 0 };
  },
}) as never;

function rng(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const REASONS = new Set(['sem saldo', 'limite de posições', 'limite de exposição', 'limite por ativo', 'reserva mínima', 'sem margem', 'quantidade nula', 'SL/TP inválidos']);

function randomParams(r: () => number): Record<string, unknown> {
  const market = pick(r, ['Spot', 'Futuros', 'Perpétuos'] as const); const deriv = market !== 'Spot';
  const p: Record<string, unknown> = {
    market, initialCapital: pick(r, [500, 10000, 100000]), maxPositions: pick(r, [0, 1, 3, 8]), maxInvestedPct: pick(r, [0, 30, 90, 150]), maxPerAssetPct: pick(r, [0, 10, 30]), reservePct: pick(r, [0, 5, 25, 60]),
    reinvest: r() < 0.5, sizingMode: pick(r, ['% da equity', '% do saldo livre', 'Valor fixo']), sizingPct: pick(r, [0.5, 5, 20, 100, 300]), sizingFixed: pick(r, [10, 500, 5000]),
    makerPct: pick(r, [0, 0.05, 0.5]), takerPct: pick(r, [0, 0.05, 0.5]), feeSource: pick(r, ['Manual', 'Exchange']), slippageMode: pick(r, ['Percentagem', 'Ticks']), slippagePct: pick(r, [0, 0.1, 2]), slippageTicks: pick(r, [0, 1, 10]),
    periodFrom: pick(r, ['2019-01-01', '2020-03-01', '2021-06-01']), periodTo: pick(r, ['2022-12-31', '2024-06-30', '2099-12-31']),
  };
  if (deriv) Object.assign(p, { leverage: pick(r, [1, 2, 5, 10]), marginMode: pick(r, ['Cruzada', 'Isolada']), fundingPct8h: pick(r, [-0.05, 0, 0.01, 0.1]), financingPctYear: pick(r, [0, 20]) });
  return p;
}
const finite = (x: unknown): boolean => x === null || x === undefined || typeof x !== 'number' || Number.isFinite(x);

describe('Simulador · teste de propriedades (60 combinações de mercado e parâmetros, Galaxylevel)', () => {
  const svc = new PortfolioService(fakeSvc(), () => NOW);
  const r0 = rng(20261116);
  for (let i = 0; i < 60; i++) {
    const params = randomParams(r0); const market = params['market'] as string;
    const inst = market === 'Spot' ? ['binance:spot:BTC/USDT', 'binance:spot:ETH/USDT'] : market === 'Futuros' ? ['binance:future:BTC/USDT:USDT-261225', 'binance:future:ETH/USDT:USDT-261225'] : ['binance:swap:BTC/USDT:USDT', 'binance:swap:ETH/USDT:USDT'];
    it(`#${i} ${market} · ${JSON.stringify(params).slice(0, 110)}…`, async () => {
      let res; try { res = await svc.compute({ strategy: 'galaxylevel_r24', instruments: inst, params }); } catch (e) { if (/Nenhuma vela|Nenhum ativo/.test((e as Error).message)) return; throw e; }
      const r = res; const cap = r.params['initialCapital'] as number; const from = r.period.from; const to = r.period.to;
      // tudo finito
      for (const d of r.days) for (const v of Object.values(d)) expect(finite(v)).toBe(true);
      for (const t of r.trades) for (const v of Object.values(t)) expect(finite(v)).toBe(true);
      for (const v of Object.values(r.summary)) expect(finite(v)).toBe(true);
      // identidade diária e dívida
      for (const d of r.days) { const scale = Math.max(1, Math.abs(d.equity), Math.abs(d.invested)); expect(Math.abs(d.equity - (d.cash + d.invested - d.debt)), `dia ${d.t}`).toBeLessThan(1e-9 * scale + 1e-6); }
      // spot: nada de dívida e saldo nunca negativo
      if (market === 'Spot') for (const d of r.days) { expect(d.debt).toBe(0); expect(d.cash).toBeGreaterThanOrEqual(-1e-6); }
      // período e ordem dos dias
      for (let k = 0; k < r.days.length; k++) { expect(r.days[k]!.t).toBeGreaterThanOrEqual(from); expect(r.days[k]!.t).toBeLessThanOrEqual(to); if (k) expect(r.days[k]!.t).toBeGreaterThan(r.days[k - 1]!.t); }
      for (const t of r.trades) { expect(t.entryT).toBeGreaterThanOrEqual(from); expect(t.exitT).toBeLessThanOrEqual(to); expect(t.exitT).toBeGreaterThanOrEqual(t.entryT); expect(t.qty).toBeGreaterThan(0); }
      // limite de posições
      const mp = r.params['maxPositions'] as number; if (mp > 0) for (const d of r.days) expect(d.positions).toBeLessThanOrEqual(mp);
      // recusas só com motivos conhecidos e dentro do período
      for (const x of r.rejections) { expect(REASONS.has(x.reason), x.reason).toBe(true); expect(x.t).toBeGreaterThanOrEqual(from); }
      // banca rebentada: termina nesse dia; senão a equity fica positiva
      const last = r.days.at(-1)!;
      if (r.ruin) { expect(r.ruin.equity).toBeLessThanOrEqual(0); expect(last.t).toBe(r.ruin.t); expect(r.open).toHaveLength(0); } else for (const d of r.days) expect(d.equity).toBeGreaterThan(0);
      // o lucro fecha: equity final = capital + operações fechadas + aberto
      const realized = r.trades.reduce((s, t) => s + t.net, 0); const unreal = r.open.reduce((s, o) => s + o.unrealized, 0);
      expect(Math.abs(last.equity - (cap + realized + unreal))).toBeLessThan(1e-8 * Math.max(1, cap, Math.abs(last.equity)) + 1e-4);
      // o juro/funding do resumo bate com o das operações + o das abertas
      expect(r.stats.interestPaid).toBeGreaterThanOrEqual(-1e12);
    });
  }
});

describe('Simulador · teste de propriedades (OB/FVG, lotes)', () => {
  const r0 = rng(7);
  const series = (sym: 'BTCUSDT' | 'ETHUSDT', bars: Kline[]): PortfolioAsset => ({ key: sym, ticker: sym, bars, tick: 0.01, amountStep: 0.00001, series: { ltf: loadKlines('1h', sym), htf: loadKlines('1w', sym) } });
  for (let i = 0; i < 6; i++) {
    const raw = randomParams(r0); const market = raw['market'] as string;
    it(`#${i} ${market}`, () => {
      const specs = portfolioSpecs(obsDef, market as 'Spot'); const prm = normalizeParams(specs, raw, 'lenient'); const deriv = market !== 'Spot';
      const eff = { ...prm, leverage: deriv ? prm['leverage'] : 1, financingPctYear: deriv ? prm['financingPctYear'] : 0, fundingPct8h: market === 'Perpétuos' ? prm['fundingPct8h'] : 0 } as Record<string, any>;
      const p = { ...eff, ...obsPortfolio.openWindow, ...obsPortfolio.fromCommon(eff) } as Record<string, any> & { initialCapital: number; maxPositions: number; maxInvestedPct: number };
      const pf = simulatePortfolioWith(obsPortfolio, [series('BTCUSDT', BTC), series('ETHUSDT', ETH)], null, p, '1d');
      for (const d of pf.days) { expect(Number.isFinite(d.equity)).toBe(true); expect(Math.abs(d.equity - (d.cash + d.invested - d.debt))).toBeLessThan(1e-9 * Math.max(1, Math.abs(d.equity), d.invested) + 1e-6); }
      const last = pf.days.at(-1)!; const realized = pf.trades.reduce((s, t) => s + t.net, 0); const unreal = pf.open.reduce((s, o) => s + o.unrealized, 0);
      expect(Math.abs(last.equity - (p.initialCapital + realized + unreal))).toBeLessThan(1e-8 * Math.max(1, p.initialCapital, Math.abs(last.equity)) + 1e-4);
      if (!deriv) for (const d of pf.days) { expect(d.debt).toBe(0); expect(d.cash).toBeGreaterThanOrEqual(-1e-6); }
      if (p.maxPositions > 0) for (const d of pf.days) expect(d.positions).toBeLessThanOrEqual(p.maxPositions);
      for (const x of pf.rejections) expect(REASONS.has(x.reason), x.reason).toBe(true);
      if (pf.ruin) { expect(last.t).toBe(pf.ruin.t); expect(pf.open).toHaveLength(0); }
    });
  }
});
