/**
 * Emulador de ordens para os scripts do utilizador: long E short, no estilo do TradingView (histórico, `calc_on_every_tick=false`, `pyramiding=0`, margem 100 %).
 * O script corre ao FECHO da vela e coloca ordens; executam-se na vela SEGUINTE: a mercado ao `open` ± derrapagem; `stop` ao nível (ou ao `open` se a vela abre para lá dele) ± derrapagem;
 * `limit` ao nível (ou ao `open` se abre para lá dele), sem derrapagem. Se numa mesma vela o stop e o limite são atingíveis, vale o que o caminho O→H→L→C ou O→L→H→C (o do extremo
 * mais perto da abertura primeiro) atinge antes. Só leitura: simula, nunca envia nada. Independente do `Broker` das estratégias nativas (que fica intacto).
 */
import type { Trade } from '../strategies/broker.ts';

export type Dir = 'long' | 'short';
export interface ScriptBrokerConfig {
  initialCapital: number; commissionPct: number;
  /** Derrapagem em ticks (× `tick`) e em % do preço, contra o utilizador em cada execução a mercado ou stop. */
  slippageTicks: number; slippagePct: number; tick: number; amountStep: number | null;
  /** Tamanho por omissão das entradas sem `qty`: % da equity, valor em dinheiro ou quantidade fixa. */
  qtyType: 'percent_of_equity' | 'cash' | 'fixed'; qtyValue: number;
}
export interface SBar { t: number; o: number; h: number; l: number; c: number }
interface EntryOrder { id: string; dir: Dir; qty: number | null; comment: string }
interface CloseOrder { id: string | null; comment: string }
interface Trail { offset: number; activation: number | null }
interface ExitComments { profit: string | null; loss: string | null; trail: string | null }
interface ExitOrder { id: string; from: string | null; stop: number | null; limit: number | null; comment: string; trail: Trail | null; comments: ExitComments | null; extreme: number; active: boolean; trailStop: number | null }
interface Position { id: string; dir: Dir; qty: number; price: number; t: number; commission: number; comment: string; barIndex: number }

export class ScriptBroker {
  netProfit = 0; commissionsPaid = 0; rejected = 0; lastClose = NaN;
  readonly trades: Trade[] = [];
  readonly rejections: Array<{ t: number; reason: string }> = [];
  private pos: Position | null = null; private barIndex = 0;
  private entries: EntryOrder[] = []; private closes: CloseOrder[] = []; private exits: ExitOrder[] = [];
  private readonly dec: number;
  constructor(readonly cfg: ScriptBrokerConfig) { this.dec = Math.min(12, Math.max(0, Math.ceil(-Math.log10(cfg.tick) - 1e-9))); }

  private snap(x: number): number { return Number((Math.round(x / this.cfg.tick) * this.cfg.tick).toFixed(this.dec)); }
  private slip(p: number): number { return this.cfg.slippageTicks * this.cfg.tick + (this.cfg.slippagePct / 100) * p; }
  private fee(p: number, q: number): number { return (p * q * this.cfg.commissionPct) / 100; }

  get positionSize(): number { return this.pos ? (this.pos.dir === 'long' ? this.pos.qty : -this.pos.qty) : 0; }
  get avgPrice(): number { return this.pos?.price ?? NaN; }
  get openEntry(): { t: number; price: number; comment: string; dir: Dir } | null { return this.pos ? { t: this.pos.t, price: this.pos.price, comment: this.pos.comment, dir: this.pos.dir } : null; }
  get hasPendingOrders(): boolean { return this.entries.length + this.closes.length > 0; }
  get pendingEntries(): readonly EntryOrder[] { return this.entries; }
  get pendingCloses(): readonly CloseOrder[] { return this.closes; }

