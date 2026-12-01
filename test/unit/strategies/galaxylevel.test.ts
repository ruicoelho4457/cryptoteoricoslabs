import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { GalaxylevelR24, Linreg, type BtcBar } from '../../../src/strategies/galaxylevel-r24/engine.ts';
import { GL_DEFAULTS, type GlParams } from '../../../src/strategies/galaxylevel-r24/params.ts';
import { glRunner, resolveSymbol } from '../../../src/strategies/galaxylevel-r24/runner.ts';
import { glDef } from '../../../src/strategies/galaxylevel-r24/def.ts';
import { ema, linreg, naive, rsi } from './gl-naive.ts';

const DIR = join(process.cwd(), 'test', 'fixtures', 'strategies');
const load = (f: string): Array<{ t: number; o: number; h: number; l: number; c: number; v: number }> => gunzipSync(readFileSync(join(DIR, f))).toString().trim().split('\n').slice(1).map((l) => { const [t, o, h, lo, c, v] = l.split(',').map(Number); return { t: t!, o: o!, h: h!, l: lo!, c: c!, v: v! }; });
const bars = load('binance_BTCUSDT_1d.csv.gz');
const STEP = 0.00001; const TICK = 0.01;
const P = (over: Partial<GlParams> = {}): GlParams => ({ ...GL_DEFAULTS, ...over });

function run(over: Partial<GlParams> = {}, tf = '1d', data = bars, btc = bars): GalaxylevelR24 {
  const btcMap = new Map<number, BtcBar>(); const e = ema(btc.map((b) => b.c), 50); const r = rsi(btc.map((b) => b.c), 14); btc.forEach((b, i) => btcMap.set(b.t, { t: b.t, c: b.c, ema: e[i]!, rsi: r[i]! }));
  const g = new GalaxylevelR24(P(over), TICK, STEP, tf); for (const k of data) g.step(k, btcMap.get(k.t)); return g;
}

describe('Galaxylevel r24 · primitivas', () => {
  it('ta.linreg(…, 20, 0): reta de mínimos quadrados avaliada na última vela', () => {
    const y = Array.from({ length: 80 }, (_, i) => 100 + 10 * Math.sin(i / 5) + (i % 7) * 0.9); const lr = new Linreg(20); const ref = linreg(y, 20);
    y.forEach((v, i) => { const o = lr.update(v); if (Number.isNaN(ref[i]!)) expect(Number.isNaN(o)).toBe(true); else expect(Math.abs(o - ref[i]!)).toBeLessThan(1e-9); });
    const lin = new Linreg(5); const out = [1, 2, 3, 4, 5].map((v) => lin.update(v)); expect(out[4]).toBeCloseTo(5, 12);   // reta perfeita: valor na última vela
  });
  it('resolveSymbol: BINANCE:BTCUSDT, perpétuo .P e a chave da app', () => {
    expect(resolveSymbol('BINANCE:BTCUSDT')).toBe('binance:spot:BTC/USDT'); expect(resolveSymbol('BYBIT:ETHUSDT.P')).toBe('bybit:swap:ETH/USDT:USDT'); expect(resolveSymbol('binance:spot:BTC/USDT')).toBe('binance:spot:BTC/USDT');
    expect(() => resolveSymbol('lixo')).toThrow(/inválido/); expect(() => resolveSymbol('XYZ:BTCUSDT')).toThrow(/inválido/);
  });
});

