import { describe, expect, it } from 'vitest';
import { runScript, type RunRequest } from '../../../src/script/run.ts';
import { ScriptBroker } from '../../../src/script/broker.ts';
import { EXAMPLES } from '../../../src/script/examples.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const mkBars = (cs: number[], spread = 1) => cs.map((c, i) => ({ t: 1_000_000 + i * 86_400_000, o: i ? cs[i - 1]! : c, h: Math.max(c, i ? cs[i - 1]! : c) + spread, l: Math.min(c, i ? cs[i - 1]! : c) - spread, c, v: 100 }));
const run = (code: string, bars = mkBars([10, 11, 12, 13, 14, 15, 14, 13, 12, 11]), extra: Partial<RunRequest> = {}) => runScript({ code, bars, tick: 0.01, amountStep: null, ...extra });

describe('script · séries e ta.*', () => {
  it('close[1] é a vela anterior e em contas vale o valor atual', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ plot(close[1], {title:'prev'}); plot(close * 2, {title:'dobro'}); }`);
    const prev = r.plots[0]!.points; const dbl = r.plots[1]!.points;
    expect(r.error).toBeNull();
    expect(prev.map((p) => p[1])).toEqual([10, 11, 12, 13, 14, 15, 14, 13, 12]);   // 1.ª vela: na (não desenha)
    expect(dbl.map((p) => p[1])).toEqual([20, 22, 24, 26, 28, 30, 28, 26, 24, 22]);
  });
  it('ta.sma, ta.ema, ta.rsi e ta.atr dão os valores do Pine (SMA à mão; EMA com semente SMA)', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ plot(ta.sma(close,3),{title:'sma'}); plot(ta.ema(close,3),{title:'ema'}); plot(ta.rsi(close,3),{title:'rsi'}); plot(ta.atr(3),{title:'atr'}); }`);
    const s = (i: number) => r.plots[i]!.points.map((p) => p[1]);
    expect(s(0).slice(0, 3)).toEqual([11, 12, 13]);                // (10+11+12)/3 …
    expect(s(1)[0]).toBeCloseTo(11, 12); expect(s(1)[1]).toBeCloseTo(0.5 * 13 + 0.5 * 11, 12);   // semente 11, alfa 0,5
    expect(s(2)[0]).toBe(100);                                      // só subidas
    expect(s(3)[0]).toBeGreaterThan(0);
  });
  it('ta.change usa a vela de len atrás; valueOf e conversões dão o valor atual', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ plot(ta.change(close),{title:'c1'}); plot(ta.change(close, 2),{title:'c2'}); plot(close.valueOf() - Number(close) + Math.max(close, open),{title:'m'}); }`, mkBars([10, 11, 13, 12]));
    expect(r.plots[0]!.points.map((p) => p[1])).toEqual([1, 2, -1]); expect(r.plots[1]!.points.map((p) => p[1])).toEqual([3, 1]);
    expect(r.plots[2]!.points.map((p) => p[1])).toEqual([10, 11, 13, 13]);
  });
  it('series(x) dá histórico a uma variável calculada', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ const d = series(close - open); plot(d[1] + 0, {title:'d1'}); }`, mkBars([10, 12, 15, 15]));
    expect(r.error).toBeNull(); expect(r.plots[0]!.points.map((p) => p[1])).toEqual([0, 2, 3]);
  });
  it('crossover/crossunder, highest, lowest e barssince', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ const x = ta.crossover(close, 12.5); plotshape(x,{text:'up'}); plot(ta.highest(close,3),{title:'hi'}); plot(ta.lowest(close,3),{title:'lo'}); plot(ta.barssince(x),{title:'bs'}); }`);
    expect(r.labels.map((l) => l.t)).toEqual([1_000_000 + 3 * 86_400_000]);   // 12 → 13 cruza 12,5
    expect(r.plots[0]!.points[0]![1]).toBe(12); expect(r.plots[1]!.points[0]![1]).toBe(10);
    expect(r.plots[2]!.points.map((p) => p[1]).slice(0, 3)).toEqual([0, 1, 2]);
  });
  it('input.* lê os valores do utilizador e respeita limites; declara-os para o painel', () => {
    const r = run(`indicator({name:'t'}); const n = input.int('N', 3, {min:2, max:5}); function onBar(){ plot(ta.sma(close, n),{title:'s'}); }`, undefined, { values: { N: 99 } });
    expect(r.inputs).toEqual([{ id: 'N', kind: 'int', title: 'N', def: 3, min: 2, max: 5 }]);
    expect(r.plots[0]!.points).toHaveLength(10 - 5 + 1);   // limitado a 5
  });
  it('erros: sem onBar, de sintaxe, de execução (com linha) e ta.* fora de onBar', () => {
    expect(run(`indicator({name:'t'});`).error?.message).toMatch(/onBar/);
    expect(run(`function onBar( {`).error).not.toBeNull();
    const e = run(`indicator({name:'t'});\nfunction onBar(){\n  const x = naoExiste + 1;\n}`).error!;
    expect(e.message).toMatch(/naoExiste/); expect(e.line).toBe(3); expect(e.bar).toBe(0);
    expect(run(`const a = ta.sma(close, 3); function onBar(){}`).error?.message).toMatch(/dentro de onBar/);
    expect(run(`function onBar(){ strategy.entry('x','long'); }`).error?.message).toMatch(/strategy\(/);
  });
  it('o código não vê fetch, self, window nem localStorage', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ log(typeof fetch, typeof self, typeof window, typeof localStorage, typeof globalThis); }`);
    expect(r.logs[0]).toMatch(/undefined undefined undefined undefined undefined/);
  });
  it('avisa quando o número de chamadas ta.* varia entre velas', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ if (bar_index > 2) plot(ta.sma(close,2)); }`);
    expect(r.notes.join(' ')).toMatch(/variou/);
  });
  it('corta um script lento', () => {
    const r = run(`indicator({name:'t'}); function onBar(){ const t = Date.now(); while (Date.now() - t < 5) {} }`, mkBars(Array.from({ length: 2000 }, (_, i) => 10 + (i % 7))), { maxMs: 200 });
    expect(r.error?.message).toMatch(/interrompido/);
  });
});

describe('script · emulador de ordens (à mão)', () => {
  const cfg = { initialCapital: 1000, commissionPct: 0, slippageTicks: 0, slippagePct: 0, tick: 0.01, amountStep: null, qtyType: 'fixed' as const, qtyValue: 1 };
  const bar = (t: number, o: number, h: number, l: number, c: number) => ({ t, o, h, l, c });
  it('long: entra à abertura seguinte, stop abaixo abre em gap ao open e paga comissão', () => {
    const b = new ScriptBroker({ ...cfg, commissionPct: 1 });
    b.placeEntry('L', 'long', 2, 'in'); b.processBar(bar(1, 100, 101, 99, 100));   // entrada a 100, qty 2
    b.placeExit('x', 'L', 95, null, 'sl'); b.processBar(bar(2, 90, 92, 88, 91));    // abre em 90 < stop 95 → sai ao open 90
    const t = b.trades[0]!;
    expect(t.entryPrice).toBe(100); expect(t.exitPrice).toBe(90); expect(t.gross).toBe(-20);
    expect(t.net).toBeCloseTo(-20 - 2 - 1.8, 10);                                    // comissões 1 % de 200 e de 180
  });
  it('short: lucra quando desce; stop acima; limite abaixo', () => {
    const b = new ScriptBroker(cfg);
    b.placeEntry('S', 'short', 3, 'in'); b.processBar(bar(1, 50, 51, 49, 50));
    b.placeExit('x', 'S', 55, 45, 'ex'); b.processBar(bar(2, 49, 50, 44, 46));       // mín 44 ≤ 45 → limite a 45
    const t = b.trades[0]!; expect(t.dir).toBe('short'); expect(t.exitPrice).toBe(45); expect(t.gross).toBe(15);
  });
  it('stop e limite na mesma vela: o extremo mais perto da abertura primeiro', () => {
    const mk = () => { const b = new ScriptBroker(cfg); b.placeEntry('L', 'long', 1, 'in'); b.processBar(bar(1, 100, 100, 100, 100)); b.placeExit('x', 'L', 95, 105, 'ex'); return b; };
    const a = mk(); a.processBar(bar(2, 101, 106, 94, 100));   // h-o=5 > o-l=7? 5<7 → O→H→L: limite primeiro
    expect(a.trades[0]!.exitPrice).toBe(105);
    const c = mk(); c.processBar(bar(2, 99, 106, 94, 100));    // h-o=7 > o-l=5 → O→L→H: stop primeiro
    expect(c.trades[0]!.exitPrice).toBe(95);
  });
  it('trailing stop: segue o máximo e dispara com o recuo, mantendo o estado quando o script volta a chamar exit', () => {
    const b = new ScriptBroker(cfg);
    b.placeEntry('L', 'long', 1, 'in'); b.processBar(bar(1, 100, 100, 100, 100));
    b.placeExit('x', 'L', null, null, 'tr', { offset: 5, activation: null }, null); b.processBar(bar(2, 100, 110, 100, 108));   // fim da vela: máximo 110 → stop 105
    b.placeExit('x', 'L', null, null, 'tr', { offset: 5, activation: null }, null); b.processBar(bar(3, 108, 109, 107, 108));    // máximo 110 mantém-se
    expect(b.trades).toHaveLength(0);
    b.placeExit('x', 'L', null, null, 'tr', { offset: 5, activation: null }, { profit: null, loss: null, trail: 'TRAIL' }); b.processBar(bar(4, 107, 108, 104, 105));   // mínimo 104 ≤ 105 → sai a 105
    expect(b.trades[0]!.exitPrice).toBe(105); expect(b.trades[0]!.exitComment).toBe('TRAIL');
  });
  it('trailing com ativação: só segue depois de o preço chegar ao nível', () => {
    const b = new ScriptBroker(cfg);
    b.placeEntry('L', 'long', 1, 'in'); b.processBar(bar(1, 100, 100, 100, 100));
    b.placeExit('x', 'L', null, null, 'tr', { offset: 2, activation: 120 }, null); b.processBar(bar(2, 100, 110, 99, 100));   // máximo 110 < 120: ainda inativo
    b.placeExit('x', 'L', null, null, 'tr', { offset: 2, activation: 120 }, null); b.processBar(bar(3, 100, 101, 90, 91));     // cai sem stop
    expect(b.trades).toHaveLength(0);
  });
  it('o stop de uma posição fechada não passa para a seguinte', () => {
    const b = new ScriptBroker(cfg);
    b.placeEntry('L', 'long', 1, 'a'); b.processBar(bar(1, 100, 100, 100, 100)); b.placeExit('x', 'L', 95, null, 'sl'); b.processBar(bar(2, 100, 100, 94, 96));   // stop a 95
    expect(b.trades).toHaveLength(1);
    b.placeEntry('L', 'long', 1, 'b'); b.processBar(bar(3, 100, 100, 100, 100)); b.processBar(bar(4, 100, 100, 90, 92));   // sem stop novo: continua aberta
    expect(b.trades).toHaveLength(1); expect(b.positionSize).toBe(1);
  });
  it('entrada contrária inverte a posição; do mesmo lado é ignorada (pyramiding 0)', () => {
    const b = new ScriptBroker(cfg);
    b.placeEntry('L', 'long', 1, 'a'); b.processBar(bar(1, 100, 100, 100, 100));
    b.placeEntry('L2', 'long', 1, 'b'); b.processBar(bar(2, 110, 110, 110, 110));
    expect(b.trades).toHaveLength(0);
    b.placeEntry('S', 'short', 1, 'c'); b.processBar(bar(3, 120, 120, 120, 120));
    expect(b.trades).toHaveLength(1); expect(b.trades[0]!.net).toBe(20); expect(b.positionSize).toBe(-1);
  });
  it('recusa entradas sem saldo e quantidade nula', () => {
    const b = new ScriptBroker(cfg); b.placeEntry('L', 'long', 1000, 'a'); b.processBar(bar(1, 100, 100, 100, 100));
    expect(b.positionSize).toBe(0); expect(b.rejections[0]!.reason).toBe('sem saldo');
    const z = new ScriptBroker({ ...cfg, qtyValue: 0 }); z.placeEntry('L', 'long', null, 'a'); z.processBar(bar(1, 100, 100, 100, 100)); expect(z.rejections[0]!.reason).toBe('quantidade nula');
  });
  it('tamanho por omissão cabe no saldo com a comissão (100 % da equity); qty explícita acima do saldo é recusada', () => {
    const b = new ScriptBroker({ ...cfg, commissionPct: 1, qtyType: 'percent_of_equity', qtyValue: 100 }); b.lastClose = 100;
    b.placeEntry('L', 'long', null, 'a'); b.processBar(bar(1, 100, 100, 100, 100));
    expect(b.positionSize).toBeCloseTo(1000 / 101, 10);
    const c = new ScriptBroker({ ...cfg, commissionPct: 1 }); c.lastClose = 100; c.placeEntry('L', 'long', 10, 'a'); c.processBar(bar(1, 100, 100, 100, 100));
    expect(c.positionSize).toBe(0); expect(c.rejections[0]!.reason).toBe('sem saldo');
  });
  it('tamanho por % da equity usa o preço de execução e o passo da exchange', () => {
    const b = new ScriptBroker({ ...cfg, qtyType: 'percent_of_equity', qtyValue: 50, amountStep: 0.1 }); b.lastClose = 100;
    expect(b.qtyFor(null, 30)).toBeCloseTo(16.6, 10);   // 500/30 = 16,67 → 16,6
  });
});

describe('script · estratégia ponta a ponta', () => {
  it('cruzamento de médias: equity = capital + operações + aberto e identidades do Strategy Tester', () => {
    const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const r = runScript({ code: EXAMPLES[0]!.code, bars, tick: 0.01, amountStep: 0.00001, values: { 'Também vender (short)': true } });
    expect(r.error).toBeNull(); const s = r.strategy!;
    expect(s.trades.length).toBeGreaterThan(10); expect(s.trades.some((t) => t.dir === 'short')).toBe(true);
    const net = s.trades.reduce((a, t) => a + t.net, 0);
    expect(s.equity.at(-1)!).toBeCloseTo(s.initialCapital + net + (s.open?.unrealized ?? 0), 6);
    expect(s.summary.netProfit).toBeCloseTo(net, 8);
    for (const t of s.trades) { expect(t.exitT).toBeGreaterThanOrEqual(t.entryT); expect(t.net).toBeCloseTo(t.gross - t.entryCommission - t.exitCommission, 8); }
    expect(s.equity).toHaveLength(bars.length);
  });
  it('todos os exemplos (JavaScript e Pine) correm sem erro e desenham', () => {
    const bars = loadKlines('1d', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    const W = loadKlines('1w', 'BTCUSDT').map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v }));
    for (const ex of EXAMPLES) { const r = runScript({ code: ex.code, lang: ex.lang, bars, tick: 0.01, amountStep: null, extra: { '|1w': W } }); expect(r.error, ex.name).toBeNull(); expect(r.plots.length, ex.name).toBeGreaterThan(0); expect(r.needs, ex.name).toEqual([]); if (r.kind === 'strategy') expect(r.strategy!.trades.length, ex.name).toBeGreaterThan(0); }
    expect(runScript({ code: EXAMPLES[2]!.code, bars, tick: 0.01, amountStep: null }).strategy!.trades.length).toBeGreaterThan(0);
  });
});
