import { describe, expect, it } from 'vitest';
import { runDaily } from './harness.ts';

/**
 * Ramos do Pine que o 1D com parâmetros por omissão não exercita. Sem CSV do TradingView para eles, a evidência são as
 * invariantes que o próprio Pine impõe (geometria do plano, identidade contabilística da carteira, exclusividade dos motores).
 */
const SYM = 'BTCUSDT'; const VER = 'v14704';
const geometryOk = (dir: number, e: number, sl: number, tp: number): boolean => (dir === 1 ? sl < e && e < tp : tp < e && e < sl);

describe('OB/FVG · identidade contabilística da carteira por lotes (nos dois cenários)', () => {
  for (const xMode of ['2 — Sem parcial', '1 — 50% no TP']) {
    it(`patrimonio − banca = realizado + em aberto no fim; patrimonio sempre positivo · ${xMode}`, () => {
      const run = runDaily({ xMode }, SYM, VER);
      const eng = run.eng; expect(eng.signals.some((s) => s.type === 2 && s.dir === 1)).toBe(true);
      const bank = 10000;
      for (const r of run.recs) { const eq = r['exEquity']!; expect(Number.isFinite(eq)).toBe(true); expect(eq).toBeGreaterThan(0); }
      const last = run.recs[run.recs.length - 1]!; const v = eng.lots.valuation(run.daily[run.daily.length - 1]!.c);
      expect(last['exEquity']! - bank).toBeCloseTo(eng.lots.realized + (v.value - v.basis), 6);
      expect(eng.lots.cash).toBeGreaterThanOrEqual(0);
    });
  }
  it('o cenário 1 vende 50 % no TP (tem eventos «tp-parcial»); o cenário 2 nunca', () => {
    const one = runDaily({ xMode: '1 — 50% no TP' }, SYM, VER).eng.lots.events.filter((e) => e.kind === 'tp-parcial').length;
    const two = runDaily({ xMode: '2 — Sem parcial' }, SYM, VER).eng.lots.events.filter((e) => e.kind === 'tp-parcial').length;
    expect(one).toBeGreaterThan(0); expect(two).toBe(0);
  });
  it('o identificador do lote é o instante de abertura da vela do sinal em ms (`str.tostring(time)` do Pine)', () => {
    const eng = runDaily({}, SYM, VER).eng;
    const sigTimes = new Set(eng.signals.filter((s) => s.type === 2 && s.dir === 1).map((s) => String(s.t)));
    const buys = eng.lots.events.filter((e) => e.kind === 'compra');
    expect(buys.length).toBeGreaterThan(0);
    for (const b of buys) expect(sigTimes.has(b.lot), b.lot).toBe(true);
  });
  it('data inicial: com `xUseFrom` só sinais de velas desde a data geram lotes', () => {
    const from = Date.UTC(2024, 0, 1);
    const eng = runDaily({ xUseFrom: true, xFrom: from }, SYM, VER).eng;
    const buys = eng.lots.events.filter((e) => e.kind === 'compra');
    expect(buys.length).toBeGreaterThan(0);
    for (const b of buys) expect(Number(b.lot)).toBeGreaterThanOrEqual(from);
    const all = runDaily({}, SYM, VER).eng.lots.events.filter((e) => e.kind === 'compra').length;
    expect(buys.length).toBeLessThan(all);
  });
});

