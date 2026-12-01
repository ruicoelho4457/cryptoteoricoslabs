import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AppConfig } from '../config.ts';
import type { ConnectionStatus, DerivativesMarketData, MarketCandle, MarketLiquidation, MarketTrade, MarketType, OrderBookSnapshot } from '../contracts/index.ts';
import { isAggressorSideValidated } from '../normalizer/normalizer.ts';
import type { Logger } from '../logger.ts';
import { BadRequestError, NotFoundError } from '../errors.ts';
import { ParamError } from '../indicators/index.ts';
import type { AcquirableKind, Lease, MarketDataService } from '../market-data-service.ts';
import { errMessage } from '../util/async.ts';
import { handleMcpRequest } from '../mcp/server.ts';
import { EXCHANGE_NOTES_PT } from '../mcp/knowledge.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
const MAX_WS_BUFFER = 8 * 1024 * 1024;
const MAX_SUBS_PER_CLIENT = 8;

/** Vela no formato compacto enviado ao frontend. */
export function candleDto(c: MarketCandle) {
  return { t: c.ts, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume, s: c.state === 'closed' ? 'c' : 'f', r: c.reconciled, src: c.origin };
}

function statusDto(s: ConnectionStatus) {
  return { kind: s.kind, state: s.state, method: s.method, since: s.since, lastDataTs: s.lastDataTs ?? null, attempt: s.attempt, detail: s.detail ?? null, timeframe: s.timeframe ?? null, instrument: s.instrumentKey };
}

export function bookDto(b: OrderBookSnapshot) {
  return { t: b.marketTs ?? b.receivedTs, rt: b.receivedTs, seq: b.sequence ?? null, b: b.bids.map((l) => [l.price, l.amount]), a: b.asks.map((l) => [l.price, l.amount]), n: b.quality.notes ?? [] };
}
export function tradeDto(t: MarketTrade) {
  return { t: t.ts, p: t.price, a: t.amount, s: t.side ?? null, id: t.tradeId ?? null };
}
export function derivativesDto(d: DerivativesMarketData) {
  return {
    t: d.receivedTs, oi: d.openInterest ?? null, oiValue: d.openInterestValue ?? null, funding: d.fundingRate ?? null, nextFunding: d.nextFundingTs ?? null,
    mark: d.markPrice ?? null, index: d.indexPrice ?? null, src: d.origin, method: d.quality.method, notes: d.quality.notes ?? [],
  };
}
export function liquidationDto(l: MarketLiquidation) {
  return { t: l.ts, p: l.price, a: l.amount, q: l.quoteValue ?? null, side: l.orderSide ?? null };
}

type Channel = 'candles' | 'trades' | 'book' | 'derivatives' | 'liquidations';
const CHANNEL_KIND: Record<Channel, AcquirableKind> = { candles: 'candles', trades: 'trades', book: 'orderbook', derivatives: 'derivatives', liquidations: 'liquidations' };
const TRADE_BATCH_MS = 200;
const TRADE_BATCH_MAX = 60;

/** Inteiro opcional da query string: valor ausente → `undefined`; lixo ou fora dos limites → 400 (antes de qualquer pedido à exchange). */
export function dec(s: string): string {
  try { return decodeURIComponent(s); } catch { throw new BadRequestError('Parâmetro de caminho com codificação inválida'); }
}

export function intParam(q: URLSearchParams, name: string, min: number, max: number): number | undefined {
  const raw = q.get(name);
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestError(`${name} deve ser um inteiro entre ${min} e ${max}`);
  return n;
}

interface Sub { id: string; unsubscribe: () => void; lease: Lease; timer?: NodeJS.Timeout }

export interface ApiServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export async function startApiServer(cfg: AppConfig, svc: MarketDataService, log: Logger, webRoot: string, listenPort = cfg.port): Promise<ApiServer> {
  const root = resolve(webRoot);
  const allowedHosts = new Set<string>();
  /** Sem Origin (clientes locais) passa; com Origin tem de ser local. Qualquer valor ilegível («null» de iframes `sandbox`, malformado) é recusado — nunca lança. */
  const originAllowed = (origin: string | undefined, port: number): boolean => {
    if (!origin) return true;
    try { return hostAllowed(new URL(origin).host, port); } catch { return false; }
  };
  const hostAllowed = (hostHeader: string | undefined, port: number): boolean => {
    if (!hostHeader) return false;
    allowedHosts.add(`0.0.0.0:${port}`); allowedHosts.add(`localhost:${port}`); allowedHosts.add(`[::1]:${port}`);
    if (hostHeader.toLowerCase().endsWith('.onrender.com')) return true;

    return allowedHosts.has(hostHeader.toLowerCase());
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(payload);
  };

