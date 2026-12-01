/** Velas de uma exchange em memória, partilhadas pelos serviços de cálculo remoto (OB/FVG, estratégias): pagina para trás e só pede o que falta à frente. */
import type { MarketDataService } from './market-data-service.ts';
import { tfSeconds } from './indicators/obfvg/mtf.ts';

/** Páginas de 1000: um primeiro pedido de 5000 velas devolvia 0 na Coinbase e na OKX (a janela começa antes da cotação) e o ativo ficava «sem histórico». */
const PAGE = 1000; const MAX_PAGES = 200;
export interface StoredKline { t: number; o: number; h: number; l: number; c: number; v: number; closed: boolean }
interface Cached { map: Map<number, StoredKline>; exhausted: boolean; at: number }

export class CandleStore {
  private readonly candles = new Map<string, Cached>();
  constructor(private readonly svc: Pick<MarketDataService, 'candles'>, private readonly now: () => number = Date.now) {}

  /** Velas de `key/tf` em memória: `bars` mais recentes (ou desde `untilTs`), paginando para trás; depois só se pedem as que faltam à frente. */
  async series(key: string, tf: string, need: { bars?: number; untilTs?: number }): Promise<StoredKline[]> {
    let c = this.candles.get(`${key}|${tf}`);
    const add = (rows: ReadonlyArray<{ ts: number; open: number; high: number; low: number; close: number; volume: number; state: string }>): void => {
      for (const r of rows) c!.map.set(r.ts, { t: r.ts, o: r.open, h: r.high, l: r.low, c: r.close, v: r.volume, closed: r.state !== 'forming' });
    };
    if (!c) {
      c = { map: new Map(), exhausted: false, at: 0 }; this.candles.set(`${key}|${tf}`, c);
      const r = await this.svc.candles(key, tf, { limit: PAGE }); add(r.candles); c.exhausted = !r.hasMore; c.at = this.now();
    } else if (this.now() - c.at > 5_000) {
      const newest = Math.max(...c.map.keys()); const miss = Math.ceil((this.now() - newest) / (tfSeconds(tf) * 1000)) + 3;
      const r = await this.svc.candles(key, tf, { limit: Math.min(PAGE, Math.max(10, miss)) }); add(r.candles); c.at = this.now();
    }
    for (let page = 0; page < MAX_PAGES && !c.exhausted; page++) {
      const oldest = Math.min(...c.map.keys());
      const enough = (need.bars !== undefined && c.map.size >= need.bars) || (need.untilTs !== undefined && oldest <= need.untilTs);
      if (enough) break;
      const r = await this.svc.candles(key, tf, { limit: PAGE, before: oldest });
      add(r.candles); if (!r.candles.length || !r.hasMore) c.exhausted = true;
    }
    return [...c.map.values()].sort((a, b) => a.t - b.t);
  }
  /** `true` quando já se carregou todo o histórico existente de `key/tf`. */
  exhausted(key: string, tf: string): boolean { return this.candles.get(`${key}|${tf}`)?.exhausted === true; }
}
