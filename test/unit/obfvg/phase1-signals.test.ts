import { describe, expect, it } from 'vitest';
import { compareCol, runDaily, type ColSpec } from './harness.ts';
import { DATASETS } from './fixtures.ts';

for (const { sym, ver } of DATASETS) {
const run = runDaily({}, sym, ver);
const nConf = run.tv.filter((x) => x['ST_bar_confirmed'] === 1).length;
const TOL = 1e-9;
const cols: ColSpec[] = [
  { csv: 'ST_direction', rec: 'direction', tol: 0 }, { csv: 'ST_star', rec: 'star', tol: 0 }, { csv: 'ST_source_code', rec: 'sourceCode', tol: 0 },
  { csv: 'ST_signal_close', rec: 'signalClose', tol: 0 }, { csv: 'ST_entry', rec: 'entry', tol: TOL }, { csv: 'ST_sl', rec: 'sl', tol: TOL },
  { csv: 'ST_tp', rec: 'tp', tol: TOL }, { csv: 'ST_rr', rec: 'rr', tol: TOL }, { csv: 'ST_plan_ok', rec: 'planOk', tol: 0 }, { csv: 'ST_has_ref', rec: 'hasRef', tol: 0 },
  { csv: 'ST_quality_buy', rec: 'qualityBuy', tol: 0 }, { csv: 'ST_quality_sell', rec: 'qualitySell', tol: 0 },
  { csv: 'ST_score_buy', rec: 'scoreBuy', tol: 0 }, { csv: 'ST_score_sell', rec: 'scoreSell', tol: 0 },
  { csv: 'ST_fuel_ratio', rec: 'fuelRatio', tol: TOL }, { csv: 'ST_structural_proofs', rec: 'structuralProofs', tol: 0 }, { csv: 'ST_structural_state', rec: 'structuralState', tol: 0 },
  { csv: 'ST_raw_flags', rec: 'rawFlags', tol: 0 }, { csv: 'ST_body_atr', rec: 'bodyAtr', tol: TOL }, { csv: 'ST_close_position', rec: 'closePosition', tol: TOL },
  { csv: 'ST_min_quality', rec: 'minQuality', tol: 0 }, { csv: 'ST_min_tick', rec: 'minTick', tol: 0 }, { csv: 'ST_score_max', rec: 'scoreMax', tol: 0 },
  { csv: 'ST_cooldown_bars', rec: 'cooldownBars', tol: 0 }, { csv: 'ST_htf_seconds', rec: 'htfSeconds', tol: 0 }, { csv: 'ST_tf_seconds', rec: 'tfSeconds', tol: 0 },
  { csv: 'ST_htf_enabled', rec: 'htfEnabled', tol: 0 }, { csv: 'ST_regime_enabled', rec: 'regimeEnabled', tol: 0 },
];

describe(`${sym} ${ver} · ` + 'OB/FVG Fase 1 · sinais, qualidade e níveis (contra o CSV do TradingView, 599 velas confirmadas)', () => {
  it.each(cols)('$csv', (spec) => {
    const r = compareCol(run, spec);
    expect(r.n).toBe(nConf);
    expect(r, JSON.stringify(r)).toMatchObject({ bad: 0 });
  });
});

describe(`${sym} ${ver} · ` + 'as setas SUPER do CSV coincidem uma a uma', () => {
  it('mesmas velas, direção, origem e níveis; e nenhuma seta a mais', () => {
    const tvEv = run.tv.flatMap((r, i) => (r['ST_direction'] !== 0 ? [i] : []));
    const ours = run.tv.flatMap((r, i) => (run.recs[run.offset + i]!['direction'] !== 0 && r['ST_bar_confirmed'] === 1 ? [i] : []));
    expect(tvEv.length).toBeGreaterThan(5);
    expect(ours).toEqual(tvEv);
    // a comparação de níveis não é vazia: 11 entradas/SL/TP/R:R comparadas
    for (const col of ['ST_entry', 'ST_sl', 'ST_tp', 'ST_rr']) expect(tvEv.every((i) => !Number.isNaN(run.tv[i]![col]!))).toBe(true);
  });
  it('a versão do CSV é a anunciada; o motor reporta 14704 (v14.7.4-R), a única coluna que difere de propósito no 14703', () => {
    expect(new Set(run.tv.map((r) => r['ST_version']))).toEqual(new Set([Number(ver.slice(1))]));
    expect(run.recs.at(-1)!['version']).toBe(14704);
  });
});
}
