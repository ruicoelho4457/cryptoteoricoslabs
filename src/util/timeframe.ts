const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  M: 2_592_000_000, // aproximação (30 d): só serve para ordenar; ver isFixedTimeframe
};

/** Duração nominal de um timeframe em ms (`1m`, `4h`, `1d`, `1w`, `1M`). `1M` é aproximado. */
export function timeframeMs(tf: string): number {
  const m = /^(\d+)([smhdwM])$/.exec(tf);
  if (!m) throw new Error(`Timeframe inválido: ${tf}`);
  const n = Number(m[1]);
  const unit = UNIT_MS[m[2]!]!;
  return n * unit;
}

/**
 * Timeframes de duração fixa e alinhados a UTC (≤ 1 dia): permitem deteção exata de lacunas e alinhamento por divisão.
 * Semanais/mensais têm âncora própria de cada exchange e não são tratados como grelha fixa.
 */
export function isFixedTimeframe(tf: string): boolean {
  return /^\d+[smhd]$/.test(tf) && timeframeMs(tf) <= UNIT_MS.d!;
}

export function alignDown(ts: number, tf: string): number {
  const ms = timeframeMs(tf);
  return Math.floor(ts / ms) * ms;
}
