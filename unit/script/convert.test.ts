import { describe, expect, it } from 'vitest';
import { convertKind, detectKind } from '../../../src/script/convert.ts';
import { EXAMPLES } from '../../../src/script/examples.ts';
import { runScript } from '../../../src/script/run.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const bars = loadKlines('1d', 'BTCUSDT').slice(-600).map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
const kindOf = (code: string) => runScript({ code, lang: /@version/.test(code) ? 'pine' : 'js', bars, tick: 0.01, amountStep: null, extra: { '|1w': loadKlines('1w', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v })) } });

describe('convertKind', () => {
  it('deteta o tipo em JavaScript e Pine (ignora comentários)', () => {
    expect(detectKind("// strategy({})\nindicator({name:'x'});")).toBe('indicator'); expect(detectKind('//@version=5\nstrategy("x")')).toBe('strategy'); expect(detectKind('plot(close)')).toBeNull();
    expect(EXAMPLES.map((e) => detectKind(e.code))).toEqual(['strategy', 'indicator', 'strategy', 'strategy', 'strategy']);
  });
  it('indicador → estratégia (JS e Pine) corre como estratégia, sem operações', () => {
    for (const ex of EXAMPLES.filter((e) => detectKind(e.code) === 'indicator')) {
      const c = convertKind(ex.code, 'strategy'); expect(c.error).toBeUndefined(); expect(c.changed).toBe(true); const r = kindOf(c.code); expect(r.error).toBeNull(); expect(r.kind).toBe('strategy'); expect(r.strategy!.trades).toHaveLength(0);
    }
    const p = convertKind('//@version=5\nindicator("RSI", overlay=false)\nplot(ta.rsi(close, 14))', 'strategy'); expect(p.code).toContain('strategy("RSI", overlay=false, initial_capital=10000'); expect(kindOf(p.code).kind).toBe('strategy');
  });
  it('estratégia → indicador só se não usa ordens; tira os parâmetros da estratégia e continua a correr', () => {
    const js = convertKind("strategy({ name: 'x', initialCapital: 5000, commissionPct: 0.2, qtyType: 'cash', qtyValue: 10 });\nfunction onBar(){ plot(ta.sma(close, 5)); }", 'indicator');
    expect(js.error).toBeUndefined(); expect(js.code).toMatch(/indicator\(\{ name: 'x'\s*\}\)/); const r = kindOf(js.code); expect(r.error).toBeNull(); expect(r.kind).toBe('indicator');
    const pine = convertKind('//@version=5\nstrategy("x", overlay=true, initial_capital=5000, default_qty_type=strategy.percent_of_equity, default_qty_value=10, commission_value=0.1)\nplot(ta.sma(close, 5))', 'indicator');
    expect(pine.code).toContain('indicator("x", overlay=true)'); expect(kindOf(pine.code).kind).toBe('indicator');
    for (const ex of EXAMPLES.filter((e) => detectKind(e.code) === 'strategy')) { const c = convertKind(ex.code, 'indicator'); expect(c.error, ex.name).toMatch(/ordens/); expect(c.code).toBe(ex.code); }
  });
  it('igual: não muda; sem declaração: acrescenta uma (depois de //@version no Pine)', () => {
    expect(convertKind('indicator({name:"x"});', 'indicator')).toEqual({ code: 'indicator({name:"x"});', changed: false });
    expect(convertKind('function onBar(){}', 'strategy').code.startsWith("strategy({ name: 'Script'")).toBe(true);
    expect(convertKind('//@version=5\nplot(close)', 'strategy').code.split('\n').slice(0, 2)).toEqual(['//@version=5', expect.stringMatching(/^strategy\("Script"/)]);
  });
});
