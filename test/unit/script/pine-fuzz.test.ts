import { describe, expect, it } from 'vitest';
import { runScript } from '../../../src/script/run.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

/** Teste diferencial: expressões aleatórias do Pine (precedências, associatividade, ternário, and/or/not, histórico) contra um avaliador de referência escrito à parte. */
const bars = loadKlines('1d', 'BTCUSDT').slice(500, 560).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
function rng(seed: number): () => number { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
type N = { k: 'num'; v: number } | { k: 'var'; name: string } | { k: 'hist'; name: string; n: number } | { k: 'bin'; op: string; l: N; r: N } | { k: 'neg'; e: N } | { k: 'tern'; c: B; a: N; b: N } | { k: 'fn'; name: 'max' | 'min' | 'abs' | 'avg'; args: N[] } | { k: 'div'; l: N; r: N };
type B = { k: 'cmp'; op: string; l: N; r: N } | { k: 'and' | 'or'; l: B; r: B } | { k: 'not'; e: B };
const SERIES = ['close', 'open', 'high', 'low', 'a', 'b'];
function genN(r: () => number, d: number): N {
  const x = r();
  if (d <= 0 || x < 0.22) { const y = r(); return y < 0.3 ? { k: 'num', v: Math.round(r() * 20) / 4 } : y < 0.65 ? { k: 'var', name: SERIES[Math.floor(r() * SERIES.length)]! } : { k: 'hist', name: SERIES[Math.floor(r() * SERIES.length)]!, n: 1 + Math.floor(r() * 3) }; }
  if (x < 0.55) return { k: 'bin', op: ['+', '-', '*'][Math.floor(r() * 3)]!, l: genN(r, d - 1), r: genN(r, d - 1) };
  if (x < 0.65) return { k: 'neg', e: genN(r, d - 1) };
  if (x < 0.75) return { k: 'div', l: genN(r, d - 1), r: genN(r, d - 1) };
  if (x < 0.88) return { k: 'tern', c: genB(r, d - 1), a: genN(r, d - 1), b: genN(r, d - 1) };
  const name = (['max', 'min', 'abs', 'avg'] as const)[Math.floor(r() * 4)]!; return { k: 'fn', name, args: name === 'abs' ? [genN(r, d - 1)] : [genN(r, d - 1), genN(r, d - 1)] };
}
function genB(r: () => number, d: number): B {
  const x = r(); if (d <= 0 || x < 0.45) return { k: 'cmp', op: ['<', '>', '<=', '>=', '==', '!='][Math.floor(r() * 6)]!, l: genN(r, d - 1), r: genN(r, d - 1) };
  if (x < 0.7) return { k: 'and', l: genB(r, d - 1), r: genB(r, d - 1) }; if (x < 0.9) return { k: 'or', l: genB(r, d - 1), r: genB(r, d - 1) }; return { k: 'not', e: genB(r, d - 1) };
}
// ---- texto Pine com o mínimo de parêntesis (testa o analisador)
const P = { tern: 1, or: 2, and: 3, eq: 4, rel: 5, add: 6, mul: 7, un: 8, atom: 9 };
const wrap = (s: string, p: number, need: number): string => (p < need ? `(${s})` : s);
function textN(e: N): [string, number] {
  switch (e.k) {
    case 'num': return [e.v < 0 ? `(${e.v})` : String(e.v), P.atom]; case 'var': return [e.name, P.atom]; case 'hist': return [`${e.name}[${e.n}]`, P.atom];
    case 'neg': { const [s, p] = textN(e.e); return [`-${wrap(s, p, P.un)}`, P.un]; }
    case 'bin': { const [a, pa] = textN(e.l); const [b, pb] = textN(e.r); const mine = e.op === '*' ? P.mul : P.add; return [`${wrap(a, pa, mine)} ${e.op} ${wrap(b, pb, mine + 1)}`, mine]; }   // esquerda-associativo: o da direita precisa de parêntesis se tiver a mesma precedência
    case 'div': { const [a, pa] = textN(e.l); const [b, pb] = textN(e.r); return [`${wrap(a, pa, P.mul)} / (math.abs(${textN(e.r)[0]}) + 1)`.replace(/ \/ .*$/, ` / (math.abs(${b}) + 1)`), P.mul].map((x, i) => (i === 0 ? x : P.mul)) as [string, number] && [`${wrap(a, pa, P.mul)} / (math.abs(${b}) + 1)`, P.mul]; void pb; }
    case 'tern': { const [c, pc] = textB(e.c); const [a, pa] = textN(e.a); const [b, pb] = textN(e.b); return [`${wrap(c, pc, P.or)} ? ${wrap(a, pa, P.tern)} : ${wrap(b, pb, P.tern)}`, P.tern]; }
    case 'fn': return [`math.${e.name}(${e.args.map((a) => textN(a)[0]).join(', ')})`, P.atom];
  }
}
function textB(e: B): [string, number] {
  switch (e.k) {
    case 'cmp': { const [a, pa] = textN(e.l); const [b, pb] = textN(e.r); const mine = e.op === '==' || e.op === '!=' ? P.eq : P.rel; return [`${wrap(a, pa, mine + 1)} ${e.op} ${wrap(b, pb, mine + 1)}`, mine]; }
    case 'and': { const [a, pa] = textB(e.l); const [b, pb] = textB(e.r); return [`${wrap(a, pa, P.and)} and ${wrap(b, pb, P.and + 1)}`, P.and]; }
    case 'or': { const [a, pa] = textB(e.l); const [b, pb] = textB(e.r); return [`${wrap(a, pa, P.or)} or ${wrap(b, pb, P.or + 1)}`, P.or]; }
    case 'not': { const [s, p] = textB(e.e); return [`not ${wrap(s, p, P.un)}`, P.un]; }
  }
}
// ---- avaliador de referência (JavaScript direto)
type Env = (name: string, back: number) => number;
const num = (e: N, env: Env): number => {
  switch (e.k) {
    case 'num': return e.v; case 'var': return env(e.name, 0); case 'hist': return env(e.name, e.n); case 'neg': return -num(e.e, env);
    case 'bin': { const a = num(e.l, env), b = num(e.r, env); return e.op === '+' ? a + b : e.op === '-' ? a - b : a * b; }
    case 'div': return num(e.l, env) / (Math.abs(num(e.r, env)) + 1);
    case 'tern': return bool(e.c, env) ? num(e.a, env) : num(e.b, env);
    case 'fn': { const v = e.args.map((a) => num(a, env)); return e.name === 'max' ? Math.max(...v) : e.name === 'min' ? Math.min(...v) : e.name === 'abs' ? Math.abs(v[0]!) : (v[0]! + v[1]!) / 2; }
  }
};
const bool = (e: B, env: Env): boolean => {
  switch (e.k) {
    case 'cmp': { const a = num(e.l, env), b = num(e.r, env); return e.op === '<' ? a < b : e.op === '>' ? a > b : e.op === '<=' ? a <= b : e.op === '>=' ? a >= b : e.op === '==' ? a === b : a !== b; }
    case 'and': { const a = bool(e.l, env), b = bool(e.r, env); return a && b; } case 'or': { const a = bool(e.l, env), b = bool(e.r, env); return a || b; } case 'not': return !bool(e.e, env);
  }
};
describe('Pine · teste diferencial de expressões', () => {
  for (const seed of [20261123, 7, 424242]) it(`600 expressões aleatórias (semente ${seed}) dão o mesmo valor que o avaliador de referência, vela a vela`, () => {
    const r = rng(seed); const exprs: N[] = Array.from({ length: 600 }, () => genN(r, 4));
    const col: Record<string, number[]> = { close: bars.map((b) => b.c), open: bars.map((b) => b.o), high: bars.map((b) => b.h), low: bars.map((b) => b.l), a: [], b: [] };
    for (let i = 0; i < bars.length; i++) { col['a']![i] = col['close']![i]! - col['open']![i]!; col['b']![i] = i > 0 ? col['a']![i - 1]! * 2 + bars[i]!.v / 1000 : NaN; }
    const header = `//@version=5\nindicator("t")\na = close - open\nb = a[1] * 2 + volume / 1000\n`;
    const code = header + exprs.map((e, i) => `plot(${textN(e)[0]}, "e${i}")`).join('\n');
    const res = runScript({ code, bars, tick: 0.01, amountStep: null, lang: 'pine' });
    expect(res.error, res.error ? JSON.stringify(res.error) : '').toBeNull(); expect(res.plots).toHaveLength(600);
    let compared = 0;
    exprs.forEach((e, i) => {
      const got = new Map(res.plots[i]!.points);
      bars.forEach((b, k) => {
        const env: Env = (name, back) => { const j = k - back; return j >= 0 ? col[name]![j]! : NaN; };
        const want = num(e, env); const g = got.get(b.t);
        if (Number.isFinite(want)) { compared++; expect(g, `e${i} = ${textN(e)[0]} · vela ${k}`).toBeCloseTo(want, 6); } else expect(g, `e${i} vela ${k}`).toBeUndefined();
      });
    });
    expect(compared).toBeGreaterThan(15_000);
  });
});
