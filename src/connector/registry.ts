import type { AppConfig } from '../config.ts';
import { NotFoundError } from '../errors.ts';
import type { Instrument, MarketType } from '../contracts/index.ts';
import type { Logger } from '../logger.ts';
import type { MarketStore } from '../store/market-store.ts';
import { IMPLEMENTED_EXCHANGES } from './capabilities.ts';
import { PublicExchange } from './public-exchange.ts';
import { venueFor, venuesOf } from './venues.ts';

export interface InstrumentCatalog {
  instruments: Instrument[];
  /** `rest`: lista acabada de obter da exchange; `cache`: lista persistida (exchange inacessível). */
  source: 'rest' | 'cache';
  loadedAt: number;
}

/** Uma instância CCXT Pro por exchange (ligações e subscrições reutilizadas) e catálogo de instrumentos em cache. */
export class ExchangeRegistry {
  private readonly exchanges = new Map<string, PublicExchange>();
  private readonly catalogs = new Map<string, InstrumentCatalog>();
  private readonly loading = new Map<string, Promise<InstrumentCatalog>>();
  private readonly byKey = new Map<string, Instrument>();

  constructor(private readonly cfg: AppConfig, private readonly store: MarketStore, private readonly log: Logger) {}

  isEnabled(id: string): boolean {
    return this.cfg.exchanges.includes(id) && IMPLEMENTED_EXCHANGES.includes(id);
  }

  /** Instância CCXT que serve este tipo de mercado (p.ex. KuCoin: spot → `kucoin`, swap/future → `kucoinfutures`). */
  get(id: string, marketType: MarketType = 'spot'): PublicExchange {
    if (!this.isEnabled(id)) throw new NotFoundError(`Exchange desconhecida ou não ativada: ${id}`);
    const spec = venueFor(id, marketType);
    let ex = this.exchanges.get(spec.venue);
    if (!ex) {
      ex = new PublicExchange({
        exchangeId: id, venue: spec.venue, marketTypes: spec.marketTypes, builderFee: this.cfg.builderFee,
        hostname: id === 'okx' ? this.cfg.okxHostname : undefined,
        log: this.log.child({ exchange: id, venue: spec.venue }),
      });
      this.exchanges.set(spec.venue, ex);
    }
    return ex;
  }

  forInstrument(inst: Instrument): PublicExchange {
    return this.get(inst.exchange, inst.marketType);
  }

  /** Todas as instâncias CCXT de uma exchange (uma por venue). */
  venues(id: string): PublicExchange[] {
    return venuesOf(id).map((v) => this.get(id, v.marketTypes[0]!));
  }

  catalog(id: string): Promise<InstrumentCatalog> {
    const cached = this.catalogs.get(id);
    if (cached && cached.source === 'rest') return Promise.resolve(cached);
    let p = this.loading.get(id);
    if (!p) {
      p = this.loadCatalog(id).finally(() => this.loading.delete(id));
      this.loading.set(id, p);
    }
    return p;
  }

  private async loadCatalog(id: string): Promise<InstrumentCatalog> {
    try {
      // Venues em paralelo: uma falha numa (p.ex. derivados) não esconde o resto, mas o catálogo só é "rest" se todas responderem.
      const lists = await Promise.all(this.venues(id).map((v) => v.loadMarkets()));
      const instruments = lists.flat();
      this.store.upsertMarkets(instruments);
      return this.remember(id, { instruments, source: 'rest', loadedAt: Date.now() });
    } catch (err) {
      const cached = this.store.getMarkets(id);
      if (cached.length === 0) throw err;
      this.log.warn('loadMarkets falhou: a usar o catálogo persistido', { exchange: id, err });
      return this.remember(id, { instruments: cached, source: 'cache', loadedAt: Date.now() });
    }
  }

  private remember(id: string, cat: InstrumentCatalog): InstrumentCatalog {
    this.catalogs.set(id, cat);
    for (const i of cat.instruments) this.byKey.set(i.key, i);
    return cat;
  }

  async instrument(key: string): Promise<Instrument | undefined> {
    const ex = key.slice(0, key.indexOf(':'));
    if (!this.byKey.has(key)) await this.catalog(ex);
    return this.byKey.get(key);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.exchanges.values()].map((e) => e.close()));
    this.exchanges.clear();
  }
}
