/** Executa um script do utilizador sobre velas fechadas e devolve o desenho, as operações e o desempenho. Puro (sem rede nem DOM): corre num Worker no browser e nos testes. */
import { Runtime, dynSeries, setActiveRuntime, activeRuntime, unwrap, type BgOut, type HlineOut, type InputDecl, type LabelOut, type PlotOut, type ScriptBar } from './engine.ts';
import { pineApi, pineTf } from './pine-api.ts';
import { PineError, transpilePine } from './pine.ts';
import type { Trade } from '../strategies/broker.ts';
import { summarize, type Summary } from '../strategies/summary.ts';

export interface RunRequest {
  code: string; bars: ScriptBar[]; values?: Record<string, unknown>; tick: number; amountStep: number | null; maxMs?: number;
  /** `pine` = Pine Script (v5/v6), transpilado; por omissão JavaScript. */
  lang?: 'js' | 'pine';
  /** Velas de outros timeframes/ativos para `request.security`, por `símbolo|timeframe` (símbolo vazio = o do gráfico). */
  extra?: Record<string, ScriptBar[]>;
  /** Dados do gráfico para `syminfo.*` e `timeframe.*`. */
  meta?: { ticker: string; tickerId: string; tf: string };
}
export interface StrategyOut {
  initialCapital: number; trades: Trade[]; equity: number[]; commissionsPaid: number; summary: Summary;
  open: { entryT: number; entryPrice: number; entryComment: string; qty: number; unrealized: number; dir: 'long' | 'short' } | null;
  pending: { entries: Array<{ dir: 'long' | 'short'; label: string; qty: number }>; closes: string[] };
  rejections: Array<{ t: number; reason: string }>;
}
export interface ScriptResult {
  kind: 'indicator' | 'strategy'; name: string; overlay: boolean;
  error: { message: string; line: number | null; bar: number | null } | null;
  inputs: InputDecl[]; plots: PlotOut[]; labels: LabelOut[]; background: BgOut[]; hlines: HlineOut[];
  logs: string[]; notes: string[]; strategy: StrategyOut | null; bars: number; ms: number;
  /** Velas de outros timeframes/ativos de que o script precisa (`request.security`) e que não foram dadas: o painel vai buscá-las e volta a correr. */
  needs: Array<{ symbol: string | null; tf: string }>;
}

/** Nomes escondidos do código do utilizador (o Worker apaga-os também do âmbito global). */
const HIDDEN = ['self', 'globalThis', 'window', 'document', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'postMessage', 'indexedDB', 'localStorage', 'sessionStorage', 'navigator', 'location', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'WebAssembly'];

