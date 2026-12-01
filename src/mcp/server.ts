import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import { BadRequestError, NotFoundError, type MarketDataService } from '../market-data-service.ts';
import { errMessage } from '../util/async.ts';
import type { AnyTool, ToolContext } from './registry.ts';
import { ALL_TOOLS } from './tools/index.ts';

const MAX_RESULT_CHARS = 120_000;
const MAX_BODY_BYTES = 1_000_000;

export function createMcpServer(ctx: ToolContext, tools: AnyTool[] = ALL_TOOLS): McpServer {
  const server = new McpServer({ name: 'crypto-teoricos-labs', version: '0.2.0' }, {
    instructions:
      'CRYPTO TEÓRICOS LABS: read-only crypto market data (candles, trades, order book, derivatives, liquidations) from Binance, Coinbase, Kraken, Bybit, OKX, KuCoin, Hyperliquid and Bitget. ' +
      'Call app_overview first, then get_data_semantics. Use export_dataset for bulk analysis and watch_* for live aggregates. There is no trading or account access.',
  });
  for (const def of tools) {
    server.registerTool(def.name, {
      title: def.title,
      description: def.description,
      inputSchema: def.input,
      annotations: { readOnlyHint: def.access === 'read', destructiveHint: false, idempotentHint: def.access === 'read', openWorldHint: true },
    }, async (args: unknown, extra: { signal: AbortSignal }) => {
      const t0 = Date.now();
      try {
        const result = await def.handler(args as never, ctx, { signal: extra.signal });
        const text = JSON.stringify(result);
        ctx.log.info('mcp tool', { tool: def.name, ms: Date.now() - t0, bytes: text.length });
        if (text.length > MAX_RESULT_CHARS) {
          return { isError: true, content: [{ type: 'text' as const, text: `Result too large (${text.length} chars). Reduce limit/seconds or use export_dataset to write a file.` }] };
        }
        return { content: [{ type: 'text' as const, text }] };
      } catch (err) {
        const known = err instanceof BadRequestError || err instanceof NotFoundError;
        ctx.log.warn('mcp tool falhou', { tool: def.name, ms: Date.now() - t0, err: errMessage(err) });
        const msg = errMessage(err).replace(/^[A-Za-z]*Error: /, '');
        return { isError: true, content: [{ type: 'text' as const, text: known ? msg : `Tool failed: ${msg}` }] };
      }
    });
  }
  return server;
}

/** Endpoint `POST /mcp` (Streamable HTTP, sem sessão: cada pedido é independente). Chamado depois das verificações de Host/Origin. */
export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, svc: MarketDataService, cfg: AppConfig, log: Logger): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: use POST (stateless MCP endpoint)' }, id: null }));
    return;
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY_BYTES) { res.writeHead(413).end('Pedido demasiado grande'); return; }
    chunks.push(c as Buffer);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
    return;
  }
  const toolNames = ALL_TOOLS.map((t) => t.name);
  const server = createMcpServer({ svc, cfg, log, toolNames });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    log.error('mcp pedido falhou', { err });
    if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null })); }
  }
}
