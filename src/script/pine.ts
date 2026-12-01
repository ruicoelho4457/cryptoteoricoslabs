/**
 * Transpilador de Pine Script (v5/v6) para o código que o motor dos scripts executa (`engine.ts`): lê o Pine (indentação, `=>`, `:=`, `var`, `if/for/while`, tuplos…) e gera uma
 * função `onBar()` equivalente. Cada variável do Pine é uma série com histórico (`x[1]`); cada chamada a `ta.*`/`plot`/`request.security`… tem um «sítio» fixo, por isso o estado
 * funciona mesmo dentro de `if` e de funções. O que não é suportado dá erro com a linha (tipos, bibliotecas, `switch`…); tabelas, etiquetas e linhas aceitam-se sem efeito.
 */
export class PineError extends Error { constructor(message: string, readonly line: number) { super(message); } }

// ------------------------------------------------------------------ léxico
type Tok = { k: 'num' | 'str' | 'id' | 'op'; v: string; line: number };
interface LLine { indent: number; line: number; toks: Tok[] }
const OPS3 = ['!=='], OPS2 = [':=', '==', '!=', '<=', '>=', '=>', '+=', '-=', '*=', '/=', '%=', '??'];
function lexLine(text: string, line: number, toks: Tok[]): void {
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '/' && text[i + 1] === '/') return;
    if (c === '"' || c === "'") {
      let j = i + 1; let out = '';
      while (j < text.length && text[j] !== c) { if (text[j] === '\\' && j + 1 < text.length) { const n = text[j + 1]!; out += n === 'n' ? '\n' : n === 't' ? '\t' : n; j += 2; } else out += text[j++]; }
      if (j >= text.length) throw new PineError('Texto sem fecho', line);
      toks.push({ k: 'str', v: out, line }); i = j + 1; continue;
    }
    if (c === '#' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?/.test(text.slice(i))) { const m = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?/.exec(text.slice(i))!; toks.push({ k: 'str', v: m[0], line }); i += m[0].length; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const m = /^(\d[\d_]*\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(text.slice(i))!; toks.push({ k: 'num', v: m[0].replace(/_/g, ''), line }); i += m[0].length; continue;
    }
    if (/[A-Za-z_]/.test(c)) { const m = /^[A-Za-z_][A-Za-z_0-9]*/.exec(text.slice(i))!; toks.push({ k: 'id', v: m[0], line }); i += m[0].length; continue; }
    const t3 = text.slice(i, i + 3); if (OPS3.includes(t3)) { toks.push({ k: 'op', v: t3, line }); i += 3; continue; }
    const t2 = text.slice(i, i + 2); if (OPS2.includes(t2)) { toks.push({ k: 'op', v: t2, line }); i += 2; continue; }
    if ('+-*/%<>=?:,()[].!'.includes(c)) { toks.push({ k: 'op', v: c, line }); i++; continue; }
    throw new PineError(`Carácter inesperado «${c}»`, line);
  }
}
/** Junta as linhas físicas em linhas lógicas: dentro de parêntesis/parêntesis retos, ou com indentação que não é múltipla de 4, a linha continua a anterior (como no Pine). */
function logicalLines(src: string): LLine[] {
  const out: LLine[] = []; let depth = 0; let cur: LLine | null = null;
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n]!; const body = raw.replace(/\/\/.*$/, ''); if (raw.trim() === '' || body.trim() === '') { if (raw.trim() === '' || body.trim() === '') continue; }
    const m = /^[ \t]*/.exec(raw)![0]; const indent = m.replace(/\t/g, '    ').length;
    const continuation = cur !== null && (depth > 0 || indent % 4 !== 0 || (cur.toks.length > 0 && /^(and|or|\?|:|\+|-|\*|\/|%|,|==|!=|<|>|<=|>=|\.|=|:=|\+=|-=|\*=|\/=|%=)$/.test(cur.toks[cur.toks.length - 1]!.v) && cur.toks[cur.toks.length - 1]!.k !== 'str'));
    const toks: Tok[] = []; lexLine(raw, n + 1, toks);
    if (toks.length === 0) continue;
    for (const t of toks) { if (t.k === 'op') { if (t.v === '(' || t.v === '[') depth++; else if (t.v === ')' || t.v === ']') depth = Math.max(0, depth - 1); } }
    if (continuation && cur) cur.toks.push(...toks);
    else { cur = { indent, line: n + 1, toks }; out.push(cur); }
  }
  return out;
}

