import type { MarketDataBus } from '../bus/event-bus.ts';
import type { ConnectionStatus, MarketDataEvent } from '../contracts/index.ts';
import type { Logger } from '../logger.ts';
import type { MarketStore } from '../store/market-store.ts';
import { tradeQuote, type FlowMinute } from './formulas.ts';

const MIN = 60_000;
/** Um minuto só é fechado depois de passar este tempo (transações atrasadas pela rede ainda entram no minuto certo). */
export const FLOW_GRACE_MS = 5_000;
const TICK_MS = 1_000;
/** Tolerância a relógios desalinhados: transações com data futura além disto não são contabilizadas. */
const FUTURE_SKEW_MS = 2 * MIN;

export interface TrackSpec {
  /** Chave do instrumento (`bybit:swap:BTC/USDT:USDT`). */
  key: string;
  /** `inverse`: a quantidade das transações já está em contratos de `contractSize` USD. */
  kind: 'quote' | 'inverse';
  contractSize: number;
  trades: boolean;
  liquidations: boolean;
}

interface Chan { liveSince: number | null; cursor: number | null }
interface TradeAcc { buy: number; sell: number; unsided: number }
interface LiqAcc { buy: number; sell: number; unsided: number }
interface Track {
  spec: TrackSpec;
  trades: Chan; liq: Chan;
  tradeAcc: Map<number, TradeAcc>; liqAcc: Map<number, LiqAcc>;
}

/** Diferença entre o relógio de parede e o monotónico acima da qual se conclui que o computador esteve suspenso (ou o processo parado). */
export const SLEEP_GAP_MS = 5_000;
export interface FlowRecorderDeps { bus: MarketDataBus; store: MarketStore; log: Logger; now?: () => number; /** Relógio monotónico (ms); por omissão `performance.now`. */ mono?: () => number }

const floorMin = (t: number): number => Math.floor(t / MIN) * MIN;
const ceilMin = (t: number): number => Math.ceil(t / MIN) * MIN;

/**
 * Grava, minuto a minuto, o fluxo agressivo (transações com lado validado) e as liquidações das recolhas que já correm no bus.
 * Regra de integridade: um minuto só é gravado como completo (`*_ok = 1`) se o canal esteve ligado (estado `live`) durante o minuto INTEIRO
 * — minutos sem negócios mas com o canal ligado gravam-se como zero (é um valor real); minutos com o canal em baixo ficam por gravar e a
 * interface mostra «—». Uma transação sem lado conhecido invalida o seu minuto (o Delta não seria fiável).
 * Não abre ligações próprias: consome o que os coletores de transações/liquidações publicam (o `FlowService` garante que estão ativos).
 */
export class FlowRecorder {
  private readonly tracks = new Map<string, Track>();
  private timer: NodeJS.Timeout | undefined;
  private unsub: (() => void) | undefined;
  private readonly now: () => number;
  private readonly mono: () => number;
  private lastWall = 0;
  private lastMono = 0;
  lateTrades = 0;
  futureDropped = 0;
  /** Negociações de quantidade 0 ignoradas (medido: o stream de futuros da Binance emite «fantasmas» com preço 0 e quantidade 0). */
  zeroTrades = 0;

  constructor(private readonly d: FlowRecorderDeps) { this.now = d.now ?? Date.now; this.mono = d.mono ?? (() => performance.now()); }

