import { describe, expect, it } from 'vitest';
import { runDaily } from './harness.ts';
import { ObFvgEngine } from '../../../src/indicators/obfvg/engine.ts';
import { loadKlines } from './fixtures.ts';
import { groupLtf, buildHtf } from '../../../src/indicators/obfvg/mtf.ts';
import { OBFVG_DEFAULTS } from '../../../src/indicators/obfvg/params.ts';

const DAY = 86_400_000;
/** Corre o motor sobre TODO o histórico diário (sem substituir o volume): usado só para as invariantes da estatística. */
function engineFull(): ObFvgEngine {
  const daily = loadKlines('1d'); const ltf = groupLtf(daily, loadKlines('1h'), DAY); const htf = buildHtf(loadKlines('1w'), 7 * DAY, OBFVG_DEFAULTS);
  const e = new ObFvgEngine(OBFVG_DEFAULTS, 86400, 0.01, 604800);
  for (const k of daily) e.step(k, ltf.get(k.t), htf(k.t));
  return e;
}
const e = engineFull();
const m = e.measure;

describe('OB/FVG Fase 2 · invariantes da estatística (legenda do painel: N = excl + NF + P + O + W + L + X + U)', () => {
  it.each([0, 1, 2, 3, 4, 5])('ensaio %i: N bate com as parcelas', (k) => {
    const parts = (k === 4 || k === 5 ? 0 : m.mReject[k]!) + m.mNF[k]! + m.pending(k, true) + m.pending(k, false) + m.mW[k]! + m.mL[k]! + m.mX[k]! + m.mU[k]!;
    expect(m.mN[k], `k=${k}`).toBe(parts);
  });
  it('famílias CONT/REV/SUPER BUY/SUPER SELL/★: N = excl + pendentes + W + L + X + U', () => {
    for (let qb = 0; qb < 5; qb++) {
      const pend = e.pQueue.filter((q) => q.qb === qb || (qb === 2 && q.qb === 4)).length;
      expect(e.qbN[qb], `qb=${qb}`).toBe(e.qbReject[qb]! + pend + e.qbW[qb]! + e.qbL[qb]! + e.qbX[qb]! + e.qbU[qb]!);
    }
  });
  it('as células de qualidade só contam CONT/REV (qb < 2) e somam o que a fila resolveu', () => {
    const wl = e.qbW[0]! + e.qbW[1]! + e.qbL[0]! + e.qbL[1]! + e.qbU[0]! + e.qbU[1]!;
    const cells = e.bWins.reduce((a, b) => a + b, 0) + e.bLoss.reduce((a, b) => a + b, 0);
    expect(cells).toBe(wl);
  });
  it('havia sinais e o painel tem números não vazios', () => {
    expect(m.mEmitted).toBeGreaterThan(5);
    expect(e.qbN.reduce((a, b) => a + b, 0)).toBeGreaterThan(50);
  });
});
void runDaily;
