export const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function decimalsOf(n: number): number {
  const s = String(n);
  const sci = /^-?\d+(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (sci) return Math.max(0, Math.min(12, (sci[1]?.length ?? 0) - Number(sci[2]))); // 7.5e-7 → 1 + 7 = 8 casas; 1.5e21 → 0
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

const cache = new Map<number, Intl.NumberFormat>();
function nf(d: number): Intl.NumberFormat {
  let f = cache.get(d);
  if (!f) { f = new Intl.NumberFormat('pt-PT', { minimumFractionDigits: d, maximumFractionDigits: d }); cache.set(d, f); }
  return f;
}
export const fmt = (n: number, d = 2): string => nf(Math.max(0, Math.min(12, d))).format(n);

/** Preço com a precisão do instrumento, mas nunca com menos casas do que o próprio valor tem (até 10). */
export function fmtPrice(n: number, prec: number): string {
  return fmt(n, Math.min(12, Math.max(prec, decimalsOf(n))));
}

/** 1 234 → 1,23 K · 5 600 000 → 5,60 M · 3,2 mil milhões → 3,20 B. Um valor que arredonda para 1000 da unidade passa à unidade seguinte (999 999 → 1,00 M, não "1000,0 K"). */
// [a partir de, divisor, sufixo, casas]
const COMPACT: Array<[number, number, string, number]> = [[1e12, 1e12, ' T', 2], [1e9, 1e9, ' B', 2], [1e6, 1e6, ' M', 2], [1e4, 1e3, ' K', 1]];
export function fmtCompact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a === 0) return '0';
  for (let i = 0; i < COMPACT.length; i++) {
    const [from, div, suffix, d] = COMPACT[i]!;
    if (a < from) continue;
    if (i > 0 && Number((a / div).toFixed(d)) >= 1000) { const [, bigDiv, bigSuffix, bigD] = COMPACT[i - 1]!; return fmt(n / bigDiv, bigD) + bigSuffix; }
    return fmt(n / div, d) + suffix;
  }
  return fmt(n, a >= 100 ? 0 : a >= 1 ? 2 : 4);
}
/** Percentagem com sinal; um valor que arredonda para zero mostra-se sem sinal ("0,00%", nunca "-0,00%"). */
export const fmtPct = (n: number | null | undefined, d = 2): string => {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (Number(n.toFixed(Math.max(0, Math.min(12, d)))) === 0) return `${fmt(0, d)}%`;
  return `${n > 0 ? '+' : ''}${fmt(n, d)}%`;
};
export const fmtAmount = (n: number): string => fmt(n, n >= 1000 ? 1 : n >= 10 ? 3 : n >= 1 ? 4 : 5);
export const hms = (ms: number): string => new Date(ms).toISOString().slice(11, 19);
export const isoMin = (ms: number): string => new Date(ms).toISOString().replace('T', ' ').slice(0, 16);

/** Cor estável (matiz) para o avatar de um ativo. */
export function hueOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return h;
}
export const dirClass = (n: number | null | undefined): string => (n === null || n === undefined || n === 0 ? '' : n > 0 ? 'up' : 'down');

/** Preço com casas fixas (mark/index/spread: valores calculados que podem trazer ruído de vírgula flutuante). */
export const fmtFixed = (n: number, prec: number): string => fmt(n, Math.max(2, Math.min(10, prec)));
