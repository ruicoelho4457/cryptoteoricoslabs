import { z } from 'zod';
import { collectorId } from '../../market-data-service.ts';
import { defineTool } from '../registry.ts';
import { instrumentArg } from './discovery.ts';

const KINDS = ['candles', 'trades', 'orderbook', 'derivatives', 'liquidations'] as const;

export const listCollectors = defineTool({
  name: 'list_collectors',
  title: 'List collectors',
  access: 'read',
  description: 'Lists running data collectors (kind, instrument, state, whether pinned) and the saved recording configuration that is resumed when the app starts.',
  input: {},
  async handler(_a, ctx) {
    return {
      running: ctx.svc.collectorStatuses().map((s) => ({ id: collectorId(s.kind, s.instrumentKey, s.timeframe), kind: s.kind, instrument: s.instrumentKey, timeframe: s.timeframe ?? null, state: s.state, method: s.method, refs: s.refs, pinned: s.pinned, lastDataTs: s.lastDataTs ?? null })),
      saved: ctx.svc.store.listCollectorConfigs(),
    };
  },
});

export const pinCollector = defineTool({
  name: 'pin_collector',
  title: 'Start a persistent collector (recording)',
  access: 'config',
  description:
    'Starts a collector that keeps running (and is resumed when the app restarts) so data accumulates for later analysis. persist=true stores data locally: trades (kind=trades, with retention limits) and derivatives snapshots (kind=derivatives, 7 days by default); candles are always cached. ' +
    'orderbook and liquidations collectors run live but are NOT stored (use watch_* for them). Recorded trades/derivatives can then be read with get_stored_trades / get_derivatives_samples / export_dataset. Changes only the app\'s local recording configuration.',
  input: {
    kind: z.enum(KINDS),
    instrument: instrumentArg,
    timeframe: z.string().optional().describe('Required for kind=candles.'),
    persist: z.boolean().default(true),
  },
  async handler({ kind, instrument, timeframe, persist }, ctx) {
    const id = await ctx.svc.pin(kind, instrument, timeframe, persist);
    return { id, kind, instrument, timeframe: timeframe ?? null, persist, storesData: persist && (kind === 'trades' || kind === 'derivatives'), note: 'Resumed automatically when the app restarts. Remove with unpin_collector.' };
  },
});

export const unpinCollector = defineTool({
  name: 'unpin_collector',
  title: 'Stop a persistent collector',
  access: 'config',
  description: 'Stops and forgets a pinned collector by id (ids come from list_collectors / pin_collector). Already recorded data is kept.',
  input: { id: z.string().min(3) },
  async handler({ id }, ctx) {
    const removed = await ctx.svc.unpin(id);
    return { id, removed };
  },
});
