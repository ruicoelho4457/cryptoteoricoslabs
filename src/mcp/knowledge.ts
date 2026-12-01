/**
 * Conhecimento MEDIDO sobre cada exchange (ver docs/COVERAGE.md), devolvido pelas ferramentas para o agente não tirar conclusões
 * erradas dos dados. Atualizar aqui e em docs/COVERAGE.md quando um teste real mudar o que se sabe.
 */
export const EXCHANGE_NOTES: Record<string, string[]> = {
  binance: ['Liquidations: at most 1 per second per symbol (partial coverage).', 'Candle timeframes include 1s.'],
  coinbase: ['Spot only. No candle WebSocket: live candles are built from trades (origin "derived") and confirmed by REST after close.', 'Aggressor side not validated: trade side is null.', 'No derivatives data.', 'Candles: 300 per REST request; public requests can hit 429 (retried automatically).'],
  kraken: ['Spot only. REST OHLC serves ONLY the 720 most recent candles per timeframe: older history is not available.', 'Aggressor side not validated: trade side is null.', 'Order book depth is 25.', 'No derivatives data.'],
  bybit: ['Mark and index prices come from the REST funding call (no mark WebSocket).', 'Candles: up to 1000 per REST request.'],
  okx: ['Index price is not delivered (the mark stream only carries mark).', 'Liquidations are emulated by CCXT.', 'Candles: 300 per REST request.'],
  kucoin: ['Spot and derivatives are separate venues (kucoin + kucoinfutures) under one exchange id.', 'Futures candles omit minutes without trades and are served 200 per request; futures volume is in contract lots (volumeUnit "unknown").', 'Aggressor side not validated: trade side is null.', 'Public order book depth is limited (about 100 levels).'],
  hyperliquid: ['Quote currency is USDC (e.g. BTC/USDC:USDC).', 'Aggressor side not validated: trade side is null.'],
  bitget: ['Aggressor side result was good but under-sampled: not declared (trade side is null).'],
};

export const CONVENTIONS = {
  timestamps: 'All timestamps are milliseconds since epoch, UTC.',
  instrumentKey: "'<exchange>:<spot|swap|future>:<ccxt symbol>', e.g. 'binance:swap:BTC/USDT:USDT'. Spot and perpetual of the same asset are different instruments.",
  candleColumns: ['ts_open_ms', 'open', 'high', 'low', 'close', 'volume', 'state(0=forming,1=closed)', 'confirmed(0/1: closed and confirmed by the exchange REST)'],
  volume: "Candle volume is in base-asset units where instrument.volumeUnit is 'base' (measured for spot and linear perpetuals on all exchanges); 'unknown' means the unit was not measured (e.g. KuCoin futures lots).",
  aggressorSide: "Trade 'side' is the taker side only on binance, bybit and okx; elsewhere it is null (never guessed).",
  gaps: 'Missing periods are real absences reported by the exchange (no trades); they are never interpolated.',
  liquidations: 'Liquidation streams are partial by design: never sum them as total market liquidations.',
} as const;

/** Notas para a interface (PT-PT), espelho de EXCHANGE_NOTES. */
export const EXCHANGE_NOTES_PT: Record<string, string[]> = {
  binance: ['Liquidações: no máximo 1 por segundo e símbolo (cobertura parcial).', 'Único com velas de 1 segundo.'],
  coinbase: ['Só spot. Sem WebSocket de velas: as velas em tempo real são construídas a partir das transações e confirmadas por REST ao fechar.', 'Lado agressor não validado.', 'Sem dados de derivados.'],
  kraken: ['Só spot. O REST só serve as 720 velas mais recentes por timeframe.', 'Lado agressor não validado.', 'Livro com 25 níveis.', 'Sem dados de derivados.'],
  bybit: ['Mark e index vêm do REST de funding (sem WebSocket de mark).', 'Até 1000 velas por pedido.'],
  okx: ['O stream de mark não traz index.', 'Liquidações emuladas pelo CCXT.', 'Perpétuos: volume 24h estimado a partir do volume base × tamanho do contrato.'],
  kucoin: ['Spot e derivados são venues separadas sob a mesma exchange.', 'Futuros: omitem minutos sem negócios; volume em lotes de contratos.', 'Lado agressor não validado.', 'Profundidade pública limitada (~100 níveis).'],
  hyperliquid: ['Cotação em USDC.', 'Lado agressor não validado.', 'A lista de estatísticas 24h pode demorar a atualizar.'],
  bitget: ['Lado agressor com poucas amostras: não declarado.', 'O spot inclui ativos tokenizados com volumes pouco plausíveis na origem.'],
};
