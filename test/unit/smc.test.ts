import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { effectiveSettings, smc, SmcEngine, SmcRun, tfSeconds, type Bar, type SmcParams } from '../../src/indicators/index.ts';

interface Case { name: string; timeframe: string; bars: Bar[]; inputs: Record<string, unknown>; expected: Record<string, any> }
const cases = JSON.parse(readFileSync(join(process.cwd(), 'test', 'fixtures', 'smc.json'), 'utf8')) as Case[];
const paramsOf = (c: Case): SmcParams => smc.normalize(c.inputs);

const approx = (a: unknown, b: unknown, ctx: string) => {
  if (typeof a === 'number' && typeof b === 'number') expect(Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)), `${ctx}: ${a} vs ${b}`).toBe(true);
  else expect(a, ctx).toEqual(b);
};
const sameObj = (a: Record<string, any>, b: Record<string, any>, ctx: string) => { expect(Object.keys(a).sort(), ctx).toEqual(Object.keys(b).sort()); for (const k of Object.keys(b)) approx(a[k], b[k], `${ctx}.${k}`); };

describe('SMC vs referência independente (porte literal do Pine em Python, velas reais da Binance)', () => {
  for (const c of cases) {
    it(c.name, () => {
      const p = paramsOf(c);
      const eff = effectiveSettings(p, c.timeframe);
      for (const [k, v] of Object.entries(c.expected.eff as Record<string, unknown>)) approx((eff as unknown as Record<string, unknown>)[k], v, `eff.${k}`);
      const engine = new SmcEngine(eff, c.timeframe);
      c.bars.forEach((b, i) => {
        engine.push(b);
        const s = engine.snapshot(); const t = c.expected.trace[i];
        // estado vela a vela: order blocks, FVG, extremos e viés (apanha erros de ORDEM das operações dentro da vela)
        const ctx = `${c.name} #${i}`;
        expect(s.internalOBs.map((x) => x.t), `${ctx} iob`).toEqual(t.iob);
        expect(s.swingOBs.map((x) => x.t), `${ctx} sob`).toEqual(t.sob);
        expect(s.fvgs.length, `${ctx} fvg`).toBe(t.fvg);
        approx(s.trailing.top, t.top, `${ctx} top`); approx(s.trailing.bottom, t.bottom, `${ctx} bottom`);
        expect([s.swingBias, s.internalBias], `${ctx} bias`).toEqual([t.sb, t.ib]);
      });
      const s = engine.snapshot(); const x = c.expected;
      expect(s.events).toHaveLength(x.events.length);
      s.events.forEach((e, i) => sameObj(e as unknown as Record<string, any>, x.events[i], `${c.name} evento ${i}`));
      expect(s.internalOBs).toHaveLength(x.internalOBs.length); s.internalOBs.forEach((b, i) => sameObj(b as unknown as Record<string, any>, x.internalOBs[i], `${c.name} iob ${i}`));
      expect(s.swingOBs).toHaveLength(x.swingOBs.length); s.swingOBs.forEach((b, i) => sameObj(b as unknown as Record<string, any>, x.swingOBs[i], `${c.name} sob ${i}`));
      expect(s.fvgs).toHaveLength(x.fvgs.length); s.fvgs.forEach((g, i) => sameObj(g as unknown as Record<string, any>, x.fvgs[i], `${c.name} fvg ${i}`));
      sameObj(s.trailing as unknown as Record<string, any>, x.trailing, `${c.name} trailing`);
      expect([s.swingBias, s.internalBias]).toEqual([x.swingBias, x.internalBias]);
    });
  }

  it('os casos cobrem o que importa (estruturas, EQ, OB, FVG, swing points, perfil suspenso)', () => {
    const sum = (f: (c: Case) => number) => cases.reduce((a, c) => a + f(c), 0);
    expect(sum((c) => c.expected.events.filter((e: any) => e.k === 'structure').length)).toBeGreaterThan(200);
    expect(sum((c) => c.expected.events.filter((e: any) => e.k === 'eq').length)).toBeGreaterThan(30);
    expect(sum((c) => c.expected.events.filter((e: any) => e.k === 'swing').length)).toBeGreaterThan(50);
    expect(sum((c) => c.expected.internalOBs.length + c.expected.swingOBs.length)).toBeGreaterThan(20);
    expect(sum((c) => c.expected.fvgs.length)).toBeGreaterThan(5);
    expect(cases.some((c) => c.expected.eff.operational === false && c.expected.events.length === 0)).toBe(true);
    const tags = new Set(cases.flatMap((c) => c.expected.events.filter((e: any) => e.k === 'structure').map((e: any) => `${e.internal}-${e.bullish}-${e.tag}`)));
    expect(tags.size).toBeGreaterThanOrEqual(8); // interno/swing × alta/baixa × BOS/CHoCH
  });
});

