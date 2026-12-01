import { BadRequestError } from '../../errors.ts';
import type { ChartLabel, ChartLine, IndicatorValue, PendingOrders, RunInput, RunOutput, StrategyRunner } from '../types.ts';
import { glDef, splitGlParams } from './def.ts';
import { GalaxylevelR24, btcContext, type GlMark } from './engine.ts';
import { GL_DEFAULTS } from './params.ts';

const VENUES: Record<string, string> = { BINANCE: 'binance', BYBIT: 'bybit', OKX: 'okx', KUCOIN: 'kucoin', COINBASE: 'coinbase', KRAKEN: 'kraken', BITGET: 'bitget', HYPERLIQUID: 'hyperliquid' };
/**
 * `input.symbol` do Pine → chave de instrumento da app. Aceita o formato do TradingView («BINANCE:BTCUSDT», «BINANCE:BTCUSDT.P» = perpétuo) ou a chave
 * da app («binance:spot:BTC/USDT»).
 */
export function resolveSymbol(sym: string): string {
  const s = sym.trim();
  if (s.split(':').length === 3) return s;
  const m = /^([A-Za-z]+):([A-Z0-9]+?)(USDT|USDC|BUSD|USD|EUR|BTC|ETH)(\.P)?$/.exec(s);
  const venue = m ? VENUES[m[1]!.toUpperCase()] : undefined;
  if (!m || !venue) throw new BadRequestError(`Símbolo de contexto inválido: «${sym}» (usa BINANCE:BTCUSDT ou binance:spot:BTC/USDT)`);
  const [, , base, quote, perp] = m;
  return perp ? `${venue}:swap:${base}/${quote}:${quote}` : `${venue}:spot:${base}/${quote}`;
}

const TEXT: Record<GlMark, { text: string; below: boolean; color: string; textColor: string; show: string | null }> = {
  buyStar: { text: 'BUY ★', below: true, color: '#00FF88', textColor: '#000000', show: 'showBuy' },
  buyRutura: { text: 'BUY ★★', below: true, color: '#007F85', textColor: '#FFFFFF', show: 'showBuy' },
  holdStar: { text: 'HOLD ★', below: false, color: '#2769AD', textColor: '#FFFFFF', show: null },
  holdRutura: { text: 'HOLD ★★', below: false, color: '#2769AD', textColor: '#FFFFFF', show: null },
  exitStar: { text: 'EXIT ★', below: false, color: '#B8444D', textColor: '#FFFFFF', show: null },
  exitRutura: { text: 'EXIT ★★', below: false, color: '#B8444D', textColor: '#FFFFFF', show: null },
};
const price = (x: number): number => Number(x.toPrecision(14));
const CSV: Array<[string, string]> = [
  ['EMA21', 'ema21'], ['EMA72', 'ema72'], ['EMA200', 'ema200'], ['Preço de entrada executado', 'entryPrice'], ['Velas da posição', 'velasPosicao'],
  ['Score', 'score'], ['Squeeze momentum', 'sqzMom'], ['BBWP', 'bbwp'], ['Fisher', 'fish'], ['RSI', 'rsi'], ['ATR', 'atr14'], ['Volume rápido/lento', 'volRatio'], ['BTC RSI', 'btcRsi'], ['BTC acima da EMA', 'btcUp'],
  ['BUY base (score + fluxo)', 'buyRaw'], ['Candidato ★', 'starQualified'], ['Sinal ★', 'sigS'], ['Sinal ★★', 'r24Breakout'], ['Posição', 'position'], ['Equity', 'equity'],
];

export const glRunner: StrategyRunner = {
  def: glDef,
  split: (all) => splitGlParams(all) as unknown as { compute: Record<string, unknown>; view: Record<string, unknown> },
  context: (compute, tf) => (tf === '1d' ? { instrument: resolveSymbol(String(compute['btcSym'] ?? GL_DEFAULTS.btcSym)) } : null),
  run({ bars, params, tick, amountStep, tf, context }: RunInput): RunOutput {
    const { compute: p } = splitGlParams(params);
    // BTC de contexto: `ta.ema(close, 50)` e `ta.rsi(close, 14)` sobre a série do próprio BTC, lida na vela do mesmo instante
    const btc = btcContext(context ?? []);
    const eng = new GalaxylevelR24(p, tick, amountStep, tf);
    for (const k of bars) eng.step(k, btc.get(k.t));
    const b = eng.broker; const rec = eng.recs.at(-1)!; const last = bars.at(-1)!;

    const labels: ChartLabel[] = eng.marks.map((m) => ({ t: m.t, ...TEXT[m.kind] }));
    const line = (id: string, name: string, color: string, width: number, key: 'ema21' | 'ema72' | 'ema200'): ChartLine => ({ id, name, color, width, show: 'showEmas', points: eng.recs.filter((r) => !Number.isNaN(r[key])).map((r): [number, number] => [r.t, price(r[key])]) });
    const lines: ChartLine[] = [line('ema21', 'EMA21', 'rgba(255,235,59,0.8)', 1, 'ema21'), line('ema72', 'EMA72', '#FF9800', 2, 'ema72'), line('ema200', 'EMA200', 'rgba(120,123,134,0.6)', 1, 'ema200')];
    const indicators: IndicatorValue[] = [
      { label: 'Score', value: rec.score, digits: 1 }, { label: 'RSI', value: rec.rsi, digits: 1 }, { label: 'BTC RSI', value: rec.btcRsi, digits: 1 },
      { label: 'Volume rápido/lento', value: rec.volRatio, digits: 2 }, { label: 'Velas da posição', value: rec.velasPosicao, digits: 0 },
    ];
    const pendingLabel = b.hasPendingEntry ? 'BUY' : '';
    const pending: PendingOrders = {
      buy: b.hasPendingEntry ? { label: pendingLabel, qty: b.pendingEntryQty, cash: b.pendingEntryQty * last.c, message: null } : null,
      sell: b.hasPendingClose ? { label: 'EXIT (saída temporal às 20/40 velas)', message: null } : null, stop: null,
    };
    const warnings: string[] = [];
    if (tf !== '1d') warnings.push('Galaxylevel r24: sinais apenas no diario 1D');
    if (bars.reduce((a, k) => a + (Number.isFinite(k.v) ? k.v : 0), 0) === 0) warnings.push('Símbolo sem volume: divergências CVD/OBV, SC, UT e SPRING não funcionam');
    return {
      broker: b, equity: eng.recs.map((r) => r.equity), labels, lines, background: [], indicators, meta: tf === '1d' ? `BTC de contexto ${p.btcSym}` : 'sem sinais fora do diário (1D)', warnings,
      exitReasons: { 'EXIT ★': 'Saída temporal (BUY ★)', 'EXIT ★★': 'Saída temporal (BUY ★★)' }, pending,
      csvColumns: CSV, rows: eng.recs as unknown as Array<Record<string, number>>,
    };
  },
};
