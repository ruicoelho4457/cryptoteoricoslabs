import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnv, until, wait, type TestEnv } from './helpers.ts';

// A Kraken não tem unWatchOrderBook: sem este cuidado cada ativo visitado ficava subscrito até reiniciar a app (medido: 6 visitados → 6 subscrições).
describe('kraken: livros largados quando a exchange fica sem recolhas', () => {
  let env: TestEnv;
  beforeAll(() => { env = makeEnv({ CTL_STALE_AFTER_MS: '30000' }); });
  afterAll(async () => { await env.cleanup(); });
  const kraken = () => (env.svc as unknown as { registry: { get(id: string, mt: string): { orphanedBooks: number; openSockets: number } } }).registry.get('kraken', 'spot');

  it('com outra recolha ainda ativa não mexe nas ligações; sem nenhuma, fecha-as e limpa os livros órfãos', async () => {
    const a = await env.svc.acquire('orderbook', 'kraken:spot:BTC/USD');
    const b = await env.svc.acquire('orderbook', 'kraken:spot:ETH/USD');
    await until(() => a.collector.status().state === 'live' && b.collector.status().state === 'live', 60_000, 'livros live');
    expect(kraken().openSockets).toBeGreaterThan(0);
    a.release(); // linger 0: pára já
    await wait(2_000);
    expect(kraken().orphanedBooks).toBe(1);            // BTC ficou órfão, mas ETH continua em uso
    expect(kraken().openSockets).toBeGreaterThan(0);   // não se fecha nada enquanto há leitores
    expect(b.collector.status().state).toBe('live');
    b.release();
    await until(() => kraken().orphanedBooks === 0 && kraken().openSockets === 0, 15_000, 'órfãos largados');
    // a instância continua utilizável
    const c = await env.svc.acquire('orderbook', 'kraken:spot:SOL/USD');
    await until(() => c.collector.status().state === 'live', 60_000, 'livro novo live');
    c.release();
  }, 150_000);
});
