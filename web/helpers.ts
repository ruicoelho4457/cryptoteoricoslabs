import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

const html = readFileSync(join(process.cwd(), 'web', 'index.html'), 'utf8');
const bodyHtml = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');

/** Monta o corpo real de web/index.html (os módulos procuram os elementos por id) e limpa o armazenamento local. */
export function mountDom(): void {
  // O jsdom não implementa estes métodos do browser.
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  document.body.innerHTML = bodyHtml;
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
}

export const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function installMatchMedia(narrow = false): void {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('max-width') ? narrow : false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

export class HttpErr extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** `fetch` simulado: o handler recebe o URL e devolve o corpo JSON (ou lança HttpErr). Devolve o registo dos pedidos. */
export function installFetch(handler: (url: URL) => unknown): string[] {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const u = new URL(String(input), 'http://localhost');
    calls.push(u.pathname + u.search);
    try {
      return new Response(JSON.stringify(await handler(u)), { status: 200 });
    } catch (e) {
      if (e instanceof HttpErr) return new Response(JSON.stringify({ error: e.message }), { status: e.status });
      throw e;
    }
  }));
  return calls;
}

export function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

/** WebSocket simulado: o teste decide quando abre, quando chegam mensagens e quando o servidor fecha a ligação. */
export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  static get last(): FakeWebSocket { return FakeWebSocket.instances.at(-1)!; }
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeWebSocket.instances.push(this); }
  send(data: string): void { this.sent.push(JSON.parse(data) as Record<string, unknown>); }
  close(): void { this.readyState = 3; this.onclose?.(); }
  open(): void { this.readyState = 1; this.onopen?.(); }
  receive(m: unknown): void { this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }); }
}
export function installWebSocket(): void {
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
}