  const handleApi = async (url: URL, res: ServerResponse): Promise<void> => {
    const parts = url.pathname.split('/').filter(Boolean).slice(1); // sem "api"
    const q = url.searchParams;
    if (parts[0] === 'health') return json(res, 200, { ok: true, time: Date.now(), collectors: svc.collectorStatuses().length });
    if (parts[0] === 'exchanges' && parts.length === 1) return json(res, 200, { exchanges: svc.listExchanges() });
    if (parts[0] === 'exchanges' && parts[2] === 'market-types') return json(res, 200, await svc.marketTypes(dec(parts[1]!)));
    if (parts[0] === 'exchanges' && parts[2] === 'tickers') {
      const mt = (q.get('marketType') ?? 'spot') as MarketType;
      if (!['spot', 'swap', 'future'].includes(mt)) throw new BadRequestError('marketType inválido');
      const sort = q.get('sort');
      const symbols = q.get('keys')?.split(',').filter(Boolean);
      return json(res, 200, await svc.tickers(dec(parts[1]!), mt, { q: q.get('q') ?? undefined, quote: q.get('quote') ?? undefined, sort: sort === 'change' || sort === 'name' ? sort : 'volume', limit: intParam(q, 'limit', 1, 1000) ?? 200, symbols }));
    }
    if (parts[0] === 'search') {
      const text = q.get('q')?.trim();
      if (!text) throw new BadRequestError('q obrigatório');
      const mt = q.get('marketType') as MarketType | null;
      if (mt && !['spot', 'swap', 'future'].includes(mt)) throw new BadRequestError('marketType inválido');
      const r = await svc.searchAll(text, intParam(q, 'limit', 1, 100) ?? 40, mt ?? undefined);
      return json(res, 200, { instruments: r.map((i) => ({ key: i.key, exchange: i.exchange, symbol: i.symbol, marketType: i.marketType, contractType: i.contractType, base: i.base, quote: i.quote })) });
    }
    if (parts[0] === 'exchanges' && parts[2] === 'capabilities') {
      const mt = q.get('marketType') as MarketType | null;
      if (mt && !['spot', 'swap', 'future'].includes(mt)) throw new BadRequestError('marketType inválido');
      const ex = dec(parts[1]!);
      return json(res, 200, { ...svc.capabilities(ex, mt ?? undefined), aggressorSideValidated: isAggressorSideValidated(ex), notes: EXCHANGE_NOTES_PT[ex] ?? [] });
    }
    if (parts[0] === 'exchanges' && parts[2] === 'instruments') {
      const mt = q.get('marketType') as MarketType | null;
      if (mt && !['spot', 'swap', 'future'].includes(mt)) throw new BadRequestError('marketType inválido');
      const r = await svc.instruments(dec(parts[1]!), { marketType: mt ?? undefined, q: q.get('q') ?? undefined, limit: intParam(q, 'limit', 1, 500) ?? 100 });
      return json(res, 200, r);
    }
    if (parts[0] === 'candles') {
      const key = q.get('instrument');
      const tf = q.get('timeframe');
      if (!key || !tf) throw new BadRequestError('instrument e timeframe são obrigatórios');
      const r = await svc.candles(key, tf, { limit: intParam(q, 'limit', 1, 5000), before: intParam(q, 'before', 0, 9_999_999_999_999) });
      return json(res, 200, {
        instrument: r.instrument, timeframe: r.timeframe, hasMore: r.hasMore, gaps: r.gaps, source: r.source,
        candles: r.candles.map(candleDto),
      });
    }
    if (parts[0] === 'flow') {
      const key = q.get('instrument'); const tf = q.get('timeframe');
      const from = intParam(q, 'from', 0, 9_999_999_999_999); const to = intParam(q, 'to', 0, 9_999_999_999_999);
      if (!key || !tf || from === undefined || to === undefined) throw new BadRequestError('instrument, timeframe, from e to são obrigatórios (from/to = abertura da primeira e da última vela, ms UTC)');
      return json(res, 200, await svc.flow.get(key, tf, from, to));
    }
    if (parts[0] === 'obfvg') {
      const key = q.get('instrument'); const tf = q.get('timeframe');
      if (!key || !tf) throw new BadRequestError('instrument e timeframe são obrigatórios (history = inteiro ≥ 300 ou «max», por omissão 5000; params = JSON; format=csv devolve as colunas ST_*/EX_* por vela)');
      const hRaw = q.get('history') ?? '5000'; const history = hRaw === 'max' ? 'max' : Number(hRaw);
      let params: Record<string, unknown> = {};
      try { const raw = q.get('params'); if (raw) { const v: unknown = JSON.parse(raw); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('x'); params = v as Record<string, unknown>; } } catch { throw new BadRequestError('params tem de ser um objeto JSON'); }
      try {
        if (q.get('format') === 'csv') { const csv = await svc.obfvg.barsCsv({ instrument: key, timeframe: tf, history, params }); res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' }).end(csv); return; }
        return json(res, 200, await svc.obfvg.compute({ instrument: key, timeframe: tf, history, params }));
      } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    }
    if (parts[0] === 'portfolio') {
      const strategy = q.get('strategy') ?? 'galaxylevel_r24'; const raw = q.get('instruments');
      if (!raw) throw new BadRequestError('instruments é obrigatório (JSON com a lista de chaves de instrumento, até 500; strategy = galaxylevel_r24 (por omissão) | obfvg_saidas; timeframe = 1d por omissão; params = JSON)');
      let instruments: string[]; let params: Record<string, unknown> = {};
      try { const v: unknown = JSON.parse(raw); if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error('x'); instruments = v as string[]; } catch { throw new BadRequestError('instruments tem de ser um array JSON de strings'); }
      try { const pr = q.get('params'); if (pr) { const v: unknown = JSON.parse(pr); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('x'); params = v as Record<string, unknown>; } } catch { throw new BadRequestError('params tem de ser um objeto JSON'); }
      try { return json(res, 200, await svc.portfolios.compute({ strategy, instruments, timeframe: q.get('timeframe') ?? '1d', params })); } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    }
    if (parts[0] === 'script' && parts[1] === 'bars') {
      const key = q.get('instrument'); const tf = q.get('timeframe');
      if (!key || !tf) throw new BadRequestError('instrument e timeframe são obrigatórios (history = inteiro 100–100000 ou «max», por omissão 20000)');
      const hRaw = q.get('history') ?? '20000'; const history = hRaw === 'max' ? 'max' : Number(hRaw);
      return json(res, 200, await svc.scriptBars.bars(key, tf, history));
    }
    if (parts[0] === 'strategy') {
      const key = q.get('instrument'); const tf = q.get('timeframe'); const strategy = q.get('strategy') ?? 'galaxylevel_r24';
      if (!key || !tf) throw new BadRequestError('instrument e timeframe são obrigatórios (strategy = id, por omissão galaxylevel_r24; history = inteiro ≥ 300 ou «max», por omissão 20000; params = JSON; format=csv devolve as séries da janela de dados do Pine por vela)');
      const hRaw = q.get('history') ?? '20000'; const history = hRaw === 'max' ? 'max' : Number(hRaw);
      let params: Record<string, unknown> = {};
      try { const raw = q.get('params'); if (raw) { const v: unknown = JSON.parse(raw); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('x'); params = v as Record<string, unknown>; } } catch { throw new BadRequestError('params tem de ser um objeto JSON'); }
      try {
        if (q.get('format') === 'csv') { const csv = await svc.strategies.barsCsv({ strategy, instrument: key, timeframe: tf, history, params }); res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' }).end(csv); return; }
        return json(res, 200, await svc.strategies.compute({ strategy, instrument: key, timeframe: tf, history, params }));
      } catch (err) { if (err instanceof ParamError) throw new BadRequestError(err.message); throw err; }
    }
    if (parts[0] === 'derivatives' && parts[1] === 'history') {
      const key = q.get('instrument'); const metric = q.get('metric');
      if (!key || !metric) throw new BadRequestError('instrument e metric são obrigatórios');
      return json(res, 200, await svc.derivativesHistory(key, metric, { timeframe: q.get('timeframe') ?? undefined, limit: intParam(q, 'limit', 1, 1000), since: intParam(q, 'since', 0, 9_999_999_999_999) }));
    }
    if (parts[0] === 'derivatives' && parts[1] === 'samples') {
      const key = q.get('instrument');
      if (!key) throw new BadRequestError('instrument obrigatório');
      return json(res, 200, { samples: svc.store.getDerivativesSamples(key, { limit: intParam(q, 'limit', 1, 5000) ?? 500, since: intParam(q, 'since', 0, 9_999_999_999_999) }) });
    }
    if (parts[0] === 'collectors' && parts.length === 1) return json(res, 200, { collectors: svc.collectorStatuses().map((s) => ({ ...statusDto(s), refs: s.refs, pinned: s.pinned })) });
    throw new NotFoundError('Rota desconhecida');
  };

  const serveStatic = async (pathname: string, res: ServerResponse): Promise<void> => {
    let decoded: string;
    try { decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname); } catch { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('URL inválido'); return; }
    if (decoded.includes('\0')) { res.writeHead(400).end('URL inválido'); return; }
    const rel = normalize(decoded).replace(/^([/\\])+/, '');
    const file = join(root, rel);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end('Proibido'); return; }
    try {
      const s = await stat(file);
      if (!s.isFile()) throw new Error('não é ficheiro');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Não encontrado');
    }
  };