describe('SMC: perfis (configuração efetiva)', () => {
  const eff = (over: Record<string, unknown>, tf: string) => effectiveSettings(smc.normalize(over), tf);
  it('Auto escolhe o perfil pelo timeframe e aplica as predefinições do script', () => {
    expect(eff({}, '15m')).toMatchObject({ profile: '15m', operational: true, swingLen: 40, internalLen: 5, atrLen: 200, showInternals: true, internalBull: 'CHoCH', showSwingOB: true, swingOBCount: 3, showInternalOB: false, obMitigation: 'Close', obFilter: 'Atr', showDaily: true, showWeekly: true, showMonthly: false });
    expect(eff({}, '1d')).toMatchObject({ profile: '1D', swingLen: 20, showDaily: false, showWeekly: true, showMonthly: true });
    expect(eff({}, '1w')).toMatchObject({ profile: '1W', swingLen: 10, showInternals: false, showEQ: false, obFilter: 'Range', showWeekly: false, showMonthly: true });
    expect(eff({}, '1M')).toMatchObject({ profile: '1M', showMonthly: false, obFilter: 'Range' });
  });
  it('timeframe sem perfil → Manual com os valores dos campos; perfil explícito só opera no seu timeframe', () => {
    expect(eff({}, '30m')).toMatchObject({ profile: 'Manual', manual: true, operational: true, swingLen: 50, showInternalOB: true, obMitigation: 'HighLow' });
    const s = eff({ profile: '4h' }, '1h');
    expect(s.operational).toBe(false); expect(s.status).toMatch(/SUSPENSO/);
    expect(eff({ profile: '1h' }, '1h').operational).toBe(true);
    expect(eff({ profile: 'Manual', swingsLength: 33 }, '1h').swingLen).toBe(33);
  });
  it('durações dos timeframes', () => { expect([tfSeconds('5m'), tfSeconds('1h'), tfSeconds('1d'), tfSeconds('1w'), tfSeconds('x')]).toEqual([300, 3600, 86400, 604800, 0]); });
});

describe('SmcRun: tempo real = cálculo completo, a vela em formação não altera nada', () => {
  const c = cases[0]!;
  const bars = c.bars;
  const params = paramsOf(c);
  const ctx = { timeframe: c.timeframe };
  const full = () => { const r = new SmcRun(params, ctx); r.setBars(bars); return r.snapshot(); };

  it('velas acrescentadas uma a uma (cada uma primeiro em formação, depois fechada) dão exatamente o cálculo completo', () => {
    const run = new SmcRun(params, ctx);
    for (const b of bars) {
      run.upsert({ ...b, h: b.o, l: b.o, c: b.o, closed: false });
      run.upsert({ ...b, c: (b.o + b.c) / 2, closed: false });
      run.upsert({ ...b, closed: true });
    }
    expect(run.snapshot()).toEqual(full());
  });

  it('a vela em formação (última) nunca altera o estado, mesmo que cruze níveis', () => {
    const run = new SmcRun(params, ctx);
    run.setBars(bars.slice(0, 400));
    const before = run.snapshot();
    const last = bars[400]!;
    expect(run.upsert({ ...last, c: last.c * 1.2, h: last.h * 1.2, closed: false })).toBe(-1);
    expect(run.upsert({ ...last, c: last.c * 0.8, l: last.l * 0.8, closed: false })).toBe(-1);
    expect(run.snapshot()).toEqual(before);
    expect(run.length).toBe(401);
  });

  it('setBars com a última vela em formação equivale ao cálculo só com as fechadas', () => {
    const a = new SmcRun(params, ctx); a.setBars([...bars.slice(0, 300), { ...bars[300]!, closed: false }]);
    const b = new SmcRun(params, ctx); b.setBars(bars.slice(0, 300));
    expect(a.snapshot()).toEqual(b.snapshot());
  });

  it('uma vela fechada corrigida (reconciliação) recomeça e volta ao original ao repor', () => {
    const run = new SmcRun(params, ctx); run.setBars(bars);
    const k = 200;
    expect(run.upsert({ ...bars[k]!, h: bars[k]!.h * 1.3, c: bars[k]!.c * 1.2 })).toBe(0);
    expect(run.snapshot()).not.toEqual(full());
    run.upsert(bars[k]!);
    expect(run.snapshot()).toEqual(full());
    expect(run.upsert(bars[k]!)).toBe(-1); // igual: sem alteração
  });

  it('vela anterior ao início é ignorada; vela em falta é inserida', () => {
    const run = new SmcRun(params, ctx); run.setBars(bars.filter((_, i) => i !== 100));
    expect(run.upsert({ ...bars[0]!, t: bars[0]!.t - 3_600_000 })).toBe(-1);
    run.upsert(bars[100]!);
    expect(run.snapshot()).toEqual(full());
  });

  it('mudar o timeframe do contexto refaz a configuração efetiva', () => {
    const run = new SmcRun(smc.normalize({}), { timeframe: '1h' }); run.setBars(bars);
    expect(run.effective.profile).toBe('1h');
    run.setContext({ timeframe: '4h' });
    expect(run.effective.profile).toBe('4h');
  });
});