/** Tudo o que o código do utilizador (JavaScript ou Pine transpilado) vê: séries, funções, e os auxiliares do Pine. Cada Runtime (o do gráfico e os de `request.security`) tem o seu. */
const DYN = { open: dynSeries('open'), high: dynSeries('high'), low: dynSeries('low'), close: dynSeries('close'), volume: dynSeries('volume'), time: dynSeries('time'), bar_index: dynSeries('bar_index'), hl2: dynSeries('hl2'), hlc3: dynSeries('hlc3'), ohlc4: dynSeries('ohlc4'), hlcc4: dynSeries('hlcc4'), time_close: dynSeries('time_close') };
function mkEnv(rt: Runtime): Record<string, unknown> {
  const strategyFn = Object.defineProperties((o?: Parameters<typeof rt.declareStrategy>[0]) => rt.declareStrategy(o), Object.getOwnPropertyDescriptors(rt.strategyObject()));
  const env: Record<string, unknown> = {
    ...DYN, input: rt.inputApi, plot: rt.plot, plotshape: rt.plotshape, bgcolor: rt.bgcolor, hline: rt.hline, log: rt.log, indicator: rt.indicator, strategy: strategyFn, ta: rt.ta, color: rt.colorApi, series: rt.series,
    na: (x: unknown) => Number.isNaN(Number(x)), nz: (x: unknown, d = 0) => (Number.isNaN(Number(x)) ? d : Number(x)),
    security: (symbol: string | null, tf: string, fn: (e: Record<string, unknown>) => unknown) => rt.security(symbol === undefined || symbol === '' ? null : symbol, pineTf(tf), fn),
  };
  const api = pineApi(rt, env);
  const symOf = (symbol: unknown): string | null => (symbol === undefined || symbol === '' || symbol === rt.meta.tickerId ? null : String(symbol));
  rt.h = {
    b: (id, name, pos, named) => { rt.site = id; try { return api.call(name, pos, named); } finally { rt.site = null; } },
    k: (name) => api.konst(name),
    cell: (id) => { rt.site = id; return rt.cell(); }, v: (id, init) => { rt.site = id; return rt.varCell(init); },
    f: (k, fn, ...a) => { const prev = rt.frame; rt.frame = prev * 1000 + k; try { return fn(...a); } finally { rt.frame = prev; } },
    sec: (id, symbol, tf, fn) => { rt.site = id; return rt.security(symOf(symbol), pineTf(String(tf)), fn); },
    ltf: (id, symbol, tf, fn) => { rt.site = id; return rt.securityLtf(symOf(symbol), pineTf(String(tf)), fn); },
  };
  // as funções do ambiente despacham para o Runtime ativo (assim uma função do utilizador chamada dentro de request.security usa o Runtime dessa expressão)
  Object.assign(env, {
    _b: (id: number, name: string, pos: unknown[], named?: Record<string, unknown>) => activeRuntime().h.b(id, name, pos, named), _k: (name: string) => activeRuntime().h.k(name), _u: unwrap,
    _cell: (id: number) => activeRuntime().h.cell(id), _var: (id: number, init: () => unknown) => activeRuntime().h.v(id, init), _f: (k: number, fn: (...a: unknown[]) => unknown, ...a: unknown[]) => activeRuntime().h.f(k, fn, ...a),
    _sec: (id: number, sym: unknown, tf: unknown, fn: (e: Record<string, unknown>) => unknown) => activeRuntime().h.sec(id, sym, tf, fn), _ltf: (id: number, sym: unknown, tf: unknown, fn: (e: Record<string, unknown>) => unknown) => activeRuntime().h.ltf(id, sym, tf, fn),
  });
  return env;
}
let KNOWN: ((n: string) => boolean) | null = null;
const isBuiltin = (n: string): boolean => { if (!KNOWN) { const r = new Runtime([], {}, 0.01, null); KNOWN = pineApi(r, {}).has; } return KNOWN(n); };

/** Linha (1-based, relativa ao código do utilizador) de um erro de execução, lida da pilha; `null` se não houver. */
function lineOf(err: unknown): number | null {
  const st = (err as { stack?: string })?.stack; if (typeof st !== 'string') return null;
  const m = /<anonymous>:(\d+):(\d+)/.exec(st) ?? /eval at .*?:(\d+):(\d+)\)/.exec(st); if (!m) return null;
  const l = Number(m[1]) - 2;   // a função gerada ocupa 2 linhas antes do código
  return l >= 1 ? l : null;
}

