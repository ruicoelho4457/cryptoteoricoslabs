import { describe, expect, it } from 'vitest';
import { compareCol, revisedIdx, runDaily, type ColSpec } from './harness.ts';
import { DATASETS } from './fixtures.ts';

for (const { sym, ver } of DATASETS) {
const run = runDaily({}, sym, ver);
const nConf = run.tv.filter((x) => x['ST_bar_confirmed'] === 1).length;
const TOL = 1e-9;
const cols: ColSpec[] = [
  { csv: 'ST_ema_fast', rec: 'emaFast', tol: TOL }, { csv: 'ST_ema_slow', rec: 'emaSlow', tol: TOL }, { csv: 'ST_atr', rec: 'atr', tol: TOL },
  { csv: 'ST_rsi', rec: 'rsi', tol: TOL }, { csv: 'ST_stoch_k', rec: 'slowK', tol: TOL }, { csv: 'ST_volume_avg', rec: 'volAvg', tol: TOL },
  { csv: 'ST_vol_expansion', rec: 'volExp', tol: TOL }, { csv: 'ST_regime', rec: 'regime', tol: 0 }, { csv: 'ST_compression', rec: 'compression', tol: 0 },
  { csv: 'ST_cvd_ltf_used', rec: 'cvdLtfUsed', tol: 0 },
  { csv: 'ST_ema_distance_atr', rec: 'emaDeviation', tol: TOL },
  { csv: 'ST_top_price', rec: 'top', tol: 0 }, { csv: 'ST_bottom_price', rec: 'bottom', tol: 0 }, { csv: 'ST_near_zone_flags', rec: 'nearZoneFlags', tol: 0 },
  { csv: 'ST_htf_fast', rec: 'htfFast', tol: TOL }, { csv: 'ST_htf_slow', rec: 'htfSlow', tol: TOL }, { csv: 'ST_htf_k', rec: 'htfK', tol: TOL },
];

describe(`${sym} ${ver} · ` + 'OB/FVG Fase 1 · base (contra o CSV do TradingView, 599 velas confirmadas)', () => {
  it.each(cols)('$csv', (spec) => {
    const r = compareCol(run, spec);
    expect(r.n).toBe(nConf);
    expect(r, JSON.stringify(r)).toMatchObject({ bad: 0 });
  });
});

describe(`${sym} ${ver} · ` + 'CVD (delta de velas de 1 h): exato fora das velas com volume revisto pelo TradingView', () => {
  const rev = new Set(revisedIdx(run));
  // O TradingView e a API da Binance divergem no volume de poucas velas (≤ 0,05 %): o efeito nas velas de 1 h dessas velas é desconhecido.
  it('há poucas velas revistas e o delta diário é exato (1e-9) em todas as outras', () => {
    expect(rev.size).toBeLessThanOrEqual(10);
    const r = compareCol(run, { csv: 'ST_cvd_delta', rec: 'cvdDelta', tol: 1e-9, skip: (i) => rev.has(i) });
    expect(r, JSON.stringify(r)).toMatchObject({ bad: 0 });
    expect(r.n).toBeGreaterThan(590);
  });
  it('nas velas revistas o desvio é < 1 %', () => {
    const r = compareCol(run, { csv: 'ST_cvd_delta', rec: 'cvdDelta', tol: 1e-2, skip: (i) => !rev.has(i) });
    expect(r, JSON.stringify(r)).toMatchObject({ bad: 0 });
  });
  it('CVD suavizado: exato (1e-9) enquanto a janela de 50+5 velas não contém velas revistas; < 0,1 % no resto', () => {
    const win = 90; const tainted = (i: number) => [...rev].some((j) => i >= j && i < j + win) || i < win;
    const strict = compareCol(run, { csv: 'ST_cvd_proxy', rec: 'cvdProxy', tol: 1e-9, skip: tainted });
    expect(strict, JSON.stringify(strict)).toMatchObject({ bad: 0 });
    expect(strict.n).toBeGreaterThan(100);
    const loose = compareCol(run, { csv: 'ST_cvd_proxy', rec: 'cvdProxy', tol: 1e-3 });
    expect(loose, JSON.stringify(loose)).toMatchObject({ bad: 0 });
  });
});

describe(`${sym} ${ver} · ` + 'categorias de pontuação C1–C4 (flags do CSV)', () => {
  // C4 (fluxo) usa o CVD: exato fora das velas com volume revisto e janela de 90 velas
  it('C1–C3 exatas em todas as velas', () => {
    let bad = 0;
    for (const [i, r] of run.tv.entries()) {
      if (r['ST_bar_confirmed'] !== 1) continue;
      const o = run.recs[run.offset + i]!;
      for (const [csv, key] of [['ST_category_buy_flags', 'categoryBuyFlags'], ['ST_category_sell_flags', 'categorySellFlags']] as const) {
        if (((r[csv]! ^ o[key]!) & 7) !== 0) bad++;
      }
    }
    expect(bad).toBe(0);
  });
  it('C4 (fluxo) exata em todas as velas fora da vizinhança de velas revistas', () => {
    const rev = revisedIdx(run); const near = (i: number) => rev.some((j) => i >= j && i < j + 90) || i < 90;
    let bad = 0; let n = 0;
    for (const [i, r] of run.tv.entries()) {
      if (r['ST_bar_confirmed'] !== 1 || near(i)) continue;
      const o = run.recs[run.offset + i]!; n++;
      for (const [csv, key] of [['ST_category_buy_flags', 'categoryBuyFlags'], ['ST_category_sell_flags', 'categorySellFlags']] as const) {
        if (((r[csv]! ^ o[key]!) & 8) !== 0) bad++;
      }
    }
    expect(n).toBeGreaterThan(100); expect(bad).toBe(0);
  });
});
}
