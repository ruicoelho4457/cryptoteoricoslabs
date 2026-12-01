import { describe, expect, it } from 'vitest';
import { computeAll, rsidiv, sourceValue, type RsiDivParams } from '../../src/indicators/index.ts';
import { isPivot } from '../../src/indicators/rsidiv.ts';
import { Rsi } from '../../src/indicators/obfvg/pine.ts';
import { loadKlines } from './obfvg/fixtures.ts';

const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
const eth = loadKlines('1d', 'ETHUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
const P = (over: Partial<RsiDivParams> = {}): RsiDivParams => rsidiv.normalize(over, 'strict');

/** Referência INDEPENDENTE: arrays completos, laços diretos sobre pivôs e detecções (sem estado incremental). */
function naive(bs: typeof bars, p: RsiDivParams): { osc: number[]; pl: boolean[]; ph: boolean[]; bull: boolean[]; hBull: boolean[]; bear: boolean[]; hBear: boolean[] } {
  const n = bs.length; const x = bs.map((b) => sourceValue(p.src, b));
  const up = x.map((v, i) => (i ? Math.max(v - x[i - 1]!, 0) : NaN)); const dn = x.map((v, i) => (i ? Math.max(x[i - 1]! - v, 0) : NaN));
  const rma = (a: number[]): number[] => { const o: number[] = []; let prev = NaN; a.forEach((v, i) => { if (Number.isNaN(prev)) { if (i >= p.len) { const w = a.slice(i - p.len + 1, i + 1); prev = w.some(Number.isNaN) ? NaN : w.reduce((s, y) => s + y, 0) / p.len; } } else prev = (v + (p.len - 1) * prev) / p.len; o.push(prev); }); return o; };
  const ru = rma(up); const rd = rma(dn); const osc = ru.map((u, i) => 100 - 100 / (1 + u / rd[i]!));
  const L = p.lbL; const R = p.lbR;
  const piv = (i: number, kind: 'h' | 'l'): boolean => {
    const c = i - R; if (c - L < 0) return false;
    for (let k = c - L; k <= i; k++) if (Number.isNaN(osc[k]!)) return false;
    for (let k = 1; k <= L; k++) if (!(kind === 'h' ? osc[c]! >= osc[c - k]! : osc[c]! <= osc[c - k]!)) return false;
    for (let k = 1; k <= R; k++) if (!(kind === 'h' ? osc[c]! > osc[c + k]! : osc[c]! < osc[c + k]!)) return false;
    return true;
  };
  const pl = bs.map((_, i) => piv(i, 'l')); const ph = bs.map((_, i) => piv(i, 'h'));
  const prevDet = (flags: boolean[], i: number): number => { for (let d = i - 1; d >= 0; d--) if (flags[d]) return d; return -1; };
  const run = (flags: boolean[], i: number, cmpPrice: (cur: number, prev: number) => boolean, cmpOsc: (cur: number, prev: number) => boolean, price: 'low' | 'high'): boolean => {
    if (!flags[i]) return false; const d0 = prevDet(flags, i); if (d0 < 0) return false;
    const bsince = i - d0 - 1; if (!(p.rangeLower <= bsince && bsince <= p.rangeUpper)) return false;
    const cur = bs[i - R]![price === 'low' ? 'l' : 'h']; const prv = bs[d0 - R]![price === 'low' ? 'l' : 'h'];
    return cmpPrice(cur, prv) && cmpOsc(osc[i - R]!, osc[d0 - R]!);
  };
  return {
    osc, pl, ph,
    bull: bs.map((_, i) => run(pl, i, (a, b) => a < b, (a, b) => a > b, 'low')), hBull: bs.map((_, i) => run(pl, i, (a, b) => a > b, (a, b) => a < b, 'low')),
    bear: bs.map((_, i) => run(ph, i, (a, b) => a > b, (a, b) => a < b, 'high')), hBear: bs.map((_, i) => run(ph, i, (a, b) => a < b, (a, b) => a > b, 'high')),
  };
}

describe('RSI divergence · RSI', () => {
  it('igual ao ta.rsi já validado contra o TradingView (OB/FVG), a partir da vela `len`', () => {
    const outs = computeAll(rsidiv, P(), bars); const r = new Rsi(14);
    bars.forEach((b, i) => { const ref = r.update(b.c); const o = outs[i]!.osc; if (Number.isNaN(ref)) expect(o, `i=${i}`).toBeNull(); else expect(Math.abs(o! - ref), `i=${i}`).toBeLessThan(1e-12); });
    expect(outs.findIndex((o) => o.osc !== null)).toBe(14);
  });
  it.each(['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4', 'hlcc4'])('fonte %s', (src) => {
    const p = P({ src, len: 9 }); const outs = computeAll(rsidiv, p, bars); const ref = naive(bars, p).osc;
    outs.forEach((o, i) => { if (Number.isNaN(ref[i]!)) expect(o.osc).toBeNull(); else expect(Math.abs(o.osc! - ref[i]!)).toBeLessThan(1e-9); });
  });
});

const CONFIGS: Array<[string, Partial<RsiDivParams>]> = [
  ['predefinido', {}], ['pivôs 3/8', { lbL: 3, lbR: 8 }], ['pivôs 8/2', { lbL: 8, lbR: 2 }], ['lbR 0', { lbR: 0 }], ['lbL 0', { lbL: 0 }], ['intervalo 2–20', { rangeLower: 2, rangeUpper: 20 }],
  ['intervalo 0–5', { rangeLower: 0, rangeUpper: 5 }], ['RSI 7 hl2', { len: 7, src: 'hl2' }], ['RSI 30', { len: 30 }],
];
describe.each([['BTCUSDT', bars], ['ETHUSDT', eth]] as const)('RSI divergence · divergências contra a referência independente · %s 1d', (_n, data) => {
  it.each(CONFIGS)('%s: pivôs e as quatro divergências iguais vela a vela', (_c, over) => {
    const p = P(over); const outs = computeAll(rsidiv, p, data); const ref = naive(data, p);
    const diff = (a: boolean[], b: boolean[]): string => { const i = a.findIndex((v, k) => v !== b[k]); return i < 0 ? '' : `i=${i} app=${a[i]} ref=${b[i]}`; };
    expect(diff(outs.map((o) => o.pl), ref.pl), 'pl').toBe(''); expect(diff(outs.map((o) => o.ph), ref.ph), 'ph').toBe('');
    expect(diff(outs.map((o) => o.bull), ref.bull), 'bull').toBe(''); expect(diff(outs.map((o) => o.hiddenBull), ref.hBull), 'hidden bull').toBe('');
    expect(diff(outs.map((o) => o.bear), ref.bear), 'bear').toBe(''); expect(diff(outs.map((o) => o.hiddenBear), ref.hBear), 'hidden bear').toBe('');
  });
  it('há de cada tipo no histórico (o teste não é vazio)', () => {
    const outs = computeAll(rsidiv, P(), data);
    for (const k of ['bull', 'hiddenBull', 'bear', 'hiddenBear', 'pl', 'ph'] as const) expect(outs.filter((o) => o[k]).length, k).toBeGreaterThan(5);
  });
  it('invariantes: o pivô guardado é o valor `lbR` velas atrás, e uma divergência é sempre um pivô', () => {
    const outs = computeAll(rsidiv, P({ lbR: 4 }), data);
    outs.forEach((o, i) => { if (o.pl || o.ph) expect(o.pivotOsc).toBe(outs[i - 4]!.osc); if (o.bull || o.hiddenBull) expect(o.pl).toBe(true); if (o.bear || o.hiddenBear) expect(o.ph).toBe(true); expect(o.bull && o.hiddenBull).toBe(false); });
  });
});
describe('RSI divergence · parâmetros e definição', () => {
  it('padrões e limites do Pine; indicador fora do gráfico principal', () => {
    const p = P(); expect([p.len, p.src, p.lbR, p.lbL, p.rangeUpper, p.rangeLower, p.plotBull, p.plotHiddenBull, p.plotBear, p.plotHiddenBear]).toEqual([14, 'close', 5, 5, 60, 5, true, false, true, false]);
    expect(rsidiv.overlay).toBe(false); expect(() => rsidiv.normalize({ len: 0 }, 'strict')).toThrow(/fora do intervalo/); expect(() => rsidiv.normalize({ src: 'x' }, 'strict')).toThrow(/tem de ser um de/);
  });
});

describe('RSI divergence · pivôs com empates e `na` (ta.pivotlow/pivothigh)', () => {
  it('esquerda inclusiva, direita estrita, como medido contra o TradingView', () => {
    expect(isPivot([5, 3, 3, 4, 6], 2, 2, 'low')).toBe(true);     // empate à esquerda: pivô
    expect(isPivot([5, 4, 3, 3, 6], 2, 2, 'low')).toBe(false);    // empate à direita: não é pivô
    expect(isPivot([1, 7, 7, 4, 2], 2, 2, 'high')).toBe(true); expect(isPivot([1, 4, 7, 7, 2], 2, 2, 'high')).toBe(false);
  });
  it('janela curta ou com na → sem pivô; right 0 usa só a esquerda', () => {
    expect(isPivot([5, 3, 4], 2, 2, 'low')).toBe(false); expect(isPivot([5, null, 3, 4, 6], 2, 2, 'low')).toBe(false);
    expect(isPivot([5, 4, 3], 2, 0, 'low')).toBe(true); expect(isPivot([5, 4, 6], 2, 0, 'low')).toBe(false);
  });
});