  start(): void {
    if (this.unsub) return;
    this.unsub = this.d.bus.subscribe({ types: ['trade', 'liquidation', 'status'] }, (e) => this.onEvent(e));
    this.lastWall = this.now(); this.lastMono = this.mono();
    this.timer = setInterval(() => this.sweep(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.unsub?.(); this.unsub = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const now = this.now();
    for (const t of this.tracks.values()) this.breakChannel(t, 'trades', now, now);
    for (const t of this.tracks.values()) this.breakChannel(t, 'liq', now, now);
  }

  isTracking(key: string): boolean { return this.tracks.has(key); }

  /**
   * Passa a gravar este instrumento. `statuses` = estado atual das recolhas (para quem já está `live` antes do registo).
   * Chamar de novo atualiza as capacidades (p.ex. passou a haver liquidações).
   */
  track(spec: TrackSpec, statuses: readonly ConnectionStatus[] = []): void {
    let t = this.tracks.get(spec.key);
    if (!t) { t = { spec, trades: { liveSince: null, cursor: null }, liq: { liveSince: null, cursor: null }, tradeAcc: new Map(), liqAcc: new Map() }; this.tracks.set(spec.key, t); }
    else t.spec = spec;
    for (const s of statuses) if (s.instrumentKey === spec.key) this.onStatus(s);
  }

  untrack(key: string): void {
    const t = this.tracks.get(key);
    if (!t) return;
    const now = this.now();
    this.breakChannel(t, 'trades', now, now); this.breakChannel(t, 'liq', now, now);
    this.tracks.delete(key);
  }

  /** Minutos ainda não fechados (em memória) para a vela em formação. Completo = o canal está ligado desde o início do minuto. */
  pending(key: string, from: number, to: number): Map<number, FlowMinute> {
    const out = new Map<number, FlowMinute>();
    const t = this.tracks.get(key);
    if (!t) return out;
    const get = (m: number): FlowMinute => { let x = out.get(m); if (!x) { x = { t: m, buy: 0, sell: 0, liqBuy: 0, liqSell: 0, tradesComplete: false, liqComplete: false }; out.set(m, x); } return x; };
    const eligible = (c: Chan, m: number) => c.cursor !== null && m >= c.cursor;
    const end = Math.min(to, ceilMin(this.now()));
    for (let m = floorMin(from); m < end; m += MIN) {
      if (t.spec.trades && eligible(t.trades, m)) { const a = t.tradeAcc.get(m); if (!a || a.unsided === 0) { const x = get(m); x.buy = a?.buy ?? 0; x.sell = a?.sell ?? 0; x.tradesComplete = true; } }
      if (t.spec.liquidations && eligible(t.liq, m)) { const a = t.liqAcc.get(m); if (!a || a.unsided === 0) { const x = get(m); x.liqBuy = a?.buy ?? 0; x.liqSell = a?.sell ?? 0; x.liqComplete = true; } }
    }
    return out;
  }

  // ------------------------------------------------------------------ eventos
  private onEvent(e: MarketDataEvent): void {
    if (e.type === 'status') this.onStatus(e.status);
    else if (e.type === 'trade') this.onTrade(e.trade.instrumentKey, e.trade.ts, e.trade.price, e.trade.amount, e.trade.side);
    else if (e.type === 'liquidation') this.onLiquidation(e.liquidation.instrumentKey, e.liquidation.ts, e.liquidation.price, e.liquidation.amount, e.liquidation.quoteValue, e.liquidation.orderSide);
  }

  private onStatus(s: ConnectionStatus): void {
    const t = this.tracks.get(s.instrumentKey);
    if (!t) return;
    const which = s.kind === 'trades' ? 'trades' : s.kind === 'liquidations' ? 'liq' : null;
    if (!which) return;
    if ((which === 'trades' && !t.spec.trades) || (which === 'liq' && !t.spec.liquidations)) return;
    const chan = t[which];
    const now = this.now();
    if (s.state === 'live') {
      if (chan.liveSince === null) { chan.liveSince = now; chan.cursor = ceilMin(now); }
    } else if (chan.liveSince !== null) {
      // Transações: a ligação pode ter ficado muda antes de ser detetada → recua até ao último dado recebido. Liquidações são raras por natureza (sem recuo).
      const lastGood = which === 'trades' && s.lastDataTs !== undefined ? Math.min(now, s.lastDataTs) : now;
      this.breakChannel(t, which, now, lastGood);
    }
  }

  private onTrade(key: string, ts: number, price: number, amount: number, side: 'buy' | 'sell' | undefined): void {
    const t = this.tracks.get(key);
    if (!t || !t.spec.trades || t.trades.cursor === null) return;
    // Quantidade 0 (preço 0 ou não): não há volume; ignora-se SEM invalidar o minuto. Quantidade negativa/NaN continua a invalidá-lo.
    if (amount === 0) { this.zeroTrades++; return; }
    const m = floorMin(ts);
    if (ts > this.now() + FUTURE_SKEW_MS) { this.futureDropped++; this.markUnreliable(t, 'trades'); return; }
    if (m < t.trades.cursor) {
      // Minuto já fechado (ou anterior à ligação): se foi gravado como completo, deixa de ser fiável.
      if (t.trades.liveSince !== null && m >= ceilMin(t.trades.liveSince)) { this.lateTrades++; this.d.log.warn('transação tardia: minuto de fluxo invalidado', { key, minute: m }); this.invalidate(key, m); }
      return;
    }
    let a = t.tradeAcc.get(m);
    if (!a) { a = { buy: 0, sell: 0, unsided: 0 }; t.tradeAcc.set(m, a); }
    // A quantidade do bus já está em moeda base (o normalizador converte contratos): valor = preço × quantidade.
    const q = tradeQuote(price, amount, 'quote');
    if (q === null || side === undefined) { a.unsided++; return; }
    if (side === 'buy') a.buy += q; else a.sell += q;
  }

  private onLiquidation(key: string, ts: number, price: number, amount: number, quoteValue: number | undefined, side: 'buy' | 'sell' | undefined): void {
    const t = this.tracks.get(key);
    if (!t || !t.spec.liquidations || t.liq.cursor === null) return;
    const m = floorMin(ts);
    if (ts > this.now() + FUTURE_SKEW_MS) { this.futureDropped++; this.markUnreliable(t, 'liq'); return; }
    if (m < t.liq.cursor) { if (t.liq.liveSince !== null && m >= ceilMin(t.liq.liveSince)) this.invalidateLiq(key, m); return; }
    let a = t.liqAcc.get(m);
    if (!a) { a = { buy: 0, sell: 0, unsided: 0 }; t.liqAcc.set(m, a); }
    const q = quoteValue !== undefined && Number.isFinite(quoteValue) && quoteValue >= 0 ? quoteValue : price * amount;
    if (side === undefined || !Number.isFinite(q)) { a.unsided++; return; }
    if (side === 'buy') a.buy += q; else a.sell += q;
  }

  /** Um negócio descartado (data muito à frente do relógio local) é um negócio que não se contou: o minuto corrente deixa de ser fiável (nunca fica «completo» a zero). */
  private markUnreliable(t: Track, which: 'trades' | 'liq'): void {
    const m = floorMin(this.now());
    const chan = t[which];
    if (chan.cursor === null || m < chan.cursor) return;
    if (which === 'trades') { let a = t.tradeAcc.get(m); if (!a) { a = { buy: 0, sell: 0, unsided: 0 }; t.tradeAcc.set(m, a); } a.unsided++; }
    else { let a = t.liqAcc.get(m); if (!a) { a = { buy: 0, sell: 0, unsided: 0 }; t.liqAcc.set(m, a); } a.unsided++; }
  }

  private invalidate(key: string, m: number): void { try { this.d.store.invalidateFlow(key, m, 'trades'); } catch (err) { this.d.log.error('falha ao invalidar minuto de fluxo', { err }); } }
  private invalidateLiq(key: string, m: number): void { try { this.d.store.invalidateFlow(key, m, 'liq'); } catch (err) { this.d.log.error('falha ao invalidar minuto de fluxo', { err }); } }

  // --------------------------------------------------------------- fecho de minutos
  /**
   * Passagem do temporizador: se o relógio de parede avançou muito mais do que o monotónico (o Mac adormeceu, o processo esteve parado), o intervalo
   * NÃO foi observado — o canal pode continuar `live` mas não chegou nada. Os minutos desse intervalo não se fecham como «completos a zero»: grava-se o
   * que era seguro até ao último instante observado e o canal recomeça como se tivesse acabado de ligar.
   */
  private sweep(): void {
    const wall = this.now(); const mono = this.mono();
    if (wall - this.lastWall - (mono - this.lastMono) > SLEEP_GAP_MS) {
      for (const t of this.tracks.values()) {
        for (const which of ['trades', 'liq'] as const) {
          const chan = t[which];
          if (chan.liveSince === null) continue;
          this.breakChannel(t, which, wall, this.lastWall);
          chan.liveSince = wall; chan.cursor = ceilMin(wall);
        }
      }
      this.d.log.warn('fluxo: salto do relógio (suspensão?): os minutos em falta ficam por gravar');
    }
    this.lastWall = wall; this.lastMono = mono;
    this.tick();
  }

  tick(): void {
    const horizon = floorMin(this.now() - FLOW_GRACE_MS);
    for (const t of this.tracks.values()) { this.finalize(t, 'trades', horizon); this.finalize(t, 'liq', horizon); }
  }

  /** Fecha (grava) todos os minutos do canal anteriores a `upTo`. */
  private finalize(t: Track, which: 'trades' | 'liq', upTo: number): void {
    const chan = t[which];
    if (chan.cursor === null || chan.cursor >= upTo) return;
    const rows: Array<{ t: number; a: number; b: number }> = [];
    const acc = which === 'trades' ? t.tradeAcc : t.liqAcc;
    for (let m = chan.cursor; m < upTo; m += MIN) {
      const a = acc.get(m);
      acc.delete(m);
      if (a && a.unsided > 0) continue; // minuto com dados sem lado/valor: não é fiável, fica por gravar
      rows.push({ t: m, a: a?.buy ?? 0, b: a?.sell ?? 0 });
    }
    chan.cursor = upTo;
    try {
      if (which === 'trades') this.d.store.upsertFlowTrades(t.spec.key, rows.map((r) => ({ t: r.t, buy: r.a, sell: r.b })));
      else this.d.store.upsertFlowLiquidations(t.spec.key, rows.map((r) => ({ t: r.t, liqBuy: r.a, liqSell: r.b })));
    } catch (err) { this.d.log.error('falha ao gravar minutos de fluxo', { key: t.spec.key, err }); }
  }

  /** O canal deixou de estar ligado: grava o que é seguro (minutos terminados até `lastGood − grace`) e descarta o resto. */
  private breakChannel(t: Track, which: 'trades' | 'liq', now: number, lastGood: number): void {
    const chan = t[which];
    if (chan.liveSince === null) return;
    // O silêncio só se deteta depois de o relógio já ter fechado minutos: os minutos GRAVADOS que terminam depois do último dado recebido podem ter perdido
    // negócios (o canal pode ter morrido logo a seguir ao último dado) e deixam de ser «completos». Numa paragem limpa (`lastGood = now`) não há nada a invalidar.
    if (which === 'trades' && lastGood < now && chan.cursor !== null) {
      for (let m = floorMin(lastGood); m < chan.cursor; m += MIN) this.invalidate(t.spec.key, m);
    }
    this.finalize(t, which, Math.min(floorMin(lastGood - FLOW_GRACE_MS), floorMin(now - FLOW_GRACE_MS)));
    (which === 'trades' ? t.tradeAcc : t.liqAcc).clear();
    chan.liveSince = null; chan.cursor = null;
  }
}
