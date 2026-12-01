/** Velas FECHADAS de um instrumento para os scripts do utilizador (o script corre no browser, num Worker isolado; o servidor só lê dados públicos). */
import { BadRequestError } from '../errors.ts';
import { CandleStore } from '../candle-store.ts';
import type { MarketDataService } from '../market-data-service.ts';

export interface ScriptBarsResult {
  instrument: string; timeframe: string; ticker: string; tick: number; amountStep: number | null;
  /** [t, open, high, low, close, volume] por vela fechada, em ordem. */
  bars: number[][]; complete: boolean;
}
export const MAX_SCRIPT_BARS = 100_000;

export class ScriptBarsService {
  private readonly store: CandleStore;
  constructor(private readonly svc: Pick<MarketDataService, 'candles' | 'instrument' | 'registry'>, now: () => number = Date.now) { this.store = new CandleStore(svc, now); }

  async bars(instrument: string, timeframe: string, history: number | 'max'): Promise<ScriptBarsResult> {
    if (!(history === 'max' || (Number.isInteger(history) && history >= 100 && history <= MAX_SCRIPT_BARS))) throw new BadRequestError(`history tem de ser um inteiro entre 100 e ${MAX_SCRIPT_BARS}, ou «max»`);
    const inst = await this.svc.instrument(instrument); const ex = this.svc.registry.forInstrument(inst);
    if (!ex.timeframes.includes(timeframe)) throw new BadRequestError(`Timeframe não suportado por ${inst.exchange}: ${timeframe}`);
    const tick = ex.priceTick(inst.symbol);
    if (tick === null) throw new BadRequestError(`O tick de preço de ${inst.symbol} em ${inst.exchange} é desconhecido.`);
    const want = history === 'max' ? Math.min(Infinity, MAX_SCRIPT_BARS + 1) : history + 1;
    const raw = await this.store.series(instrument, timeframe, { bars: want });
    const closed = raw.filter((k) => k.closed); const bars = closed.slice(-(history === 'max' ? MAX_SCRIPT_BARS : history));
    if (bars.length < 20) throw new BadRequestError(`Poucas velas fechadas (${bars.length}) para correr um script`);
    const exhausted = this.store.exhausted(instrument, timeframe);
    return { instrument, timeframe, ticker: `${inst.base}${inst.quote}${inst.marketType === 'swap' ? '.P' : ''}`, tick, amountStep: ex.amountStep(inst.symbol), bars: bars.map((k) => [k.t, k.o, k.h, k.l, k.c, k.v]), complete: exhausted && closed.length <= bars.length };
  }
}
