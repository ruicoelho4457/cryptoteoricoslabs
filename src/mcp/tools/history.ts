import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { MarketCandle } from '../../contracts/index.ts';
import { parseInstrumentKey } from '../../contracts/index.ts';
import { csvLine, summarizeCandles } from '../aggregate.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const row = (c: MarketCandle) => [c.ts, c.open, c.high, c.low, c.close, c.volume, c.state === 'closed' ? 1 : 0, c.reconciled ? 1 : 0];
const MAX_INLINE = 1000;

export const getCandles = defineTool({
  name: 'get_candles',
  title: 'Get candles (OHLCV)',
  access: 'read',
  description:
    `Historical + latest OHLCV candles for any instrument and any timeframe the exchange supports (get_capabilities lists them). Loads from the exchange REST API on demand (paginated) and keeps a local cache. ` +
    `Returns compact rows [ts_open_ms, open, high, low, close, volume, closed(0/1), confirmed(0/1)] in chronological order plus a statistical summary. ` +
    `Max ${MAX_INLINE} rows inline: for more use export_dataset. Use 'before' (a ts_open_ms) to page backwards. Missing periods are real gaps, never interpolated. ` +
    'Volume unit is given by instrument.volumeUnit. Some exchanges cap history (Kraken: 720 candles).',
  input: {
    instrument: instrumentArg,
    timeframe: z.string().describe("Exchange timeframe, e.g. '1m','5m','15m','1h','4h','1d','1w'."),
    limit: z.number().int().min(1).max(MAX_INLINE).default(200),
    before: z.number().int().optional().describe('Only candles with open time < this (ms) — pagination backwards.'),
  },
  async handler({ instrument, timeframe, limit, before }, ctx) {
    const r = await ctx.svc.candles(instrument, timeframe, { limit, before });
    return {
      instrument: { key: r.instrument.key, symbol: r.instrument.symbol, base: r.instrument.base, quote: r.instrument.quote, volumeUnit: r.instrument.volumeUnit, marketType: r.instrument.marketType },
      timeframe, columns: ['ts', 'open', 'high', 'low', 'close', 'volume', 'closed', 'confirmed'],
      candles: r.candles.map(row), hasMoreHistory: r.hasMore, gaps: r.gaps,
      summary: summarizeCandles(r.candles), source: r.source,
    };
  },
});

export const getStoredTrades = defineTool({
  name: 'get_stored_trades',
  title: 'Get recorded trades',
  access: 'read',
  description:
    'Individual trades previously RECORDED by the app (only exist if a trades collector was pinned with persist=true via pin_collector, or CTL_TRADES_PERSIST is on). Not an exchange history: there is no backfill. ' +
    "Rows: [ts_ms, price, amount, side('buy'|'sell'|null), trade_id]. 'side' is the taker side only on binance/bybit/okx. Max 2000 rows; use export_dataset for more.",
  input: {
    instrument: instrumentArg,
    limit: z.number().int().min(1).max(2000).default(500),
    before: z.number().int().optional().describe('Only trades with ts < this (ms).'),
  },
  async handler({ instrument, limit, before }, ctx) {
    await ctx.svc.instrument(instrument);
    const t = ctx.svc.store.getTrades(instrument, { limit, before });
    return { instrument, count: t.length, columns: ['ts', 'price', 'amount', 'side', 'tradeId'], trades: t.map((x) => [x.ts, x.price, x.amount, x.side ?? null, x.tradeId ?? null]) };
  },
});

export const getDerivativesHistory = defineTool({
  name: 'get_derivatives_history',
  title: 'Derivatives history from the exchange',
  access: 'read',
  description:
    'Historical derivatives series read from the exchange REST API: metric openInterest (amount/value), funding (funding rate history) or longShort (long/short account ratio). ' +
    'Only perpetuals/futures, and only where the exchange offers it (see get_capabilities; Binance, Bybit, OKX have all three; KuCoin has openInterest and funding). Max 1000 points.',
  input: {
    instrument: instrumentArg,
    metric: z.enum(['openInterest', 'funding', 'longShort']),
    timeframe: z.string().default('1h').describe('Sampling interval for openInterest/longShort (funding ignores it).'),
    limit: z.number().int().min(1).max(1000).default(200),
    since: z.number().int().optional().describe('Start time in ms.'),
  },
  async handler({ instrument, metric, timeframe, limit, since }, ctx) {
    return ctx.svc.derivativesHistory(instrument, metric, { timeframe, limit, since });
  },
});

export const getDerivativesSamples = defineTool({
  name: 'get_derivatives_samples',
  title: 'Recorded derivatives samples',
  access: 'read',
  description:
    'Derivatives snapshots recorded by the app itself (open interest, funding, mark, index) every few seconds — only exists for instruments with a pinned, persisting derivatives collector (pin_collector kind=derivatives persist=true). ' +
    'Rows: [ts, openInterest, openInterestValue, funding, nextFundingTs, mark, index]. Retention is configurable (default 7 days).',
  input: {
    instrument: instrumentArg,
    limit: z.number().int().min(1).max(5000).default(500),
    since: z.number().int().optional(),
  },
  async handler({ instrument, limit, since }, ctx) {
    await ctx.svc.instrument(instrument);
    const s = ctx.svc.store.getDerivativesSamples(instrument, { limit, since });
    return { instrument, count: s.length, columns: ['ts', 'openInterest', 'openInterestValue', 'funding', 'nextFundingTs', 'mark', 'index'], samples: s.map((x) => [x.ts, x.oi, x.oiValue, x.funding, x.nextFunding, x.mark, x.idx]) };
  },
});