  let boundPort = listenPort;
  // cabeçalhos até 128 KB: a lista de até 500 ativos vai no endereço do pedido
  const server = createServer({ maxHeaderSize: 131_072 }, (req: IncomingMessage, res: ServerResponse) => {
    // Proteção contra DNS rebinding: a API sem autenticação só responde a pedidos dirigidos ao endereço local.
    if (!hostAllowed(req.headers.host, boundPort)) { res.writeHead(403).end('Host não permitido'); return; }
    // Páginas web de terceiros não podem usar este serviço (sem autenticação): Origin presente tem de ser local e pedidos que o browser marca como
    // cross-site/same-site (inclui <img>, no-cors, que não enviam Origin) são recusados. Clientes locais (curl, MCP) não enviam estes cabeçalhos.
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Uma navegação de topo (um link de outro site para a interface) só descarrega páginas estáticas e não é um pedido de dados: permite-se fora de /api e /mcp.
    const topNavigation = req.headers['sec-fetch-mode'] === 'navigate' && !url.pathname.startsWith('/api/') && url.pathname !== '/mcp';
    if (!originAllowed(req.headers.origin, boundPort) || (!topNavigation && ['cross-site', 'same-site'].includes(String(req.headers['sec-fetch-site'] ?? '')))) { res.writeHead(403).end('Origin não permitida'); return; }
    if (url.pathname === '/mcp' && cfg.mcpEnabled) {
      void handleMcpRequest(req, res, svc, cfg, log);
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405).end('Método não permitido'); return; }
    if (url.pathname.startsWith('/api/')) {
      handleApi(url, res).catch((err: unknown) => {
        const status = err instanceof NotFoundError ? 404 : err instanceof BadRequestError ? 400 : 502;
        if (status === 502) log.warn('erro na API', { path: url.pathname, err: errMessage(err) });
        json(res, status, { error: errMessage(err).replace(/^[A-Za-z]*Error: /, '') });
      });
    } else {
      serveStatic(url.pathname, res).catch((err) => { log.warn('erro a servir ficheiro', { err: errMessage(err) }); if (!res.headersSent) res.writeHead(500).end('Erro interno'); else res.destroy(); });
    }
  });

  // ---------------------------------------------------------------- WebSocket
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || !hostAllowed(req.headers.host, boundPort) || !originAllowed(req.headers.origin, boundPort)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });

  wss.on('connection', (ws: WebSocket) => {
    const subs = new Map<string, Sub>();
    /** Geração por id: um subscribe/unsubscribe posterior invalida qualquer subscrição ainda a arrancar (corrida do utilizador a trocar de ativo). */
    const gens = new Map<string, number>();
    const send = (msg: unknown) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > MAX_WS_BUFFER) { log.warn('cliente WS lento: ligação encerrada'); ws.close(1013, 'cliente lento'); return; }
      ws.send(JSON.stringify(msg));
    };
    const dropSub = (id: string) => {
      const s = subs.get(id);
      if (!s) return;
      s.unsubscribe();
      clearInterval(s.timer);
      s.lease.release();
      subs.delete(id);
    };
    ws.on('message', (data) => {
      let msg: { op?: string; id?: string; channel?: string; instrument?: string; timeframe?: string; depth?: unknown };
      try { msg = JSON.parse(data.toString()); } catch { send({ type: 'error', message: 'JSON inválido' }); return; }
      if (typeof msg.id !== 'string' || msg.id.length > 64) { send({ type: 'error', message: 'id inválido' }); return; }
      const id = msg.id;
      const gen = (gens.get(id) ?? 0) + 1;
      gens.set(id, gen);
      const stale = () => gens.get(id) !== gen;
      if (msg.op === 'unsubscribe') { dropSub(id); return; }
      const channel = (msg.channel ?? 'candles') as Channel;
      if (msg.op !== 'subscribe' || typeof msg.instrument !== 'string' || !(channel in CHANNEL_KIND)) { send({ type: 'error', id, message: 'mensagem inválida' }); return; }
      if (channel === 'candles' && typeof msg.timeframe !== 'string') { send({ type: 'error', id, message: 'timeframe obrigatório' }); return; }
      if (subs.size >= MAX_SUBS_PER_CLIENT && !subs.has(id)) { send({ type: 'error', id, message: 'demasiadas subscrições' }); return; }
      dropSub(id);
      const instrument = msg.instrument;
      const timeframe = msg.timeframe;
      void (async () => {
        try {
          const kind = CHANNEL_KIND[channel];
          // Todas as mensagens levam o instrumento (e timeframe) a que dizem respeito: o cliente valida-as (defesa em profundidade contra a corrida acima).
          const out = (m: Record<string, unknown>) => send({ ...m, i: instrument, ...(timeframe ? { tf: timeframe } : {}) });
          const tradeBuf: MarketTrade[] = [];
          // Subscreve o bus antes de arrancar o coletor, para não perder eventos iniciais.
          const unsubscribe = svc.bus.subscribe({ instrumentKey: instrument }, (ev) => {
            if (stale()) return;
            if (ev.type === 'status') {
              if (ev.status.kind === kind && (kind !== 'candles' || ev.status.timeframe === timeframe)) out({ type: 'status', id, channel, status: statusDto(ev.status) });
              return;
            }
            if (channel === 'candles') {
              if (ev.type === 'candle' && ev.candle.timeframe === timeframe) out({ type: 'candle', id, candle: candleDto(ev.candle), isNewBar: ev.isNewBar });
              else if (ev.type === 'candle-batch' && ev.timeframe === timeframe && ev.reason !== 'history') out({ type: 'candles', id, reason: ev.reason, candles: ev.candles.map(candleDto) });
            } else if (channel === 'book' && ev.type === 'orderbook-snapshot') out({ type: 'book', id, book: bookDto(ev.snapshot) });
            else if (channel === 'derivatives' && ev.type === 'derivatives') out({ type: 'derivatives', id, data: derivativesDto(ev.data) });
            else if (channel === 'liquidations' && ev.type === 'liquidation') out({ type: 'liquidation', id, liquidation: liquidationDto(ev.liquidation) });
            else if (channel === 'trades' && ev.type === 'trade') { tradeBuf.push(ev.trade); if (tradeBuf.length > TRADE_BATCH_MAX * 4) tradeBuf.splice(0, tradeBuf.length - TRADE_BATCH_MAX * 4); }
          });
          let lease: Lease;
          try { lease = await svc.acquire(kind, instrument, timeframe); } catch (err) { unsubscribe(); throw err; }
          // Entretanto o cliente trocou/cancelou este id (ou fechou): liberta tudo e não envia nada.
          if (ws.readyState !== ws.OPEN || stale()) { unsubscribe(); lease.release(); return; }
          const sub: Sub = { id, unsubscribe, lease };
          if (channel === 'trades') {
            // Lotes de 200 ms: a Binance chega a centenas de negócios por segundo e a interface só precisa da fita recente.
            sub.timer = setInterval(() => { if (tradeBuf.length) out({ type: 'trades', id, trades: tradeBuf.splice(0).slice(-TRADE_BATCH_MAX).map(tradeDto) }); }, TRADE_BATCH_MS);
            sub.timer.unref();
          }
          subs.set(id, sub);
          const exchangeId = instrument.slice(0, instrument.indexOf(':'));
          out({ type: 'subscribed', id, channel, status: statusDto(lease.collector.status()), sideValidated: channel === 'trades' ? isAggressorSideValidated(exchangeId) : undefined });
        } catch (err) {
          send({ type: 'error', id, channel, message: errMessage(err).replace(/^[A-Za-z]*Error: /, '') });
        }
      })();
    });
    ws.on('close', () => { for (const id of [...subs.keys()]) dropSub(id); });
    ws.on('error', (err) => log.debug('erro de socket cliente', { err }));
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(Number(process.env.PORT) || listenPort, '0.0.0.0', () => resolveListen());
  });
  const addr = server.address();
  boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  log.info('API a escutar', { host: cfg.host, port: boundPort });

  return {
    server,
    port: boundPort,
    close: () => new Promise<void>((resolveClose) => {
      for (const c of wss.clients) c.close(1001, 'servidor a terminar');
      wss.close();
      server.closeAllConnections();
      server.close(() => resolveClose());
    }),
  };
}
