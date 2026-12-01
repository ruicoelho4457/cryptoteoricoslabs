/**
 * Serviço do OB/FVG: reúne as velas (gráfico, timeframe inferior e superior) e corre o motor sobre TODO o histórico pedido.
 * O Pine usa `request.security_lower_tf` (delta do CVD) e `request.security` (filtro HTF): aqui são velas da própria exchange.
 */
import { BadRequestError } from '../../errors.ts';
import { CandleStore } from '../../candle-store.ts';
import type { MarketDataService } from '../../market-data-service.ts';
import { ObFvgEngine, type BarRec, type Kline, type SignalRec } from './engine.ts';
import { ST_COLUMNS } from './columns.ts';
import { OBFVG_VERSION, computeKey, obfvgDef, splitParams, type ObFvgViewParams } from './def.ts';
import type { LotEvent } from './lots.ts';
import { buildHtf, groupLtf, htfFor, ltfFor, tfSeconds } from './mtf.ts';
import type { ObFvgParams } from './params.ts';
import { panelSnapshot, type PanelSnapshot } from './snapshot.ts';

export const MAX_HISTORY_DEFAULT = 5000;
export type History = number | 'max';
export interface ObFvgQuery { instrument: string; timeframe: string; history: History; params?: Record<string, unknown> }

export interface ZoneOut { family: 'ob' | 'fvg' | 'rjb' | 'bos'; dir: 1 | -1; top: number; bottom: number; from: number; to: number; touched: number | null; born: number }
export interface SignalOut extends Omit<SignalRec, 'source'> { source: string; outcomeA: 'W' | 'L' | 'U' | 'X' | 'open'; outcomeB: 'W' | 'L' | 'U' | 'X' | 'NF' | 'open' | null }
export interface ObFvgResult {
  instrument: string; timeframe: string; version: string; tick: number;
  range: { from: number; to: number; bars: number; requested: History; complete: boolean };
  mtf: { ltf: string | null; ltfBars: number; htf: string | null; htfBars: number };
  params: Record<string, unknown>; view: ObFvgViewParams;
  signals: SignalOut[]; zones: ZoneOut[]; marks: LotEvent[];
  regime: Array<{ from: number; to: number; regime: 1 | -1 }>;
  panel: PanelSnapshot; notes: string[]; computedAt: number;
}

const OUT = ['open', 'W', 'L', 'U', 'X', 'NF'] as const;
const SRC = ['', 'rompimento', 'clímax', 'clímax cfm', 'topo · rejeição', 'topo · quebra', 'topo estrutural · quebra', 'topo estrutural · LH'];

export class ObFvgService {
  private readonly store: CandleStore;
  private readonly results = new Map<string, { at: number; value: Promise<{ result: ObFvgResult; recs: BarRec[] }> }>();
  constructor(private readonly svc: Pick<MarketDataService, 'candles' | 'instrument' | 'registry'>, private readonly now: () => number = Date.now) { this.store = new CandleStore(svc, now); }

  async compute(q: ObFvgQuery): Promise<ObFvgResult> { return (await this.run(q)).result; }
  async barsCsv(q: ObFvgQuery): Promise<string> {
    const { recs } = await this.run(q);
    const head = ['time', ...ST_COLUMNS.map(([c]) => c)];
    const lines = recs.map((r) => [Math.floor(r.t / 1000), ...ST_COLUMNS.map(([, k]) => { const v = r[k]; return v === undefined || Number.isNaN(v) ? '' : String(v); })].join(','));
    return [head.join(','), ...lines].join('\n') + '\n';
  }

  private run(q: ObFvgQuery): Promise<{ result: ObFvgResult; recs: BarRec[] }> {
    const all = obfvgDef.normalize(q.params ?? {}, 'strict');
    const { compute } = splitParams(all);
    const key = `${q.instrument}|${q.timeframe}|${q.history}|${computeKey(compute)}|${JSON.stringify(splitParams(all).view)}`;
    const hit = this.results.get(key);
    if (hit && this.now() - hit.at < 15_000) return hit.value;
    const value = this.build(q, all);
    this.results.set(key, { at: this.now(), value });
    value.catch(() => this.results.delete(key));
    if (this.results.size > 12) this.results.delete(this.results.keys().next().value!);
    return value;
  }

