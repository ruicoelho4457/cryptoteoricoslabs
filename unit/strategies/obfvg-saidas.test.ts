import { describe, expect, it } from 'vitest';
import { obsDef } from '../../../src/strategies/obfvg-saidas/def.ts';
import { obsRunner } from '../../../src/strategies/obfvg-saidas/runner.ts';
import { summarize } from '../../../src/strategies/summary.ts';
import { runDaily } from '../obfvg/harness.ts';
import { loadKlines } from '../obfvg/fixtures.ts';

const params = (over: Record<string, unknown> = {}) => obsDef.normalize({ ...over }, 'strict') as Record<string, any>;
function runStrategy(over: Record<string, unknown> = {}) {
  const all = params(over); const { daily, eng } = runDaily(over);
  const bars = daily.map((k) => ({ ...k }));
  const out = obsRunner.run({ bars, params: all, tick: 0.01, amountStep: 0.00001, tf: '1d', ticker: 'BTCUSDT', context: null, series: { ltf: loadKlines('1h'), htf: loadKlines('1w') } });
  return { out, eng, bars, all };
}

describe('Estratégia OB/FVG · SAÍDAS CONSOLIDADAS (um ativo)', () => {
  for (const [name, over] of [['sem parcial (predefinido)', {}], ['50 % no TP', { xMode: '1 — 50% no TP' }], ['comissão 0,5 % e slippage 3', { xFeePct: 0.5, xSlipTicks: 3 }]] as const) {
    it(`${name}: as operações são os lotes do indicador, a equity é a EX_equity e o lucro fecha`, () => {
      const { out, eng, bars, all } = runStrategy(over);
      expect(out.broker.trades).toHaveLength(eng.lots.closed); expect(out.broker.trades.length).toBeGreaterThan(3);
      out.equity.forEach((e, i) => expect(e).toBeCloseTo(eng.recs[i]!['exEquity']!, 8));
      const bank = all['xBank'] as number; const net = out.broker.trades.reduce((a, t) => a + t.net, 0);
      expect(net).toBeCloseTo(eng.lots.realized - eng.lots.lots.reduce((a, q) => a + q.realized, 0), 6);   // só o realizado dos lotes já fechados
      const s = summarize(out.broker.trades, out.equity, out.initialCapital!, out.broker.commissionsPaid, out.broker.openProfit(bars.at(-1)!.c), bars[0]!.o, bars.at(-1)!.c);
      expect(s.netProfit + s.openProfit).toBeCloseTo(out.equity.at(-1)! - bank, 6);                // lucro fechado + aberto = equity − banca
      for (const t of out.broker.trades) {
        expect(t.net).toBeCloseTo(t.gross - t.entryCommission - t.exitCommission, 6);
        expect(t.exitT).toBeGreaterThan(t.entryT); expect(t.bars).toBeGreaterThanOrEqual(1); expect(t.entryComment).toBe('SUPER BUY');
        expect(Object.keys(out.exitReasons)).toContain(t.exitComment);
      }
      expect(s.winners + s.losers).toBeLessThanOrEqual(out.broker.trades.length);
    });
  }
  it('só há marcas SUPER BUY/SELL e saídas; o SUPER SELL não fecha lotes (não há operação com saída de venda)', () => {
    const { out, eng } = runStrategy();
    const supers = eng.signals.filter((s) => s.type === 2).length;
    expect(out.labels.filter((l) => l.text.startsWith('SUPER')).length).toBe(supers);
    expect(out.labels.filter((l) => l.show === 'xMarksOn').every((l) => ['SAÍDA SL', 'SAÍDA EMA', 'TP 50%'].includes(l.text))).toBe(true);
  });
  it('xEnabled desligado: sem lotes, equity = banca e aviso', () => {
    const { out, all } = runStrategy({ xEnabled: false });
    expect(out.broker.trades).toHaveLength(0); expect(out.equity.every((e) => e === all['xBank'])).toBe(true); expect(out.warnings.join(' ')).toMatch(/desligada/);
  });
  it('as séries pedidas: HTF (todo o histórico) e LTF (só desde a 1.ª vela); sem filtro HTF não há série superior', () => {
    const exTfs = ['1h', '4h', '1d', '1w'];
    const a = obsRunner.prepare!(params(), '1d', exTfs); expect(a.series.map((s) => `${s.key}:${s.tf}:${s.mode}`)).toEqual(['ltf:1h:sinceFirst', 'htf:1w:all']);
    const b = obsRunner.prepare!(params({ useHTF: false }), '1d', exTfs); expect(b.series.map((s) => s.key)).toEqual(['ltf']);
    expect(obsRunner.prepare!(params(), '1d', ['1d', '1w']).notes.join(' ')).toMatch(/aproxima/);
    expect(() => obsRunner.prepare!(params(), '1d', ['1h', '1d'])).toThrow(/1w/);
  });
});
