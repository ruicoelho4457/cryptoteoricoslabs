/**
 * Worker isolado que corre o código do utilizador (ver `src/script/engine.ts`). Cada execução usa um Worker novo, que o painel termina no fim (ou ao fim do tempo máximo).
 * Sem DOM, cookies nem armazenamento do browser; a rede e as APIs de comunicação são retiradas do âmbito global ANTES de o código do utilizador correr.
 */
import { runScript, type RunRequest } from '../../src/script/run.ts';

const ctx = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };
const post = ctx.postMessage.bind(ctx);
for (const k of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches', 'BroadcastChannel', 'Worker', 'SharedWorker', 'WebAssembly', 'navigator', 'location']) {
  try { Object.defineProperty(self, k, { value: undefined, writable: false, configurable: false }); } catch { /* já bloqueado */ }
}
const toBars = (a: number[][]): RunRequest['bars'] => a.map((b) => ({ t: b[0]!, o: b[1]!, h: b[2]!, l: b[3]!, c: b[4]!, v: b[5]! }));
ctx.onmessage = (e: MessageEvent<{ code: string; lang: 'js' | 'pine'; bars: number[][]; values: Record<string, unknown>; tick: number; amountStep: number | null; maxMs: number; extra: Record<string, number[][]>; meta: RunRequest['meta'] }>) => {
  const m = e.data;
  const extra: Record<string, RunRequest['bars']> = {}; for (const [k, v] of Object.entries(m.extra ?? {})) extra[k] = toBars(v);
  const req: RunRequest = { code: m.code, lang: m.lang, bars: toBars(m.bars), values: m.values, tick: m.tick, amountStep: m.amountStep, maxMs: m.maxMs, extra, meta: m.meta };
  try { post({ ok: true, result: runScript(req) }); } catch (err) { post({ ok: false, message: (err as Error).message }); }
};
