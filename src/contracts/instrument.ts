/** Identificação completa e inequívoca de um instrumento. Nunca se mistura spot com perpétuos pelo símbolo comercial. */

export type MarketType = 'spot' | 'swap' | 'future' | 'option';
export type ContractType = 'spot' | 'linear' | 'inverse' | 'option';

export interface Instrument {
  /** Chave canónica: `${exchange}:${marketType}:${symbol}`, ex. `binance:swap:BTC/USDT:USDT`. */
  key: string;
  exchange: string;
  marketType: MarketType;
  contractType: ContractType;
  /** Símbolo unificado do CCXT (distingue spot `BTC/USDT` de perpétuo linear `BTC/USDT:USDT`). */
  symbol: string;
  /** Identificador nativo da exchange, ex. `BTCUSDT`. */
  nativeId: string;
  base: string;
  quote: string;
  /** Moeda de liquidação (derivados). */
  settle?: string;
  contractSize?: number;
  /** Data de expiração (futures com vencimento). */
  expiry?: number;
  active: boolean;
  /** Unidade em que a exchange expressa o volume das velas. */
  volumeUnit: VolumeUnit;
}

/** `base`: unidades da moeda base; `contracts`: contratos; `unknown`: não validado para esta exchange. */
export type VolumeUnit = 'base' | 'contracts' | 'quote' | 'unknown';

export function instrumentKey(exchange: string, marketType: MarketType, symbol: string): string {
  return `${exchange}:${marketType}:${symbol}`;
}

export function parseInstrumentKey(key: string): { exchange: string; marketType: MarketType; symbol: string } | null {
  const first = key.indexOf(':');
  const second = key.indexOf(':', first + 1);
  if (first < 1 || second < 0) return null;
  const marketType = key.slice(first + 1, second) as MarketType;
  if (!['spot', 'swap', 'future', 'option'].includes(marketType)) return null;
  return { exchange: key.slice(0, first), marketType, symbol: key.slice(second + 1) };
}
