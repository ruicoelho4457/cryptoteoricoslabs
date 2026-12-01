/** Séries de outros timeframes que o motor OB/FVG pede (delta do CVD no timeframe inferior; filtro HTF) e a construção do motor sobre elas. */
import { BadRequestError } from '../../errors.ts';
import { ObFvgEngine, type Kline } from '../../indicators/obfvg/engine.ts';
import type { LotsPool } from '../../indicators/obfvg/lots.ts';
import { buildHtf, groupLtf, htfFor, ltfFor, tfSeconds } from '../../indicators/obfvg/mtf.ts';
import type { ObFvgParams } from '../../indicators/obfvg/params.ts';
import type { SeriesNeed } from '../types.ts';

export interface MtfPlan { series: SeriesNeed[]; notes: string[]; ltfTf: string | null; htfTf: string | null }

/** Mesmas regras do serviço do indicador: o timeframe inferior é opcional (sem ele o CVD usa a aproximação geométrica); o superior é obrigatório com o filtro HTF ligado. */
export function mtfPlan(p: ObFvgParams, tf: string, exchangeTimeframes: readonly string[]): MtfPlan {
  const chartSec = tfSeconds(tf); const series: SeriesNeed[] = []; const notes: string[] = [];
  if (!Number.isFinite(chartSec)) throw new BadRequestError(`Timeframe inválido: ${tf}`);
  let ltfTf = p.useLTFDelta ? ltfFor(p.ltfMode, tf) : null;
  if (ltfTf && chartSec >= 180 && ltfTf !== tf) {
    if (!exchangeTimeframes.includes(ltfTf)) { notes.push(`A exchange não tem velas de ${ltfTf}: o delta do CVD usa a aproximação geométrica (sem o timeframe inferior).`); ltfTf = null; }
    else series.push({ key: 'ltf', tf: ltfTf, mode: 'sinceFirst' });
  } else ltfTf = null;
  let htfTf: string | null = null;
  if (p.useHTF) {
    htfTf = htfFor(p.htfMode, p.htfManual, tf);
    if (!(tfSeconds(htfTf) > chartSec)) throw new BadRequestError('O filtro HTF exige um timeframe estritamente superior ao do gráfico: escolhe outro ou desliga o filtro HTF.');
    if (!exchangeTimeframes.includes(htfTf)) throw new BadRequestError(`A exchange não tem velas de ${htfTf} para o filtro HTF.`);
    series.push({ key: 'htf', tf: htfTf, mode: 'all' });
  }
  return { series, notes, ltfTf, htfTf };
}

/** Timeframes que o cálculo usa, sem consultar a exchange (para o cabeçalho). */
export function mtfNames(p: ObFvgParams, tf: string): { ltfTf: string | null; htfTf: string | null } {
  const chartSec = tfSeconds(tf); const l = p.useLTFDelta ? ltfFor(p.ltfMode, tf) : null;
  return { ltfTf: l && chartSec >= 180 && l !== tf ? l : null, htfTf: p.useHTF ? htfFor(p.htfMode, p.htfManual, tf) : null };
}

/** Motor + alimentador por vela (timeframe inferior agrupado, superior em `[1]`) para as velas `bars` do gráfico. */
export function makeFeed(p: ObFvgParams, tf: string, tick: number, bars: readonly Kline[], series: Record<string, Kline[]>, htfTf: string | null, pool: LotsPool | null = null) {
  const chartSec = tfSeconds(tf);
  const eng = new ObFvgEngine(p, chartSec, tick, htfTf ? tfSeconds(htfTf) : NaN, pool);
  const ltfByT = groupLtf(bars, series['ltf'] ?? [], chartSec * 1000);
  const htfAt = htfTf ? buildHtf(series['htf'] ?? [], tfSeconds(htfTf) * 1000, p) : () => undefined;
  return { eng, feed: (k: Kline) => ({ ltf: ltfByT.get(k.t), htf: htfAt(k.t) }) };
}
