import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MarketStore } from '../../src/store/market-store.ts';

describe('migração: tabelas do footprint/ladder/monitor eliminadas', () => {
  it('apaga flow_levels/flow_meta/flow_book/flow_block_log e a coluna levels_ok, mas preserva os minutos de fluxo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctl-mig-')); const path = join(dir, 'old.db');
    try {
      const old = new DatabaseSync(path);
      old.exec(`CREATE TABLE flow_minutes (instrument TEXT NOT NULL, ts INTEGER NOT NULL, buy REAL NOT NULL DEFAULT 0, sell REAL NOT NULL DEFAULT 0, trades_ok INTEGER NOT NULL DEFAULT 0,
        liq_buy REAL NOT NULL DEFAULT 0, liq_sell REAL NOT NULL DEFAULT 0, liq_ok INTEGER NOT NULL DEFAULT 0, levels_ok INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (instrument, ts)) WITHOUT ROWID;
        CREATE TABLE flow_levels (instrument TEXT, ts INTEGER, level INTEGER, buy REAL, sell REAL);
        CREATE TABLE flow_meta (instrument TEXT PRIMARY KEY, tick REAL NOT NULL);
        CREATE TABLE flow_book (instrument TEXT, ts INTEGER);
        CREATE TABLE flow_block_log (instrument TEXT, start INTEGER);
        INSERT INTO flow_minutes (instrument, ts, buy, sell, trades_ok, levels_ok) VALUES ('x', 60000, 5, 7, 1, 1);`);
      old.close();
      const store = new MarketStore(path);
      const raw = new DatabaseSync(path);
      const tables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((t) => t.name);
      for (const t of ['flow_levels', 'flow_meta', 'flow_book', 'flow_block_log']) expect(tables, t).not.toContain(t);
      const cols = (raw.prepare('PRAGMA table_info(flow_minutes)').all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).not.toContain('levels_ok');
      raw.close();
      expect(store.getFlowMinutes('x', 0, 120_000)).toEqual([{ t: 60000, buy: 5, sell: 7, liqBuy: 0, liqSell: 0, tradesComplete: true, liqComplete: false }]);
      store.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
