/**
 * Serviço das estratégias: reúne as velas FECHADAS do instrumento (e do instrumento de contexto, se a estratégia o pedir) e corre o backtest sobre todo o
 * histórico pedido (só leitura: nada é enviado). O resultado inclui as operações, o desempenho, as marcas do Pine (etiquetas, linhas, fundos) e as ordens pendentes.
 */
import { BadRequestError } from '../errors.ts';
import { CandleStore } from '../candle-store.ts';
import type { MarketDataService } from '../market-data-service.ts';
import { tfSeconds } from '../indicators/obfvg/mtf.ts';
import type { Trade } from './broker.ts';
import { glRunner } from './galaxylevel-r24/runner.ts';
import { pineTimeframe } from './pine-timeframe.ts';
import { obsRunner } from './obfvg-saidas/runner.ts';
import { summarize, type Summary } from './summary.ts';
import type { ChartBg, ChartLabel, ChartLine, IndicatorValue, PendingOrders, StrategyRunner } from './types.ts';

export type { PendingOrders } from './types.ts';
export type History = number | 'max';
export interface StrategyQuery { strategy: string; instrument: string; timeframe: string; history: History; params?: Record<string, unknown> }

export interface TradeOut extends Trade { exitReason: string }
export interface StrategyResult {
  strategy: { id: string; name: string; version: string }; instrument: string; timeframe: string; ticker: string; period: string; tick: number; meta: string;
  range: { from: number; to: number; bars: number; requested: History; complete: boolean };
  params: Record<string, unknown>; view: Record<string, any>;
  summary: Summary; trades: TradeOut[];
  open: { entryT: number; entryPrice: number; entryComment: string; qty: number; unrealized: number; stop: number | null } | null;
  /** Desenho do Pine: cada item diz que parâmetro de vista o liga (`show`). */
  labels: ChartLabel[]; lines: ChartLine[]; background: ChartBg[];
  /** Equity ao fecho (reduzida a ≤ 1500 pontos para o gráfico; o resumo usa todas as velas). */
  equity: Array<[number, number]>;
  pending: PendingOrders; indicators: IndicatorValue[]; last: { t: number; position: number };
  /** Avisos da tabela do Pine (só se mostram com o interruptor «Show Avisos», se existir). */
  warnings: string[]; notes: string[]; computedAt: number;
}

export const RUNNERS: Readonly<Record<string, StrategyRunner>> = { [glRunner.def.id]: glRunner, [obsRunner.def.id]: obsRunner };

const downsample = <T>(a: T[], max: number): T[] => { if (a.length <= max) return a; const out: T[] = []; const k = (a.length - 1) / (max - 1); for (let i = 0; i < max; i++) out.push(a[Math.round(i * k)]!); return out; };
const price = (x: number): number => Number(x.toPrecision(14));

interface Built { result: StrategyResult; csv: { columns: Array<[string, string]>; rows: Array<Record<string, number>> } }

export class StrategyService {
  private readonly store: CandleStore;
  private readonly results = new Map<string, { at: number; value: Promise<Built> }>();
  constructor(private readonly svc: Pick<MarketDataService, 'candles' | 'instrument' | 'registry'>, private readonly now: () => number = Date.now) { this.store = new CandleStore(svc, now); }

  async compute(q: StrategyQuery): Promise<StrategyResult> { return (await this.run(q)).result; }
  /** As séries da janela de dados do Pine (um nome por `plot`), por vela: serve para comparar com o export do TradingView. */
  async barsCsv(q: StrategyQuery): Promise<string> {
    const { csv } = await this.run(q);
    const head = ['time', ...csv.columns.map(([n]) => n)];
    const lines = csv.rows.map((r) => [Math.floor(r['t']! / 1000), ...csv.columns.map(([, k]) => { const v = r[k]!; return v === undefined || Number.isNaN(v) ? '' : String(v); })].join(','));
    return [head.join(','), ...lines].join('\n') + '\n';
  }

  private run(q: StrategyQuery): Promise<Built> {
    const runner = RUNNERS[q.strategy];
    if (!runner) throw new BadRequestError(`Estratégia desconhecida: ${q.strategy} (disponíveis: ${Object.keys(RUNNERS).join(', ')})`);
    const all = runner.def.normalize(q.params ?? {}, 'strict');
    const { compute, view } = runner.split(all);
    const key = `${q.strategy}|${q.instrument}|${q.timeframe}|${q.history}|${JSON.stringify(Object.keys(compute).sort().map((k) => [k, compute[k]]))}|${JSON.stringify(view)}`;
    const hit = this.results.get(key);
    if (hit && this.now() - hit.at < 15_000) return hit.value;
    const value = this.build(q, runner, all, compute, view);
    this.results.set(key, { at: this.now(), value });
    value.catch(() => this.results.delete(key));
    if (this.results.size > 12) this.results.delete(this.results.keys().next().value!);
    return value;
  }

