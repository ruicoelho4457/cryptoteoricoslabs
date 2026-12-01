0.0.0.0import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { MarketStore } from './store/market-store.ts';
import { MarketDataService } from './market-data-service.ts';
import { startApiServer } from './api/server.ts';

const here = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const cfg = loadConfig();
  const log = createLogger(cfg.logLevel);
  const store = new MarketStore(cfg.dbPath);
  const svc = new MarketDataService(cfg, store, log);
  const api = await startApiServer(cfg, svc, log, join(here, '..', 'dist', 'web'));
  log.info('CRYPTO TEÓRICOS LABS pronto', { url: `http://${cfg.host}:${api.port}`, exchanges: cfg.exchanges, db: cfg.dbPath });
  svc.warmCatalogs();
  void svc.resumePinned();

  let closing = false;
  const shutdown = async (signal: string, exitCode = 0) => {
    if (closing) return;
    closing = true;
    log.info('a terminar', { signal });
    const force = setTimeout(() => { log.error('terminação forçada após timeout'); process.exit(1); }, 10_000);
    force.unref();
    await api.close();
    await svc.shutdown();
    store.close();
    log.info('terminado');
    process.exit(exitCode);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => log.error('promessa rejeitada sem tratamento', { err }));
  // Uma exceção síncrona não tratada deixa o processo num estado indefinido: regista-se e termina de forma ordenada (em vez de continuar meio avariado).
  process.on('uncaughtException', (err) => { log.error('exceção não tratada: a terminar', { err }); void shutdown('uncaughtException', 1); });
}

main().catch((err) => {
  if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
    process.stderr.write(`A porta já está em uso: a app provavelmente já está a correr (abre o endereço no browser). Para outra porta: CTL_PORT=8790 npm run start\n`);
  } else {
    process.stderr.write(`Falha no arranque: ${err instanceof Error ? err.stack : String(err)}\n`);
  }
  process.exit(1);
});