describe('SMC: caso construído à mão (order block de alta)', () => {
  // Pivô de mínimo em 2, pivô de máximo em 6 (120); a vela 9 fecha acima de 120 e tem o mínimo mais baixo desde o pivô:
  // o order block é a vela com o menor mínimo ENTRE o pivô e a vela anterior à rutura (a vela da rutura não conta).
  const rows: Array<[number, number, number, number]> = [
    [105, 110, 100, 106], [104, 108, 98, 103], [100, 105, 95, 99], [103, 107, 99, 105], [105, 109, 101, 108],
    [108, 115, 105, 114], [114, 120, 110, 118], [117, 118, 108, 110], [110, 117, 107, 112], [108, 122, 105, 121],
  ];
  const bars: Bar[] = rows.map(([o, h, l, c], i) => ({ t: i * 3_600_000, o, h, l, c, v: 1 }));
  it('rutura de estrutura interna de alta e order block na vela certa', () => {
    const eff = effectiveSettings(smc.normalize({ profile: 'Manual', internalLength: 2, swingsLength: 10, showInternalOB: true, obFilter: 'Range', obMitigation: 'Close' }), '1h');
    const eng = new SmcEngine(eff, '1h');
    bars.forEach((b) => eng.push(b));
    const s = eng.snapshot();
    const brk = s.events.filter((e) => e.k === 'structure');
    expect(brk).toHaveLength(1);
    expect(brk[0]).toMatchObject({ internal: true, bullish: true, tag: 'BOS', level: 120, t0: 6 * 3_600_000, t1: 9 * 3_600_000, idx0: 6, idx1: 9 });
    expect(s.internalOBs).toEqual([{ high: 117, low: 107, t: 8 * 3_600_000, bias: 1 }]); // não a vela 9 (mínimo 105)
  });
});

