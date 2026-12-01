export interface InstrumentDto { key: string; exchange: string; marketType: 'spot' | 'swap' | 'future'; contractType: string; symbol: string; base: string; quote: string; settle?: string; volumeUnit: 'base' | 'contracts' | 'quote' | 'unknown'; contractSize?: number }
export interface CandleDto { t: number; o: number; h: number; l: number; c: number; v: number; s: 'c' | 'f'; r: boolean; src: string }
export interface CandlesResponse {
  instrument: InstrumentDto; timeframe: string; hasMore: boolean; gaps: Array<{ from: number; to: number; missing: number }>;
  source: { exchange: string; history: string; live: string; marketsSource: 'rest' | 'cache' }; candles: CandleDto[];
}
export interface StatusDto { kind: string; state: string; method: string; since: number; lastDataTs: number | null; attempt: number; detail: string | null; timeframe: string | null; instrument?: string }
export interface TickerRowDto { key: string; symbol: string; base: string; quote: string; marketType: string; last: number | null; changePct: number | null; high: number | null; low: number | null; bid: number | null; ask: number | null; baseVolume: number | null; quoteVolume: number | null; volumeUsd: number | null; ts: number | null }
export interface ExchangeDto { id: string; name: string; enabled: boolean; validated: boolean }
export interface CapEntry { rest: { status: string; method: string | null }; ws: { status: string; method: string | null }; derivativesOnly: boolean; implementation: string; notes?: string }

export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(path, { signal });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${r.status}`);
  return body as T;
}

export const EXCHANGE_NAMES: Record<string, string> = { binance: 'Binance', coinbase: 'Coinbase', kraken: 'Kraken', bybit: 'Bybit', okx: 'OKX', kucoin: 'KuCoin', hyperliquid: 'Hyperliquid', bitget: 'Bitget' };
export const MARKET_LABEL: Record<string, string> = { spot: 'Spot', swap: 'Perpétuos', future: 'Futuros' };
export const MARKET_SHORT: Record<string, string> = { spot: 'Spot', swap: 'Perp', future: 'Fut' };

export interface FlowSupportDto { delta: 'binance-klines' | 'recorded-trades' | null; liquidations: boolean; kind: 'quote' | 'inverse'; unit: string; notes: string[] }
/** Linhas: [t, volume, buy, sell, delta, cvd, liqBuy, liqSell, liqDelta, forming]; null = desconhecido (nunca zero). */
export interface FlowResponse { instrument: string; timeframe: string; unit: string; support: FlowSupportDto; recording: { trades: boolean; liquidations: boolean }; columns: string[]; rows: Array<Array<number | null>> }


