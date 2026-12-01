import { describe, expect, it } from 'vitest';
import { ScriptBroker, type ScriptBrokerConfig, type SBar } from '../../../src/script/broker.ts';

/** Invariantes do emulador de ordens com milhares de sequências aleatórias de entradas, saídas (stop, limite, trailing), fechos e inversões. */
function rng(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;

function simulate(seed: number) {
  const r = rng(seed); const tick = pick(r, [0.01, 0.1, 1]);
  const cfg: ScriptBrokerConfig = { initialCapital: pick(r, [1000, 10000]), commissionPct: pick(r, [0, 0.1, 0.5]), slippageTicks: pick(r, [0, 1, 3]), slippagePct: pick(r, [0, 0.05]), tick, amountStep: pick(r, [null, 0.001]), qtyType: pick(r, ['percent_of_equity', 'cash', 'fixed'] as const), qtyValue: 0 };
  cfg.qtyValue = cfg.qtyType === 'percent_of_equity' ? pick(r, [10, 50, 100]) : cfg.qtyType === 'cash' ? pick(r, [100, 2000]) : pick(r, [0.01, 1]);
  const b = new ScriptBroker(cfg); const bars: SBar[] = []; let px = 100 + r() * 50;
  const levels = new Map<number, { dir: 'long' | 'short'; stop: number; limit: number | null; trail: boolean }>();   // por vela onde a ordem foi colocada
  let equityOk = true; const eq: number[] = [];
  for (let i = 0; i < 300; i++) {
    const o = px * (1 + (r() - 0.5) * 0.02); const c = o * (1 + (r() - 0.5) * 0.06); const h = Math.max(o, c) * (1 + r() * 0.02); const l = Math.min(o, c) * (1 - r() * 0.02); const bar = { t: i * 86_400_000, o: Number(o.toFixed(2)), h: Number(h.toFixed(2)), l: Number(l.toFixed(2)), c: Number(c.toFixed(2)) };
    bar.h = Math.max(bar.h, bar.o, bar.c); bar.l = Math.min(bar.l, bar.o, bar.c); px = bar.c; bars.push(bar);
    b.processBar(bar);
    // o «script» corre ao fecho
    const before = b.trades.length; void before;
    const x = r();
    if (x < 0.12) b.placeEntry(pick(r, ['L', 'S']), pick(r, ['long', 'short'] as const), r() < 0.5 ? null : pick(r, [0.5, 2, 10]), 'in');
    else if (x < 0.17) b.placeClose(r() < 0.5 ? null : 'L', 'cl'); else if (x < 0.19) b.cancelAll();
    const pos = b.positionSize;
    if (pos !== 0) {
      const long = pos > 0; const avg = b.avgPrice; const sl = 0.01 + r() * 0.06; const tp = 0.01 + r() * 0.08; const trail = r() < 0.3;
      levels.set(i, { dir: long ? 'long' : 'short', stop: long ? avg * (1 - sl) : avg * (1 + sl), limit: trail ? null : long ? avg * (1 + tp) : avg * (1 - tp), trail });
      if (trail) b.placeExit('X', null, null, null, 'TR', { offset: avg * sl, activation: r() < 0.5 ? null : long ? avg * 1.02 : avg * 0.98 }, null);
      else b.placeExit('X', null, long ? avg * (1 - sl) : avg * (1 + sl), long ? avg * (1 + tp) : avg * (1 - tp), 'SL', null, { profit: 'TP', loss: 'SL', trail: null });
    }
    b.lastClose = bar.c; eq.push(b.equity(bar.c));
    if (!Number.isFinite(eq.at(-1)!)) equityOk = false;
  }
  return { b, bars, cfg, levels, eq, equityOk };
}

describe('emulador de ordens · invariantes (fuzz)', () => {
  it('1000 sequências aleatórias: identidades, limites dos preços, ordem das operações e determinismo', () => {
    let trades = 0; let shorts = 0; let sl = 0; let tp = 0; let tr = 0; let rejected = 0;
    for (let seed = 1; seed <= 1000; seed++) {
      const { b, bars, cfg, equityOk, eq, levels } = simulate(seed); const again = simulate(seed);
      expect(again.b.trades, `determinismo ${seed}`).toEqual(b.trades); expect(equityOk, `equity finita ${seed}`).toBe(true);
      const byT = new Map(bars.map((x) => [x.t, x])); const tol = cfg.slippageTicks * cfg.tick + 0.0005 * 200 + cfg.tick * 1.01;
      let prevExit = -1; let net = 0; let comm = 0;
      for (const t of b.trades) {
        trades++; if (t.dir === 'short') shorts++; if (t.exitComment === 'SL') sl++; if (t.exitComment === 'TP') tp++; if (t.exitComment === 'TR') tr++;
        const k = bars.findIndex((x) => x.t === t.exitT); const lv = levels.get(k - 1); const long = t.dir !== 'short';
        if (lv && lv.dir === (long ? 'long' : 'short') && !lv.trail) {   // a ordem em vigor na vela anterior: o stop nunca sai melhor do que o nível, o alvo nunca pior
          if (t.exitComment === 'SL') expect(long ? t.exitPrice <= lv.stop + cfg.tick : t.exitPrice >= lv.stop - cfg.tick, `stop ${seed} vela ${k}`).toBe(true);
          if (t.exitComment === 'TP') expect(long ? t.exitPrice >= lv.limit! - cfg.tick : t.exitPrice <= lv.limit! + cfg.tick, `alvo ${seed} vela ${k}`).toBe(true);
        }
        const sign = t.dir === 'short' ? -1 : 1; const eb = byT.get(t.entryT)!; const xb = byT.get(t.exitT)!;
        expect(t.qty, `qty ${seed}`).toBeGreaterThan(0); expect(t.exitT).toBeGreaterThanOrEqual(t.entryT); expect(t.entryT, `sobreposição ${seed}`).toBeGreaterThanOrEqual(prevExit); prevExit = t.exitT;
        expect(t.gross).toBeCloseTo(sign * (t.exitPrice - t.entryPrice) * t.qty, 8); expect(t.net).toBeCloseTo(t.gross - t.entryCommission - t.exitCommission, 8);
        expect(t.entryCommission).toBeCloseTo((t.entryPrice * t.qty * cfg.commissionPct) / 100, 8); expect(t.exitCommission).toBeCloseTo((t.exitPrice * t.qty * cfg.commissionPct) / 100, 8);
        // os preços de execução estão dentro da vela em que se executam (± derrapagem e arredondamento ao tick)
        expect(t.entryPrice, `entrada fora da vela ${seed}`).toBeGreaterThanOrEqual(eb.l - tol); expect(t.entryPrice).toBeLessThanOrEqual(eb.h + tol);
        expect(t.exitPrice, `saída fora da vela ${seed}`).toBeGreaterThanOrEqual(xb.l - tol); expect(t.exitPrice).toBeLessThanOrEqual(xb.h + tol);
        if (cfg.amountStep) expect(Math.abs(t.qty / cfg.amountStep - Math.round(t.qty / cfg.amountStep))).toBeLessThan(1e-6);
        net += t.net; comm += t.entryCommission + t.exitCommission;
      }
      expect(b.netProfit).toBeCloseTo(net, 8);
      const open = b.positionSize !== 0; const lastC = bars.at(-1)!.c;
      expect(eq.at(-1)!).toBeCloseTo(cfg.initialCapital + net + b.openProfit(lastC), 6);
      // as comissões pagas = as das operações fechadas + a da entrada da posição aberta
      expect(b.commissionsPaid).toBeGreaterThanOrEqual(comm - 1e-8); if (!open) expect(b.commissionsPaid).toBeCloseTo(comm, 8);
      rejected += b.rejected;
    }
    expect(trades).toBeGreaterThan(2000); expect(shorts).toBeGreaterThan(500); expect(sl).toBeGreaterThan(200); expect(tp).toBeGreaterThan(100); expect(tr).toBeGreaterThan(50); void rejected;
  });
});
