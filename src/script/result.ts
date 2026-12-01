/** Converte o resultado de um script no formato do painel de estratégias (resumo, operações) e do desenho no gráfico, que são os das estratégias nativas. Puro. */
import type { StrategyResult } from '../strategies/service.ts';
import type { ChartBg, ChartLabel, ChartLine } from '../strategies/types.ts';
import type { ScriptBar } from './engine.ts';
import type { ScriptResult } from './run.ts';
import { summarize } from '../strategies/summary.ts';

export interface ScriptMeta { instrument: string; timeframe: string; ticker: string; tick: number; complete: boolean; requested: number | 'max' }
const price = (x: number): number => Number(x.toPrecision(14));
/** Uma linha por troço de cor (o desenho das estratégias usa uma cor por linha); cada troço começa no último ponto do anterior, para não haver intervalos. */
export function colorRuns(p: ScriptResult['plots'][number]): ChartLine[] {
  if (!p.colors) return [{ id: p.id, name: p.title, color: p.color, width: p.width, show: null, points: p.points }];
  const out: ChartLine[] = []; let start = 0;
  for (let i = 1; i <= p.points.length; i++) {
    if (i === p.points.length || p.colors[i] !== p.colors[start]) {
      const pts = p.points.slice(Math.max(0, start === 0 ? 0 : start - 1), i); out.push({ id: `${p.id}_${out.length}`, name: p.title, color: p.colors[start]!, width: p.width, show: null, points: pts }); start = i;
    }
  }
  return out;
}
const downsample = <T>(a: T[], max: number): T[] => { if (a.length <= max) return a; const out: T[] = []; const k = (a.length - 1) / (max - 1); for (let i = 0; i < max; i++) out.push(a[Math.round(i * k)]!); return out; };

/** Formato do painel e do desenho; um indicador (sem `strategy({...})`) fica sem operações (resumo vazio). `null` sem velas. */
export function toStrategyResult(r: ScriptResult, bars: readonly ScriptBar[], m: ScriptMeta, now = Date.now()): StrategyResult | null {
  if (bars.length === 0) return null;
  const s = r.strategy ?? { initialCapital: 10000, trades: [], equity: [], commissionsPaid: 0, summary: summarize([], [], 10000, 0, 0, bars[0]!.o, bars.at(-1)!.c), open: null, pending: { entries: [], closes: [] }, rejections: [] };
  const first = bars[0]!; const last = bars[Math.min(bars.length, Math.max(1, s.equity.length)) - 1]!;
  const lines: ChartLine[] = [
    ...r.plots.filter((p) => p.pane === 'price').flatMap(colorRuns),
    ...r.hlines.filter((h) => h.pane === 'price').map((h, i): ChartLine => ({ id: `h${i}`, name: h.title, color: h.color, width: 1, show: null, points: bars.map((b): [number, number] => [b.t, h.price]) })),
  ];
  const labels: ChartLabel[] = r.labels.map((l) => ({ ...l, show: null }));
  const background: ChartBg[] = r.background.map((g) => ({ ...g, show: null }));
  const buy = s.pending.entries.find((e) => e.dir === 'long'); const sellEntry = s.pending.entries.find((e) => e.dir === 'short'); const closeLabel = s.pending.closes[0];
  return {
    strategy: { id: 'script', name: r.name, version: 'script' }, instrument: m.instrument, timeframe: m.timeframe, ticker: m.ticker, period: m.timeframe, tick: m.tick, meta: `${r.bars} velas · ${r.ms} ms`,
    range: { from: first.t, to: last.t, bars: bars.length, requested: m.requested, complete: m.complete },
    params: {}, view: {}, summary: s.summary,
    trades: s.trades.map((t) => ({ ...t, exitReason: t.exitComment })),
    open: s.open ? { entryT: s.open.entryT, entryPrice: s.open.entryPrice, entryComment: s.open.entryComment, qty: s.open.qty, unrealized: s.open.unrealized, stop: null } : null,
    labels, lines, background,
    equity: downsample(s.equity.map((e, i): [number, number] => [bars[i]!.t, price(e)]), 1500),
    pending: {
      buy: buy ? { label: buy.label, qty: buy.qty, cash: buy.qty * last.c, message: null } : null,
      sell: sellEntry ? { label: sellEntry.label, message: null } : closeLabel !== undefined ? { label: closeLabel, message: null } : null, stop: null,
    },
    indicators: [], last: { t: last.t, position: s.open ? (s.open.dir === 'long' ? s.open.qty : -s.open.qty) : 0 },
    warnings: [], notes: [...r.notes, ...(s.rejections.length ? [`${s.rejections.length} ordem(ns) recusada(s) (sem saldo ou quantidade nula).`] : [])], computedAt: now,
  };
}