// ------------------------------------------------------------------ sintaxe
type Arg = { name?: string; value: Expr };
type Expr =
  | { t: 'num'; v: string } | { t: 'str'; v: string } | { t: 'bool'; v: boolean } | { t: 'id'; name: string; line: number }
  | { t: 'member'; obj: Expr; prop: string } | { t: 'index'; obj: Expr; idx: Expr } | { t: 'call'; callee: Expr; args: Arg[]; line: number }
  | { t: 'unary'; op: string; e: Expr } | { t: 'bin'; op: string; l: Expr; r: Expr } | { t: 'cond'; c: Expr; a: Expr; b: Expr } | { t: 'array'; items: Expr[] };
type Stmt =
  | { t: 'decl'; line: number; names: string[]; tuple: boolean; isVar: boolean; value: Expr | null; ifExpr?: Stmt }
  | { t: 'assign'; line: number; name: string; op: string; value: Expr }
  | { t: 'expr'; line: number; e: Expr }
  | { t: 'if'; line: number; cond: Expr; then: Stmt[]; else_: Stmt[] | null }
  | { t: 'for'; line: number; v: string; from: Expr; to: Expr; by: Expr | null; body: Stmt[] }
  | { t: 'while'; line: number; cond: Expr; body: Stmt[] }
  | { t: 'func'; line: number; name: string; params: Array<{ name: string; def: Expr | null }>; body: Stmt[] | Expr }
  | { t: 'break'; line: number } | { t: 'continue'; line: number };

const TYPES = new Set(['int', 'float', 'bool', 'string', 'color', 'series', 'simple', 'const', 'input', 'label', 'line', 'box', 'table', 'array', 'matrix', 'map', 'linefill', 'chart']);
const UNSUPPORTED = new Set(['import', 'type', 'method', 'library', 'enum', 'switch']);

