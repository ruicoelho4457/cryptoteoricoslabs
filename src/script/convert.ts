/** Ver e trocar o tipo de um script (indicador ↔ estratégia) mexendo só na declaração do topo (`indicator`/`strategy`), em JavaScript e em Pine. */
export type ScriptKind = 'indicator' | 'strategy';
export const isPine = (code: string): boolean => /^\s*\/\/\s*@version\s*=\s*\d/m.test(code);

/** Índices de `(` e do `)` que lhe corresponde da primeira chamada a `name(` (fora de comentários de linha e texto). */
function findCall(code: string, names: string[]): { name: string; start: number; open: number; close: number } | null {
  const re = new RegExp(`(?<![\\w.])(${names.join('|')})\\s*\\(`, 'g'); let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const lineStart = code.lastIndexOf('\n', m.index) + 1; if (/\/\//.test(code.slice(lineStart, m.index))) continue;   // dentro de um comentário
    const open = m.index + m[0].length - 1; let d = 0; let q = ''; 
    for (let i = open; i < code.length; i++) {
      const c = code[i]!;
      if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
      if (c === '"' || c === "'" || c === '`') { q = c; continue; }
      if (c === '(') d++; else if (c === ')') { d--; if (d === 0) return { name: m[1]!, start: m.index, open, close: i }; }
    }
    return null;
  }
  return null;
}
const STRAT_CALLS_JS = /\bstrategy\.(entry|close|close_all|exit|cancel_all)\s*\(/; const STRAT_CALLS_PINE = /\bstrategy\.(entry|order|close|close_all|exit|cancel|cancel_all)\s*\(/;

export function detectKind(code: string): ScriptKind | null {
  const s = findCall(code, ['strategy']); const i = findCall(code, ['indicator', 'study']);
  if (s && (!i || s.start < i.start)) return 'strategy'; return i ? 'indicator' : null;
}

/** Devolve o código com a declaração do tipo pedido; `error` se o código usa ordens e se quer um indicador. */
export function convertKind(code: string, to: ScriptKind): { code: string; error?: string; changed: boolean } {
  const pine = isPine(code); const from = detectKind(code);
  if (from === to) return { code, changed: false };
  if (to === 'indicator' && (pine ? STRAT_CALLS_PINE : STRAT_CALLS_JS).test(code)) return { code, changed: false, error: 'O script usa ordens (strategy.entry, strategy.exit…), que só existem em estratégias: tira-as antes de o passar a indicador.' };
  const decl = pine ? findCall(code, ['strategy', 'indicator', 'study']) : findCall(code, ['strategy', 'indicator']);
  if (to === 'strategy') {
    const add = pine ? 'initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=100, commission_type=strategy.commission.percent, commission_value=0.1' : "initialCapital: 10000, commissionPct: 0.1, qtyType: 'percent_of_equity', qtyValue: 100";
    if (!decl) return { code: insertTop(code, pine ? `strategy("Script", overlay=true, ${add})` : `strategy({ name: 'Script', overlay: true, ${add} });`, pine), changed: true };
    const inner = code.slice(decl.open + 1, decl.close);
    let body: string;
    if (pine) body = inner.trim() === '' ? `"Script", ${add}` : `${inner.replace(/\s+$/, '')}, ${add}`;
    else { const k = inner.lastIndexOf('}'); body = k < 0 ? `{ name: 'Script', ${add} }` : `${inner.slice(0, k).replace(/[\s,]+$/, '')}, ${add} ${inner.slice(k)}`; }
    return { code: `${code.slice(0, decl.start)}strategy(${body}${code.slice(decl.close)}`, changed: true };
  }
  // → indicador: tira os parâmetros que só a estratégia tem
  if (!decl) return { code: insertTop(code, pine ? 'indicator("Script", overlay=true)' : "indicator({ name: 'Script', overlay: true });", pine), changed: true };
  let inner = code.slice(decl.open + 1, decl.close);
  if (pine) inner = inner.replace(/,\s*(initial_capital|default_qty_type|default_qty_value|commission_type|commission_value|slippage|pyramiding|calc_on_order_fills|calc_on_every_tick|process_orders_on_close|currency|margin_long|margin_short|close_entries_rule|backtest_fill_limits_assumption)\s*=\s*[^,)\n]+/g, '');
  else inner = inner.replace(/,?\s*\b(initialCapital|commissionPct|slippageTicks|slippagePct|qtyType|qtyValue)\s*:\s*[^,}\n]+/g, '').replace(/{\s*,/, '{');
  return { code: `${code.slice(0, decl.start)}indicator(${inner}${code.slice(decl.close)}`, changed: true };
}
function insertTop(code: string, line: string, pine: boolean): string {
  if (pine) { const m = /^[^\n]*@version[^\n]*\n?/m.exec(code); if (m) { const at = m.index + m[0].length; return `${code.slice(0, at)}${m[0].endsWith('\n') ? '' : '\n'}${line}\n${code.slice(at)}`; } }
  return `${line}\n${code}`;
}
