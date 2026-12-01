import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { smc, SmcRun, type Bar, type IndicatorContext, type SmcParams, type SmcSnapshot } from '../../src/indicators/index.ts';
import { buildModel } from '../../web/src/ind-smc-model.ts';

interface Case { name: string; timeframe: string; bars: Bar[]; inputs: Record<string, unknown> }
const cases = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'smc.json'), 'utf8')) as Case[];
const byName = (n: string) => cases.find((c) => c.name.startsWith(n))!;

function model(c: Case, over: Record<string, unknown> = {}, ctxOver: Partial<IndicatorContext> = {}) {
  const params: SmcParams = smc.normalize({ ...c.inputs, ...over });
  const ctx: IndicatorContext = { timeframe: c.timeframe, ...ctxOver };
  const run = new SmcRun(params, ctx); run.setBars(c.bars);
  const snap: SmcSnapshot = run.snapshot();
  return { m: buildModel(snap, run.barList, ctx, params), snap, params };
}

describe('SMC: modelo de desenho (linhas, caixas, etiquetas)', () => {
  const c = byName('BTC 4h · Manual');
  it('uma linha e uma etiqueta por rutura mostrada: tracejada no interno, contínua no swing; cores do script', () => {
    const { m, snap } = model(c);
    const shown = snap.events.filter((e) => e.k === 'structure' && e.shown) as Array<Extract<typeof snap.events[number], { k: 'structure' }>>;
    expect(shown.length).toBeGreaterThan(5);
    const kept = shown.slice(-250);
    const structLines = m.lines.filter((l) => l.dash !== 'dotted' && l.width === 1 && l.x1.bars === undefined);
    expect(structLines.length).toBeGreaterThanOrEqual(kept.length);
    const internalCount = kept.filter((s) => s.internal).length;
    expect(m.lines.filter((l) => l.dash === 'dashed')).toHaveLength(internalCount);
    for (const s of kept.slice(-5)) {
      const label = m.labels.find((l) => l.text === s.tag && l.y === s.level)!;
      expect(label).toBeTruthy();
      expect(label.color).toBe(s.bullish ? '#089981' : '#F23645');
      expect(label.anchor).toBe(s.bullish ? 'above' : 'below'); // alta: etiqueta por cima; baixa: por baixo
    }
  });

  it('nos perfis, a estrutura interna só mostra CHoCH; no modo manual o filtro escolhido', () => {
    const auto = model(byName('BTC 1h'));
    const internalLabels = auto.snap.events.filter((e) => e.k === 'structure' && e.internal && e.shown);
    expect(internalLabels.length).toBeGreaterThan(0);
    expect(internalLabels.every((e) => e.k === 'structure' && e.tag === 'CHoCH')).toBe(true);
    const manual = model(byName('SOL 1h'));
    const internalBear = manual.snap.events.filter((e) => e.k === 'structure' && e.internal && !e.bullish && e.shown);
    expect(internalBear.every((e) => e.k === 'structure' && e.tag === 'BOS')).toBe(true); // internalBear = BOS
  });

  it('order blocks: os N mais recentes, internos sem borda e swing com borda, estendidos até ao fim do painel', () => {
    const { m, snap } = model(c);
    const eff = snap.eff;
    const obs = m.boxes.filter((b) => b.x1.edge);
    expect(obs).toHaveLength(Math.min(eff.internalOBCount, snap.internalOBs.length) + Math.min(eff.swingOBCount, snap.swingOBs.length));
    expect(obs.filter((b) => b.border === null)).toHaveLength(Math.min(eff.internalOBCount, snap.internalOBs.length));
    expect(obs.every((b) => b.y0 > b.y1)).toBe(true); // topo acima da base
  });

  it('FVG: duas caixas por gap (metade de cima e de baixo)', () => {
    const { m, snap } = model(c);
    expect(snap.fvgs.length).toBeGreaterThan(0);
    const gapBoxes = m.boxes.filter((b) => !b.x1.edge && b.border !== null);
    expect(gapBoxes).toHaveLength(snap.fvgs.length * 2);
    const g = snap.fvgs[0]!; const mid = (g.top + g.bottom) / 2;
    expect(gapBoxes.some((b) => b.y0 === g.top && b.y1 === mid)).toBe(true);
    expect(gapBoxes.some((b) => b.y0 === mid && b.y1 === g.bottom)).toBe(true);
  });

  it('zonas Premium/Equilibrium/Discount com as proporções do script (5 % / 47,5 %–52,5 %)', () => {
    const { m, snap } = model(c);
    const tr = snap.trailing;
    const zones = m.boxes.filter((b) => !b.x1.edge && b.border === null);
    expect(zones).toHaveLength(3);
    expect(zones[0]!.y0).toBeCloseTo(tr.top!, 9); expect(zones[0]!.y1).toBeCloseTo(0.95 * tr.top! + 0.05 * tr.bottom!, 9);
    expect(zones[1]!.y0).toBeCloseTo(0.525 * tr.top! + 0.475 * tr.bottom!, 9); expect(zones[1]!.y1).toBeCloseTo(0.525 * tr.bottom! + 0.475 * tr.top!, 9);
    expect(zones[2]!.y1).toBeCloseTo(tr.bottom!, 9);
    expect(m.labels.map((l) => l.text)).toEqual(expect.arrayContaining(['Premium', 'Equilibrium', 'Discount']));
  });

  it('Strong/Weak High/Low conforme a tendência swing', () => {
    const { m, snap } = model(byName('BTC 1h'));
    const hi = m.labels.find((l) => /High/.test(l.text))!; const lo = m.labels.find((l) => /Low/.test(l.text))!;
    expect(hi.text).toBe(snap.swingBias === -1 ? 'Strong High' : 'Weak High');
    expect(lo.text).toBe(snap.swingBias === 1 ? 'Strong Low' : 'Weak Low');
    expect(hi.y).toBe(snap.trailing.top); expect(lo.y).toBe(snap.trailing.bottom);
    expect(hi.x.bars).toBe(20); // prolongado 20 velas além da última
  });

  it('níveis anteriores D/W/M: só os pedidos pelo perfil e permitidos pelo timeframe, nunca inventados', () => {
    const c15 = byName('NEAR 15m');
    const levels = { D: { t: 1_000, high: 5, low: 4 }, W: { t: 500, high: 6, low: 3 }, M: { t: 100, high: 8, low: 2 } };
    const { m } = model(c15, {}, { levels });
    const tags = m.labels.map((l) => l.text).filter((t) => /^P[DWM][HL]$/.test(t)).sort();
    expect(tags).toEqual(['PDH', 'PDL', 'PWH', 'PWL']); // perfil 15m: diário e semanal; mensal não
    expect(model(c15).m.labels.some((l) => /^P[DWM][HL]$/.test(l.text))).toBe(false); // sem dados: nada
    const d1 = model(byName('BTC 1d'), {}, { levels });
    expect(d1.m.labels.map((l) => l.text).filter((t) => /^P[DWM][HL]$/.test(t)).sort()).toEqual(['PMH', 'PML', 'PWH', 'PWL']); // 1D: semanal e mensal
  });

  it('modo "Só o mais recente": no máximo uma estrutura por tipo (interno/swing × alta/baixa)', () => {
    const { m } = model(c, { mode: 'Present', showSwings: true });
    const tagLabels = m.labels.filter((l) => l.text === 'BOS' || l.text === 'CHoCH');
    expect(tagLabels.length).toBeLessThanOrEqual(4);
    expect(m.labels.filter((l) => /^(HH|LH)$/.test(l.text)).length).toBeLessThanOrEqual(1);
    expect(m.labels.filter((l) => /^(HL|LL)$/.test(l.text)).length).toBeLessThanOrEqual(1);
    expect(m.labels.filter((l) => l.text === 'EQH').length).toBeLessThanOrEqual(1);
  });

  it('estilo monocromático troca as cores', () => {
    const { m } = model(c, { style: 'Monochrome' });
    const colors = new Set(m.labels.filter((l) => l.text === 'BOS' || l.text === 'CHoCH').map((l) => l.color));
    expect([...colors].every((x) => x === '#b2b5be' || x === '#5d606b')).toBe(true);
  });

  it('o gráfico não pode ser de timeframe superior ao nível: num gráfico semanal o diário não se desenha', () => {
    const levels = { D: { t: 1_000, high: 5, low: 4 }, W: { t: 500, high: 6, low: 3 } };
    const { m } = model(byName('BTC 1d'), { profile: 'Manual', showDaily: true, showWeekly: true }, { timeframe: '1w', levels });
    expect(m.labels.map((l) => l.text).filter((t) => /^P[DWM][HL]$/.test(t)).sort()).toEqual(['PWH', 'PWL']);
  });

  it('perfil suspenso: nada desenhado (nem níveis) e o estado diz porquê', () => {
    const { m } = model(byName('BTC 1h com perfil 4h'), {}, { levels: { D: { t: 1_000, high: 5, low: 4 } } });
    expect(m.lines).toHaveLength(0); expect(m.boxes).toHaveLength(0); expect(m.labels).toHaveLength(0);
    expect(m.status).toMatch(/SUSPENSO/);
  });
});
