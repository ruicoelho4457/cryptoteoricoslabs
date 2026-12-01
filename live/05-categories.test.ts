import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MarketDataEvent } from '../../src/contracts/index.ts';
import { makeEnv, until, type TestEnv } from './helpers.ts';

// TESTES REAIS por categoria de dados: livro L2, transações, derivados (open interest, funding, mark/index) e liquidações.
// Cada linha declara o que se espera de cada exchange; o que o CCXT não oferece fica "indisponível" e é verificado como tal.
interface Row {
  id: string;
  spot?: string;
  perp?: string;
  /** Derivados esperados (campos que têm de aparecer). */
  deriv?: Array<'oi' | 'funding' | 'mark' | 'index'>;
  liquidations?: boolean;
  history?: Array<'openInterest' | 'funding' | 'longShort'>;
  /** Exchanges sem livro/transações em tempo real em ambos os mercados. */
}
const ROWS: Row[] = [
  { id: 'binance', spot: 'BTC/USDT', perp: 'BTC/USDT:USDT', deriv: ['oi', 'funding', 'mark', 'index'], liquidations: true, history: ['openInterest', 'funding', 'longShort'] },
  { id: 'coinbase', spot: 'BTC/USD' },
  { id: 'kraken', spot: 'BTC/USD' },
  { id: 'bybit', spot: 'BTC/USDT', perp: 'BTC/USDT:USDT', deriv: ['oi', 'funding'], liquidations: true, history: ['openInterest', 'funding', 'longShort'] },
  { id: 'okx', spot: 'BTC/USDT', perp: 'BTC/USDT:USDT', deriv: ['oi', 'funding', 'mark'], // o stream de mark da OKX não traz o index
     liquidations: true, history: ['openInterest', 'funding', 'longShort'] },
  { id: 'kucoin', spot: 'BTC/USDT', perp: 'BTC/USDT:USDT', deriv: ['oi', 'funding', 'mark', 'index'], history: ['openInterest', 'funding'] },
  { id: 'hyperliquid', perp: 'BTC/USDC:USDC', deriv: ['oi', 'funding'] },
  { id: 'bitget', spot: 'BTC/USDT', perp: 'BTC/USDT:USDT', deriv: ['oi', 'funding'] },
];

const of = <T extends MarketDataEvent['type']>(events: MarketDataEvent[], type: T, key: string) =>
  events.filter((e): e is Extract<MarketDataEvent, { type: T }> => e.type === type && ((e as any).snapshot?.instrumentKey ?? (e as any).trade?.instrumentKey ?? (e as any).data?.instrumentKey ?? (e as any).liquidation?.instrumentKey) === key);

