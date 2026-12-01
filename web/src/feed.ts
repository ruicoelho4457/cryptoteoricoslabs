import type { StatusDto } from './api.ts';
import { matches } from './match.ts';
import { events } from './state.ts';

type Msg = Record<string, any> & { type: string; id?: string };
interface Sub { params: Record<string, unknown>; handler: (m: Msg) => void }

export type LinkState = 'connecting' | 'open' | 'down';

/**
 * Uma única ligação WebSocket à app, com várias subscrições (velas, livro, transações, derivados, liquidações), reconexão com
 * recuo exponencial e re-subscrição automática. Guarda o último estado de cada recolha para a barra de estado.
 */
class FeedClient {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: number | undefined;
  private readonly subs = new Map<string, Sub>();
  link: LinkState = 'connecting';
  readonly statuses = new Map<string, StatusDto>();

  subscribe(id: string, params: Record<string, unknown>, handler: (m: Msg) => void): void {
    this.subs.set(id, { params, handler });
    this.statuses.delete(id);
    this.send({ op: 'subscribe', id, ...params });
    this.connect();
  }

  unsubscribe(id: string): void {
    if (!this.subs.delete(id)) return;
    this.statuses.delete(id);
    this.send({ op: 'unsubscribe', id });
    events.emit('feed-status');
  }

  private send(msg: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  connect(): void {
    clearTimeout(this.timer);
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = sock;
    this.setLink('connecting');
    sock.onopen = () => {
      const reconnected = this.attempt > 0;
      this.attempt = 0;
      this.setLink('open');
      for (const [id, s] of this.subs) this.send({ op: 'subscribe', id, ...s.params });
      if (reconnected) events.emit('feed-reconnected');
    };
    sock.onmessage = (ev) => {
      let m: Msg;
      try { m = JSON.parse(ev.data as string); } catch { return; }
      const sub = m.id ? this.subs.get(m.id) : undefined;
      if (m.id && sub && !matches(sub, m)) return; // mensagem tardia de uma subscrição anterior com o mesmo id
      if (m.id && (m.type === 'status' || m.type === 'subscribed') && m.status) { this.statuses.set(m.id, m.status as StatusDto); events.emit('feed-status'); }
      sub?.handler(m);
    };
    sock.onclose = () => {
      if (this.ws !== sock) return;
      this.ws = null;
      this.statuses.clear();
      this.setLink('down');
      this.attempt += 1;
      this.timer = window.setTimeout(() => this.connect(), Math.min(15_000, 500 * 2 ** this.attempt));
    };
    sock.onerror = () => sock.close();
  }

  private setLink(l: LinkState): void { this.link = l; events.emit('feed-link', l); events.emit('feed-status'); }
}

export const feed = new FeedClient();