export function runScript(req: RunRequest): ScriptResult {
  const t0 = Date.now(); const bars = req.bars; const n = bars.length; const pine = req.lang === 'pine';
  const rt = new Runtime(bars, req.values ?? {}, req.tick, req.amountStep);
  rt.meta = { ticker: req.meta?.ticker ?? 'SCRIPT', tickerId: req.meta?.tickerId ?? '', tf: req.meta?.tf ?? '1d', mintick: req.tick };
  rt.mkEnv = mkEnv; rt.provider = (sym, tf) => req.extra?.[`${sym ?? ''}|${tf}`] ?? null;
  const out = (error: ScriptResult['error'], strategy: StrategyOut | null): ScriptResult => ({
    kind: rt.kind, name: rt.name, overlay: rt.overlay, error, inputs: [...rt.decls.values()], plots: [...rt.plots.values()].map((p) => (p.colors && p.colors.every((c) => c === p.colors![0]) ? { ...p, color: p.colors[0]!, colors: undefined } : p)), labels: rt.labels, background: rt.bg, hlines: rt.hlines,
    logs: rt.logs, notes: rt.notes, strategy, bars: n, ms: Date.now() - t0, needs: rt.needs,
  });
  let code = req.code;
  if (pine) { try { code = transpilePine(req.code, isBuiltin); } catch (err) { if (err instanceof PineError) return out({ message: err.message, line: err.line, bar: null }, null); return out({ message: (err as Error).message, line: null, bar: null }, null); } }
  const env = mkEnv(rt); const names = Object.keys(env); setActiveRuntime(rt);
  if (pine) rt.inSetup = false;
  let onBar: (() => void) | null;
  try {
    const fn = new Function(...names, ...HIDDEN, `"use strict";${code}\n;return typeof onBar === 'function' ? onBar : null;`);
    onBar = fn(...names.map((k) => env[k]), ...HIDDEN.map(() => undefined)) as (() => void) | null;
  } catch (err) { return out({ message: (err as Error).message, line: lineOf(err), bar: null }, null); }
  if (!onBar) return out({ message: 'O script tem de definir function onBar() { ... }: corre uma vez por vela.', line: null, bar: null }, null);
  try { rt.makeBroker(); } catch (err) { return out({ message: (err as Error).message, line: null, bar: null }, null); }
  rt.inSetup = false;
  const equity: number[] = []; const maxMs = req.maxMs ?? 20_000; let calls0 = -1; let warned = false;
  for (let i = 0; i < n; i++) {
    if ((i & 255) === 0 && Date.now() - t0 > maxMs) return out({ message: `O script demorou mais de ${Math.round(maxMs / 1000)} s e foi interrompido (vela ${i} de ${n}).`, line: null, bar: i }, makeStrategy(rt, equity, bars));
    const b = bars[i]!; rt.begin(i); rt.broker?.processBar(b);
    try { onBar(); } catch (err) { return out({ message: (err as Error).message, line: lineOf(err), bar: i }, makeStrategy(rt, equity, bars)); }
    if (!pine) { if (calls0 < 0) calls0 = rt.callCount; else if (!warned && rt.callCount !== calls0) { warned = true; rt.notes.push('O número de chamadas a ta.*, plot ou series variou entre velas (chamadas dentro de um if?). O estado desses cálculos pode ficar desalinhado: chama-os sempre e usa o resultado dentro do if.'); } }
    if (rt.broker) { rt.broker.lastClose = b.c; equity.push(rt.broker.equity(b.c)); }
  }
  return out(null, makeStrategy(rt, equity, bars));
}

function makeStrategy(rt: Runtime, equity: number[], bars: ScriptBar[]): StrategyOut | null {
  const b = rt.broker; if (!b) return null;
  const last = bars[Math.max(0, Math.min(bars.length - 1, equity.length - 1))]!; const first = bars[0]!;
  const op = b.openProfit(last.c); const oe = b.openEntry;
  const entries = b.pendingEntries.map((e) => ({ dir: e.dir, label: e.comment, qty: b.qtyFor(e.qty, last.c) }));
  return {
    initialCapital: b.cfg.initialCapital, trades: b.trades, equity, commissionsPaid: b.commissionsPaid, summary: summarize(b.trades, equity, b.cfg.initialCapital, b.commissionsPaid, op, first.o, last.c),
    open: oe ? { entryT: oe.t, entryPrice: oe.price, entryComment: oe.comment, qty: Math.abs(b.positionSize), unrealized: op, dir: oe.dir } : null,
    pending: { entries, closes: b.pendingCloses.map((c) => c.comment) }, rejections: b.rejections,
  };
}