  /** `strategy.entry`: ordem a mercado para a vela seguinte; a última chamada com o mesmo id substitui a anterior. */
  placeEntry(id: string, dir: Dir, qty: number | null, comment: string): void { this.entries = this.entries.filter((e) => e.id !== id); this.entries.push({ id, dir, qty, comment }); }
  /** `strategy.close(id)` (só se a posição tem esse id) ou `strategy.close_all()` (`id` null). */
  placeClose(id: string | null, comment: string): void { this.closes.push({ id, comment }); }
  /** `strategy.exit`: stop e/ou limite da posição (de `from`, ou de qualquer entrada); cada chamada com o mesmo id substitui a anterior. Duram enquanto a posição durar. */
  placeExit(id: string, from: string | null, stop: number | null, limit: number | null, comment: string, trail: Trail | null = null, comments: ExitComments | null = null): void {
    const prev = this.exits.find((e) => e.id === id); this.exits = this.exits.filter((e) => e.id !== id);
    // o trailing stop mantém o seu estado (máximo/mínimo desde a entrada, ativação) quando o script volta a chamar strategy.exit na vela seguinte
    this.exits.push({ id, from, stop, limit, comment, trail, comments, extreme: trail && prev?.trail ? prev.extreme : NaN, active: trail && prev?.trail ? prev.active : false, trailStop: trail && prev?.trail ? prev.trailStop : null });
  }
  cancelAll(): void { this.entries = []; this.closes = []; this.exits = []; }

  /** Equity ao preço `c`: capital + lucro fechado + lucro aberto (líquido da comissão de entrada). */
  equity(c: number): number { return this.cfg.initialCapital + this.netProfit + this.openProfit(c); }
  openProfit(c: number): number { const p = this.pos; return p ? (p.dir === 'long' ? 1 : -1) * (c - p.price) * p.qty - p.commission : 0; }

  /** Quantidade por omissão (ou a pedida), arredondada para baixo ao passo da exchange. */
  qtyFor(requested: number | null, price: number): number {
    let q: number;
    if (requested !== null) q = requested;
    else if (this.cfg.qtyType === 'fixed') q = this.cfg.qtyValue;
    else if (this.cfg.qtyType === 'cash') q = this.cfg.qtyValue / price;
    else q = ((this.cfg.qtyValue / 100) * this.equity(this.lastClose)) / price;
    const step = this.cfg.amountStep;
    if (step && step > 0) q = Math.floor(q / step + 1e-9) * step;
    return Number.isFinite(q) && q > 0 ? q : 0;
  }

  private open(b: SBar, e: EntryOrder, price: number): void {
    let qty = this.qtyFor(e.qty, price);
    // tamanho por omissão (sem `qty` pedida): reduz-se ao que o saldo paga com a comissão (p. ex. 100 % da equity); uma `qty` explícita acima do saldo é recusada
    const room = this.equity(this.lastClose);
    if (e.qty === null && qty > 0 && price * qty * (1 + this.cfg.commissionPct / 100) > room) {
      qty = room / (price * (1 + this.cfg.commissionPct / 100)); const st = this.cfg.amountStep; if (st && st > 0) qty = Math.floor(qty / st + 1e-9) * st; if (qty < 0) qty = 0;
    }
    const commission = this.fee(price, qty);
    if (qty <= 0) { this.rejected++; this.rejections.push({ t: b.t, reason: 'quantidade nula' }); return; }
    // margem 100 %: o valor da posição não pode passar da equity disponível
    if (price * qty + commission > this.equity(this.lastClose) + 1e-9) { this.rejected++; this.rejections.push({ t: b.t, reason: 'sem saldo' }); return; }
    this.commissionsPaid += commission;
    this.pos = { id: e.id, dir: e.dir, qty, price, t: b.t, commission, comment: e.comment, barIndex: this.barIndex };
  }
  private close(b: SBar, price: number, comment: string): void {
    const p = this.pos!; const commission = this.fee(price, p.qty); const sign = p.dir === 'long' ? 1 : -1;
    const gross = sign * (price - p.price) * p.qty; const net = gross - p.commission - commission;
    this.trades.push({ id: this.trades.length + 1, entryT: p.t, entryPrice: p.price, entryComment: p.comment || p.id, entryAlert: '', exitT: b.t, exitPrice: price, exitComment: comment, exitAlert: '', qty: p.qty, entryCommission: p.commission, exitCommission: commission, gross, net, bars: this.barIndex - p.barIndex, ...(p.dir === 'short' ? { dir: 'short' as const } : {}) });
    this.netProfit += net; this.commissionsPaid += commission; this.pos = null; this.exits = [];
  }

