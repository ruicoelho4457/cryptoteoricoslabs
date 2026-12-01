/** Editor de código do painel de scripts (CodeMirror 6): JavaScript com realce, números de linha, autocompletar da API, erros de sintaxe e a linha do último erro de execução. */
import { autocompletion, closeBrackets, completionKeymap, type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { bracketMatching, HighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { Runtime } from '../../src/script/engine.ts';
import { pineApi } from '../../src/script/pine-api.ts';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, type DecorationSet } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';

/** Nomes da API do script com uma linha de ajuda (autocompletar e separador «Ajuda»). */
export const API_DOCS: Array<[string, string, string]> = [
  ['strategy({ ... })', 'declaração', 'Declara uma estratégia: name, initialCapital, commissionPct, slippageTicks, slippagePct, qtyType (percent_of_equity | cash | fixed), qtyValue.'],
  ['indicator({ ... })', 'declaração', 'Declara um indicador: name, overlay (true = sobre o preço; false = painel próprio).'],
  ['onBar()', 'função', 'Corre uma vez por vela fechada, por ordem. O resto do código corre uma só vez.'],
  ['open', 'série', 'Preço de abertura. open[1] = vela anterior.'], ['high', 'série', 'Máximo.'], ['low', 'série', 'Mínimo.'], ['close', 'série', 'Fecho.'], ['volume', 'série', 'Volume.'],
  ['time', 'série', 'Abertura da vela (ms UTC).'], ['bar_index', 'série', 'Índice da vela (0 = a primeira).'], ['hl2', 'série', '(high + low) / 2'], ['hlc3', 'série', '(high + low + close) / 3'], ['ohlc4', 'série', '(open + high + low + close) / 4'],
  ['series(x)', 'função', 'Guarda x para poder ler x[1], x[2]… (uma variável normal não tem histórico).'],
  ['ta.sma(src, len)', 'ta', 'Média simples.'], ['ta.ema(src, len)', 'ta', 'Média exponencial (semente: SMA, como no Pine).'], ['ta.rma(src, len)', 'ta', 'Média de Wilder.'], ['ta.wma(src, len)', 'ta', 'Média ponderada.'],
  ['ta.rsi(src, len)', 'ta', 'RSI.'], ['ta.atr(len)', 'ta', 'ATR (RMA do true range).'], ['ta.tr()', 'ta', 'True range.'], ['ta.stdev(src, len)', 'ta', 'Desvio padrão (população).'],
  ['ta.highest(src, len)', 'ta', 'Máximo das últimas len velas.'], ['ta.lowest(src, len)', 'ta', 'Mínimo das últimas len velas.'], ['ta.sum(src, len)', 'ta', 'Soma das últimas len velas.'],
  ['ta.change(src, len)', 'ta', 'Diferença para a vela de len atrás (por omissão 1).'], ['ta.crossover(a, b)', 'ta', 'true na vela em que a cruza acima de b.'], ['ta.crossunder(a, b)', 'ta', 'true na vela em que a cruza abaixo de b.'],
  ['ta.bb(src, len, mult)', 'ta', '[média, superior, inferior] das bandas de Bollinger.'], ['ta.macd(src, fast, slow, signal)', 'ta', '[macd, sinal, histograma].'], ['ta.stoch(src, high, low, len)', 'ta', 'Estocástico.'],
  ['ta.cci(src, len)', 'ta', 'CCI.'], ['ta.barssince(cond)', 'ta', 'Velas desde que cond foi verdadeira.'],
  ['plot(valor, { title, color, width, pane })', 'desenho', "Linha. pane: 'price' (sobre o preço) ou 'separate' (painel próprio); por omissão segue o overlay."],
  ['plotshape(cond, { text, location, color, textColor })', 'desenho', "Etiqueta na vela quando cond é verdadeira (location: 'above' | 'below')."],
  ['bgcolor(color, cond)', 'desenho', 'Cor de fundo da vela.'], ['hline(preço, { color, title })', 'desenho', 'Linha horizontal.'], ['log(...)', 'consola', 'Escreve na consola do editor (até 500 linhas).'],
  ['input.int(título, padrão, { min, max })', 'entrada', 'Parâmetro inteiro, editável no painel de entradas.'], ['input.float(título, padrão, { min, max, step })', 'entrada', 'Parâmetro decimal.'],
  ['input.bool(título, padrão)', 'entrada', 'Interruptor.'], ['input.string(título, padrão, { options })', 'entrada', 'Texto ou escolha.'],
  ["strategy.entry(id, 'long' | 'short', { qty, comment })", 'ordens', 'Ordem a mercado para a abertura da vela seguinte; uma entrada contrária inverte a posição.'],
  ['strategy.close(id, { comment })', 'ordens', 'Fecha a posição com esse id, a mercado, na abertura seguinte.'], ['strategy.close_all({ comment })', 'ordens', 'Fecha qualquer posição.'],
  ['strategy.exit(id, { from, stop, limit, comment })', 'ordens', 'Stop e/ou limite da posição; duram enquanto ela durar (chama em todas as velas para os atualizar).'],
  ['strategy.cancel_all()', 'ordens', 'Cancela as ordens pendentes.'],
  ['strategy.position_size', 'estado', 'Posição atual (> 0 long, < 0 short).'], ['strategy.position_avg_price', 'estado', 'Preço médio de entrada.'], ['strategy.equity', 'estado', 'Equity ao fecho.'], ['strategy.netprofit', 'estado', 'Lucro líquido fechado.'],
  ['color.red', 'cor', 'red, green, blue, orange, yellow, purple, aqua, lime, fuchsia, teal, navy, maroon, olive, silver, gray, white, black; color.new(cor, transparência 0–100).'],
  ['na(x)', 'função', 'true se x não é um número (na).'], ['nz(x, padrão)', 'função', 'x, ou o padrão (0) se for na.'],
];

const completions: Completion[] = API_DOCS.map(([label, type, info]) => {
  const name = label.replace(/\(.*$/, '').replace(/ \{.*$/, '');
  return { label: name, detail: label.slice(name.length), type: type === 'ta' || type === 'ordens' || type === 'função' || type === 'declaração' ? 'function' : 'variable', info, boost: type === 'série' ? 1 : 0 };
});
const pineCompletions: Completion[] = ((): Completion[] => {
  const names = pineApi(new Runtime([], {}, 0.01, null), {}).names().filter((n) => !/^(label|line|box|table|linefill|polyline|chart|alert|alertcondition|barcolor|fill|plotbar|plotcandle|bgcolor_noop|max_bars_back|indicator_noop)$/.test(n));
  const kw = ['if', 'else', 'for', 'to', 'by', 'while', 'var', 'varip', 'and', 'or', 'not', 'true', 'false', 'na', 'break', 'continue', 'int', 'float', 'bool', 'string', 'color'];
  const bars = ['open', 'high', 'low', 'close', 'volume', 'time', 'bar_index', 'hl2', 'hlc3', 'ohlc4', 'hlcc4', 'time_close'];
  return [...names.map((n): Completion => ({ label: n, type: /^(ta|math|str|array|input|strategy|request|log)\./.test(n) || ['plot', 'plotshape', 'hline', 'bgcolor', 'nz', 'na', 'strategy', 'indicator', 'timestamp'].includes(n) ? 'function' : 'constant' })), ...kw.map((n): Completion => ({ label: n, type: 'keyword' })), ...bars.map((n): Completion => ({ label: n, type: 'variable', boost: 1 }))];
})();
let pineMode = false;
function apiCompletion(ctx: CompletionContext) {
  const w = ctx.matchBefore(/[\w.]+/); if (!w || (w.from === w.to && !ctx.explicit)) return null;
  return { from: w.from, options: pineMode ? pineCompletions : completions, validFor: /^[\w.]*$/ };
}

const PINE_KW = new Set(['if', 'else', 'for', 'to', 'by', 'while', 'var', 'varip', 'and', 'or', 'not', 'break', 'continue', 'export', 'import', 'switch', 'type', 'method', 'in']);
const PINE_TYPES = new Set(['int', 'float', 'bool', 'string', 'color', 'series', 'simple', 'const', 'array', 'matrix', 'map']);
const pineLanguage = StreamLanguage.define<{ }>({
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match('//')) { stream.skipToEnd(); return 'comment'; }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/) || stream.match(/^'(?:[^'\\]|\\.)*'?/)) return 'string';
    if (stream.match(/^#[0-9a-fA-F]{6,8}/)) return 'string';
    if (stream.match(/^(?:\d[\d_]*\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^[A-Za-z_][A-Za-z_0-9]*/)) { const w = stream.current(); if (w === 'true' || w === 'false' || w === 'na') return 'atom'; if (PINE_KW.has(w)) return 'keyword'; if (PINE_TYPES.has(w)) return 'typeName'; if (stream.peek() === '(') return 'variableName.function'; return null; }
    stream.next(); return null;
  },
});
const style = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--ed-kw)' }, { tag: [t.string, t.special(t.string)], color: 'var(--ed-str)' }, { tag: [t.number, t.bool, t.null], color: 'var(--ed-num)' },
  { tag: [t.lineComment, t.blockComment], color: 'var(--ed-com)', fontStyle: 'italic' }, { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--ed-fn)' }, { tag: t.propertyName, color: 'var(--ed-prop)' },
  { tag: [t.operator, t.punctuation], color: 'var(--ed-op)' },
]);
const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--bg1)', color: 'var(--text)', fontSize: '12.5px' }, '.cm-scroller': { fontFamily: "'Fira Code', ui-monospace, monospace", lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--text)' }, '.cm-gutters': { backgroundColor: 'var(--bg2)', color: 'var(--text3)', border: 'none' }, '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--text) 5%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--text) 8%, transparent)' }, '&.cm-focused': { outline: 'none' }, '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent, #4aa3ff) 30%, transparent) !important' },
  '.cm-tooltip': { backgroundColor: 'var(--bg3)', border: '1px solid var(--line)', color: 'var(--text)' }, '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--bg2)', color: 'var(--text)' },
  '.cm-err-line': { backgroundColor: 'color-mix(in srgb, var(--down, #ef5350) 22%, transparent)' },
});

