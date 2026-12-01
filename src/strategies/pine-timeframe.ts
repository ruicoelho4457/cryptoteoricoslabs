/** `timeframe.period` do Pine para um timeframe de exchange (`1m`→`1`, `1h`→`60`, `1d`→`D`, `3d`→`3D`, `1w`→`W`, `1M`→`M`). */
export function pineTimeframe(tf: string): string {
  const m = /^(\d+)([smhdwM])$/.exec(tf); if (!m) return tf;
  const n = Number(m[1]); const u = m[2]!;
  if (u === 's') return `${n}S`;
  if (u === 'm') return String(n);
  if (u === 'h') return String(n * 60);
  return n === 1 ? ({ d: 'D', w: 'W', M: 'M' } as Record<string, string>)[u]! : `${n}${({ d: 'D', w: 'W', M: 'M' } as Record<string, string>)[u]!}`;
}