  private async build(q: ObFvgQuery, all: Record<string, unknown>): Promise<{ result: ObFvgResult; recs: BarRec[] }> {
    const { compute, view } = splitParams(all); const p: ObFvgParams = compute;
    const inst = await this.svc.instrument(q.instrument);
    const ex = this.svc.registry.forInstrument(inst);
    const tf = q.timeframe; const chartSec = tfSeconds(tf);
    if (!Number.isFinite(chartSec) || !ex.timeframes.includes(tf)) throw new BadRequestError(`Timeframe não suportado por ${inst.exchange}: ${tf}`);
    if (!(q.history === 'max' || (Number.isInteger(q.history) && q.history >= 300 && q.history <= 1_000_000))) throw new BadRequestError('history tem de ser um inteiro entre 300 e 1 000 000, ou «max»');
    const tick = ex.priceTick(inst.symbol);
    if (tick === null) throw new BadRequestError(`O tick de preço de ${inst.symbol} em ${inst.exchange} é desconhecido: o OB/FVG precisa dele para os níveis (syminfo.mintick).`);
    const notes: string[] = [];

    // vela do gráfico: só as FECHADAS (o Pine decide tudo em `barstate.isconfirmed`)
    const want = q.history === 'max' ? Infinity : q.history + 1;
    const raw = await this.store.series(q.instrument, tf, { bars: want });
    const closed = raw.filter((k) => k.closed);
    const bars = q.history === 'max' ? closed : closed.slice(-q.history);
    if (bars.length < 100) throw new BadRequestError(`Poucas velas fechadas (${bars.length}) para calcular o OB/FVG`);
    const exhausted = this.store.exhausted(q.instrument, tf);
    const complete = q.history === 'max' ? exhausted : exhausted && closed.length <= q.history;
    if (!complete) notes.push('Histórico parcial: o estado do motor (zonas, regime, contadores) começa na 1.ª vela carregada, por isso os totais da estatística e da carteira diferem dos de um histórico completo (o TradingView usa todo o histórico do gráfico).');

    // timeframe inferior (delta do CVD)
    let ltfTf = p.useLTFDelta ? ltfFor(p.ltfMode, tf) : null;
    let ltfBars: Kline[] = [];
    if (ltfTf && chartSec >= 180 && ltfTf !== tf) {
      if (!ex.timeframes.includes(ltfTf)) { notes.push(`A exchange não tem velas de ${ltfTf}: o delta do CVD usa a aproximação geométrica (sem o timeframe inferior).`); ltfTf = null; }
      else ltfBars = await this.store.series(q.instrument, ltfTf, { untilTs: bars[0]!.t });
    } else ltfTf = null;

    // timeframe superior (filtro HTF)
    let htfTf: string | null = null; let htfBars: Kline[] = [];
    if (p.useHTF) {
      htfTf = htfFor(p.htfMode, p.htfManual, tf);
      if (!(tfSeconds(htfTf) > chartSec)) throw new BadRequestError('O filtro HTF exige um timeframe estritamente superior ao do gráfico: escolhe outro ou desliga o filtro HTF.');
      if (!ex.timeframes.includes(htfTf)) throw new BadRequestError(`A exchange não tem velas de ${htfTf} para o filtro HTF.`);
      htfBars = await this.store.series(q.instrument, htfTf, { untilTs: 0 });
    }

    const eng = new ObFvgEngine(p, chartSec, tick, htfTf ? tfSeconds(htfTf) : NaN);
    const ltfByT = groupLtf(bars, ltfBars, chartSec * 1000);
    const htfAt = htfTf ? buildHtf(htfBars, tfSeconds(htfTf) * 1000, p) : () => undefined;
    for (const k of bars) eng.step(k, ltfByT.get(k.t), htfAt(k.t));

    const lastT = bars.at(-1)!.t; const barMs = chartSec * 1000;
    const timeOf = (i: number): number => (i < 0 ? bars[0]!.t + i * barMs : i < bars.length ? bars[i]!.t : lastT + (i - bars.length + 1) * barMs);
    const zones: ZoneOut[] = eng.zones.all.map((z) => ({ family: z.family, dir: z.direction, top: z.top, bottom: z.bottom, from: timeOf(z.left), to: timeOf(z.right), born: timeOf(z.born), touched: Number.isNaN(z.touched) ? null : timeOf(z.touched) }));
    const signals: SignalOut[] = eng.signals.map((s) => {
      const o = eng.measure.outcomes.get(s.t);
      return { ...s, source: SRC[s.source] ?? '', outcomeA: OUT[o?.[0] ?? 0] as SignalOut['outcomeA'], outcomeB: o === undefined ? (eng.measure.orders.some((x) => x.id === s.t && x.kind === 3) ? 'open' : null) : (OUT[o[3] ?? 0] === 'open' ? (eng.measure.orders.some((x) => x.id === s.t && x.kind === 3) ? 'open' : null) : (OUT[o[3]!] as SignalOut['outcomeB'])) };
    });
    const regime: ObFvgResult['regime'] = [];
    for (const r of eng.recs) {
      const g = r['regime'] as 1 | -1 | 0;
      const cur = regime.at(-1);
      if (g === 0) continue;
      if (cur && cur.regime === g && cur.to === r.t - barMs) cur.to = r.t; else regime.push({ from: r.t, to: r.t, regime: g });
    }
    const result: ObFvgResult = {
      instrument: q.instrument, timeframe: tf, version: OBFVG_VERSION, tick,
      range: { from: bars[0]!.t, to: lastT, bars: bars.length, requested: q.history, complete },
      mtf: { ltf: ltfTf, ltfBars: ltfBars.length, htf: htfTf, htfBars: htfBars.length },
      params: all, view, signals, zones, marks: eng.lots.events, regime, panel: panelSnapshot(eng, htfTf ?? '—'), notes, computedAt: this.now(),
    };
    return { result, recs: eng.recs };
  }
}
