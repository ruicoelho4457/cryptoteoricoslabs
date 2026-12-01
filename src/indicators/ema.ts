/**
 * Médias móveis exponenciais (EMA) — porte do script Pine «EMA 20/50/100/200» (`ema(close, 20/50/100/200)`), com os períodos configuráveis
 * e até 6 linhas. Cores do Pine v4: vermelho, laranja, aqua, azul (linhas 1–4); roxo e verde nas linhas extra.
 *
 * Equivalência com o Pine: `ema(src, n)` com alpha = 2 / (n + 1); o primeiro valor é o próprio `src` (`na(sum[1]) ? src : …`), por isso a linha
 * existe desde a 1.ª vela, e depois `alpha × src + (1 − alpha) × ema[1]`. O valor das primeiras velas depende da semente: converge a
 * (1 − alpha)^n (ver `minHistory`: ~5 períodos de histórico bastam para o peso da semente ficar abaixo de 0,005 %).
 */
import { normalizeParams } from './params.ts';
import type { IndicatorDef, ParamSpec, Params } from './types.ts';

export const EMA_SLOTS = 6;
export const EMA_DEFAULT_PERIODS = [20, 50, 100, 200, 9, 21] as const;
/** Cores do Pine v4 (red, orange, aqua, blue) e duas extra. */
export const EMA_COLORS = ['#FF5252', '#FF9800', '#00BCD4', '#2196F3', '#9C27B0', '#4CAF50'] as const;

export interface EmaParams extends Params {
  p1: number; s1: boolean; p2: number; s2: boolean; p3: number; s3: boolean; p4: number; s4: boolean; p5: number; s5: boolean; p6: number; s6: boolean;
}
export interface EmaOut {
  /** Valor de cada linha (null se a linha está escondida). */
  v: Array<number | null>;
}
export interface EmaState { n: number; prev: Array<number | null> }

const PARAMS: readonly ParamSpec[] = Array.from({ length: EMA_SLOTS }, (_, i): ParamSpec[] => [
  { key: `p${i + 1}`, group: `Linha ${i + 1}`, label: 'Período', type: 'int', default: EMA_DEFAULT_PERIODS[i]!, min: 1, max: 1000, step: 1 },
  { key: `s${i + 1}`, group: `Linha ${i + 1}`, label: 'Mostrar', type: 'bool', default: i < 4 },
]).flat();

/** Períodos das linhas visíveis, por ordem das linhas. */
export function emaLines(p: EmaParams): Array<{ slot: number; period: number; color: string }> {
  const out: Array<{ slot: number; period: number; color: string }> = [];
  for (let i = 0; i < EMA_SLOTS; i++) if (p[`s${i + 1}`] === true) out.push({ slot: i, period: p[`p${i + 1}`] as number, color: EMA_COLORS[i]! });
  return out;
}

export const ema: IndicatorDef<EmaParams, EmaState, EmaOut> = {
  kind: 'step',
  id: 'ema',
  name: 'EMA (médias móveis exponenciais)',
  version: '1.0.0',
  description: 'Até 6 médias móveis exponenciais sobre o fecho, com os períodos que escolheres (por omissão 20, 50, 100 e 200, como o script).',
  overlay: true,
  // ~5 períodos de histórico: o peso da semente é (1 − 2/(n+1))^(5n) ≈ e^−10 ≈ 0,005 % do desvio inicial (e menos ainda para períodos pequenos).
  minHistory: (p) => Math.min(5000, Math.max(1000, 5 * Math.max(...emaLines(p).map((l) => l.period), 1))),
  params: PARAMS,
  normalize: (raw, mode = 'strict') => normalizeParams(PARAMS, raw, mode) as EmaParams,
  init: () => ({ n: 0, prev: Array.from({ length: EMA_SLOTS }, () => null) }),
  warmup: () => 1,

  step(s, bar, p) {
    const v: Array<number | null> = []; const prev: Array<number | null> = [];
    for (let i = 0; i < EMA_SLOTS; i++) {
      const period = p[`p${i + 1}`] as number;
      const alpha = 2 / (period + 1);
      // As 6 linhas avançam sempre (tratamento uniforme); só se devolvem as visíveis. Mudar parâmetros cria uma execução nova.
      const next = s.prev[i] === null ? bar.c : alpha * bar.c + (1 - alpha) * s.prev[i]!;
      prev.push(next);
      v.push(p[`s${i + 1}`] === true ? next : null);
    }
    return { state: { n: s.n + 1, prev }, out: { v } };
  },
};