  private async build(q: StrategyQuery, runner: StrategyRunner, all: Record<string, unknown>, compute: Record<string, unknown>, view: Record<string, unknown>): Promise<Built> {
    const inst = await this.svc.instrument(q.instrument);
    const ex = this.svc.registry.forInstrument(inst);
    const tf = q.timeframe; const chartSec = tfSeconds(tf);
    if (!Number.isFinite(chartSec) || !ex.timeframes.includes(tf)) throw new BadRequestError(`Timeframe não suportado por ${inst.exchange}: ${tf}`);
    if (!(q.history === 'max' || (Number.isInteger(q.history) && q.history >= 300 && q.history <= 1_000_000))) throw new BadRequestError('history tem de ser um inteiro entre 300 e 1 000 000, ou «max»');
    const tick = ex.priceTick(inst.symbol);
    if (tick === null) throw new BadRequestError(`O tick de preço de ${inst.symbol} em ${inst.exchange} é desconhecido: a estratégia precisa dele para a derrapagem (syminfo.mintick).`);
    const notes: string[] = [];
    const want = q.history === 'max' ? Infinity : q.history + 1;
    const raw = await this.store.series(q.instrument, tf, { bars: want });
    const closed = raw.filter((k) => k.closed);
    const bars = q.history === 'max' ? closed : closed.slice(-q.history);
    if (bars.length < 100) throw new BadRequestError(`Poucas velas fechadas (${bars.length}) para correr a estratégia`);
    const exhausted = this.store.exhausted(q.instrument, tf);
    const complete = q.history === 'max' ? exhausted : exhausted && closed.length <= q.history;
    if (!complete) notes.push('Histórico parcial: a estratégia começa na 1.ª vela carregada (indicadores e conta do zero), por isso as operações e os totais diferem dos de um histórico completo, que é o que o TradingView usa.');

    // contexto (por exemplo o BTC): mesmo timeframe, histórico completo para os indicadores do contexto
    let context: Array<{ t: number; o: number; h: number; l: number; c: number; v: number }> | null = null;
    const need = runner.context?.(compute, tf) ?? null;
    if (need) {
      try {
        const cinst = await this.svc.instrument(need.instrument);
        if (!this.svc.registry.forInstrument(cinst).timeframes.includes(tf)) throw new BadRequestError(`O instrumento de contexto ${need.instrument} não tem velas de ${tf}.`);
        context = (await this.store.series(need.instrument, tf, { untilTs: 0 })).filter((k) => k.closed);
      } catch (err) { if (err instanceof BadRequestError) throw err; throw new BadRequestError(`Instrumento de contexto desconhecido: ${need.instrument}`); }
    }

    // séries de outros timeframes do mesmo instrumento (p. ex. o timeframe superior do filtro HTF)
    const series: Record<string, Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>> = {};
    if (runner.prepare) {
      const plan = runner.prepare(compute, tf, ex.timeframes); notes.push(...plan.notes);
      for (const need of plan.series) {
        if (!ex.timeframes.includes(need.tf)) { if (!need.optional) throw new BadRequestError(`A exchange não tem velas de ${need.tf}.`); continue; }
        series[need.key] = await this.store.series(q.instrument, need.tf, need.mode === 'all' ? { untilTs: 0 } : { untilTs: bars[0]!.t });
      }
    }
    const ticker = `${inst.base}${inst.quote}${inst.marketType === 'swap' ? '.P' : ''}`;
    const out = runner.run({ bars, params: { ...all }, tick, amountStep: ex.amountStep(inst.symbol), tf, ticker, context, series });
    notes.push(...(out.notes ?? []));
    const b = out.broker; const last = bars.at(-1)!;
    const openProfit = b.openProfit(last.c);
    const summary = summarize(b.trades, out.equity, out.initialCapital ?? (all['initialCapital'] as number) ?? 10000, b.commissionsPaid, openProfit, bars[0]!.o, last.c);
    const trades: TradeOut[] = b.trades.map((t) => ({ ...t, exitReason: out.exitReasons[t.exitComment] ?? t.exitComment }));
    const oe = b.openEntry; const open = oe ? { entryT: oe.t, entryPrice: oe.price, entryComment: oe.comment, qty: b.positionSize, unrealized: openProfit, stop: b.hasStop ? b.stopPrice : null } : null;
    const result: StrategyResult = {
      strategy: { id: runner.def.id, name: runner.def.name, version: runner.def.version }, instrument: q.instrument, timeframe: tf, ticker, period: pineTimeframe(tf), tick, meta: out.meta,
      range: { from: bars[0]!.t, to: last.t, bars: bars.length, requested: q.history, complete },
      params: all, view, summary, trades, open, labels: out.labels, lines: out.lines, background: out.background,
      equity: downsample(out.equity.map((e, i): [number, number] => [bars[i]!.t, price(e)]), 1500),
      pending: out.pending, indicators: out.indicators, last: { t: last.t, position: b.positionSize },
      warnings: out.warnings, notes, computedAt: this.now(),
    };
    return { result, csv: { columns: out.csvColumns, rows: out.rows } };
  }
}