for (const row of ROWS) {
  describe(`${row.id}: livro, transações e derivados reais`, () => {
    let env: TestEnv;
    beforeAll(() => { env = makeEnv({ CTL_STALE_AFTER_MS: '30000', CTL_DERIVATIVES_POLL_MS: '2000', CTL_BOOK_INTERVAL_MS: '100' }); });
    afterAll(async () => { await env.cleanup(); });

    const markets: Array<[string, string]> = [];
    if (row.spot) markets.push(['spot', `${row.id}:spot:${row.spot}`]);
    if (row.perp) markets.push(['perp', `${row.id}:swap:${row.perp}`]);

    for (const [label, key] of markets) {
      it(`${label}: livro L2 coerente (ordenado, não cruzado, sem regressão de sequência) e a atualizar`, async () => {
        // Hora de PUBLICAÇÃO (chegada ao bus): `receivedTs` é a hora em que a exchange enviou a atualização, não a da publicação.
        const arrivals: number[] = [];
        const off = env.svc.bus.subscribe({ instrumentKey: key, types: ['orderbook-snapshot'] }, () => arrivals.push(Date.now()));
        const lease = await env.svc.acquire('orderbook', key);
        await until(() => of(env.events, 'orderbook-snapshot', key).length >= 8, 60_000, `8 instantâneos ${key}`);
        lease.release(); off();
        const snaps = of(env.events, 'orderbook-snapshot', key).map((e) => e.snapshot);
        for (const s of snaps) {
          expect(s.bids.length).toBeGreaterThanOrEqual(5);
          expect(s.asks.length).toBeGreaterThanOrEqual(5);
          expect(s.bids[0]!.price).toBeLessThan(s.asks[0]!.price); // nunca cruzado
          for (let i = 1; i < s.bids.length; i++) expect(s.bids[i]!.price).toBeLessThan(s.bids[i - 1]!.price);
          for (let i = 1; i < s.asks.length; i++) expect(s.asks[i]!.price).toBeGreaterThan(s.asks[i - 1]!.price);
          expect([...s.bids, ...s.asks].every((l) => l.amount > 0)).toBe(true);
          expect(s.quality.notes ?? []).not.toContain('sequence-regression');
          // O coletor publica no máximo CTL_BOOK_DEPTH níveis por lado.
          expect(s.bids.length).toBeLessThanOrEqual(env.cfg.bookDepth);
        }
        // Nunca se republica o mesmo livro: instantâneos consecutivos diferem.
        const full = (s: (typeof snaps)[number]) => JSON.stringify([s.bids, s.asks]);
        for (let i = 1; i < snaps.length; i++) expect(full(snaps[i]!)).not.toBe(full(snaps[i - 1]!));
        const last = snaps.at(-1)!;
        expect((last.asks[0]!.price - last.bids[0]!.price) / last.asks[0]!.price).toBeLessThan(0.005);
        // Frequência: nunca mais depressa que o intervalo configurado (com folga de temporizador).
        for (let i = 1; i < arrivals.length; i++) expect(arrivals[i]! - arrivals[i - 1]!).toBeGreaterThanOrEqual(env.cfg.bookIntervalMs - 15);
      }, 90_000);

      it(`${label}: transações reais sem duplicados${label === 'spot' || label === 'perp' ? '' : ''}`, async () => {
        const lease = await env.svc.acquire('trades', key, undefined, { persist: false });
        // A KuCoin Futures é pouco líquida: em períodos calmos pode haver menos de 10 negócios em 90 s (visto uma vez em 4 corridas).
        const minTrades = row.id === 'kucoin' && label === 'perp' ? 3 : 10;
        await until(() => of(env.events, 'trade', key).length >= minTrades, 90_000, `${minTrades} transações ${key}`);
        lease.release();
        const trades = of(env.events, 'trade', key).map((e) => e.trade);
        expect(new Set(trades.map((t) => t.dedupKey)).size).toBe(trades.length);
        // O stream de futuros da Binance emite «negociações fantasma» (preço 0 e quantidade 0), medidas e ignoradas pelo gravador de fluxo; todas as outras têm de ser reais.
        const ghost = (t: { price: number; amount: number }) => row.id === 'binance' && t.price === 0 && t.amount === 0;
        expect(trades.every((t) => ghost(t) || (t.price > 0 && t.amount > 0 && Math.abs(Date.now() - t.ts) < 10 * 60_000))).toBe(true);
        const validated = ['binance', 'bybit', 'okx'].includes(row.id);
        // Lado agressor só se declara onde foi medido; nas restantes tem de vir ausente (nunca adivinhado).
        expect(trades.every((t) => (validated ? t.side === 'buy' || t.side === 'sell' : t.side === undefined))).toBe(true);
      }, 120_000);
    }

    if (row.perp) {
      const key = `${row.id}:swap:${row.perp}`;
      it('derivados: campos esperados presentes, plausíveis e persistidos', async () => {
        const lease = await env.svc.acquire('derivatives', key, undefined, { persist: true });
        const want = row.deriv ?? [];
        const have = () => {
          const ds = of(env.events, 'derivatives', key).map((e) => e.data);
          const got = new Set<string>();
          for (const d of ds) {
            if (d.openInterest !== undefined) got.add('oi');
            if (d.fundingRate !== undefined) got.add('funding');
            if (d.markPrice !== undefined) got.add('mark');
            if (d.indexPrice !== undefined) got.add('index');
          }
          return got;
        };
        await until(() => want.every((w) => have().has(w)) && of(env.events, 'derivatives', key).length >= 2, 60_000, `campos de derivados ${want.join(',')}`);
        lease.release();
        const d = of(env.events, 'derivatives', key).map((e) => e.data).at(-1)!;
        if (d.fundingRate !== undefined) expect(Math.abs(d.fundingRate)).toBeLessThan(0.05); // < 5 % por período
        if (d.markPrice !== undefined && d.indexPrice !== undefined) expect(Math.abs(d.markPrice / d.indexPrice - 1)).toBeLessThan(0.02);
        if (d.openInterest !== undefined) expect(d.openInterest).toBeGreaterThan(0);
        if (d.nextFundingTs !== undefined) expect(d.nextFundingTs).toBeGreaterThan(Date.now() - 24 * 3_600_000);
        expect(d.quality.method.length).toBeGreaterThan(0);
        await new Promise((r) => setTimeout(r, 1500)); // flush do stop
        expect(env.store.getDerivativesSamples(key, { limit: 10 }).length).toBeGreaterThan(0);
      }, 90_000);

      for (const metric of row.history ?? []) {
        it(`histórico de derivados: ${metric}`, async () => {
          const r = await env.svc.derivativesHistory(key, metric, { timeframe: '1h', limit: 30 });
          expect(r.points.length).toBeGreaterThan(3);
          const ts = r.points.map((p) => p.t as number);
          expect([...ts].sort((a, b) => a - b)).toEqual(ts);
          expect(Date.now() - ts.at(-1)!).toBeLessThan(10 * 86_400_000);
        }, 60_000);
      }

      if (row.liquidations) {
        it('liquidações: a ligação fica live e o coletor aceita o fluxo (pode não haver liquidações no período)', async () => {
          const lease = await env.svc.acquire('liquidations', key);
          await until(() => env.events.some((e) => e.type === 'status' && e.status.kind === 'liquidations' && e.status.instrumentKey === key && e.status.state === 'live'), 45_000, `liquidações live ${key}`);
          // Espera um pouco por eventos reais; se houver, validam-se; se não, não é falha (mercado calmo).
          await new Promise((r) => setTimeout(r, 15_000));
          lease.release();
          for (const l of of(env.events, 'liquidation', key).map((e) => e.liquidation)) {
            expect(l.price).toBeGreaterThan(0); expect(l.amount).toBeGreaterThan(0);
            expect(l.quality.notes).toContain('cobertura-parcial');
          }
        }, 90_000);
      } else {
        it('liquidações: pedido recusado com erro claro (a exchange não as expõe)', async () => {
          await expect(env.svc.acquire('liquidations', key)).rejects.toThrow(/Liquidações/);
        });
      }
    } else {
      it('derivados e liquidações: recusados com erro claro (só spot)', async () => {
        await expect(env.svc.acquire('derivatives', `${row.id}:spot:${row.spot}`)).rejects.toThrow(/derivados/i);
        await expect(env.svc.acquire('liquidations', `${row.id}:spot:${row.spot}`)).rejects.toThrow(/Liquidações/);
      });
    }
  });
}
