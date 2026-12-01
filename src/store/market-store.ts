import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CandleState, DataOrigin, DerivativesMarketData, Instrument, MarketCandle, MarketTrade } from '../contracts/index.ts';
import type { FlowMinute } from '../flow/formulas.ts';
import { isFixedTimeframe, timeframeMs } from '../util/timeframe.ts';

/**
 * Persistência local em SQLite (módulo nativo `node:sqlite`, sem dependências).
 * Precisão: os preços/volumes são guardados como REAL (IEEE-754 double), exatamente o valor que o CCXT entrega —
 * o round-trip é sem perdas para esse valor. Não há precisão decimal arbitrária (ver docs/ARCHITECTURE.md).
 */

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS markets (
  instrument TEXT PRIMARY KEY,
  exchange TEXT NOT NULL,
  market_type TEXT NOT NULL,
  contract_type TEXT NOT NULL,
  symbol TEXT NOT NULL,
  native_id TEXT NOT NULL,
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  settle TEXT,
  contract_size REAL,
  expiry INTEGER,
  active INTEGER NOT NULL,
  volume_unit TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS markets_exchange ON markets(exchange, market_type);

CREATE TABLE IF NOT EXISTS candles (
  instrument TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  ts INTEGER NOT NULL,
  open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
  state TEXT NOT NULL,
  origin TEXT NOT NULL,
  reconciled INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL,
  quality TEXT,
  PRIMARY KEY (instrument, timeframe, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sync_state (
  instrument TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  covered_from INTEGER,
  covered_to INTEGER,
  history_floor INTEGER,
  last_sync_at INTEGER,
  PRIMARY KEY (instrument, timeframe)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS collector_config (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  instrument TEXT NOT NULL,
  timeframe TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  persist INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS trades (
  instrument TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  trade_id TEXT,
  ts INTEGER NOT NULL,
  price REAL NOT NULL,
  amount REAL NOT NULL,
  side TEXT,
  origin TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  raw TEXT,
  PRIMARY KEY (instrument, dedup_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS derivatives_samples (
  instrument TEXT NOT NULL,
  ts INTEGER NOT NULL,
  open_interest REAL, open_interest_value REAL, funding_rate REAL, next_funding_ts INTEGER,
  mark_price REAL, index_price REAL, methods TEXT,
  PRIMARY KEY (instrument, ts)
) WITHOUT ROWID;
/* Um minuto de fluxo (UTC) por instrumento. As colunas *_ok dizem se o gravador esteve ligado ao canal durante o minuto INTEIRO:
   só então os valores (mesmo zero) são fiáveis. Transações e liquidações são gravadas por canais independentes. */
CREATE TABLE IF NOT EXISTS flow_minutes (
  instrument TEXT NOT NULL,
  ts INTEGER NOT NULL,
  buy REAL NOT NULL DEFAULT 0, sell REAL NOT NULL DEFAULT 0, trades_ok INTEGER NOT NULL DEFAULT 0,
  liq_buy REAL NOT NULL DEFAULT 0, liq_sell REAL NOT NULL DEFAULT 0, liq_ok INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (instrument, ts)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS trades_ts ON trades(instrument, ts);
CREATE INDEX IF NOT EXISTS trades_received ON trades(received_at);
`;

export interface SyncState {
  coveredFrom: number | null;
  coveredTo: number | null;
  historyFloor: number | null;
  lastSyncAt: number | null;
}

export interface CollectorConfigRow {
  id: string;
  kind: string;
  instrument: string;
  timeframe: string | null;
  enabled: boolean;
  persist: boolean;
  createdAt: number;
}

export interface CandleGap {
  /** Primeira vela em falta (ms UTC). */
  from: number;
  /** Última vela em falta (ms UTC). */
  to: number;
  missing: number;
}

interface CandleRow {
  ts: number; open: number; high: number; low: number; close: number; volume: number;
  state: string; origin: string; reconciled: number; received_at: number; quality: string | null;
}

export class MarketStore {
  private readonly db: DatabaseSync;
  private readonly stmts = new Map<string, StatementSync>();

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000'); // o `npm run collector` pode escrever ao mesmo tempo que a app: espera em vez de falhar logo com SQLITE_BUSY
    this.db.exec(SCHEMA);
    this.dropRemovedFlowTables();
  }

  /**
   * Migração: o footprint, o ladder e o monitor foram eliminados da app (2026-11-08). As suas tabelas (níveis de preço por minuto, livro por minuto,
   * registo de blocos) e a coluna `levels_ok` já não servem a nada: apagam-se (a de níveis ocupava ~60 MB por dia e instrumento) e o ficheiro é compactado.
   */
  private dropRemovedFlowTables(): void {
    const old = ['flow_levels', 'flow_meta', 'flow_block_log', 'flow_book'];
    const present = this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${old.map(() => '?').join(',')})`).all(...old) as Array<{ name: string }>;
    let failed = false;
    for (const t of present) { try { this.db.exec(`DROP TABLE IF EXISTS ${t.name}`); } catch { failed = true; /* base ocupada por outro processo: repete-se no próximo arranque */ } }
    const cols = this.db.prepare('PRAGMA table_info(flow_minutes)').all() as Array<{ name: string }>;
    let dropped = false;
    if (cols.some((c) => c.name === 'levels_ok')) { try { this.db.exec('ALTER TABLE flow_minutes DROP COLUMN levels_ok'); dropped = true; } catch { /* coluna fica por usar: não faz mal */ } }
    if (!failed && (present.length || dropped)) { try { this.db.exec('VACUUM'); } catch { /* compactar é opcional */ } }
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) { s = this.db.prepare(sql); this.stmts.set(sql, s); }
    return s;
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---------------------------------------------------------------- mercados
  upsertMarkets(instruments: Instrument[], now = Date.now()): void {
    const s = this.stmt(`INSERT INTO markets (instrument, exchange, market_type, contract_type, symbol, native_id, base, quote, settle, contract_size, expiry, active, volume_unit, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(instrument) DO UPDATE SET native_id=excluded.native_id, base=excluded.base, quote=excluded.quote, settle=excluded.settle,
        contract_size=excluded.contract_size, expiry=excluded.expiry, active=excluded.active, volume_unit=excluded.volume_unit, updated_at=excluded.updated_at`);
    this.tx(() => {
      for (const i of instruments) {
        s.run(i.key, i.exchange, i.marketType, i.contractType, i.symbol, i.nativeId, i.base, i.quote, i.settle ?? null, i.contractSize ?? null, i.expiry ?? null, i.active ? 1 : 0, i.volumeUnit, now);
      }
    });
  }

  getMarkets(exchange: string): Instrument[] {
    const rows = this.stmt('SELECT * FROM markets WHERE exchange = ? ORDER BY symbol').all(exchange) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      key: r.instrument as string,
      exchange: r.exchange as string,
      marketType: r.market_type as Instrument['marketType'],
      contractType: r.contract_type as Instrument['contractType'],
      symbol: r.symbol as string,
      nativeId: r.native_id as string,
      base: r.base as string,
      quote: r.quote as string,
      settle: (r.settle as string | null) ?? undefined,
      contractSize: (r.contract_size as number | null) ?? undefined,
      expiry: (r.expiry as number | null) ?? undefined,
      active: r.active === 1,
      volumeUnit: r.volume_unit as Instrument['volumeUnit'],
    }));
  }

  // ------------------------------------------------------------------ velas
  /**
   * Grava velas sem nunca degradar a qualidade: uma vela reconciliada (REST, fechada) não é substituída por uma
   * atualização não reconciliada, e uma vela fechada não volta a "em formação".
   * Devolve o número de linhas efetivamente inseridas ou alteradas.
   */
  upsertCandles(candles: MarketCandle[]): number {
    if (candles.length === 0) return 0;
    const s = this.stmt(`INSERT INTO candles (instrument, timeframe, ts, open, high, low, close, volume, state, origin, reconciled, received_at, quality)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(instrument, timeframe, ts) DO UPDATE SET
        open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close, volume=excluded.volume,
        state=excluded.state, origin=excluded.origin, reconciled=excluded.reconciled, received_at=excluded.received_at, quality=excluded.quality
      WHERE NOT (candles.reconciled = 1 AND excluded.reconciled = 0)
        AND NOT (candles.state = 'closed' AND excluded.state = 'forming')
        AND (candles.open IS NOT excluded.open OR candles.high IS NOT excluded.high OR candles.low IS NOT excluded.low
             OR candles.close IS NOT excluded.close OR candles.volume IS NOT excluded.volume
             OR candles.state IS NOT excluded.state OR candles.reconciled IS NOT excluded.reconciled)`);
    return this.tx(() => {
      let changed = 0;
      for (const c of candles) {
        const r = s.run(c.instrumentKey, c.timeframe, c.ts, c.open, c.high, c.low, c.close, c.volume, c.state, c.origin, c.reconciled ? 1 : 0, c.receivedTs,
          c.quality ? JSON.stringify(c.quality) : null);
        changed += Number(r.changes);
      }
      return changed;
    });
  }

  private rowToCandle(instrumentKey: string, timeframe: string, r: CandleRow): MarketCandle {
    return {
      exchange: instrumentKey.slice(0, instrumentKey.indexOf(':')),
      instrumentKey, timeframe,
      ts: r.ts, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume,
      state: r.state as CandleState,
      origin: r.origin as DataOrigin,
      receivedTs: r.received_at,
      reconciled: r.reconciled === 1,
      quality: r.quality ? JSON.parse(r.quality) : { method: 'store' },
    };
  }

  /** Últimas `limit` velas com `ts < before` (ou as mais recentes), devolvidas por ordem cronológica. */
  getCandles(instrumentKey: string, timeframe: string, opts: { limit: number; before?: number; from?: number } = { limit: 500 }): MarketCandle[] {
    const before = opts.before ?? Number.MAX_SAFE_INTEGER;
    const from = opts.from ?? 0;
    const rows = this.stmt(`SELECT ts, open, high, low, close, volume, state, origin, reconciled, received_at, quality FROM candles
      WHERE instrument = ? AND timeframe = ? AND ts < ? AND ts >= ? ORDER BY ts DESC LIMIT ?`).all(instrumentKey, timeframe, before, from, opts.limit) as unknown as CandleRow[];
    return rows.reverse().map((r) => this.rowToCandle(instrumentKey, timeframe, r));
  }

  getCandleRange(instrumentKey: string, timeframe: string): { oldest: number; newest: number; count: number } | null {
    const r = this.stmt('SELECT MIN(ts) AS oldest, MAX(ts) AS newest, COUNT(*) AS count FROM candles WHERE instrument = ? AND timeframe = ?').get(instrumentKey, timeframe) as
      { oldest: number | null; newest: number | null; count: number };
    return r.count === 0 ? null : { oldest: r.oldest!, newest: r.newest!, count: r.count };
  }

  /**
   * Períodos em falta entre velas consecutivas (apenas timeframes fixos). Não implica erro: algumas exchanges omitem
   * períodos sem negociação. Nunca são preenchidos com dados inventados.
   */
  findGaps(instrumentKey: string, timeframe: string, range?: { from?: number; to?: number }): CandleGap[] {
    if (!isFixedTimeframe(timeframe)) return [];
    const tf = timeframeMs(timeframe);
    const rows = this.stmt(`SELECT prev, ts FROM (
        SELECT ts, LAG(ts) OVER (ORDER BY ts) AS prev FROM candles WHERE instrument = ? AND timeframe = ? AND ts >= ? AND ts <= ?
      ) WHERE prev IS NOT NULL AND ts - prev > ?`).all(instrumentKey, timeframe, range?.from ?? 0, range?.to ?? Number.MAX_SAFE_INTEGER, tf) as Array<{ prev: number; ts: number }>;
    return rows.map((r) => ({ from: r.prev + tf, to: r.ts - tf, missing: Math.round((r.ts - r.prev) / tf) - 1 }));
  }

  // -------------------------------------------------------------- sincronização
  getSyncState(instrumentKey: string, timeframe: string): SyncState {
    const r = this.stmt('SELECT covered_from, covered_to, history_floor, last_sync_at FROM sync_state WHERE instrument = ? AND timeframe = ?').get(instrumentKey, timeframe) as
      { covered_from: number | null; covered_to: number | null; history_floor: number | null; last_sync_at: number | null } | undefined;
    return { coveredFrom: r?.covered_from ?? null, coveredTo: r?.covered_to ?? null, historyFloor: r?.history_floor ?? null, lastSyncAt: r?.last_sync_at ?? null };
  }

  setSyncState(instrumentKey: string, timeframe: string, patch: Partial<SyncState>): SyncState {
    const next = { ...this.getSyncState(instrumentKey, timeframe), ...patch };
    this.stmt(`INSERT INTO sync_state (instrument, timeframe, covered_from, covered_to, history_floor, last_sync_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(instrument, timeframe) DO UPDATE SET covered_from=excluded.covered_from, covered_to=excluded.covered_to, history_floor=excluded.history_floor, last_sync_at=excluded.last_sync_at`)
      .run(instrumentKey, timeframe, next.coveredFrom, next.coveredTo, next.historyFloor, next.lastSyncAt);
    return next;
  }

  // --------------------------------------------------------- configuração de recolha
  saveCollectorConfig(row: CollectorConfigRow): void {
    this.stmt(`INSERT INTO collector_config (id, kind, instrument, timeframe, enabled, persist, created_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, persist=excluded.persist`)
      .run(row.id, row.kind, row.instrument, row.timeframe, row.enabled ? 1 : 0, row.persist ? 1 : 0, row.createdAt);
  }

  deleteCollectorConfig(id: string): boolean {
    return Number(this.stmt('DELETE FROM collector_config WHERE id = ?').run(id).changes) > 0;
  }

  listCollectorConfigs(): CollectorConfigRow[] {
    const rows = this.stmt('SELECT * FROM collector_config ORDER BY created_at').all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: r.id as string, kind: r.kind as string, instrument: r.instrument as string, timeframe: (r.timeframe as string | null),
      enabled: r.enabled === 1, persist: r.persist === 1, createdAt: r.created_at as number,
    }));
  }

  // ---------------------------------------------------------------- transações
  insertTrades(trades: MarketTrade[]): number {
    if (trades.length === 0) return 0;
    const s = this.stmt(`INSERT OR IGNORE INTO trades (instrument, dedup_key, trade_id, ts, price, amount, side, origin, received_at, raw) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    return this.tx(() => {
      let n = 0;
      for (const t of trades) {
        const r = s.run(t.instrumentKey, t.dedupKey, t.tradeId ?? null, t.ts, t.price, t.amount, t.side ?? null, t.origin, t.receivedTs, t.raw === undefined ? null : JSON.stringify(t.raw));
        n += Number(r.changes);
      }
      return n;
    });
  }

  getTrades(instrumentKey: string, opts: { limit: number; before?: number }): MarketTrade[] {
    const rows = this.stmt(`SELECT dedup_key, trade_id, ts, price, amount, side, origin, received_at FROM trades WHERE instrument = ? AND ts < ? ORDER BY ts DESC LIMIT ?`)
      .all(instrumentKey, opts.before ?? Number.MAX_SAFE_INTEGER, opts.limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      exchange: instrumentKey.slice(0, instrumentKey.indexOf(':')),
      instrumentKey,
      tradeId: (r.trade_id as string | null) ?? undefined,
      ts: r.ts as number, price: r.price as number, amount: r.amount as number,
      side: (r.side as 'buy' | 'sell' | null) ?? undefined,
      origin: r.origin as DataOrigin, receivedTs: r.received_at as number,
      dedupKey: r.dedup_key as string,
      quality: { method: 'store' },
    }));
  }

  countTrades(): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM trades').get() as { n: number }).n;
  }

  /** Retenção de transações: remove por idade e depois por limite de linhas (as mais antigas primeiro); limita também o payload bruto. */
  purgeTrades(opts: { retentionHours: number; maxRows: number; maxRawRows: number }, now = Date.now()): { aged: number; overflow: number; rawCleared: number } {
    const aged = Number(this.stmt('DELETE FROM trades WHERE received_at < ?').run(now - opts.retentionHours * 3_600_000).changes);
    const total = this.countTrades();
    let overflow = 0;
    if (total > opts.maxRows) {
      overflow = Number(this.db.prepare(`DELETE FROM trades WHERE (instrument, dedup_key) IN (SELECT instrument, dedup_key FROM trades ORDER BY received_at ASC LIMIT ?)`).run(total - opts.maxRows).changes);
    }
    let rawCleared = 0;
    const raws = (this.stmt('SELECT COUNT(*) AS n FROM trades WHERE raw IS NOT NULL').get() as { n: number }).n;
    if (raws > opts.maxRawRows) {
      rawCleared = Number(this.db.prepare(`UPDATE trades SET raw = NULL WHERE (instrument, dedup_key) IN (SELECT instrument, dedup_key FROM trades WHERE raw IS NOT NULL ORDER BY received_at ASC LIMIT ?)`).run(raws - opts.maxRawRows).changes);
    }
    return { aged, overflow, rawCleared };
  }

  // ----------------------------------------------------------------- derivados
  // ---------------------------------------------------------------- fluxo (minutos gravados)
  /** Grava minutos fechados do canal de transações (compra/venda agressiva em moeda de cotação). Idempotente (substitui o minuto). */
  upsertFlowTrades(instrumentKey: string, rows: ReadonlyArray<{ t: number; buy: number; sell: number }>): void {
    if (!rows.length) return;
    const s = this.stmt(`INSERT INTO flow_minutes (instrument, ts, buy, sell, trades_ok) VALUES (?,?,?,?,1) ON CONFLICT(instrument, ts) DO UPDATE SET buy = excluded.buy, sell = excluded.sell, trades_ok = 1`);
    this.tx(() => { for (const r of rows) s.run(instrumentKey, r.t, r.buy, r.sell); });
  }

  /** Grava minutos fechados do canal de liquidações (compras/vendas forçadas em moeda de cotação). */
  upsertFlowLiquidations(instrumentKey: string, rows: ReadonlyArray<{ t: number; liqBuy: number; liqSell: number }>): void {
    if (!rows.length) return;
    const s = this.stmt(`INSERT INTO flow_minutes (instrument, ts, liq_buy, liq_sell, liq_ok) VALUES (?,?,?,?,1) ON CONFLICT(instrument, ts) DO UPDATE SET liq_buy = excluded.liq_buy, liq_sell = excluded.liq_sell, liq_ok = 1`);
    this.tx(() => { for (const r of rows) s.run(instrumentKey, r.t, r.liqBuy, r.liqSell); });
  }

  /** Minutos gravados com início em [from, to). */
  getFlowMinutes(instrumentKey: string, from: number, to: number): FlowMinute[] {
    const rows = this.stmt(`SELECT ts, buy, sell, trades_ok, liq_buy, liq_sell, liq_ok FROM flow_minutes WHERE instrument = ? AND ts >= ? AND ts < ? ORDER BY ts`).all(instrumentKey, from, to) as Array<Record<string, number>>;
    return rows.map((r) => ({ t: r.ts!, buy: r.buy!, sell: r.sell!, liqBuy: r.liq_buy!, liqSell: r.liq_sell!, tradesComplete: r.trades_ok === 1, liqComplete: r.liq_ok === 1 }));
  }

  /** Marca um minuto gravado como não fiável (chegou uma transação/liquidação depois de o minuto ter sido fechado). */
  invalidateFlow(instrumentKey: string, ts: number, channel: 'trades' | 'liq'): void {
    const set = channel === 'trades' ? 'trades_ok = 0' : 'liq_ok = 0';
    this.stmt(`UPDATE flow_minutes SET ${set} WHERE instrument = ? AND ts = ?`).run(instrumentKey, ts);
  }

  purgeFlow(retentionDays: number, now = Date.now()): number {
    const cutoff = now - retentionDays * 86_400_000;
    return Number(this.stmt(`DELETE FROM flow_minutes WHERE ts < ?`).run(cutoff).changes);
  }

  insertDerivativesSample(d: DerivativesMarketData): void {
    this.stmt(`INSERT OR REPLACE INTO derivatives_samples (instrument, ts, open_interest, open_interest_value, funding_rate, next_funding_ts, mark_price, index_price, methods)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(d.instrumentKey, d.receivedTs, d.openInterest ?? null, d.openInterestValue ?? null, d.fundingRate ?? null, d.nextFundingTs ?? null,
      d.markPrice ?? null, d.indexPrice ?? null, d.quality.method);
  }

  getDerivativesSamples(instrumentKey: string, opts: { limit: number; since?: number }): Array<Record<string, number | null>> {
    const rows = this.stmt(`SELECT ts, open_interest AS oi, open_interest_value AS oiValue, funding_rate AS funding, next_funding_ts AS nextFunding, mark_price AS mark, index_price AS idx
      FROM derivatives_samples WHERE instrument = ? AND ts >= ? ORDER BY ts DESC LIMIT ?`).all(instrumentKey, opts.since ?? 0, opts.limit) as Array<Record<string, number | null>>;
    return rows.reverse();
  }

  purgeDerivatives(retentionDays: number, now = Date.now()): number {
    return Number(this.stmt('DELETE FROM derivatives_samples WHERE ts < ?').run(now - retentionDays * 86_400_000).changes);
  }

  close(): void {
    if (!this.db.isOpen) return;
    this.stmts.clear();
    this.db.close();
  }
}
