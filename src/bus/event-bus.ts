import type { EventFilter, MarketDataEvent } from '../contracts/index.ts';
import { eventInstrumentKey, eventTimeframe } from '../contracts/index.ts';
import type { Logger } from '../logger.ts';

export type EventHandler = (event: MarketDataEvent) => void;
export type Unsubscribe = () => void;

/**
 * Bus em processo: encaminha eventos normalizados para qualquer número de consumidores (API WebSocket, futuros módulos
 * analíticos). Os handlers são síncronos e isolados: uma exceção num consumidor nunca afeta os restantes nem o coletor.
 */
export class MarketDataBus {
  private readonly subs = new Set<{ filter: EventFilter; handler: EventHandler }>();

  constructor(private readonly log?: Logger) {}

  subscribe(filter: EventFilter, handler: EventHandler): Unsubscribe {
    const sub = { filter, handler };
    this.subs.add(sub);
    return () => { this.subs.delete(sub); };
  }

  publish(event: MarketDataEvent): void {
    const key = eventInstrumentKey(event);
    const tf = eventTimeframe(event);
    for (const { filter, handler } of this.subs) {
      if (filter.types && !filter.types.includes(event.type)) continue;
      if (filter.instrumentKey && filter.instrumentKey !== key) continue;
      if (filter.exchange && !key.startsWith(filter.exchange + ':')) continue;
      if (filter.timeframe && tf !== undefined && filter.timeframe !== tf) continue;
      try {
        handler(event);
      } catch (err) {
        this.log?.error('handler do bus falhou', { err });
      }
    }
  }

  get subscriberCount(): number {
    return this.subs.size;
  }
}
