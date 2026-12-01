import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { isAggressorSideValidated } from '../../normalizer/normalizer.ts';
import { CONVENTIONS, EXCHANGE_NOTES } from '../knowledge.ts';
import { defineTool } from '../registry.ts';

const INSTRUMENT_HELP = "Instrument key from search_instruments, e.g. 'binance:spot:BTC/USDT' or 'okx:swap:BTC/USDT:USDT'.";
export const instrumentArg = z.string().min(3).describe(INSTRUMENT_HELP);

export const appOverview = defineTool({
  name: 'app_overview',
  title: 'App overview',
  access: 'read',
  description:
    'START HERE. Describes the CRYPTO TEÓRICOS LABS market-data app: enabled exchanges and how many spot/perpetual/dated-futures markets each has, running collectors, ' +
    'data conventions (timestamps, instrument keys, volume units, aggressor side) and the list of available tools. Read-only; no trading or account access exists.',
  input: {},
  async handler(_args, ctx) {
    const exchanges = ctx.svc.listExchanges();
    const counts = await Promise.allSettled(exchanges.filter((e) => e.enabled).map(async (e) => [e.id, (await ctx.svc.marketTypes(e.id)).counts] as const));
    const byId = new Map(counts.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])));
    return {
      serverTime: Date.now(),
      exchanges: exchanges.map((e) => ({ id: e.id, enabled: e.enabled, markets: byId.get(e.id) ?? null, aggressorSideValidated: isAggressorSideValidated(e.id) })),
      conventions: CONVENTIONS,
      runningCollectors: ctx.svc.collectorStatuses().map((s) => ({ kind: s.kind, instrument: s.instrumentKey, timeframe: s.timeframe ?? null, state: s.state, refs: s.refs, pinned: s.pinned })),
      exportDir: ctx.cfg.exportDir,
      tools: ctx.toolNames,
      tips: [
        'Use search_instruments to get instrument keys; never guess them.',
        'For analysis over many rows use export_dataset (writes a CSV/JSONL file you can load with pandas) instead of pulling rows through get_candles.',
        'watch_* tools listen to the live feed for N seconds and return aggregated statistics.',
        'Call get_data_semantics once for the full data dictionary and known limitations.',
      ],
    };
  },
});

export const getDataSemantics = defineTool({
  name: 'get_data_semantics',
  title: 'Data dictionary and limitations',
  access: 'read',
  description: 'Returns the data dictionary: field meanings, units, candle states and confirmation, gaps, derivatives availability per exchange and known limitations. Call once before serious analysis.',
  input: {},
  async handler() {
    const text = await readFile(new URL('../../../docs/DATA_SEMANTICS.md', import.meta.url), 'utf8');
    return { markdown: text };
  },
});

export const getCapabilities = defineTool({
  name: 'get_capabilities',
  title: 'Exchange capabilities',
  access: 'read',
  description:
    'Capability matrix for an exchange (optionally for one market type): which data categories (candles, trades, order book, open interest, funding, mark price, liquidations) ' +
    'exist via REST/WebSocket, whether the app implements a collector, supported candle timeframes, and measured exchange-specific notes and limits (e.g. Kraken only serves 720 candles).',
  input: {
    exchange: z.string().describe('Exchange id: binance, coinbase, kraken, bybit, okx, kucoin, hyperliquid or bitget.'),
    marketType: z.enum(['spot', 'swap', 'future']).optional().describe('Restrict to the venue serving this market type.'),
  },
  async handler({ exchange, marketType }, ctx) {
    const m = ctx.svc.capabilities(exchange, marketType);
    return { ...m, aggressorSideValidated: isAggressorSideValidated(exchange), notes: EXCHANGE_NOTES[exchange] ?? [] };
  },
});

export const searchInstruments = defineTool({
  name: 'search_instruments',
  title: 'Search instruments',
  access: 'read',
  description:
    'Lists/searches the full market catalog of an exchange (thousands of assets). Returns instrument keys to use in every other tool, with base/quote/settle, contract type and volume unit. ' +
    'Without a query the biggest assets (BTC, ETH, ...) come first, USDT/USDC/USD quotes preferred.',
  input: {
    exchange: z.string().optional().describe('Exchange id. Omit it (with a query) to search ALL exchanges at once, e.g. to compare the same asset across venues.'),
    marketType: z.enum(['spot', 'swap', 'future']).optional().describe('swap = perpetual; future = dated future.'),
    query: z.string().optional().describe("Substring of the symbol, e.g. 'SOL' or 'ETH/USDT'."),
    limit: z.number().int().min(1).max(200).default(30),
  },
  async handler({ exchange, marketType, query, limit }, ctx) {
    if (!exchange) {
      if (!query) throw new Error('Sem exchange é obrigatório indicar query.');
      const all = await ctx.svc.searchAll(query, limit, marketType);
      return { total: all.length, source: 'all-exchanges', instruments: all.map((i) => ({ key: i.key, exchange: i.exchange, symbol: i.symbol, marketType: i.marketType, contractType: i.contractType, base: i.base, quote: i.quote, settle: i.settle ?? null, volumeUnit: i.volumeUnit, expiry: i.expiry ?? null })) };
    }
    const r = await ctx.svc.instruments(exchange, { marketType, q: query, limit });
    return {
      total: r.total, source: r.source,
      instruments: r.instruments.map((i) => ({ key: i.key, symbol: i.symbol, marketType: i.marketType, contractType: i.contractType, base: i.base, quote: i.quote, settle: i.settle ?? null, volumeUnit: i.volumeUnit, expiry: i.expiry ?? null })),
    };
  },
});

export const getTickers = defineTool({
  name: 'get_tickers',
  title: '24h market statistics',
  access: 'read',
  description:
    'Market-wide 24h statistics for one exchange and market type (REST, cached 10 s): last price, 24h change %, high/low, bid/ask, base/quote volume and an approximate USD volume used for ranking. ' +
    "Use it for scanning: top movers (sort='change'), most traded (sort='volume'), or to look up a few instruments (keys). Rows: [key, last, changePct, high, low, quoteVolume, volumeUsd]. " +
    'volumeUsd is approximate (quote volume converted when the quote is a stable/USD or has a <quote>/USDT pair). Max 1000 rows.',
  input: {
    exchange: z.string(),
    marketType: z.enum(['spot', 'swap', 'future']).default('spot'),
    sort: z.enum(['volume', 'change', 'name']).default('volume'),
    query: z.string().optional(),
    quote: z.string().optional().describe('Only pairs quoted in this asset, e.g. USDT, USDC, USD, EUR, BTC.'),
    keys: z.array(z.string()).max(200).optional().describe('Only these instrument keys.'),
    limit: z.number().int().min(1).max(1000).default(50),
  },
  async handler({ exchange, marketType, sort, query, quote, keys, limit }, ctx) {
    const r = await ctx.svc.tickers(exchange, marketType, { q: query, quote, sort, limit, symbols: keys });
    return { exchange, marketType, ts: r.ts, total: r.total, quotes: r.quotes, columns: ['key', 'last', 'changePct', 'high', 'low', 'quoteVolume', 'volumeUsd'], rows: r.rows.map((x) => [x.key, x.last, x.changePct, x.high, x.low, x.quoteVolume, x.volumeUsd]) };
  },
});
