import type { z } from 'zod';
import type { AppConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import type { MarketDataService } from '../market-data-service.ts';

/**
 * Registo de ferramentas MCP. REGRA DE EXTENSÃO: cada funcionalidade nova da app (indicadores, scanners, novos coletores, novas
 * exchanges…) passa a existir para o Claude Code e o Codex acrescentando UM ficheiro em `src/mcp/tools/` com `defineTool(...)`
 * e listando-o em `tools/index.ts`. As ferramentas chamam o `MarketDataService` diretamente (a mesma fonte de verdade da API/UI).
 */
export interface ToolContext {
  svc: MarketDataService;
  cfg: AppConfig;
  log: Logger;
  /** Nomes de todas as ferramentas registadas (para a visão geral). */
  toolNames: string[];
}

export interface ToolExtra { signal: AbortSignal }

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  /** Escrita em inglês: é lida pelo modelo para escolher a ferramenta. Dizer sempre unidades, limites e avisos. */
  description: string;
  input: S;
  /** `read`: só lê. `config`: altera apenas a configuração local de recolha da app (nunca nada fora dela). */
  access: 'read' | 'config';
  handler(args: z.infer<z.ZodObject<S>>, ctx: ToolContext, extra: ToolExtra): Promise<unknown>;
}

export function defineTool<S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDef<any>;
