import type { Bar, IndicatorDef, Params } from './types.ts';

/**
 * Executa um indicador sobre uma série de velas e mantém-no atualizado:
 *  - `setBars`: cálculo completo (carregamento, histórico anterior, reconciliação).
 *  - `upsert`: uma vela nova/atualizada. A vela em formação só recalcula o último ponto (O(1)); uma vela antiga corrigida recalcula dali para a frente.
 * O estado após cada vela é guardado, por isso o resultado é SEMPRE igual ao cálculo completo (testado).
 */
export class IndicatorRun<P extends Params, S, O> {
  private bars: Bar[] = [];
  private states: S[] = [];
  private outs: O[] = [];

  constructor(readonly def: IndicatorDef<P, S, O>, readonly params: P) {}

  get length(): number { return this.bars.length; }
  get times(): readonly number[] { return this.bars.map((b) => b.t); }
  get barList(): readonly Bar[] { return this.bars; }
  get outputs(): readonly O[] { return this.outs; }
  at(i: number): O | undefined { return this.outs[i]; }
  indexOf(t: number): number { return this.find(t); }

  setBars(bars: readonly Bar[]): void {
    this.bars = [...bars];
    this.recompute(0);
  }

  /** Devolve o índice do primeiro ponto que mudou (os seguintes também podem ter mudado). Velas anteriores à primeira são ignoradas (-1). */
  upsert(bar: Bar): number {
    const n = this.bars.length;
    if (n === 0 || bar.t > this.bars[n - 1]!.t) { this.bars.push(bar); this.recompute(n); return n; }
    const i = this.find(bar.t);
    if (i >= 0) { this.bars[i] = bar; this.recompute(i); return i; }
    const at = this.lowerBound(bar.t);
    if (at === 0) return -1; // anterior ao início carregado: o histórico tratará disso
    this.bars.splice(at, 0, bar); this.recompute(at);
    return at;
  }

  /** Recalcula a partir do índice `from` usando o estado guardado da vela anterior. */
  private recompute(from: number): void {
    this.states.length = from; this.outs.length = from;
    let state = from === 0 ? this.def.init(this.params) : this.states[from - 1]!;
    for (let i = from; i < this.bars.length; i++) {
      const r = this.def.step(state, this.bars[i]!, this.params);
      state = r.state; this.states.push(state); this.outs.push(r.out);
    }
  }

  private lowerBound(t: number): number {
    let lo = 0; let hi = this.bars.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.bars[mid]!.t < t) lo = mid + 1; else hi = mid; }
    return lo;
  }
  private find(t: number): number { const i = this.lowerBound(t); return this.bars[i]?.t === t ? i : -1; }
}
