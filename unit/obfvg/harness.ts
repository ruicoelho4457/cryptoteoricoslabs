import { ObFvgEngine, type BarRec } from '../../../src/indicators/obfvg/engine.ts';
import { buildHtf, groupLtf } from '../../../src/indicators/obfvg/mtf.ts';
import { OBFVG_DEFAULTS, type ObFvgParams } from '../../../src/indicators/obfvg/params.ts';
import { loadKlines, loadTv, type Kline, type TvRow } from './fixtures.ts';

const DAY = 86_400_000;
export interface Run { recs: BarRec[]; tv: TvRow[]; daily: Kline[]; offset: number; sym: string; ver: string; eng: ObFvgEngine }

/** Corre o motor sobre TODO o histórico diário (como o TradingView) e alinha com as linhas do CSV. O volume das velas do CSV substitui o da API (é o que o TradingView usou). */
export function runDaily(over: Partial<ObFvgParams> = {}, sym = 'BTCUSDT', ver = 'v14703', confirmedOnly = false): Run {
  const p = { ...OBFVG_DEFAULTS, ...over };
  const tv = loadTv(sym, ver);
  const daily = loadKlines('1d', sym).map((k) => ({ ...k }));
  const tvVol = new Map(tv.map((r) => [r.time * 1000, r['ST_volume']!]));
  for (const k of daily) { const v = tvVol.get(k.t); if (v !== undefined && !Number.isNaN(v)) k.v = v; }
  const ltf = groupLtf(daily, loadKlines('1h', sym), DAY);
  const htf = buildHtf(loadKlines('1w', sym), 7 * DAY, p);
  const eng = new ObFvgEngine(p, 86400, 0.01, 604800);
  const lastConfirmed = Math.max(...tv.filter((r) => r['ST_bar_confirmed'] === 1).map((r) => r.time * 1000));
  for (const k of daily) { if (confirmedOnly && k.t > lastConfirmed) break; eng.step(k, ltf.get(k.t), htf(k.t)); }
  const offset = tv[0]!['ST_bar_index']!;
  return { recs: eng.recs, tv, daily, offset, sym, ver, eng };
}

export interface ColSpec { csv: string; rec: string; tol: number; /** Linhas (índice no CSV) a ignorar; ver `revisedWindow`. */ skip?: (i: number) => boolean }
export interface ColReport { csv: string; n: number; bad: number; first?: { t: number; tv: number; ours: number }; maxRel: number }

/** Compara uma coluna do CSV com o campo do motor nas velas confirmadas. `tol` = tolerância relativa (0 = exato). */
export function compareCol(run: Run, spec: ColSpec): ColReport {
  const rep: ColReport = { csv: spec.csv, n: 0, bad: 0, maxRel: 0 };
  for (const [i, r] of run.tv.entries()) {
    if (r['ST_bar_confirmed'] !== 1 || spec.skip?.(i)) continue;
    const ours = run.recs[run.offset + run.tv.indexOf(r)]![spec.rec]!;
    const tvv = r[spec.csv]!;
    rep.n++;
    const bothNa = Number.isNaN(tvv) && Number.isNaN(ours);
    if (bothNa) continue;
    const rel = Math.abs(ours - tvv) / Math.max(1e-300, Math.abs(tvv));
    const ok = spec.tol === 0 ? ours === tvv : (rel <= spec.tol || Math.abs(ours - tvv) <= 1e-12);
    if (!ok) { rep.bad++; rep.first ??= { t: r.time, tv: tvv, ours }; }
    if (Number.isFinite(rel)) rep.maxRel = Math.max(rep.maxRel, rel);
  }
  return rep;
}

/** Índices (no CSV) das velas cujo volume diário o TradingView revê face à API: a sua influência nos dados de 1 h é desconhecida. */
export function revisedIdx(run: Run): number[] {
  const byT = new Map(loadKlines('1d', run.sym).map((k) => [k.t / 1000, k.v]));
  return run.tv.flatMap((r, i) => (Math.abs(r['ST_volume']! - byT.get(r.time)!) / byT.get(r.time)! > 1e-12 && r['ST_bar_confirmed'] === 1 ? [i] : []));
}