describe('OB/FVG · motores do SUPER SELL e modos de pontuação', () => {
  const src = (over: Parameters<typeof runDaily>[0]): Set<number> => new Set(runDaily(over, SYM, VER).eng.signals.filter((s) => s.type === 2 && s.dir === -1).map((s) => s.source));
  it('estrutural só emite origens 6/7 e o rompimento de baixa deixa de ser SUPER SELL', () => {
    const s = src({}); for (const x of s) expect([6, 7]).toContain(x);
  });
  it('armado emite 4/5/1 (nunca estrutural); clássico emite 2/3/1', () => {
    for (const x of src({ ssMode: 'Armado (v14.5.2)' })) expect([1, 4, 5]).toContain(x);
    for (const x of src({ ssMode: 'Clássico (v14.5.1)' })) expect([1, 2, 3]).toContain(x);
  });
  it('«Só sinais REV» elimina CONT; todos os planos válidos respeitam a geometria', () => {
    const eng = runDaily({ revOnly: true }, SYM, VER).eng;
    expect(eng.signals.filter((s) => s.type === 0)).toHaveLength(0);
    for (const s of eng.signals) if (s.planOk) expect(geometryOk(s.dir, s.e, s.sl, s.tp), JSON.stringify(s)).toBe(true);
  });
  it('subir o corte de qualidade só remove sinais (o conjunto a 85 é subconjunto do conjunto a 50)', () => {
    const lo = new Set(runDaily({ minQuality: 50, useCellFilter: false }, SYM, VER).eng.signals.map((s) => s.t));
    const hi = runDaily({ minQuality: 85, useCellFilter: false }, SYM, VER).eng.signals;
    expect(hi.length).toBeGreaterThan(0); expect(hi.length).toBeLessThan(lo.size);
    for (const s of hi) expect(lo.has(s.t)).toBe(true);
  });
  it('soma plana usa a escala 14 (`scoreMax`) e mantém a geometria dos planos', () => {
    const run = runDaily({ scoreMode: 'Soma plana (v11 original)' }, SYM, VER);
    expect(run.recs.every((r) => r['scoreMax'] === 14)).toBe(true);
    for (const s of run.eng.signals) if (s.planOk) expect(geometryOk(s.dir, s.e, s.sl, s.tp)).toBe(true);
  });
  it('sem entrada afinada nenhum sinal tem `hasRef`; e sem filtro HTF a coluna HTF fica NA', () => {
    const eng = runDaily({ refineEntry: false }, SYM, VER).eng;
    expect(eng.signals.some((s) => s.hasRef)).toBe(false);
    const run = runDaily({ useHTF: false }, SYM, VER);
    expect(run.recs.every((r) => Number.isNaN(r['htfSeconds']!))).toBe(true);
  });
  it('determinismo: duas passagens com os mesmos parâmetros dão os mesmos sinais', () => {
    const a = runDaily({ ssMode: 'Armado (v14.5.2)', htfStrict: true }, SYM, VER).eng.signals;
    const b = runDaily({ ssMode: 'Armado (v14.5.2)', htfStrict: true }, SYM, VER).eng.signals;
    expect(b).toEqual(a);
  });
});

describe('OB/FVG · auditoria da estatística em configurações diferentes (N = excl + NF + P + O + W + L + X + U)', () => {
  const configs: Array<[string, Parameters<typeof runDaily>[0]]> = [
    ['predefinido', {}], ['soma plana', { scoreMode: 'Soma plana (v11 original)' }], ['armado', { ssMode: 'Armado (v14.5.2)' }],
    ['alvo 2R · 12 velas · fill 5', { trackTargetR: 2, trackBars: 12, fillBars: 5 }], ['qualidade 0', { minQuality: 0 }],
  ];
  for (const [name, over] of configs) {
    it(`${name}: identidades dos ensaios, das famílias e coerência com os sinais`, () => {
      const { eng: e } = runDaily(over, SYM, VER); const m = e.measure;
      expect(m.mEmitted).toBe(e.signals.length); expect(m.mN[0]).toBe(e.signals.length);
      for (let k = 0; k < 6; k++) {
        const parts = (k === 4 || k === 5 ? 0 : m.mReject[k]!) + m.mNF[k]! + m.pending(k, true) + m.pending(k, false) + m.mW[k]! + m.mL[k]! + m.mX[k]! + m.mU[k]!;
        expect(m.mN[k], `k=${k}`).toBe(parts);
      }
      for (let qb = 0; qb < 5; qb++) {
        const pend = e.pQueue.filter((q) => q.qb === qb || (qb === 2 && q.qb === 4)).length;
        expect(e.qbN[qb], `qb=${qb}`).toBe(e.qbReject[qb]! + pend + e.qbW[qb]! + e.qbL[qb]! + e.qbX[qb]! + e.qbU[qb]!);
      }
      // os resultados por sinal (A) somam exatamente as contagens do ensaio 0
      const st = [0, 0, 0, 0, 0, 0]; for (const a of m.outcomes.values()) st[a[0]!]!++;
      expect([st[1], st[2], st[3], st[4]]).toEqual([m.mW[0], m.mL[0], m.mU[0], m.mX[0]]);
    });
  }
});