class Parser {
  private p = 0; private toks: Tok[] = []; private line = 0;
  constructor(private readonly lines: LLine[]) {}
  private i = 0;
  block(indent: number): Stmt[] {
    const out: Stmt[] = [];
    while (this.i < this.lines.length) {
      const l = this.lines[this.i]!; if (l.indent < indent) break;
      if (l.indent > indent) throw new PineError('Indentação inesperada', l.line);
      out.push(this.statement(l)); 
    }
    return out;
  }
  private childBlock(parent: LLine): Stmt[] {
    const next = this.lines[this.i]; if (!next || next.indent <= parent.indent) throw new PineError('Falta o bloco indentado', parent.line);
    return this.block(next.indent);
  }
  private statement(l: LLine): Stmt {
    this.toks = l.toks; this.p = 0; this.line = l.line;
    const first = this.toks[0]!;
    if (first.k === 'id' && UNSUPPORTED.has(first.v) && !(this.toks[1]?.v === '=' || this.toks[1]?.v === ':=')) throw new PineError(`«${first.v}» não é suportado`, l.line);
    if (first.v === 'export') { this.p++; }
    if (this.peek().v === 'if' && this.peek().k === 'id') {
      this.i++; this.p++; const cond = this.expr(); this.end(); const then = this.childBlock(l); let else_: Stmt[] | null = null;
      const n = this.lines[this.i];
      if (n && n.indent === l.indent && n.toks[0]!.v === 'else' && n.toks[0]!.k === 'id') {
        if (n.toks[1]?.v === 'if') {   // else if → um if aninhado
          const rest: LLine = { indent: n.indent, line: n.line, toks: n.toks.slice(1) }; this.lines[this.i] = rest; else_ = [this.statement(rest)];
        } else { this.i++; else_ = this.childBlock(n); }
      }
      return { t: 'if', line: l.line, cond, then, else_ };
    }
    if (this.peek().v === 'for' && this.peek().k === 'id') {
      this.i++; this.p++; const v = this.ident(); if (this.peek().v === 'in') throw new PineError('for … in não é suportado (usa for i = 0 to n)', l.line);
      this.expect('='); const from = this.expr(); this.expectId('to'); const to = this.expr(); let by: Expr | null = null; if (this.peek().v === 'by' && this.peek().k === 'id') { this.p++; by = this.expr(); } this.end();
      return { t: 'for', line: l.line, v, from, to, by, body: this.childBlock(l) };
    }
    if (this.peek().v === 'while' && this.peek().k === 'id') { this.i++; this.p++; const cond = this.expr(); this.end(); return { t: 'while', line: l.line, cond, body: this.childBlock(l) }; }
    if ((this.peek().v === 'break' || this.peek().v === 'continue') && this.toks.length === 1) { this.i++; return { t: this.peek().v as 'break', line: l.line }; }
    // função: nome(params) =>
    const fn = this.tryFunction(l); if (fn) return fn;
    // declaração / atribuição / expressão
    const asg = this.findAssign();
    this.i++;
    if (asg < 0) { const e = this.expr(); this.end(); return { t: 'expr', line: l.line, e }; }
    const op = this.toks[asg]!.v;
    if (op === '=') {
      const lhs = this.toks.slice(this.p, asg); let isVar = false; let k = 0;
      if (lhs[0]?.v === 'var' || lhs[0]?.v === 'varip') { isVar = true; k = 1; }
      // tuplo [a, b] = …
      if (lhs[k]?.v === '[') { const names: string[] = []; for (let j = k + 1; j < lhs.length; j++) { if (lhs[j]!.k === 'id') names.push(lhs[j]!.v); else if (lhs[j]!.v !== ',' && lhs[j]!.v !== ']') throw new PineError('Tuplo inválido', l.line); } this.p = asg + 1; const value = this.expr(); this.end(); return { t: 'decl', line: l.line, names, tuple: true, isVar, value }; }
      // [tipo] nome
      let j = k; while (j < lhs.length - 1) { const t = lhs[j]!; if (t.k === 'id' && TYPES.has(t.v) || t.v === '<' || t.v === '>' || t.v === '[' || t.v === ']' || t.v === ',') j++; else break; }
      // «array<float> a»: o tipo pode ter < … >; avança até ao último identificador
      const nameTok = lhs[lhs.length - 1]; if (!nameTok || nameTok.k !== 'id' || j !== lhs.length - 1) throw new PineError('Declaração inválida', l.line);
      this.p = asg + 1;
      if (this.peek().k === 'id' && this.peek().v === 'if' && this.toks.length === this.p + 0 + (this.toks.length - this.p) && this.isIfExpr()) {
        this.p++; const cond = this.expr(); this.end(); const parent = l; const then = this.childBlock(parent); let else_: Stmt[] | null = null; const n = this.lines[this.i];
        if (n && n.indent === l.indent && n.toks[0]!.v === 'else' && n.toks.length === 1) { this.i++; else_ = this.childBlock(n); }
        return { t: 'decl', line: l.line, names: [nameTok.v], tuple: false, isVar, value: null, ifExpr: { t: 'if', line: l.line, cond, then, else_ } };
      }
      const value = this.expr(); this.end(); return { t: 'decl', line: l.line, names: [nameTok.v], tuple: false, isVar, value };
    }
    // nome := …, nome += …
    const name = this.toks[this.p]!; if (name.k !== 'id' || asg !== this.p + 1) throw new PineError('Atribuição inválida (só se atribui a variáveis simples)', l.line);
    this.p = asg + 1; const value = this.expr(); this.end(); return { t: 'assign', line: l.line, name: name.v, op, value };
  }
  private isIfExpr(): boolean { return this.toks.length >= 2; }
  private findAssign(): number {
    let d = 0;
    for (let k = 0; k < this.toks.length; k++) {
      const t = this.toks[k]!; if (t.k !== 'op') continue;
      if (t.v === '(' || t.v === '[') d++; else if (t.v === ')' || t.v === ']') d--;
      else if (d === 0 && (t.v === '=' || t.v === ':=' || t.v === '+=' || t.v === '-=' || t.v === '*=' || t.v === '/=' || t.v === '%=')) return k;
      else if (d === 0 && t.v === '=>') return -1;
    }
    return -1;
  }
  private tryFunction(l: LLine): Stmt | null {
    // id ( … ) =>
    if (this.toks[this.p]?.k !== 'id' || this.toks[this.p + 1]?.v !== '(') return null;
    let d = 0, k = this.p + 1; for (; k < this.toks.length; k++) { const v = this.toks[k]!; if (v.k !== 'op') continue; if (v.v === '(') d++; else if (v.v === ')') { d--; if (d === 0) break; } }
    if (this.toks[k + 1]?.v !== '=>') return null;
    const name = this.toks[this.p]!.v; const params: Array<{ name: string; def: Expr | null }> = [];
    const save = this.p; this.p += 2;
    while (this.peek().v !== ')') {
      while (this.peek().k === 'id' && TYPES.has(this.peek().v) && this.toks[this.p + 1]?.k === 'id') this.p++;
      const pn = this.ident(); let def: Expr | null = null; if (this.peek().v === '=') { this.p++; def = this.expr(); } params.push({ name: pn, def }); if (this.peek().v === ',') this.p++;
    }
    this.p++; this.expect('=>'); this.i++;
    if (this.p < this.toks.length) { const body = this.expr(); this.end(); void save; return { t: 'func', line: l.line, name, params, body }; }
    return { t: 'func', line: l.line, name, params, body: this.childBlock(l) };
  }
  // ---- expressões
  private peek(): Tok { return this.toks[this.p] ?? { k: 'op', v: '', line: this.line }; }
  private end(): void { if (this.p < this.toks.length) throw new PineError(`Texto inesperado «${this.peek().v}»`, this.peek().line); }
  private expect(v: string): void { if (this.peek().v !== v) throw new PineError(`Esperava «${v}»`, this.peek().line || this.line); this.p++; }
  private expectId(v: string): void { if (this.peek().v !== v || this.peek().k !== 'id') throw new PineError(`Esperava «${v}»`, this.peek().line || this.line); this.p++; }
  private ident(): string { const t = this.peek(); if (t.k !== 'id') throw new PineError('Esperava um nome', t.line || this.line); this.p++; return t.v; }
  private expr(): Expr { return this.ternary(); }
  private ternary(): Expr {
    const c = this.or(); if (this.peek().v === '?' && this.peek().k === 'op') { this.p++; const a = this.ternary(); this.expect(':'); const b = this.ternary(); return { t: 'cond', c, a, b }; } return c;
  }
  private or(): Expr { let l = this.and(); while (this.peek().k === 'id' && this.peek().v === 'or') { this.p++; l = { t: 'bin', op: '||', l, r: this.and() }; } return l; }
  private and(): Expr { let l = this.eq(); while (this.peek().k === 'id' && this.peek().v === 'and') { this.p++; l = { t: 'bin', op: '&&', l, r: this.eq() }; } return l; }
  private eq(): Expr { let l = this.rel(); while (this.peek().k === 'op' && (this.peek().v === '==' || this.peek().v === '!=')) { const op = this.peek().v; this.p++; l = { t: 'bin', op, l, r: this.rel() }; } return l; }
  private rel(): Expr { let l = this.add(); while (this.peek().k === 'op' && ['<', '>', '<=', '>='].includes(this.peek().v)) { const op = this.peek().v; this.p++; l = { t: 'bin', op, l, r: this.add() }; } return l; }
  private add(): Expr { let l = this.mul(); while (this.peek().k === 'op' && (this.peek().v === '+' || this.peek().v === '-')) { const op = this.peek().v; this.p++; l = { t: 'bin', op, l, r: this.mul() }; } return l; }
  private mul(): Expr { let l = this.unary(); while (this.peek().k === 'op' && (this.peek().v === '*' || this.peek().v === '/' || this.peek().v === '%')) { const op = this.peek().v; this.p++; l = { t: 'bin', op, l, r: this.unary() }; } return l; }
  private unary(): Expr {
    const t = this.peek();
    if (t.k === 'id' && t.v === 'not') { this.p++; return { t: 'unary', op: '!', e: this.unary() }; }
    if (t.k === 'op' && (t.v === '-' || t.v === '+')) { this.p++; return { t: 'unary', op: t.v, e: this.unary() }; }
    return this.postfix();
  }
  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      const t = this.peek();
      if (t.k === 'op' && t.v === '.') { this.p++; const prop = this.ident(); e = { t: 'member', obj: e, prop }; }
      else if (t.k === 'op' && t.v === '(') { this.p++; const args = this.args(); e = { t: 'call', callee: e, args, line: t.line }; }
      else if (t.k === 'op' && t.v === '[') { this.p++; const idx = this.expr(); this.expect(']'); e = { t: 'index', obj: e, idx }; }
      else return e;
    }
  }
  private args(): Arg[] {
    const out: Arg[] = [];
    while (this.peek().v !== ')') {
      if (this.p >= this.toks.length) throw new PineError('Falta «)»', this.line);
      if (this.peek().k === 'id' && this.toks[this.p + 1]?.v === '=' && this.toks[this.p + 1]?.k === 'op') { const name = this.ident(); this.p++; out.push({ name, value: this.expr() }); } else out.push({ value: this.expr() });
      if (this.peek().v === ',') this.p++; else if (this.peek().v !== ')') throw new PineError(`Esperava «,» ou «)» e achei «${this.peek().v}»`, this.peek().line);
    }
    this.p++; return out;
  }
  private primary(): Expr {
    const t = this.peek();
    if (t.k === 'num') { this.p++; return { t: 'num', v: t.v }; }
    if (t.k === 'str') { this.p++; return { t: 'str', v: t.v }; }
    if (t.k === 'id') { this.p++; if (t.v === 'true') return { t: 'bool', v: true }; if (t.v === 'false') return { t: 'bool', v: false }; return { t: 'id', name: t.v, line: t.line }; }
    if (t.v === '(') { this.p++; const e = this.expr(); this.expect(')'); return e; }
    if (t.v === '[') { this.p++; const items: Expr[] = []; while (this.peek().v !== ']') { if (this.p >= this.toks.length) throw new PineError('Falta «]»', this.line); items.push(this.expr()); if (this.peek().v === ',') this.p++; } this.p++; return { t: 'array', items }; }
    throw new PineError(`Expressão inesperada${t.v ? ` «${t.v}»` : ''}`, t.line || this.line);
  }
}

