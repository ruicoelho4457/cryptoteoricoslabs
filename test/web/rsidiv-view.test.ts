import { describe, expect, it } from 'vitest';
import { IndicatorRun, rsidiv, type RsiDivParams } from '../../src/indicators/index.ts';
import { divergences, RD } from '../../web/src/ind-rsidiv.ts';
import { loadKlines } from '../unit/obfvg/fixtures.ts';

const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
const run = (over: Partial<RsiDivParams> = {}) => { const p = rsidiv.normalize(over, 'strict'); const r = new IndicatorRun(rsidiv, p); r.setBars(bars); return { r, p }; };

describe('RSI divergence · desenho (pontos das linhas e etiquetas)', () => {
  it('as etiquetas só existem para as divergências com o interruptor ligado (por omissão: regulares)', () => {
    const { r, p } = run(); const { points, labels } = divergences(r, p);
    const n = (k: 'bull' | 'hiddenBull' | 'bear' | 'hiddenBear') => r.outputs.filter((o) => o[k]).length;
    expect(labels.filter((l) => l.kind === 'bull')).toHaveLength(n('bull')); expect(labels.filter((l) => l.kind === 'bear')).toHaveLength(n('bear'));
    expect(labels.some((l) => l.kind === 'hiddenBull' || l.kind === 'hiddenBear')).toBe(false);
    expect(points.hiddenBull.every((q) => !q.on)).toBe(true); expect(n('hiddenBull')).toBeGreaterThan(0); // existem, mas não se desenham
  });
  it('com as ocultas ligadas aparecem as quatro; desligar as regulares retira as suas etiquetas', () => {
    const a = run({ plotHiddenBull: true, plotHiddenBear: true }); const la = divergences(a.r, a.p).labels;
    for (const k of ['bull', 'hiddenBull', 'bear', 'hiddenBear']) expect(la.some((l) => l.kind === k), k).toBe(true);
    const b = run({ plotBull: false, plotBear: false }); const lb = divergences(b.r, b.p).labels;
    expect(lb.some((l) => l.kind === 'bull' || l.kind === 'bear')).toBe(false);
  });
  it('um ponto por pivô, na vela do pivô (lbR atrás), em ordem crescente, com o RSI nesse pivô', () => {
    const { r, p } = run({ lbR: 4 }); const { points } = divergences(r, p); const outs = r.outputs; const t = r.barList.map((b) => b.t);
    expect(points.bull).toHaveLength(outs.filter((o, i) => o.pl && i - 4 >= 0).length);
    for (const k of ['bull', 'bear'] as const) { const ts = points[k].map((q) => q.t); expect(ts).toEqual([...ts].sort((x, y) => x - y)); expect(new Set(ts).size).toBe(ts.length); }
    for (const q of points.bull) { const i = t.indexOf(q.t); expect(q.value).toBe(outs[i]!.osc); }
  });
  it('cores do Pine v6 e a legenda', () => {
    expect([RD.rsi, RD.bull, RD.bear]).toEqual(['#2962FF', '#4CAF50', '#F23645']);
    expect(rsidiv.params.map((s) => s.label)).toEqual(['RSI Period', 'RSI Source', 'Pivot Lookback Right', 'Pivot Lookback Left', 'Max of Lookback Range', 'Min of Lookback Range', 'Plot Bullish', 'Plot Hidden Bullish', 'Plot Bearish', 'Plot Hidden Bearish']);
  });
});
