import type { ConnectionState } from '../contracts/index.ts';
import type { Logger } from '../logger.ts';
import { errMessage, sleep } from '../util/async.ts';

const MAX_CANCEL_STREAK = 5;

export interface FeedHooks {
  /** Antes de cada (re)ligação: recuperação de lacunas via REST, etc. `recovering` é verdadeiro após uma falha. */
  setup(recovering: boolean): Promise<void>;
  /** Uma iteração de leitura (normalmente um `await watch*()`). */
  step(): Promise<void>;
  /** Libertar a subscrição no CCXT Pro. */
  teardown(): Promise<void>;
}

export interface ResilientFeedOptions {
  name: string;
  hooks: FeedHooks;
  onState: (state: ConnectionState, info: { attempt: number; detail?: string }) => void;
  staleAfterMs: number;
  /**
   * Chamado quando há silêncio além de `staleAfterMs`. Devolve `true` se uma verificação independente (REST) confirma que o
   * mercado está apenas parado (nada de novo na exchange): nesse caso a recolha continua `live`, sem falso alarme.
   */
  verifyQuiet?: () => Promise<boolean>;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  log: Logger;
}

/**
 * Ciclo de vida resiliente de uma recolha: ligação → leitura contínua → falha/silêncio → backoff exponencial com jitter
 * → recuperação (setup) → leitura. Deteta `stale` por silêncio e força a recuperação se persistir.
 */
export class ResilientFeed {
  private stopped = false;
  private state: ConnectionState = 'stopped';
  private attempt = 0;
  private lastDataTs = 0;
  private abort = new AbortController();
  private restart: { promise: Promise<never>; reject: (e: Error) => void } = this.newRestart();
  private watchdog?: NodeJS.Timeout;
  private loop?: Promise<void>;
  private verifying = false;
  private cancelStreak = 0;

  constructor(private readonly o: ResilientFeedOptions) {}

  get currentState(): ConnectionState { return this.state; }
  get attempts(): number { return this.attempt; }
  get lastData(): number { return this.lastDataTs; }

  start(): void {
    if (this.loop) return;
    this.stopped = false;
    this.watchdog = setInterval(() => this.checkStale(), Math.max(250, Math.min(1000, this.o.staleAfterMs / 4)));
    this.watchdog.unref();
    this.loop = this.run();
  }

  /** Chamado pelos hooks quando chega um dado válido. */
  markData(): void {
    this.lastDataTs = Date.now();
    this.cancelStreak = 0;
    if (this.state !== 'live') {
      this.attempt = 0;
      this.setState('live');
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.watchdog);
    this.abort.abort();
    this.restart.reject(new Error('stopped'));
    try { await this.o.hooks.teardown(); } catch (err) { this.o.log.warn('teardown falhou', { feed: this.o.name, err }); }
    await this.loop?.catch(() => undefined);
    this.setState('stopped');
  }

  private newRestart() {
    let reject!: (e: Error) => void;
    const promise = new Promise<never>((_, rej) => { reject = rej; });
    promise.catch(() => undefined);
    return { promise, reject };
  }

  private setState(state: ConnectionState, detail?: string): void {
    if (this.state === state && detail === undefined) return;
    this.state = state;
    this.o.onState(state, { attempt: this.attempt, detail });
  }

  private checkStale(): void {
    if (this.stopped || this.lastDataTs === 0) return;
    const silent = Date.now() - this.lastDataTs;
    if (this.state === 'live' && silent > this.o.staleAfterMs) {
      if (this.o.verifyQuiet) {
        if (this.verifying) return;
        this.verifying = true;
        this.o.verifyQuiet()
          .then((quiet) => {
            if (this.stopped) return;
            if (quiet) this.lastDataTs = Date.now(); // mercado parado, não falha: renova o "último sinal de vida"
            else if (this.state === 'live') this.setState('stale', `sem dados há ${Math.round((Date.now() - this.lastDataTs) / 1000)} s`);
          })
          .catch(() => { if (!this.stopped && this.state === 'live') this.setState('stale', `sem dados há ${Math.round((Date.now() - this.lastDataTs) / 1000)} s`); })
          .finally(() => { this.verifying = false; });
        return;
      }
      this.setState('stale', `sem dados há ${Math.round(silent / 1000)} s`);
    } else if (this.state === 'stale' && silent > this.o.staleAfterMs * 3) {
      this.o.log.warn('silêncio prolongado: a forçar recuperação', { feed: this.o.name, silentMs: silent });
      this.restart.reject(new Error(`sem dados há ${Math.round(silent / 1000)} s`));
    }
  }

  private backoff(): number {
    const base = this.o.backoffBaseMs ?? 1_000;
    const max = this.o.backoffMaxMs ?? 30_000;
    const raw = Math.min(max, base * 2 ** Math.max(0, this.attempt - 1));
    return Math.round(raw * (0.8 + Math.random() * 0.4));
  }

  private async run(): Promise<void> {
    let recovering = false;
    let quiet = false; // recomeço após um cancelamento: não é falha, não mexe no estado visível
    while (!this.stopped) {
      try {
        if (!quiet) this.setState(recovering ? 'recovering' : 'connecting');
        quiet = false;
        this.restart = this.newRestart();
        await Promise.race([this.o.hooks.setup(recovering), this.restart.promise]);
        this.lastDataTs = 0;
        while (!this.stopped) {
          const step = this.o.hooks.step();
          step.catch(() => undefined);
          await Promise.race([step, this.restart.promise]);
        }
      } catch (err) {
        if (this.stopped) break;
        // UnsubscribeError: o CCXT cancelou o watch porque houve um unWatch da mesma subscrição (outra recolha da mesma stream, ou um
        // unWatch atrasado). Não é uma falha de ligação: subscreve-se logo de novo e repõe-se o que possa ter faltado (setup com
        // recovering). Se se repetir sem chegar nenhum dado, passa a falha normal para não girar em ciclo apertado.
        if ((err as Error | undefined)?.name === 'UnsubscribeError' && this.cancelStreak < MAX_CANCEL_STREAK) {
          this.cancelStreak += 1;
          recovering = true; quiet = true;
          this.o.log.debug('subscrição cancelada pelo CCXT: a subscrever de novo', { feed: this.o.name, streak: this.cancelStreak });
          continue;
        }
        this.attempt += 1;
        recovering = true;
        const wait = this.backoff();
        this.o.log.warn('recolha interrompida', { feed: this.o.name, attempt: this.attempt, retryInMs: wait, err: errMessage(err) });
        this.setState('recovering', `${errMessage(err)} — nova tentativa em ${Math.round(wait / 100) / 10} s`);
        await sleep(wait, this.abort.signal);
        // Liberta a subscrição antiga antes de recomeçar, para não acumular subscrições.
        try { await this.o.hooks.teardown(); } catch { /* melhor esforço */ }
      }
    }
  }
}
