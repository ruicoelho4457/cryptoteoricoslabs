import { describe, expect, it } from 'vitest';
import { runScript, type RunRequest } from '../../../src/script/run.ts';
import { transpilePine, PineError } from '../../../src/script/pine.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const mk = (cs: number[]) => cs.map((c, i) => ({ t: Date.UTC(2024, 0, 1) + i * 86_400_000, o: i ? cs[i - 1]! : c, h: Math.max(c, i ? cs[i - 1]! : c) + 1, l: Math.min(c, i ? cs[i - 1]! : c) - 1, c, v: 100 }));
const run = (code: string, bars = mk([10, 11, 12, 13, 14, 15, 14, 13, 12, 11]), extra: Partial<RunRequest> = {}) => runScript({ code, bars, tick: 0.01, amountStep: null, lang: 'pine', ...extra });
const vals = (r: ReturnType<typeof run>, i = 0) => r.plots[i]!.points.map((p) => p[1]);

describe('Pine · expressões, variáveis e séries', () => {
  it('variáveis têm histórico, := atualiza e var mantém o valor', () => {
    const r = run(`//@version=5
indicator("t", overlay=true)
x = close * 2
y = x[1] + 1
var n = 0
n := n + 1
plot(y, title="y")
plot(n, title="n")`);
    expect(r.error).toBeNull();
    expect(vals(r, 0)).toEqual([21, 23, 25, 27, 29, 31, 29, 27, 25]);   // x[1]+1; a 1.ª vela é na
    expect(vals(r, 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  it('if/else, ternário, and/or/not, for e while', () => {
    const r = run(`//@version=5
indicator("t")
s = 0.0
for i = 1 to 4
    s := s + i
k = 0
while k < 3
    k += 1
f = close > 12 and not (close > 14) ? 1 : 0
if close > 13
    f := f + 10
else if close > 11
    f := f + 100
else
    f := f + 1000
plot(s)
plot(k)
plot(f)`);
    expect(r.error).toBeNull();
    expect(vals(r, 0)[0]).toBe(10); expect(vals(r, 1)[0]).toBe(3);
    expect(vals(r, 2)).toEqual([1000, 1000, 100, 101, 11, 10, 11, 101, 100, 1000]);
  });
  it('funções do utilizador (linha e bloco) e tuplos', () => {
    const r = run(`//@version=5
indicator("t")
sq(x) => x * x
tw(a, b) =>
    c = a + b
    c * 2
[m, s, h] = ta.macd(close, 3, 6, 2)
plot(sq(close))
plot(tw(1, 2))
plot(m - s - h)`);
    expect(r.error).toBeNull(); expect(vals(r, 0)[0]).toBe(100); expect(vals(r, 1)[0]).toBe(6); expect(Math.abs(vals(r, 2).at(-1)!)).toBeLessThan(1e-9);
  });
  it('ta.* dão o mesmo que o JavaScript equivalente', () => {
    const bars = loadKlines('1d', 'BTCUSDT').slice(0, 800).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const p = run(`//@version=5
indicator("t")
plot(ta.sma(close, 20))
plot(ta.ema(close, 20))
plot(ta.rsi(close, 14))
plot(ta.atr(14))
plot(ta.highest(10))
plot(ta.lowest(close, 10))
plot(ta.stdev(close, 10))
[u, mid, l] = ta.bb(close, 20, 2)
plot(u)
plot(ta.cci(close, 20))
plot(ta.change(close, 3))`, bars);
    const j = runScript({ code: `indicator({name:'t'}); function onBar(){ plot(ta.sma(close,20)); plot(ta.ema(close,20)); plot(ta.rsi(close,14)); plot(ta.atr(14)); plot(ta.highest(high,10)); plot(ta.lowest(close,10)); plot(ta.stdev(close,10)); const [u,m,l]=ta.bb(close,20,2); plot(u); plot(ta.cci(close,20)); plot(ta.change(close,3)); }`, bars, tick: 0.01, amountStep: null });
    expect(p.error).toBeNull(); expect(j.error).toBeNull(); expect(p.plots).toHaveLength(j.plots.length);
    for (let i = 0; i < j.plots.length; i++) expect(p.plots[i]!.points, `plot ${i}`).toEqual(j.plots[i]!.points);
  });
  it('and/or/ternário não saltam ta.* (corrida em todas as velas) mas mantêm o curto-circuito do resto', () => {
    // crossover só avaliado quando a 1.ª condição é verdadeira daria resultados errados; a 2.ª expressão tem array.get protegido por n > 0
    const r = run(`//@version=5\nindicator("t")\nup = close > 100 and ta.crossover(close, 12)\nvar a = array.new_float()\nn = array.size(a)\nok = n > 0 and array.get(a, 0) > 1\nplot(up ? 1 : 0)\nplot(ok ? 1 : 0)`);
    expect(r.error).toBeNull(); expect(vals(r, 1).every((x) => x === 0)).toBe(true);
    const s = run(`//@version=5\nindicator("t")\nx = close > 5 ? ta.sma(close, 2) : 0\nplot(x)`); expect(s.error).toBeNull(); expect(vals(s, 0)[1]).toBeCloseTo(11.5, 12);   // a SMA vê todas as velas
  });
  it('as chamadas dentro de if mantêm o estado (sítios fixos)', () => {
    const r = run(`//@version=5
indicator("t")
v = 0.0
if bar_index % 2 == 0
    v := ta.sma(close, 2)
plot(v)`, mk([1, 2, 3, 4, 5, 6]));
    expect(r.error).toBeNull(); expect(r.notes.join('')).not.toMatch(/variou/);
  });
  it('input.* (defval, título, minval…), valores do utilizador e input.source', () => {
    const r = run(`//@version=5
indicator("t")
n = input.int(3, "N", minval=2, maxval=5)
src = input.source(close, "Fonte")
f = input.bool(true, "Ligado")
s = input.string("a", "Texto", options=["a", "b"])
plot(ta.sma(src, n))
plot(f ? 1 : 0)`, undefined, { values: { N: 99, Fonte: 'open', Ligado: 'false' } });
    expect(r.error).toBeNull();
    expect(r.inputs.map((d) => [d.title, d.kind, d.def, d.min, d.max])).toEqual([['N', 'int', 3, 2, 5], ['Fonte', 'string', 'close', undefined, undefined], ['Ligado', 'bool', true, undefined, undefined], ['Texto', 'string', 'a', undefined, undefined]]);
    expect(vals(r, 1)[0]).toBe(0); expect(r.plots[0]!.points).toHaveLength(10 - 5 + 1);
  });
  it('plot com nome, cor e largura; plotshape, bgcolor, hline e constantes', () => {
    const r = run(`//@version=5
indicator("t", overlay=false)
plot(close, title="C", color=color.red, linewidth=3)
plotshape(close > 14, "x", shape.triangleup, location.belowbar, color.green, text="up")
bgcolor(close > 13 ? color.new(color.blue, 80) : na)
hline(12, "h")`);
    expect(r.error).toBeNull();
    expect(r.plots[0]).toMatchObject({ title: 'C', color: '#f23645', width: 3, pane: 'separate' });
    expect(r.labels).toHaveLength(1); expect(r.labels[0]).toMatchObject({ text: 'up', below: true }); expect(r.background.length).toBeGreaterThan(0); expect(r.hlines[0]).toMatchObject({ price: 12 });
  });
  it('cor por vela: plot(..., color = cond ? a : b) guarda a cor de cada ponto; color=na não desenha; cor uniforme colapsa', () => {
    const r = run(`//@version=5\nindicator("t", overlay=true)\nplot(close, "a", color = close > 12 ? color.green : color.red)\nplot(close, "b", color = close > 12 ? color.green : na)\nplot(close, "c", color = color.blue)`);
    expect(r.error).toBeNull(); const a = r.plots[0]!; expect(a.colors).toHaveLength(a.points.length); expect(new Set(a.colors)).toEqual(new Set(['#089981', '#f23645']));
    expect(r.plots[1]!.points.every((p) => p[1] > 12)).toBe(true); expect(r.plots[2]!.colors).toBeUndefined(); expect(r.plots[2]!.color).toBe('#2962ff');
  });
  it('erros com a linha: nome desconhecido, função não suportada, sintaxe, indentação', () => {
    expect(run(`//@version=5\nindicator("t")\nx = naoExiste + 1`).error).toMatchObject({ line: 3 });
    expect(run(`//@version=5\nindicator("t")\nplot(ta.coisa(close))`).error).toMatchObject({ line: 3, message: expect.stringMatching(/não é suportada/) });
    expect(run(`//@version=5\nindicator("t")\nx = (1 +`).error).toMatchObject({ line: 3 });
    expect(run(`//@version=5\nindicator("t")\nimport foo/bar/1 as f`).error?.message).toMatch(/não é suportado/);
    expect(() => transpilePine('if x\ny = 1')).toThrow(PineError);
  });
  it('erro de execução aponta a linha do Pine', () => {
    const e = run(`//@version=5\nindicator("t")\na = array.new_float(0)\nplot(array.get(a, 3))`).error!;
    expect(e.message).toMatch(/fora do intervalo/); expect(e.bar).toBe(0);
  });
  it('tabelas, etiquetas e linhas são aceites sem efeito, com nota', () => {
    const r = run(`//@version=5\nindicator("t")\nlabel.new(bar_index, high, "x")\nvar t = table.new(position.top_right, 2, 2)\nplot(close)`);
    expect(r.error).toBeNull(); expect(r.notes.join(' ')).toMatch(/table/); expect(r.labels.length).toBe(10);
  });
  it('arrays: var, push, get, size', () => {
    const r = run(`//@version=5\nindicator("t")\nvar a = array.new_float()\narray.push(a, close)\nplot(array.size(a))\nplot(array.get(a, 0))`);
    expect(r.error).toBeNull(); expect(vals(r, 0)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); expect(vals(r, 1)[9]).toBe(10);
  });
});

describe('Pine · estratégias', () => {
  const STRAT = `//@version=5
strategy("cruz", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=100, commission_type=strategy.commission.percent, commission_value=0.1, slippage=1)
fast = input.int(9, "Rápida")
slow = input.int(21, "Lenta")
f = ta.sma(close, fast)
s = ta.sma(close, slow)
if ta.crossover(f, s)
    strategy.entry("L", strategy.long, comment="COMPRA")
if ta.crossunder(f, s)
    strategy.close("L", comment="SAÍDA")
plot(f, color=color.orange)
plot(s, color=color.blue)`;
  it('estratégia em Pine = a mesma estratégia em JavaScript (operações idênticas)', () => {
    const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const p = runScript({ code: STRAT, bars, tick: 0.01, amountStep: 0.00001, lang: 'pine' });
    const j = runScript({ code: `strategy({name:'c', initialCapital:10000, commissionPct:0.1, slippageTicks:1, qtyType:'percent_of_equity', qtyValue:100}); function onBar(){ const f=ta.sma(close,9), s=ta.sma(close,21); const up=ta.crossover(f,s), dn=ta.crossunder(f,s); if(up) strategy.entry('L','long',{comment:'COMPRA'}); if(dn) strategy.close('L',{comment:'SAÍDA'}); }`, bars, tick: 0.01, amountStep: 0.00001 });
    expect(p.error).toBeNull(); expect(p.strategy!.trades.length).toBeGreaterThan(10);
    expect(p.strategy!.trades).toEqual(j.strategy!.trades); expect(p.strategy!.equity).toEqual(j.strategy!.equity);
  });
  it('strategy.exit com profit/loss em ticks, when e short', () => {
    const bars = mk([100, 100, 100, 100, 90, 90]);   // 5.ª vela cai: o stop de 5 € (500 ticks) dispara
    const r = runScript({ code: `//@version=5\nstrategy("t", default_qty_type=strategy.fixed, default_qty_value=1, commission_value=0)\nif bar_index == 1\n    strategy.entry("L", strategy.long)\nif strategy.position_size > 0\n    strategy.exit("x", "L", loss=500, profit=2000)`, bars, tick: 0.01, amountStep: null, lang: 'pine' });
    expect(r.error).toBeNull(); const t = r.strategy!.trades[0]!; expect(t.entryPrice).toBe(100); expect(t.exitPrice).toBe(95);   // stop = 100 − 500 ticks × 0,01
    const sh = runScript({ code: `//@version=5\nstrategy("t", default_qty_type=strategy.fixed, default_qty_value=2, commission_value=0)\nstrategy.entry("S", strategy.short, when = bar_index == 1)\nstrategy.close_all(when = bar_index == 4)`, bars, tick: 0.01, amountStep: null, lang: 'pine' });
    expect(sh.strategy!.trades[0]!.dir).toBe('short'); expect(sh.strategy!.trades[0]!.net).toBeCloseTo(20, 8);
  });
});

describe('Pine · outros timeframes (request.security)', () => {
  const D = loadKlines('1d', 'BTCUSDT').slice(-400).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const W = loadKlines('1w', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const H = loadKlines('1h', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const DAY = 86_400_000; const WEEK = 7 * DAY;
  it('sem as velas pedidas, regista a necessidade; com elas, usa a última vela FECHADA do outro timeframe (sem repintar)', () => {
    const code = `//@version=5\nindicator("t")\nw = request.security(syminfo.tickerid, "W", close)\nplot(w)`;
    const a = runScript({ code, bars: D, tick: 0.01, amountStep: null, lang: 'pine' }); expect(a.needs).toEqual([{ symbol: null, tf: '1w' }]);
    const r = runScript({ code, bars: D, tick: 0.01, amountStep: null, lang: 'pine', extra: { '|1w': W } }); expect(r.error).toBeNull(); expect(r.needs).toEqual([]);
    const byT = new Map(r.plots[0]!.points);
    for (const b of D.slice(20, 60)) {   // valor esperado: fecho da última semana cujo fecho (abertura + 7 d) ≤ fecho desta vela diária (abertura + 1 d)
      const w = [...W].reverse().find((x) => x.t + WEEK <= b.t + DAY); expect(byT.get(b.t), String(b.t)).toBe(w?.c);
    }
  });
  it('expressão com ta.* e variáveis dentro do outro timeframe; tuplos', () => {
    const r = runScript({ code: `//@version=5\nindicator("t")\nm = request.security(syminfo.tickerid, "W", ta.sma(close, 3))\n[a, b] = request.security(syminfo.tickerid, "W", [high, low])\nplot(m)\nplot(a - b)`, bars: D, tick: 0.01, amountStep: null, lang: 'pine', extra: { '|1w': W } });
    expect(r.error).toBeNull(); const t = D[100]!.t + DAY; const idx = W.filter((x) => x.t + WEEK <= t).length - 1;
    const sma = (W[idx]!.c + W[idx - 1]!.c + W[idx - 2]!.c) / 3; expect(new Map(r.plots[0]!.points).get(D[100]!.t)).toBeCloseTo(sma, 8);
    expect(new Map(r.plots[1]!.points).get(D[100]!.t)).toBeCloseTo(W[idx]!.h - W[idx]!.l, 8);
  });
  it('funções do utilizador dentro de request.security usam o outro timeframe', () => {
    const r = runScript({ code: `//@version=5\nindicator("t")\nrng() => high - low\nx = request.security(syminfo.tickerid, "W", rng())\nplot(x)`, bars: D, tick: 0.01, amountStep: null, lang: 'pine', extra: { '|1w': W } });
    expect(r.error).toBeNull(); const t = D[100]!.t + DAY; const w = [...W].reverse().find((x) => x.t + WEEK <= t)!; expect(new Map(r.plots[0]!.points).get(D[100]!.t)).toBeCloseTo(w.h - w.l, 8);
  });
  it('request.security_lower_tf devolve as velas de 1 h de cada dia (tuplo = uma lista por componente)', () => {
    const day = D.filter((b) => b.t >= H[0]!.t).slice(5, 6)[0]!; const bars = D.filter((b) => b.t >= H[0]!.t).slice(0, 10);
    const r = runScript({ code: `//@version=5\nindicator("t")\n[o, c] = request.security_lower_tf(syminfo.tickerid, "60", [open, close])\nplot(array.size(o))\nplot(array.get(c, array.size(c) - 1) - close)`, bars, tick: 0.01, amountStep: null, lang: 'pine', extra: { '|1h': H } });
    expect(r.error).toBeNull(); expect(new Map(r.plots[0]!.points).get(day.t)).toBe(24);
    expect(Math.abs(new Map(r.plots[1]!.points).get(day.t)!)).toBeLessThan(1e-6);   // o fecho da última vela de 1 h do dia = o fecho do dia
  });
  it('JavaScript: security(símbolo, tf, ($) => …)', () => {
    const r = runScript({ code: `indicator({name:'t'}); function onBar(){ const w = security(null, '1w', ($) => $.ta.sma($.close, 2)); plot(w); }`, bars: D, tick: 0.01, amountStep: null, extra: { '|1w': W } });
    expect(r.error).toBeNull(); expect(r.plots[0]!.points.length).toBeGreaterThan(300);
  });
});

describe('Pine · etiquetas e trailing stop', () => {
  it('label.new ancora ao preço dado e ao tempo da vela', () => {
    const r = run(`//@version=5\nindicator("t")\nif bar_index == 2\n    label.new(bar_index, 50, "alvo", style=label.style_label_up, color=color.red)`);
    expect(r.error).toBeNull(); expect(r.labels).toHaveLength(1); expect(r.labels[0]).toMatchObject({ text: 'alvo', below: true, price: 50 });
  });
});

/** Scripts Pine reais do utilizador (só se existirem nesta máquina): têm de transpilar e correr sem erros. */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const REAL = ['fusion_st_v6', 'fusion_st_v5', 'crypto_explosion_v6_indicator', 'crypto_explosion_v6_strategy', 'Gato ultimate'].map((n) => join(homedir(), 'Documents', 'Trading', `${n}.pine`)).filter(existsSync);
describe.skipIf(REAL.length === 0)('Pine · scripts reais do utilizador', () => {
  const D = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const H = loadKlines('1h', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const W = loadKlines('1w', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
  const extra = { '|1h': H, '|1w': W, '|1d': D, '|4h': H, '|15m': H, '|30m': H, '|5m': H, '|3m': H, '|1m': H };
  for (const f of REAL) it(f.split('/').pop()!, () => {
    const r = runScript({ code: readFileSync(f, 'utf8'), bars: D, tick: 0.01, amountStep: 0.00001, lang: 'pine', extra, meta: { ticker: 'BTCUSDT', tickerId: 'BINANCE:BTCUSDT', tf: '1d' } });
    expect(r.error).toBeNull(); expect(r.plots.length + r.labels.length).toBeGreaterThan(0);
  }, 60_000);
});

describe('Pine · auditoria: correções', () => {
  it('request.security mensal: a vela do mês só conta depois de o mês acabar (meses de 28 a 31 dias)', () => {
    const days = loadKlines('1d', 'BTCUSDT').filter((k) => k.t >= Date.UTC(2023, 11, 1) && k.t < Date.UTC(2024, 4, 1)).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const months = new Map<string, typeof days>(); for (const d of days) { const k = new Date(d.t).toISOString().slice(0, 7); months.set(k, [...(months.get(k) ?? []), d]); }
    const M = [...months.values()].map((g) => ({ t: g[0]!.t, o: g[0]!.o, h: Math.max(...g.map((x) => x.h)), l: Math.min(...g.map((x) => x.l)), c: g.at(-1)!.c, v: 1 }));
    const r = runScript({ code: `//@version=5\nindicator("t")\nplot(request.security(syminfo.tickerid, "M", close))`, bars: days, tick: 0.01, amountStep: null, lang: 'pine', extra: { '|1M': M } });
    expect(r.error).toBeNull(); const by = new Map(r.plots[0]!.points); const at = (y: number, m: number, d: number) => by.get(Date.UTC(y, m - 1, d));
    expect(at(2024, 1, 30)).toBe(M[0]!.c);   // dezembro (já fechado)
    expect(at(2024, 1, 31)).toBe(M[1]!.c);   // janeiro fecha com o fecho deste dia
    expect(at(2024, 2, 28)).toBe(M[1]!.c);   // fevereiro (29 dias em 2024) ainda não fechou
    expect(at(2024, 2, 29)).toBe(M[2]!.c);   // fevereiro fecha a 29
    expect(at(2024, 3, 30)).toBe(M[2]!.c);
  });
  it('fixnan repete o último valor válido', () => {
    const r = run(`//@version=5\nindicator("t")\nplot(fixnan(close > 11 and close < 14 ? close : na))`);
    expect(vals(r, 0)).toEqual([12, 13, 13, 13, 13, 13, 12, 12]);   // válidos: 12, 13, (volta) 13 e 12; entre eles repete o último; antes do 1.º fica na
  });
  it('as entradas só expõem números finitos, texto e booleanos (nada de HTML nos limites)', () => {
    const r = run(`//@version=5\nindicator("t")\nx = input.int(3, 'a<b', minval=2)\ny = input.float(1.5, "y", step=0.5)\nplot(x + y)`);
    expect(r.inputs.every((d) => [d.min, d.max, d.step].every((v) => v === undefined || Number.isFinite(v)))).toBe(true);
    const j = runScript({ code: `indicator({name:'t'}); const a = input.int('x', 3, { min: '1" onfocus="alert(1)', max: {}, step: [1], options: undefined }); const b = input.string('s', 5, { options: [1, '<i>'] }); function onBar(){ plot(a); }`, bars: mk([1, 2, 3, 4]), tick: 0.01, amountStep: null });
    expect(j.error).toBeNull(); expect(j.inputs[0]).toEqual({ id: 'x', kind: 'int', title: 'x', def: 3 }); expect(j.inputs[1]).toMatchObject({ def: '5', options: ['1', '<i>'] });
  });
  it('atribuição quebrada em duas linhas (= no fim da linha) continua a linha', () => {
    const r = run(`//@version=5\nindicator("t")\nx =\n     close * 2\nplot(x)`); expect(r.error).toBeNull(); expect(vals(r, 0)[0]).toBe(20);
  });
});

describe('Pine · auditoria: instruções (valores calculados à mão)', () => {
  const B = mk([1, 2, 3, 4, 5, 6]);   // close = 1..6
  const last = (r: ReturnType<typeof run>, i = 0) => vals(r, i).at(-1);
  it('for com by, contagem decrescente, break e continue', () => {
    const r = run(`//@version=5\nindicator("t")\ns = 0\nfor i = 10 to 1 by 3\n    s += i\nt = 0\nfor i = 1 to 10\n    if i == 3\n        continue\n    if i > 5\n        break\n    t += i\nu = 0\nfor i = 3 to 1\n    u += i\nplot(s)\nplot(t)\nplot(u)`, B);
    expect(r.error).toBeNull(); expect(last(r, 0)).toBe(10 + 7 + 4 + 1); expect(last(r, 1)).toBe(1 + 2 + 4 + 5); expect(last(r, 2)).toBe(6);
  });
  it('else if encadeados e if como expressão com valor', () => {
    const r = run(`//@version=5\nindicator("t")\nk = close > 5 ? 3 : close > 3 ? 2 : close > 1 ? 1 : 0\nv = if close > 4\n    10\nelse\n    20\nw = 0\nif close == 1\n    w := 1\nelse if close == 2\n    w := 2\nelse if close == 3\n    w := 3\nelse\n    w := 9\nplot(k)\nplot(v)\nplot(w)`, B);
    expect(r.error).toBeNull(); expect(vals(r, 0)).toEqual([0, 1, 1, 2, 2, 3]); expect(vals(r, 1)).toEqual([20, 20, 20, 20, 10, 10]); expect(vals(r, 2)).toEqual([1, 2, 3, 9, 9, 9]);
  });
  it('funções que chamam funções; var dentro de função mantém o estado entre chamadas; parâmetros com valor por omissão', () => {
    const r = run(`//@version=5\nindicator("t")\ndbl(x) => x * 2\nquad(x) => dbl(dbl(x))\ncount() =>\n    var n = 0\n    n += 1\n    n\nadd(a, b = 10) => a + b\nplot(quad(close))\nplot(count())\nplot(add(close))\nplot(add(close, 1))`, B);
    expect(r.error).toBeNull(); expect(last(r, 0)).toBe(24); expect(vals(r, 1)).toEqual([1, 2, 3, 4, 5, 6]); expect(last(r, 2)).toBe(16); expect(last(r, 3)).toBe(7);
  });
  it('duas chamadas à mesma função têm estado separado (cada sítio tem o seu)', () => {
    const r = run(`//@version=5\nindicator("t")\nm(x) => ta.sma(x, 2)\nplot(m(close))\nplot(m(close * 10))`, B);
    expect(r.error).toBeNull(); expect(last(r, 0)).toBe(5.5); expect(last(r, 1)).toBe(55);
  });
  it('var/varip, texto, str.tostring/format e constantes de data', () => {
    const r = run(`//@version=5\nindicator("t")\nvarip c = 0\nc := c + 1\ns = "n=" + str.tostring(c) + "/" + str.format("{0}-{1}", 7, "x")\nplot(str.length(s))\nplot(timestamp(2024, 3, 5))\nplot(dayofweek)\nplot(month)`, B);
    expect(r.error).toBeNull(); expect(last(r, 0)).toBe('n=6/7-x'.length); expect(last(r, 1)).toBe(Date.UTC(2024, 2, 5));
  });
  it('lista de erros para o que não é suportado, com a linha', () => {
    for (const [code, re] of [['x = 1\nswitch x\n    1 => 2', /switch/], ['type P\n    float a', /type/], ['for x in arr\n    y = 1', /for … in/], ['plot(close', /Esperava|Falta/]] as Array<[string, RegExp]>) {
      const e = run(`//@version=5\nindicator("t")\n${code}`).error!; expect(e.message, code).toMatch(re); expect(e.line, code).toBeGreaterThanOrEqual(3);
    }
  });
  it('supertrend: nenhuma vela fora do período de aquecimento vale 0', () => {
    const bars = loadKlines('1d', 'BTCUSDT').slice(0, 200).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const r = runScript({ code: `//@version=5\nindicator("t")\n[st, d] = ta.supertrend(3, 10)\nplot(st)`, bars, tick: 0.01, amountStep: null, lang: 'pine' });
    expect(r.error).toBeNull(); expect(r.plots[0]!.points.length).toBe(191); expect(r.plots[0]!.points.every((p) => p[1] > 0)).toBe(true);
  });
  it('história antes do início e variáveis sem valor são na (não undefined)', () => {
    const r = run(`//@version=5\nindicator("t")\nx = close\nplot(na(x[1]) ? 1 : 0)\nplot(nz(x[2], -1))\nplot(x[1] == x[2] ? 1 : 0)`, B);
    expect(r.error).toBeNull(); expect(vals(r, 0)).toEqual([1, 0, 0, 0, 0, 0]); expect(vals(r, 1)[0]).toBe(-1); expect(vals(r, 2).every((x) => x === 0)).toBe(true);
  });
});
