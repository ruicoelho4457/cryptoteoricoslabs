import type { MarketType } from '../contracts/index.ts';
import { BadRequestError, NotFoundError } from '../errors.ts';

/**
 * Uma "exchange" lógica pode ser servida por várias instâncias CCXT (venues): p.ex. a KuCoin usa `kucoin` (spot) e
 * `kucoinfutures` (derivados). A chave do instrumento usa sempre a exchange lógica.
 */
export interface VenueSpec {
  /** Identificador CCXT Pro. */
  venue: string;
  /** Tipos de mercado que esta venue serve (o resto do catálogo CCXT é ignorado). */
  marketTypes: MarketType[];
}

export const EXCHANGE_VENUES: Record<string, VenueSpec[]> = {
  binance: [{ venue: 'binance', marketTypes: ['spot', 'swap', 'future'] }],
  // Coinbase Advanced Trade: o livro L2 por WebSocket é público aqui; a Coinbase Exchange (`coinbaseexchange`) exige chave para o livro.
  coinbase: [{ venue: 'coinbase', marketTypes: ['spot'] }],
  kraken: [{ venue: 'kraken', marketTypes: ['spot'] }],
  bybit: [{ venue: 'bybit', marketTypes: ['spot', 'swap', 'future'] }],
  okx: [{ venue: 'okx', marketTypes: ['spot', 'swap', 'future'] }],
  kucoin: [
    { venue: 'kucoin', marketTypes: ['spot'] },
    { venue: 'kucoinfutures', marketTypes: ['swap', 'future'] },
  ],
  hyperliquid: [{ venue: 'hyperliquid', marketTypes: ['spot', 'swap'] }],
  bitget: [{ venue: 'bitget', marketTypes: ['spot', 'swap'] }],
};

/** As seis exchanges principais (por esta ordem na interface); as restantes são extras já validadas. */
export const PRIMARY_EXCHANGES = ['binance', 'coinbase', 'kraken', 'bybit', 'okx', 'kucoin'] as const;
export const EXTRA_EXCHANGES = ['hyperliquid', 'bitget'] as const;
export const ALL_EXCHANGES: readonly string[] = [...PRIMARY_EXCHANGES, ...EXTRA_EXCHANGES];

export function venueFor(exchange: string, marketType: MarketType): VenueSpec {
  const v = EXCHANGE_VENUES[exchange]?.find((s) => s.marketTypes.includes(marketType));
  if (!v) throw new BadRequestError(`${exchange} não tem mercados ${marketType}`);
  return v;
}

export function venuesOf(exchange: string): VenueSpec[] {
  const v = EXCHANGE_VENUES[exchange];
  if (!v) throw new NotFoundError(`Exchange desconhecida: ${exchange}`);
  return v;
}
