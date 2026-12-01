/** Dados de timeframes diferentes do gráfico (o que `request.security` / `request.security_lower_tf` dão ao Pine). */
import { Ema, Sma, Stoch } from './pine.ts';
import type { HtfValue, Kline, LtfBar } from './engine.ts';

/** Agrupa velas do timeframe inferior por vela do gráfico: [t, t + chartMs). */
export function groupLtf(chart: readonly Kline[], ltf: readonly Kline[], chartMs: number): Map<number, LtfBar[]> {
  const out = new Map<number, LtfBar[]>();
  let j = 0;
  for (const c of chart) {
    const arr: LtfBar[] = [];
    while (j < ltf.length && ltf[j]!.t < c.t) j++;
    let k = j;
    while (k < ltf.length && ltf[k]!.t < c.t + chartMs) { arr.push({ o: ltf[k]!.o, c: ltf[k]!.c, v: ltf[k]!.v }); k++; }
    out.set(c.t, arr);
  }
  return out;
}

/**
 * `request.security(sym, htf, [emaFast[1], emaSlow[1], slowK[1]], lookahead = on)`: para cada vela do gráfico, o valor da vela do timeframe
 * superior que a contém, na vela ANTERIOR do superior (`[1]`): só valores de velas superiores já fechadas.
 */
export function buildHtf(htf: readonly Kline[], htfMs: number, p: { emaFastLength: number; emaSlowLength: number; stochK: number; stochSmooth: number }): (chartT: number) => HtfValue | undefined {
  const ef = new Ema(p.emaFastLength); const es = new Ema(p.emaSlowLength); const st = new Stoch(p.stochK); const sk = new Sma(p.stochSmooth);
  const vals: HtfValue[] = htf.map((b) => ({ fast: ef.update(b.c), slow: es.update(b.c), k: sk.update(st.update(b.c, b.h, b.l)) }));
  return (t: number) => {
    let lo = 0; let hi = htf.length - 1; let j = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (htf[m]!.t <= t) { j = m; lo = m + 1; } else hi = m - 1; }
    void htfMs;
    return j >= 1 ? vals[j - 1] : undefined;
  };
}

// ---------------------------------------------------------------------------------------------------- timeframes automáticos do Pine
/** Segundos de um timeframe de exchange (`1m`, `4h`, `1d`, `1w`, `1M`); `1M` = 30 dias, como `timeframe.in_seconds('M')`. */
export function tfSeconds(tf: string): number {
  const m = /^(\d+)([smhdwM])$/.exec(tf);
  if (!m) return NaN;
  return Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: 86400, w: 604800, M: 2_592_000 } as Record<string, number>)[m[2]!]!;
}
const PINE_TO_EX: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '240': '4h', D: '1d', W: '1w', M: '1M' };

/** `f_ltfAuto`: timeframe inferior para o delta do CVD (Pine em minutos → timeframe da exchange). `null` = não se usa (gráficos < 3 m, ou '1S'). */
export function ltfAuto(chartSeconds: number): string | null {
  const r = chartSeconds < 60 ? '1S' : chartSeconds < 180 ? '1' : chartSeconds < 900 ? '1' : chartSeconds < 3600 ? '5' : chartSeconds < 14400 ? '15' : chartSeconds < 86400 ? '30' : chartSeconds <= 86400 ? '60' : '240';
  return r === '1S' ? null : PINE_TO_EX[r]!;
}
/** `ltfRes`: o modo escolhido, mas nunca maior do que o próprio gráfico (nesse caso, o do gráfico: 1 só vela ⇒ delta geométrico). */
export function ltfFor(mode: string, chartTf: string): string | null {
  const chartSeconds = tfSeconds(chartTf);
  const wanted = mode === 'Auto' ? ltfAuto(chartSeconds) : (PINE_TO_EX[mode] ?? null);
  if (wanted === null) return null;
  return tfSeconds(wanted) <= chartSeconds ? wanted : chartTf;
}
/** `f_autoHTF`: timeframe superior do filtro (Pine → timeframe da exchange). */
export function htfAuto(chartSeconds: number): string {
  const r = chartSeconds <= 60 ? '15' : chartSeconds <= 300 ? '60' : chartSeconds <= 1800 ? '240' : chartSeconds <= 14400 ? 'D' : chartSeconds <= 86400 ? 'W' : 'M';
  return PINE_TO_EX[r]!;
}
export function htfFor(mode: string, manual: string, chartTf: string): string {
  return mode === 'Auto' ? htfAuto(tfSeconds(chartTf)) : (PINE_TO_EX[manual] ?? manual);
}