  /** Executa as ordens pendentes (colocadas ao fecho da vela anterior) contra a vela `b`. */
  processBar(b: SBar): void {
    // 1 · a mercado, à abertura: fechos e depois entradas (uma entrada contrária inverte a posição)
    for (const c of this.closes) if (this.pos && (c.id === null || c.id === this.pos.id)) this.close(b, this.snap(this.pos.dir === 'long' ? b.o - this.slip(b.o) : b.o + this.slip(b.o)), c.comment || 'close');
    this.closes = [];
    for (const e of this.entries) {
      if (this.pos && this.pos.dir === e.dir) continue;   // pyramiding 0: já há posição nesse sentido
      if (this.pos) this.close(b, this.snap(this.pos.dir === 'long' ? b.o - this.slip(b.o) : b.o + this.slip(b.o)), e.comment || 'reversão');
      this.open(b, e, this.snap(e.dir === 'long' ? b.o + this.slip(b.o) : b.o - this.slip(b.o)));
    }
    this.entries = [];
    // 2 · stop e limite dentro da vela
    const p = this.pos;
    if (p) {
      const ex = this.exits.filter((x) => x.from === null || x.from === p.id);
      const long = p.dir === 'long';
      // stop efetivo de cada ordem: o stop fixo e o do trailing (o mais perto do preço)
      const eff = (x: ExitOrder): { price: number; trail: boolean } | null => {
        const f = x.stop; const t = x.trailStop; if (f === null && t === null) return null;
        if (f === null) return { price: t!, trail: true }; if (t === null) return { price: f, trail: false };
        return long ? (t > f ? { price: t, trail: true } : { price: f, trail: false }) : (t < f ? { price: t, trail: true } : { price: f, trail: false });
      };
      let stop: { x: ExitOrder; price: number; trail: boolean } | null = null; let limit: ExitOrder | null = null;
      for (const x of ex) {
        const e = eff(x); if (e && (!stop || (long ? e.price > stop.price : e.price < stop.price))) stop = { x, ...e };
        if (x.limit !== null && (!limit || (long ? x.limit < limit.limit! : x.limit > limit.limit!))) limit = x;
      }
      const stopAt = (s: number): number | null => (long ? (b.o <= s ? b.o : b.l <= s ? s : null) : (b.o >= s ? b.o : b.h >= s ? s : null));
      const limAt = (s: number): number | null => (long ? (b.o >= s ? b.o : b.h >= s ? s : null) : (b.o <= s ? b.o : b.l <= s ? s : null));
      const sHit = stop ? stopAt(stop.price) : null; const lHit = limit ? limAt(limit.limit!) : null;
      if (sHit !== null || lHit !== null) {
        // ordem dos acontecimentos: ao `open` primeiro; senão pelo caminho O→H→L→C (extremo de cima mais perto da abertura) ou O→L→H→C
        const upFirst = b.h - b.o < b.o - b.l;
        const stopFirst = sHit !== null && lHit === null ? true : lHit !== null && sHit === null ? false : (stopAt(stop!.price) === b.o ? true : limAt(limit!.limit!) === b.o ? false : long ? !upFirst : upFirst);
        if (stopFirst && sHit !== null) { const c = stop!.x.comments; this.close(b, this.snap(long ? sHit - this.slip(sHit) : sHit + this.slip(sHit)), (stop!.trail ? c?.trail : c?.loss) ?? stop!.x.comment ?? 'stop'); }
        else if (lHit !== null) this.close(b, this.snap(lHit), limit!.comments?.profit ?? limit!.comment ?? 'limit');
      }
      // trailing: no fim da vela (a posição ainda aberta) atualiza-se o extremo e o stop da vela seguinte
      if (this.pos) for (const x of ex) {
        if (!x.trail) continue;
        x.extreme = Number.isNaN(x.extreme) ? (long ? b.h : b.l) : long ? Math.max(x.extreme, b.h) : Math.min(x.extreme, b.l);
        if (!x.active && (x.trail.activation === null || (long ? x.extreme >= x.trail.activation : x.extreme <= x.trail.activation))) x.active = true;
        if (x.active) { const cand = long ? x.extreme - x.trail.offset : x.extreme + x.trail.offset; x.trailStop = x.trailStop === null ? cand : long ? Math.max(x.trailStop, cand) : Math.min(x.trailStop, cand); }
      }
    }
    this.barIndex++;
  }
}