// Verificações de coerência sobre dados reais, INDEPENDENTES da ordem de operações do porte: cada evento tem de ser consistente com as definições do indicador.
describe('SMC: invariantes dos eventos em dados reais', () => {
  for (const c of cases.filter((x) => x.expected.eff.operational)) {
    it(c.name, () => {
      const p = paramsOf(c); const eff = effectiveSettings(p, c.timeframe);
      const eng = new SmcEngine(eff, c.timeframe); c.bars.forEach((b) => eng.push(b));
      const ev = eng.snapshot().events;
      const idx = new Map(c.bars.map((b, i) => [b.t, i]));
      const structures = ev.filter((e) => e.k === 'structure') as Array<Extract<typeof ev[number], { k: 'structure' }>>;
      expect(structures.length).toBeGreaterThan(5);
      for (const scope of [true, false]) {
        let prev: boolean | null = null;
        const seen = new Set<string>();
        for (const e of structures.filter((x) => x.internal === scope)) {
          // (i) CHoCH = viragem face à última rutura do mesmo âmbito; BOS = continuação (a primeira é sempre BOS)
          expect(e.tag, `tag ${scope} ${e.t1}`).toBe(prev !== null && prev !== e.bullish ? 'CHoCH' : 'BOS');
          prev = e.bullish;
          // (ii) o fecho da vela da rutura está do lado certo do nível rompido
          const i = idx.get(e.t1)!;
          expect(e.bullish ? c.bars[i]!.c > e.level : c.bars[i]!.c < e.level, `fecho vs nível ${e.t1}`).toBe(true);
          // (iii) o pivô é um verdadeiro extremo: estritamente acima/abaixo das `size` velas seguintes
          const size = scope ? eff.internalLen : eff.swingLen;
          const k = idx.get(e.t0)!;
          expect(k, 'pivô dentro dos dados').toBeDefined();
          expect(e.idx0).toBe(k); expect(e.idx1).toBe(i);
          for (let j = k + 1; j <= k + size; j++) {
            if (e.bullish) { expect(c.bars[k]!.h, `pivô alto ${e.t0}`).toBe(e.level); expect(c.bars[k]!.h > c.bars[j]!.h).toBe(true); }
            else { expect(c.bars[k]!.l, `pivô baixo ${e.t0}`).toBe(e.level); expect(c.bars[k]!.l < c.bars[j]!.l).toBe(true); }
          }
          // (v) a rutura só acontece depois de o pivô estar confirmado
          expect(i).toBeGreaterThanOrEqual(k + size);
          // (iv) cada pivô só é rompido uma vez
          const id = `${e.bullish}|${e.t0}`; expect(seen.has(id), `pivô repetido ${id}`).toBe(false); seen.add(id);
        }
      }
      // EQH/EQL: dois pivôs consecutivos do mesmo lado, quase ao mesmo nível (< limiar × ATR)
      const atr: Array<number | null> = []; let rma: number | null = null; let seed = 0;
      c.bars.forEach((b, i) => {
        const pc = i > 0 ? c.bars[i - 1]!.c : null; const tr = pc === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
        if (i + 1 < eff.atrLen) { seed += tr; rma = null; } else if (i + 1 === eff.atrLen) rma = (seed + tr) / eff.atrLen; else rma = tr / eff.atrLen + (1 - 1 / eff.atrLen) * rma!;
        atr.push(rma);
      });
      for (const e of ev.filter((x) => x.k === 'eq') as Array<Extract<typeof ev[number], { k: 'eq' }>>) {
        const i = idx.get(e.t1)!; const j = idx.get(e.t0)!;
        expect(e.high ? c.bars[i]!.h : c.bars[i]!.l).toBe(e.p1);
        expect(e.high ? c.bars[j]!.h : c.bars[j]!.l).toBe(e.p0);
        const detectedAt = i + eff.eqLen; // o EQ só é desenhado quando o pivô é confirmado
        expect(atr[detectedAt], 'EQ só depois de o ATR existir').not.toBeNull();
        expect(Math.abs(e.p1 - e.p0)).toBeLessThan(eff.eqThreshold * atr[detectedAt]!);
        expect(j).toBeLessThan(i);
      }
      // pontos swing alternam entre HH/LH (máximos) e HL/LL (mínimos) conforme o pivô anterior
      let lastHigh: number | null = null; let lastLow: number | null = null;
      for (const e of ev.filter((x) => x.k === 'swing') as Array<Extract<typeof ev[number], { k: 'swing' }>>) {
        if (e.kind === 'HH' || e.kind === 'LH') { if (lastHigh !== null) expect(e.kind).toBe(e.level > lastHigh ? 'HH' : 'LH'); lastHigh = e.level; }
        else { if (lastLow !== null) expect(e.kind).toBe(e.level < lastLow ? 'LL' : 'HL'); lastLow = e.level; }
      }
      // order blocks ativos: topo ≥ base e a vela do OB existe nos dados
      const s = eng.snapshot();
      for (const b of [...s.internalOBs, ...s.swingOBs]) { expect(b.high).toBeGreaterThanOrEqual(b.low); expect(idx.has(b.t)).toBe(true); }
      // FVG ativos: topo > base, e nenhuma vela posterior os preencheu
      for (const g of s.fvgs) {
        expect(g.top).toBeGreaterThan(g.bottom);
        const from = idx.get(g.t1)!;
        for (let i = from + 1; i < c.bars.length; i++) expect(g.bias === 1 ? c.bars[i]!.l > g.bottom : c.bars[i]!.h < g.top, `FVG preenchido ${g.t1}`).toBe(true);
      }
    });
  }
});

