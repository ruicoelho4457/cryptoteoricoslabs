import { ParamError, type ParamSpec, type Params, type ParamValue } from './types.ts';

/**
 * Valida/completa parâmetros contra o esquema.
 * `strict` (MCP, API): valor inválido → ParamError com mensagem clara. `lenient` (interface): valor inválido → predefinição/valor limitado.
 */
export function normalizeParams(specs: readonly ParamSpec[], raw: unknown, mode: 'strict' | 'lenient' = 'strict'): Params {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (mode === 'strict' && raw !== undefined && raw !== null && typeof raw !== 'object') throw new ParamError('Os parâmetros têm de ser um objeto');
  const known = new Set(specs.map((s) => s.key));
  if (mode === 'strict') for (const k of Object.keys(input)) if (!known.has(k)) throw new ParamError(`Parâmetro desconhecido: ${k} (válidos: ${[...known].join(', ')})`);
  const out: Params = {};
  for (const s of specs) out[s.key] = one(s, input[s.key], mode);
  return out;
}

function one(s: ParamSpec, v: unknown, mode: 'strict' | 'lenient'): ParamValue {
  if (v === undefined || v === null) return s.default;
  const bad = (why: string): ParamValue => { if (mode === 'strict') throw new ParamError(`Parâmetro ${s.key}: ${why}`); return s.default; };
  switch (s.type) {
    case 'bool':
      return typeof v === 'boolean' ? v : bad('tem de ser verdadeiro/falso');
    case 'enum': {
      const ok = s.options?.some((o) => o.value === v);
      return typeof v === 'string' && ok ? v : bad(`tem de ser um de: ${(s.options ?? []).map((o) => o.value).join(', ')}`);
    }
    case 'string':
      return typeof v === 'string' && v.trim().length > 0 && v.length <= 80 ? v.trim() : bad('tem de ser um texto (1 a 80 caracteres)');
    case 'date': {
      const n = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T${s.endOfDay ? '23:59' : '00:00'}:00Z`) : v;
      return typeof n === 'number' && Number.isFinite(n) ? n : bad('tem de ser uma data (AAAA-MM-DD)');
    }
    case 'int':
    case 'float': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) return bad('tem de ser um número');
      if (s.type === 'int' && !Number.isInteger(n)) { if (mode === 'strict') throw new ParamError(`Parâmetro ${s.key}: tem de ser um inteiro`); return clamp(s, Math.round(n)); }
      if ((s.min !== undefined && n < s.min) || (s.max !== undefined && n > s.max)) {
        if (mode === 'strict') throw new ParamError(`Parâmetro ${s.key}: fora do intervalo [${s.min ?? '-∞'}, ${s.max ?? '+∞'}]`);
        return clamp(s, n);
      }
      return n;
    }
  }
}

const clamp = (s: ParamSpec, n: number): number => Math.min(s.max ?? Infinity, Math.max(s.min ?? -Infinity, n));