describe('Galaxylevel r24 · motor contra uma referência independente (BTCUSDT 1d, BTC como contexto)', () => {
  const CONFIGS: Array<[string, Partial<GlParams>]> = [['predefinido', {}], ['só ★', { modoEntradas: 'Só BUY ★' }], ['só ★★', { modoEntradas: 'Só BUY ★★' }], ['pesos 10/5', { pesoEstrela: 10, pesoRutura: 5 }], ['stake fixa 500', { tipoStake: 'Valor fixo', stake: 500 }], ['sem comissão', { commissionPct: 0 }], ['janela 2021–2023', { inicioEntradas: Date.UTC(2021, 0, 1), fimEntradas: Date.UTC(2023, 11, 31, 23, 59) }]];
  const ref = naive(bars, bars, P());
  it('pontuação, BUY base e os dois sinais, vela a vela', () => {
    const g = run(); const bad = (a: (i: number) => boolean): string => { const i = g.recs.findIndex((_, k) => !a(k)); return i < 0 ? '' : `i=${i}`; };
    expect(bad((i) => (Number.isNaN(ref.score[i]!) && Number.isNaN(g.recs[i]!.score)) || Math.abs(ref.score[i]! - g.recs[i]!.score) < 1e-9), 'score').toBe('');
    expect(bad((i) => ref.buyRaw[i] === (g.recs[i]!.buyRaw === 1)), 'buyRaw').toBe(''); expect(bad((i) => ref.sigS[i] === (g.recs[i]!.sigS === 1)), 'sigS').toBe(''); expect(bad((i) => ref.r24[i] === (g.recs[i]!.r24Breakout === 1)), 'r24').toBe('');
    expect(ref.sigS.filter(Boolean).length).toBeGreaterThan(5); expect(ref.r24.filter(Boolean).length).toBeGreaterThan(3); expect(ref.buyRaw.filter(Boolean).length).toBeGreaterThan(5);
  });
  it.each(CONFIGS)('%s: as mesmas operações (velas, preços, quantidade, motivo, lucro)', (_n, over) => {
    const p = P(over); const g = run(over); const r = naive(bars, bars, p); const idx = new Map(bars.map((b, i) => [b.t, i]));
    expect(g.broker.trades.length, 'nº de operações').toBe(r.trades.length); expect(r.trades.length).toBeGreaterThan(0);
    g.broker.trades.forEach((t, k) => {
      const x = r.trades[k]!; expect([idx.get(t.entryT), idx.get(t.exitT), t.entryComment], `op ${k + 1}`).toEqual([x.ei, x.xi, x.id]);
      expect(t.entryPrice).toBe(x.ep); expect(t.exitPrice).toBe(x.xp); expect(t.qty).toBeCloseTo(x.qty, 12); expect(Math.abs(t.net - x.net)).toBeLessThan(1e-8);
      expect(t.exitComment).toBe(x.id === 'BUY ★' ? 'EXIT ★' : 'EXIT ★★'); expect([20, 40]).toContain(t.bars);
    });
  });
});

describe('Galaxylevel r24 · regras da estratégia', () => {
  const g = run(); const trades = g.broker.trades;
  it('entra na abertura da vela seguinte ao sinal, com o peso do capital pelo fecho do sinal, arredondado ao lote', () => {
    const idx = new Map(bars.map((b, i) => [b.t, i])); let net = 0;
    for (const t of trades) {
      const ei = idx.get(t.entryT)!; const sig = g.recs[ei - 1]!; expect(sig.sigS === 1 || sig.r24Breakout === 1).toBe(true); expect(t.entryPrice).toBe(bars[ei]!.o);
      const w = (sig.sigS === 1 ? 3.75 : 1.875) / 100; const qb = ((10000 + net) * w) / bars[ei - 1]!.c; expect(t.qty).toBeCloseTo(Math.floor(qb / STEP) * STEP, 12);
      expect(t.entryCommission).toBeCloseTo(t.entryPrice * t.qty * 0.002, 9); net += t.net;
    }
  });
  it('a saída é às 20 velas (se não se prolongou) ou às 40 (se se prolongou), na abertura seguinte à vela de decisão', () => {
    const idx = new Map(bars.map((b, i) => [b.t, i])); let n20 = 0; let n40 = 0;
    for (const t of trades) { const ei = idx.get(t.entryT)!; const xi = idx.get(t.exitT)!; expect(xi - ei).toBe(t.bars); expect(t.exitPrice).toBe(bars[xi]!.o); if (t.bars === 20) n20++; else if (t.bars === 40) n40++; else throw new Error(`duração ${t.bars}`); }
    expect(n20).toBeGreaterThan(0); expect(n40).toBeGreaterThan(0);
  });
  it('só uma posição de cada vez e nenhuma entrada fora do 1d', () => {
    for (let k = 1; k < trades.length; k++) expect(trades[k]!.entryT).toBeGreaterThan(trades[k - 1]!.exitT);
    expect(run({}, '4h').broker.trades).toHaveLength(0); expect(run({}, '1w').broker.trades).toHaveLength(0);
  });
  it('sem contexto do BTC (sem velas no mesmo instante) não há sinais', () => {
    const none = new GalaxylevelR24(P(), TICK, STEP, '1d'); for (const k of bars) none.step(k, undefined); expect(none.broker.trades).toHaveLength(0);
  });
  it('marcas: BUY e EXIT por operação; HOLD só nas que se prolongam', () => {
    const kinds = (k: string): number => g.marks.filter((m) => m.kind === k).length;
    expect(kinds('buyStar') + kinds('buyRutura')).toBe(trades.length); expect(kinds('exitStar') + kinds('exitRutura')).toBe(trades.length);
    expect(kinds('holdStar') + kinds('holdRutura')).toBe(trades.filter((t) => t.bars === 40).length);
  });
});

