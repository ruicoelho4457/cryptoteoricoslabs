import { describe, expect, it } from 'vitest';
import { ResilientFeed } from '../../src/collector/resilient-feed.ts';
import { silentLogger } from '../../src/logger.ts';
import type { ConnectionState } from '../../src/contracts/index.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(5); }
}

// SIMULADO: valida a lógica de estados/backoff; não prova conectividade real (ver test/live).
describe('ResilientFeed (simulado)', () => {
  it('liga, recupera de falhas com backoff e volta a live', async () => {
    const states: ConnectionState[] = [];
    let steps = 0; let setups: boolean[] = []; let failNext = 2;
    const feed: ResilientFeed = new ResilientFeed({
      name: 't', staleAfterMs: 10_000, backoffBaseMs: 10, backoffMaxMs: 40, log: silentLogger,
      onState: (s) => states.push(s),
      hooks: {
        setup: async (rec) => { setups.push(rec); },
        step: async () => {
          await wait(5);
          if (failNext > 0) { failNext--; throw new Error('ligação perdida'); }
          steps++; feed.markData();
        },
        teardown: async () => {},
      },
    });
    feed.start();
    await until(() => steps >= 3);
    await feed.stop();
    expect(states[0]).toBe('connecting');
    expect(states).toContain('recovering');
    expect(states).toContain('live');
    expect(states.at(-1)).toBe('stopped');
    expect(setups[0]).toBe(false);
    expect(setups.slice(1).every((x) => x)).toBe(true); // recuperação após falha
    expect(setups.length).toBe(3);
  });

  it('o backoff cresce e respeita o máximo', async () => {
    const times: number[] = [];
    const feed = new ResilientFeed({
      name: 't', staleAfterMs: 10_000, backoffBaseMs: 20, backoffMaxMs: 60, log: silentLogger, onState: () => {},
      hooks: { setup: async () => { times.push(Date.now()); throw new Error('x'); }, step: async () => {}, teardown: async () => {} },
    });
    feed.start();
    await until(() => times.length >= 4);
    await feed.stop();
    const d = times.slice(1).map((t, i) => t - times[i]!);
    expect(d[1]!).toBeGreaterThan(d[0]! * 0.9); // não decresce (com jitter ±20%)
    expect(Math.max(...d)).toBeLessThan(200);
  });

  it('deteta silêncio (stale) e força recuperação se persistir', async () => {
    const states: ConnectionState[] = [];
    let n = 0;
    const feed: ResilientFeed = new ResilientFeed({
      name: 't', staleAfterMs: 120, backoffBaseMs: 10, backoffMaxMs: 20, log: silentLogger,
      onState: (s) => states.push(s),
      hooks: {
        setup: async () => {},
        step: async () => { n++; if (n === 1) { feed.markData(); } await new Promise(() => {}); }, // depois nunca mais devolve
        teardown: async () => {},
      },
    });
    feed.start();
    await until(() => states.includes('recovering'), 4000);
    await feed.stop();
    expect(states.indexOf('live')).toBeLessThan(states.indexOf('stale'));
    expect(states.indexOf('stale')).toBeLessThan(states.indexOf('recovering'));
  });

  it('stop é idempotente e termina mesmo com um step pendente', async () => {
    const feed = new ResilientFeed({
      name: 't', staleAfterMs: 10_000, log: silentLogger, onState: () => {},
      hooks: { setup: async () => {}, step: () => new Promise(() => {}), teardown: async () => {} },
    });
    feed.start();
    await wait(20);
    await feed.stop();
    await feed.stop();
    expect(feed.currentState).toBe('stopped');
  });
});