// ------------------------------------------------------------------ geração de código
export interface PineInfo { names: Set<string> }
const BUILTIN_SERIES = new Set(['open', 'high', 'low', 'close', 'volume', 'time', 'bar_index', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'time_close']);
const JS_RESERVED = new Set(['new', 'class', 'function', 'default', 'delete', 'var', 'let', 'const', 'this', 'null', 'undefined', 'typeof', 'void', 'with', 'yield', 'await', 'case', 'catch', 'finally', 'do', 'switch', 'throw', 'try', 'enum', 'export', 'extends', 'super', 'static', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'instanceof', 'arguments', 'eval', 'return', 'of', 'Math', 'Number', 'String', 'Boolean', 'Array', 'Object']);
const mangle = (n: string): string => (JS_RESERVED.has(n) ? `$${n}` : n);
type Kind = 'cell' | 'const' | 'series' | 'local' | 'func';
class Scope { vars = new Map<string, Kind>(); constructor(readonly parent: Scope | null, readonly isTop = false) {} find(n: string): Kind | undefined { return this.vars.get(n) ?? this.parent?.find(n); } }

export function transpilePine(src: string, isBuiltin: (name: string) => boolean = () => true): string {
  const lines = logicalLines(src); const stmts = new Parser(lines).block(lines[0]?.indent ?? 0);
  let site = 0; let tmp = 0; let out = 'function onBar(){'; let cur = 1; let inSec = false; let secScope: Scope | null = null;
  const emit = (code: string, line: number): void => { while (cur < line) { out += '\n'; cur++; } out += code; };
  const kindOf = (sc: Scope, n: string): Kind | undefined => sc.find(n);
  const err = (m: string, line: number): never => { throw new PineError(m, line); };

  /** nome pontilhado de uma cadeia de membros a partir de um identificador que não é variável (`ta.sma`, `color.red`…). */
  const dotted = (e: Expr, sc: Scope): string | null => {
    if (e.t === 'id') return kindOf(sc, e.name) === undefined && !BUILTIN_SERIES.has(e.name) ? e.name : null;
    if (e.t === 'member') { const o = dotted(e.obj, sc); return o === null ? null : `${o}.${e.prop}`; }
    return null;
  };
  const q = (s: string): string => JSON.stringify(s);
  /** A expressão chama funções com memória (`ta.*`, `request.*`, `fixnan`…) ou funções do script? */
  const stateful = (e: Expr, sc: Scope): boolean => {
    switch (e.t) {
      case 'call': { const n = dotted(e.callee, sc); if (n !== null && (n.startsWith('ta.') || n.startsWith('request.') || n === 'fixnan')) return true; if (e.callee.t === 'id' && kindOf(sc, e.callee.name) === 'func') return true; return e.args.some((a) => stateful(a.value, sc)); }
      case 'unary': return stateful(e.e, sc); case 'bin': return stateful(e.l, sc) || stateful(e.r, sc); case 'cond': return stateful(e.c, sc) || stateful(e.a, sc) || stateful(e.b, sc);
      case 'index': return stateful(e.obj, sc) || stateful(e.idx, sc); case 'member': return stateful(e.obj, sc); case 'array': return e.items.some((x) => stateful(x, sc));
      default: return false;
    }
  };
  function ex(e: Expr, sc: Scope, noU = false): string {
    switch (e.t) {
      case 'num': return e.v.startsWith('.') ? `0${e.v}` : e.v;
      case 'str': return q(e.v);
      case 'bool': return e.v ? 'true' : 'false';
      case 'array': return `[${e.items.map((x) => ex(x, sc)).join(', ')}]`;
      case 'unary': return `(${e.op}${ex(e.e, sc)})`;
      case 'bin':
        if (e.op === '&&' || e.op === '||') {
          // um operando com ta.*/request.*/funções do script tem de correr em TODAS as velas (o estado dos cálculos depende disso): avalia-se sempre, sem curto-circuito
          if (stateful(e.r, sc) || stateful(e.l, sc)) return `((a, b) => !!a ${e.op} !!b)(${ex(e.l, sc)}, ${ex(e.r, sc)})`;
          return `(!!${ex(e.l, sc)} ${e.op} !!${ex(e.r, sc)})`;
        }
        return `(${ex(e.l, sc)} ${e.op} ${ex(e.r, sc)})`;
      case 'cond': return stateful(e.a, sc) || stateful(e.b, sc) ? `((c, a, b) => c ? a : b)(${ex(e.c, sc)}, ${ex(e.a, sc)}, ${ex(e.b, sc)})` : `(${ex(e.c, sc)} ? ${ex(e.a, sc)} : ${ex(e.b, sc)})`;
      case 'id': {
        const k = kindOf(sc, e.name);
        if (inSec && secScope && (k === 'cell' && !secScope.find(e.name))) err('request.security: a expressão não pode usar variáveis do script (só séries do gráfico, ta.*, inputs e constantes)', e.line);
        if (k === 'cell' || k === 'series') return `${mangle(e.name)}.cur`;
        if (k === 'const' || k === 'local' || k === 'func') return mangle(e.name);
        if (BUILTIN_SERIES.has(e.name)) return `${e.name}.cur`;
        if (e.name === 'na') return 'NaN';
        const d = dotted(e, sc); if (d && isBuiltin(d)) return `_k(${q(d)})`;
        return err(`«${e.name}» não está definido`, e.line);
      }
      case 'member': {
        const d = dotted(e, sc);
        if (d !== null) { if (d === 'ta.tr' || d === 'ta.obv') return `_u(_b(${site++}, ${q(d)}, []))`; if (!isBuiltin(d)) err(`«${d}» não é suportado`, lineOf(e)); return `_k(${q(d)})`; }
        return `${ex(e.obj, sc)}.${e.prop}`;
      }
      case 'index': {
        const o = e.obj;
        const target = o.t === 'id' && (kindOf(sc, o.name) === 'cell' || kindOf(sc, o.name) === 'series' || BUILTIN_SERIES.has(o.name)) ? mangle(o.name) : o.t === 'call' ? ex(o, sc, true) : ex(o, sc);
        return `${target}[${ex(e.idx, sc)}]`;
      }
      case 'call': return call(e, sc, noU);
    }
  }
  const lineOf = (e: Expr): number => (e.t === 'id' ? e.line : e.t === 'call' ? e.line : e.t === 'member' ? lineOf(e.obj) : e.t === 'index' ? lineOf(e.obj) : 0);
  function callArgs(args: Arg[], sc: Scope): { pos: string[]; named: string[] } {
    const pos: string[] = []; const named: string[] = [];
    for (const a of args) { if (a.name) named.push(`${q(a.name)}: ${ex(a.value, sc)}`); else pos.push(ex(a.value, sc)); }
    return { pos, named };
  }
  function call(e: Extract<Expr, { t: 'call' }>, sc: Scope, noU: boolean): string {
    const callee = e.callee; const name = dotted(callee, sc); const wrap = (s: string): string => (noU ? s : `_u(${s})`);
    // função do utilizador
    if (callee.t === 'id' && kindOf(sc, callee.name) === 'func') { const { pos, named } = callArgs(e.args, sc); void named; return wrap(`_f(${site++}, ${mangle(callee.name)}${pos.length ? ', ' + pos.join(', ') : ''})`); }
    // método sobre uma variável: arr.push(x) → array.push(arr, x)
    if (callee.t === 'member' && name === null) {
      const { pos } = callArgs(e.args, sc); const objc = ex(callee.obj, sc);
      return wrap(`_b(${site++}, ${q('array.' + callee.prop)}, [${[objc, ...pos].join(', ')}])`);
    }
    if (name === null) return err('Chamada inválida', e.line);
    if (name === 'request.security' || name === 'request.security_lower_tf') {
      if (e.args.length < 3) err(`${name} precisa de símbolo, timeframe e expressão`, e.line);
      const pos = e.args.filter((a) => !a.name); const named = (k: string): Expr | undefined => e.args.find((a) => a.name === k)?.value;
      const s0 = pos[0]?.value ?? named('symbol'), t0 = pos[1]?.value ?? named('timeframe'), x0 = pos[2]?.value ?? named('expression');
      if (!s0 || !t0 || !x0) err(`${name}: faltam argumentos`, e.line);
      const id = site++; const prevSec = inSec, prevScope = secScope; inSec = true; secScope = sc;
      const body = ex(x0!, new Scope(sc, false)); inSec = prevSec; secScope = prevScope;
      return `${name === 'request.security' ? '_sec' : '_ltf'}(${id}, ${ex(s0!, sc)}, ${ex(t0!, sc)}, () => ${body})`;
    }
    if (!isBuiltin(name) && !name.startsWith('ticker.') ) err(`A função «${name}» não é suportada`, e.line);
    const { pos, named } = callArgs(e.args, sc);
    const isTuple = ['ta.macd', 'ta.bb', 'ta.supertrend', 'ta.dmi', 'ta.kc'].includes(name);
    const s = `_b(${site++}, ${q(name)}, [${pos.join(', ')}]${named.length ? `, {${named.join(', ')}}` : ''})`;
    return isTuple ? s : wrap(s);
  }

  function block(list: Stmt[], sc: Scope, asValue = false): void {
    list.forEach((s, i) => stmt(s, sc, asValue && i === list.length - 1));
  }
  function stmt(s: Stmt, sc: Scope, last = false): void {
    switch (s.t) {
      case 'expr': emit(last ? `return ${ex(s.e, sc)};` : `${ex(s.e, sc)};`, s.line); return;
      case 'decl': {
        const top = sc.isTop;
        if (s.tuple) {
          const t = `$t${tmp++}`; emit(`const ${t} = ${ex(s.value!, sc, true)};`, s.line);
          s.names.forEach((n, i) => { if (n === '_') return; sc.vars.set(n, 'cell'); emit(` const ${mangle(n)} = _cell(${site++}); ${mangle(n)}.set(${t}[${i}]);`, s.line); });
          return;
        }
        const n = s.names[0]!; const m = mangle(n);
        if (s.ifExpr) { sc.vars.set(n, 'cell'); const id = site++; emit(`const ${m} = _cell(${id}); ${m}.set((() => {`, s.line); const i = s.ifExpr as Extract<Stmt, { t: 'if' }>; stmt(i, new Scope(sc), true); emit('})());', i.line); return; }
        const v = s.value!;
        const isInput = v.t === 'call' && (dotted(v.callee, sc) ?? '').startsWith('input');
        if (top && isInput && !s.isVar) { const src = dotted((v as Extract<Expr, { t: 'call' }>).callee, sc) === 'input.source'; sc.vars.set(n, src ? 'series' : 'const'); emit(`const ${m} = ${src ? ex(v, sc, true) : ex(v, sc)};`, s.line); return; }
        if (s.isVar) { sc.vars.set(n, 'cell'); emit(`const ${m} = _var(${site++}, () => ${ex(v, sc)});`, s.line); return; }
        if (top) { sc.vars.set(n, 'cell'); emit(`const ${m} = _cell(${site++}); ${m}.set(${ex(v, sc)});`, s.line); return; }
        sc.vars.set(n, 'local'); emit(`let ${m} = ${ex(v, sc)};`, s.line); return;
      }
      case 'assign': {
        const k = kindOf(sc, s.name); const m = mangle(s.name);
        if (k === undefined) err(`«${s.name}» não foi declarada`, s.line);
        const cur = k === 'cell' || k === 'series' ? `${m}.cur` : m; const op = s.op === ':=' ? null : s.op[0]!;
        const rhs = op ? `${cur} ${op} ${ex(s.value, sc)}` : ex(s.value, sc);
        if (k === 'cell') emit(`${m}.set(${rhs});`, s.line); else if (k === 'const' || k === 'local') emit(`${m} = ${rhs};`, s.line); else err(`«${s.name}» não pode ser reatribuída`, s.line);
        return;
      }
      case 'if': {
        emit(`if (${ex(s.cond, sc)}) {`, s.line); block(s.then, new Scope(sc), last); emit('}', s.line);
        if (s.else_) { emit(' else {', s.else_[0] ? ('line' in s.else_[0] ? s.else_[0].line : s.line) : s.line); block(s.else_, new Scope(sc), last); emit('}', s.line); }
        return;
      }
      case 'for': {
        const a = `$a${tmp}`, b = `$b${tmp}`, st = `$s${tmp++}`; const inner = new Scope(sc); inner.vars.set(s.v, 'local'); const v = mangle(s.v);
        emit(`{ const ${a} = ${ex(s.from, sc)}, ${b} = ${ex(s.to, sc)}, ${st} = ${s.by ? `Math.abs(${ex(s.by, sc)}) * (${a} <= ${b} ? 1 : -1)` : `(${a} <= ${b} ? 1 : -1)`}; for (let ${v} = ${a}; ${st} > 0 ? ${v} <= ${b} : ${v} >= ${b}; ${v} += ${st}) {`, s.line);
        block(s.body, inner); emit('} }', s.line); return;
      }
      case 'while': emit(`while (${ex(s.cond, sc)}) {`, s.line); block(s.body, new Scope(sc)); emit('}', s.line); return;
      case 'break': emit('break;', s.line); return;
      case 'continue': emit('continue;', s.line); return;
      case 'func': {
        sc.vars.set(s.name, 'func'); const inner = new Scope(sc); for (const p of s.params) inner.vars.set(p.name, 'local');
        emit(`const ${mangle(s.name)} = (${s.params.map((p) => mangle(p.name) + (p.def ? ` = ${ex(p.def, sc)}` : '')).join(', ')}) => {`, s.line);
        if (Array.isArray(s.body)) block(s.body, inner, true); else emit(`return ${ex(s.body, inner)};`, s.line);
        emit('};', s.line); return;
      }
    }
  }
  const top = new Scope(null, true);
  block(stmts, top);
  return `${out}\n}\n`;
}
