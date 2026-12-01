import type { MarketDataEvent, MarketDataEventType } from '../contracts/index.ts';
import type { AcquirableKind, MarketDataService } from '../market-data-service.ts';
import type { ConnectionStatus } from '../contracts/index.ts';

export interface WatchResult {
  events: MarketDataEvent[];
  status: ConnectionStatus;
  elapsedMs: number;
  /** Verdadeiro se terminou por `until` ou cancelamento antes do tempo. */
  early: boolean;
}

/**
 * Subscreve um fluxo ao vivo durante `seconds` (ou até `until`/cancelamento) e devolve os eventos recebidos. Usa os mesmos
 * coletores partilhados da app: não abre ligações extra se a interface já estiver a recolher o mesmo instrumento.
 */
export async function watch(
  svc: MarketDataService,
  kind: AcquirableKind,
  instrument: string,
  types: MarketDataEventType[],
  seconds: number,
  signal: AbortSignal,
  opts: { timeframe?: string; until?: (events: MarketDataEvent[]) => boolean } = {},
): Promise<WatchResult> {
  const events: MarketDataEvent[] = [];
  const t0 = Date.now();
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const off = svc.bus.subscribe({ instrumentKey: instrument, types }, (e) => {
    events.push(e);
    if (opts.until?.(events)) finish();
  });
  let lease;
  try {
    lease = await svc.acquire(kind, instrument, opts.timeframe);
  } catch (err) {
    off();
    throw err;
  }
  const timer = setTimeout(finish, seconds * 1000);
  const onAbort = () => finish();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await done;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    off();
  }
  const status = lease.collector.status();
  lease.release();
  const elapsedMs = Date.now() - t0;
  return { events, status, elapsedMs, early: elapsedMs < seconds * 1000 - 50 };
}

export function sideValidatedFor(exchange: string, isValidated: (e: string) => boolean): boolean {
  return isValidated(exchange);
}
