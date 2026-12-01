import { resolve } from 'node:path';

export type LiveMode = 'auto' | 'watchOHLCV' | 'watchTrades' | 'poll';

export interface AppConfig {
  host: string;
  port: number;
  dbPath: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Exchanges ativadas (só as validadas em IMPLEMENTED_EXCHANGES recolhem dados). */
  exchanges: string[];
  /** Número de velas pedidas no carregamento inicial. */
  historyCandles: number;
  /** Tamanho de página dos pedidos REST de OHLCV. */
  ohlcvPageSize: number;
  liveMode: LiveMode;
  /** Intervalo de sondagem REST quando o modo é `poll`. */
  pollIntervalMs: number;
  /** Sem dados durante este tempo → estado `stale`. */
  staleAfterMs: number;
  /** Tempo que um coletor sem subscritores continua ativo antes de ser parado. */
  lingerMs: number;
  /** Máximo de coletores simultâneos (limite de memória/ligações). */
  maxCollectors: number;
  /** Níveis publicados do livro de ordens (por lado). */
  bookDepth: number;
  /** Intervalo mínimo entre instantâneos do livro (ms). */
  bookIntervalMs: number;
  /** Intervalo do REST de derivados (open interest, funding, mark). */
  derivativesPollMs: number;
  derivativesRetentionDays: number;
  /** Dias de retenção dos minutos de fluxo gravados (Delta de Bybit/OKX e liquidações). */
  flowRetentionDays: number;
  trades: {
    persist: boolean;
    retentionHours: number;
    maxRows: number;
    /** Guardar o payload original das transações (retenção bruta, limitada por `maxRawRows`). */
    keepRaw: boolean;
    maxRawRows: number;
  };
  /** Domínio de dados públicos da OKX (`eea.okx.com` para contas EEA). Vazio = domínio global. */
  okxHostname?: string;
  /** Servidor MCP em `/mcp` (Claude Code, Codex). */
  mcpEnabled: boolean;
  /** Pasta dos datasets exportados pelas ferramentas MCP. */
  exportDir: string;
  /** Desativa builder fees nas exchanges que a suportam (ex.: Hyperliquid). Não remove identificadores de broker. */
  builderFee: boolean;
}

function num(env: NodeJS.ProcessEnv, key: string, def: number, min = 0): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) throw new Error(`${key} inválido: ${raw}`);
  return n;
}

function bool(env: NodeJS.ProcessEnv, key: string, def: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return def;
  return ['1', 'true', 'yes'].includes(raw.toLowerCase());
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const level = (env.CTL_LOG_LEVEL ?? 'info') as AppConfig['logLevel'];
  if (!['debug', 'info', 'warn', 'error'].includes(level)) throw new Error(`CTL_LOG_LEVEL inválido: ${level}`);
  const liveMode = (env.CTL_LIVE_MODE ?? 'auto') as LiveMode;
  if (!['auto', 'watchOHLCV', 'watchTrades', 'poll'].includes(liveMode)) throw new Error(`CTL_LIVE_MODE inválido: ${liveMode}`);
  const host = env.CTL_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error('CTL_HOST tem de ser local (127.0.0.1, localhost ou ::1): a API não tem autenticação.');
  }
  return {
    host,
    port: (() => { const n = num(env, 'CTL_PORT', 8788, 1); if (n > 65535 || !Number.isInteger(n)) throw new Error(`CTL_PORT inválido: ${n}`); return n; })(),
    dbPath: resolve(env.CTL_DB_PATH ?? 'data/ctl.db'),
    logLevel: level,
    exchanges: (env.CTL_EXCHANGES ?? 'binance,coinbase,kraken,bybit,okx,kucoin,hyperliquid,bitget').split(',').map((s) => s.trim()).filter(Boolean),
    historyCandles: num(env, 'CTL_HISTORY_CANDLES', 1000, 10),
    ohlcvPageSize: num(env, 'CTL_OHLCV_PAGE_SIZE', 1000, 10),
    liveMode,
    pollIntervalMs: num(env, 'CTL_POLL_INTERVAL_MS', 5_000, 500),
    staleAfterMs: num(env, 'CTL_STALE_AFTER_MS', 20_000, 1_000),
    lingerMs: num(env, 'CTL_LINGER_MS', 20_000, 0),
    maxCollectors: num(env, 'CTL_MAX_COLLECTORS', 40, 1),
    bookDepth: num(env, 'CTL_BOOK_DEPTH', 20, 1),
    bookIntervalMs: num(env, 'CTL_BOOK_INTERVAL_MS', 250, 50),
    derivativesPollMs: num(env, 'CTL_DERIVATIVES_POLL_MS', 10_000, 1_000),
    derivativesRetentionDays: num(env, 'CTL_DERIVATIVES_RETENTION_DAYS', 7, 1),
    flowRetentionDays: num(env, 'CTL_FLOW_RETENTION_DAYS', 30, 1),
    trades: {
      persist: bool(env, 'CTL_TRADES_PERSIST', false),
      retentionHours: num(env, 'CTL_TRADES_RETENTION_HOURS', 24, 1),
      maxRows: num(env, 'CTL_TRADES_MAX_ROWS', 500_000, 1_000),
      keepRaw: bool(env, 'CTL_TRADES_KEEP_RAW', false),
      maxRawRows: num(env, 'CTL_TRADES_MAX_RAW_ROWS', 50_000, 100),
    },
    builderFee: bool(env, 'CTL_BUILDER_FEE', false),
    okxHostname: env.CTL_OKX_HOSTNAME || undefined,
    mcpEnabled: bool(env, 'CTL_MCP', true),
    exportDir: resolve(env.CTL_EXPORT_DIR ?? 'data/exports'),
  };
}