describe('Galaxylevel r24 · executor (resultado, parâmetros, contexto)', () => {
  it('o executor devolve etiquetas, as três médias, contexto e avisos fora do 1d', () => {
    const out = glRunner.run({ bars, params: glDef.normalize({}, 'strict'), tick: TICK, amountStep: STEP, tf: '1d', ticker: 'BTCUSDT', context: bars });
    expect(out.lines.map((l) => l.id)).toEqual(['ema21', 'ema72', 'ema200']); expect(out.lines.every((l) => l.show === 'showEmas')).toBe(true);
    expect(out.labels.filter((l) => l.text === 'BUY ★').every((l) => l.below && l.show === 'showBuy' && l.color === '#00FF88')).toBe(true);
    expect(out.labels.filter((l) => l.text.startsWith('EXIT')).every((l) => !l.below && l.show === null)).toBe(true);
    expect(out.warnings).toEqual([]); expect(out.csvColumns.slice(0, 5).map((c) => c[0])).toEqual(['EMA21', 'EMA72', 'EMA200', 'Preço de entrada executado', 'Velas da posição']);
    const w = glRunner.run({ bars, params: glDef.normalize({}, 'strict'), tick: TICK, amountStep: STEP, tf: '4h', ticker: 'BTCUSDT', context: null });
    expect(w.warnings.join(' ')).toMatch(/apenas no diario 1D/); expect(w.broker.trades).toHaveLength(0);
  });
  it('parâmetros do Pine: nomes, padrões e limites; contexto só no 1d', () => {
    const p = glDef.normalize({}, 'strict') as Record<string, unknown>;
    expect([p['modoEntradas'], p['pesoEstrela'], p['pesoRutura'], p['btcSym'], p['showEmas'], p['showBuy'], p['showWarn'], p['initialCapital'], p['commissionPct'], p['slippageTicks']]).toEqual(['Ambos', 3.75, 1.875, 'BINANCE:BTCUSDT', true, true, true, 10000, 0.2, 0]);
    expect(p['inicioEntradas']).toBe(Date.UTC(2019, 0, 1)); expect(p['fimEntradas']).toBe(Date.UTC(2099, 11, 31, 23, 59));
    expect(() => glDef.normalize({ pesoEstrela: 0 }, 'strict')).toThrow(/fora do intervalo/); expect(() => glDef.normalize({ modoEntradas: 'x' }, 'strict')).toThrow(/tem de ser um de/);
    expect(glRunner.context!({ btcSym: 'BINANCE:BTCUSDT' }, '1d')).toEqual({ instrument: 'binance:spot:BTC/USDT' }); expect(glRunner.context!({ btcSym: 'BINANCE:BTCUSDT' }, '4h')).toBeNull();
  });
});

describe('Galaxylevel · stake fixa', () => {
  it('cada entrada tem o valor fixo (não depende do saldo); o padrão continua a ser % da equity', () => {
    expect(P().tipoStake).toBe('% da equity');
    const a = run({ tipoStake: 'Valor fixo', stake: 500, initialCapital: 10000 }); const b = run({ tipoStake: 'Valor fixo', stake: 500, initialCapital: 100000 });
    expect(a.broker.trades.length).toBeGreaterThan(5);
    expect(b.broker.trades.map((t) => t.qty)).toEqual(a.broker.trades.map((t) => t.qty));   // o saldo não muda o tamanho
    for (const t of a.broker.trades) { const v = t.qty * t.entryPrice; expect(v, t.entryComment).toBeGreaterThan(500 * 0.5); expect(v).toBeLessThan(500 * 1.6); }
    const pct = run({}); expect(pct.broker.trades.map((t) => t.qty)).not.toEqual(a.broker.trades.map((t) => t.qty));
  });
});