// ------------------------------------------------------------------ exportação
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');

export const exportDataset = defineTool({
  name: 'export_dataset',
  title: 'Export a dataset to a local file',
  access: 'read',
  description:
    'BEST TOOL FOR ANALYSIS. Writes a dataset to a local CSV (or JSONL) file and returns its absolute path, row count, columns and time range, so you can load it with pandas/duckdb/any script instead of pulling rows through the chat. ' +
    "dataset 'candles' (needs timeframe; loads history from the exchange backwards in pages, up to 100000 rows — large exports take time and respect exchange rate limits), " +
    "'trades' (only trades recorded by the app) or 'derivatives_samples' (only samples recorded by the app). Files are written under the app's export directory. " +
    'Candle CSV columns: ts,iso,open,high,low,close,volume,closed,confirmed. See get_data_semantics for units.',
  input: {
    dataset: z.enum(['candles', 'trades', 'derivatives_samples']),
    instrument: instrumentArg,
    timeframe: z.string().optional().describe('Required for candles.'),
    rows: z.number().int().min(1).max(100_000).default(10_000).describe('Most recent N rows.'),
    before: z.number().int().optional().describe('Only rows older than this timestamp (ms); lets you export an older window.'),
    format: z.enum(['csv', 'jsonl']).default('csv'),
  },
  async handler({ dataset, instrument, timeframe, rows, before, format }, ctx, { signal }) {
    const inst = await ctx.svc.instrument(instrument);
    const parsed = parseInstrumentKey(instrument)!;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    await mkdir(ctx.cfg.exportDir, { recursive: true });
    const base = `${dataset}_${parsed.exchange}_${parsed.marketType}_${safe(parsed.symbol)}${timeframe ? '_' + safe(timeframe) : ''}_${stamp}`;
    const file = join(ctx.cfg.exportDir, `${base}.${format}`);
    // Defesa em profundidade: o ficheiro tem de ficar DENTRO da pasta de exportação, o que quer que entre no nome.
    if (!resolve(file).startsWith(resolve(ctx.cfg.exportDir) + sep)) throw new Error('nome de ficheiro de exportação inválido');

    let columns: string[]; let out: unknown[][]; let notes: string[] = [];
    if (dataset === 'candles') {
      if (!timeframe) throw new Error('timeframe é obrigatório para candles');
      const all: MarketCandle[] = [];
      let cursor = before;
      let hasMore = true;
      while (all.length < rows && hasMore && !signal.aborted) {
        const w = await ctx.svc.candles(instrument, timeframe, { limit: Math.min(5000, rows - all.length), before: cursor });
        if (!w.candles.length) break;
        all.unshift(...w.candles);
        cursor = w.candles[0]!.ts;
        hasMore = w.hasMore;
      }
      if (all.length < rows) notes.push(`Only ${all.length} rows exist${hasMore ? ' (stopped early)' : ' — the exchange has no older history'}.`);
      columns = ['ts', 'iso', 'open', 'high', 'low', 'close', 'volume', 'closed', 'confirmed'];
      out = all.map((c) => [c.ts, new Date(c.ts).toISOString(), c.open, c.high, c.low, c.close, c.volume, c.state === 'closed' ? 1 : 0, c.reconciled ? 1 : 0]);
      if (inst.volumeUnit === 'unknown') notes.push('volume unit is not measured for this instrument.');
    } else if (dataset === 'trades') {
      const t = ctx.svc.store.getTrades(instrument, { limit: rows, before });
      columns = ['ts', 'iso', 'price', 'amount', 'side', 'trade_id'];
      out = t.map((x) => [x.ts, new Date(x.ts).toISOString(), x.price, x.amount, x.side ?? '', x.tradeId ?? '']);
      if (!t.length) notes.push('No recorded trades: pin a trades collector with persist=true first (pin_collector).');
    } else {
      const s = ctx.svc.store.getDerivativesSamples(instrument, { limit: rows, since: undefined });
      const filtered = before ? s.filter((x) => (x.ts as number) < before) : s;
      columns = ['ts', 'iso', 'open_interest', 'open_interest_value', 'funding_rate', 'next_funding_ts', 'mark_price', 'index_price'];
      out = filtered.map((x) => [x.ts, new Date(x.ts as number).toISOString(), x.oi, x.oiValue, x.funding, x.nextFunding, x.mark, x.idx]);
      if (!filtered.length) notes.push('No recorded samples: pin a derivatives collector with persist=true first (pin_collector).');
    }

    const body = format === 'csv'
      ? csvLine(columns) + out.map((r) => csvLine(r)).join('')
      : out.map((r) => JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, r[i]])))).join('\n') + (out.length ? '\n' : '');
    await writeFile(file, body);
    const meta = { dataset, instrument, timeframe: timeframe ?? null, volumeUnit: inst.volumeUnit, columns, rows: out.length, firstTs: out[0]?.[0] ?? null, lastTs: out.at(-1)?.[0] ?? null, createdAt: new Date().toISOString(), timestampUnit: 'ms UTC', notes };
    await writeFile(`${file}.meta.json`, JSON.stringify(meta, null, 2));
    return { path: file, metaPath: `${file}.meta.json`, ...meta, bytes: Buffer.byteLength(body) };
  },
});
