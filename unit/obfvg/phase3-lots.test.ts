import { describe, expect, it } from 'vitest';
import { compareCol, runDaily, type ColSpec } from './harness.ts';
import { DATASETS } from './fixtures.ts';

for (const { sym, ver } of DATASETS) {
const run = runDaily({}, sym, ver);
const nConf = run.tv.filter((x) => x['ST_bar_confirmed'] === 1).length;
const cols: ColSpec[] = [
  { csv: 'EX_cash', rec: 'exCash', tol: 1e-9 }, { csv: 'EX_equity', rec: 'exEquity', tol: 1e-9 },
  { csv: 'EX_open_lots', rec: 'exOpenLots', tol: 0 }, { csv: 'EX_realized', rec: 'exRealized', tol: 1e-9 },
];
describe(`${sym} ${ver} · ` + 'OB/FVG Fase 3 · carteira por lotes (EX_* do CSV; o CSV é v14.7.3, ver spec §2)', () => {
  it.each(cols)('$csv', (spec) => {
    const r = compareCol(run, spec);
    expect(r.n).toBe(nConf);
    expect(r, JSON.stringify(r)).toMatchObject({ bad: 0 });
  });
});
}