const setErr = StateEffect.define<number | null>();
const errField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setErr)) { const n = e.value; if (n === null || n < 1 || n > tr.state.doc.lines) return Decoration.none; return Decoration.set([Decoration.line({ class: 'cm-err-line' }).range(tr.state.doc.line(n).from)]); }
    return tr.docChanged ? Decoration.none : v;
  },
  provide: (f) => EditorView.decorations.from(f),
});
/** Erros de sintaxe do JavaScript (nós de erro da árvore). */
const syntaxLint = linter((view): Diagnostic[] => {
  const out: Diagnostic[] = [];
  syntaxTree(view.state).iterate({ enter: (n) => { if (n.type.isError && out.length < 5) out.push({ from: n.from, to: Math.max(n.to, Math.min(n.from + 1, view.state.doc.length)), severity: 'error', message: 'Erro de sintaxe' }); } });
  return out;
}, { delay: 300 });

export interface Editor { get(): string; set(code: string): void; markError(line: number | null): void; focus(): void; destroy(): void; setLang(lang: 'js' | 'pine'): void }
export function createEditor(host: HTMLElement, doc: string, onChange: (code: string) => void, onRun: () => void): Editor {
  const lock = new Compartment(); const langC = new Compartment();
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc,
      extensions: [lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(), highlightActiveLine(), lintGutter(), syntaxLint, errField,
        autocompletion({ override: [apiCompletion] }), langC.of(javascript()), syntaxHighlighting(style), theme, lock.of([]),
        keymap.of([{ key: 'Mod-Enter', run: () => { onRun(); return true; } }, ...completionKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.state.doc.toString()); })],
    }),
  });
  return {
    get: () => view.state.doc.toString(),
    set: (code) => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code }, effects: setErr.of(null) }); },
    markError: (line) => view.dispatch({ effects: setErr.of(line) }),
    focus: () => view.focus(), destroy: () => view.destroy(),
    setLang: (lang) => { pineMode = lang === 'pine'; view.dispatch({ effects: langC.reconfigure(lang === 'pine' ? pineLanguage : javascript()) }); },
  };
}
