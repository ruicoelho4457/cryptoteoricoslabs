/**
 * Emulador de ordens do TradingView para estratégias LONG (só leitura: simula, não envia nada).
 * Regras (histórico, `calc_on_every_tick=false`, `process_orders_on_close=false`, `pyramiding=0`, margem 100 %):
 *  - o script corre ao FECHO da vela e coloca ordens; executam-se na vela SEGUINTE (ver `processBar`);
 *  - ordens a mercado ao `open` ± derrapagem; *stop* de venda ao `stop` (ou ao `open` se a vela abre abaixo dele) − derrapagem;
 *  - comissão percentual em cada execução; lucro da operação líquido das duas comissões;
 *  - `equity = capital inicial + lucro líquido fechado + lucro aberto (líquido da comissão de entrada)`.
 */
export interface BrokerConfig {
  initialCapital: number;
  /** Comissão em % do valor de cada execução (`strategy.commission.percent`). */
  commissionPct: number;
  /** Derrapagem em unidades de preço (ticks × `mintick`), contra o utilizador em cada execução a mercado ou *stop*. */
  slippage: number;
  /** Derrapagem adicional em % do preço de cada execução (0 = só a de ticks). */
  slippagePct?: number;
  tick: number;
}
export interface BrokerBar { t: number; o: number; h: number; l: number; c: number }
export interface Fill { t: number; kind: 'entry' | 'exit'; comment: string; alert: string; price: number; qty: number; commission: number }
export interface Trade {
  id: number; entryT: number; entryPrice: number; entryComment: string; entryAlert: string; exitT: number; exitPrice: number; exitComment: string; exitAlert: string;
  qty: number; entryCommission: number; exitCommission: number; gross: number; net: number; bars: number;
  /** Juro da alavancagem pago nesta operação (já incluído em `net`); só existe com alavancagem. */
  financing?: number;
  /** Só nos scripts do utilizador (que também fazem short): operação vendida. Ausente = long. */
  dir?: 'short';
}

/**
 * Saldo único partilhado por vários ativos (carteira): cada `Broker` ligado a este saldo paga as entradas e recebe as saídas dele, e a equity que o script
 * lê para dimensionar é a da carteira (saldo livre + posições ao preço de fecho), fixada pelo orquestrador no início da fase de fecho de cada dia.
 */
/**
 * Quem tem posições abertas numa carteira (um `Broker`, os lotes de um ativo…): diz quanto valem ao último fecho, quantas são, quanto se deve por elas
 * (alavancagem) e sabe vendê-las à força (liquidação).
 */
export interface PoolMember {
  positionValue(): number; openCount(): number;
  /** Dívida (capital emprestado + juro acumulado) das posições abertas. */
  debtValue(): number;
  /** Acrescenta à dívida o juro de um intervalo (`factor` = taxa × tempo); devolve o juro acrescentado. */
  accrue(factor: number): number;
  /** Vende tudo ao último fecho menos a taxa (`feePct`, %); `reason` = comentário da saída (liquidação ou vencimento). */
  liquidate(t: number, feePct: number, reason?: string): void;
  /** Acrescenta à dívida o custo de funding (`rate` × valor da posição); devolve o custo. */
  fund(rate: number): number;
  /** Margem isolada: vende as posições cuja própria equity (valor − dívida) caiu abaixo de `maint` × valor; devolve quantas. */
  liquidateUnder(t: number, feePct: number, maint: number): number;
}
/** Regras da carteira além da banca e da alavancagem (ver `SharedPool`). */
export interface PoolOptions {
  /** Exposição máxima por ativo, % da equity (0 = sem limite). */
  maxPerAssetPct?: number;
  /** Reserva mínima de saldo livre, % da equity (0 = sem reserva). */
  reservePct?: number;
  /** `false`: os resultados não se reinvestem no dimensionamento (a base fica limitada ao capital inicial). */
  reinvest?: boolean;
  /** Margem das posições alavancadas: cruzada (a equity toda responde) ou isolada (cada posição responde só pela sua margem). */
  marginMode?: string;
  /** Funding dos perpétuos, % da exposição por 8 horas (0 = sem). */
  fundingPct8h?: number;
}

/**
 * Banca partilhada por vários ativos. Sem alavancagem (`leverage` = 1, o spot) cada entrada é paga por inteiro com o saldo livre. Com alavancagem > 1 cada entrada
 * usa só a margem (custo ÷ alavancagem) do saldo livre e o resto é dívida, que paga juro (`financingPctYear`, % ao ano) e se salda na saída; o poder de compra é
 * `alavancagem × equity`; se a equity cai abaixo da margem de manutenção (metade da margem inicial: 0,5 ÷ alavancagem da exposição) liquidam-se todas as posições ao fecho.
 * `equity = saldo livre + posições ao fecho − dívida`.
 */
export class SharedPool {
  cash: number; equityAtClose: number;
  /** Juro total acrescentado à dívida (pago ou ainda por pagar). */
  interestTotal = 0; liquidations = 0;
  readonly members: PoolMember[] = [];
  /** `entryFrom`: nenhuma entrada se executa antes deste instante (início do período da simulação); as ordens anteriores são descartadas sem registo. */
  readonly capital: number;
  constructor(capital: number, readonly maxPositions = 0, readonly maxInvestedPct = 0, readonly entryFrom = -Infinity, readonly leverage = 1, readonly financingPctYear = 0, readonly opts: PoolOptions = {}) { this.cash = capital; this.equityAtClose = capital; this.capital = capital; }
  /** Base do dimensionamento por % da equity: a equity da carteira, ou (sem reinvestimento) no máximo o capital inicial. */
  sizingEquity(): number { return this.opts.reinvest === false ? Math.min(this.equityAtClose, this.capital) : this.equityAtClose; }
  /** Base do dimensionamento por % do saldo livre: o saldo livre, ou (sem reinvestimento) no máximo o capital inicial. */
  sizingCash(): number { return this.opts.reinvest === false ? Math.min(this.cash, this.capital) : this.cash; }
  entryAllowed(t: number): boolean { return t >= this.entryFrom; }
  register(m: PoolMember): void { this.members.push(m); }
  openCount(): number { return this.members.reduce((a, m) => a + m.openCount(), 0); }
  /** Valor das posições abertas aos últimos preços de fecho conhecidos. */
  invested(): number { return this.members.reduce((a, m) => a + m.positionValue(), 0); }
  debt(): number { return this.members.reduce((a, m) => a + m.debtValue(), 0); }
  /** Equity agora (com os últimos preços de fecho): saldo livre + posições − dívida. */
  equityNow(): number { return this.cash + this.invested() - this.debt(); }
  /** Marca a carteira: `equity = saldo livre + posições ao fecho − dívida`. */
  mark(): void { this.equityAtClose = this.equityNow(); }
  /** Parte do custo de uma entrada que sai do saldo livre (o resto é dívida). */
  marginFor(cost: number): number { return this.leverage > 1 ? cost / this.leverage : cost; }
  /** Custos de manter as posições durante `dtMs`: o juro da dívida (só com alavancagem) e o funding dos perpétuos (sobre a exposição). */
  accrue(dtMs: number): void {
    if (!(dtMs > 0)) return;
    if (this.leverage > 1 && this.financingPctYear > 0) {
      const f = (this.financingPctYear / 100) * (dtMs / (365 * 86_400_000));
      for (const m of this.members) this.interestTotal += m.accrue(f);
    }
    const fp = this.opts.fundingPct8h ?? 0;
    if (fp > 0) { const rate = (fp / 100) * (dtMs / (8 * 3_600_000)); for (const m of this.members) this.interestTotal += m.fund(rate); }
  }
  /** Margem cruzada: equity abaixo da margem de manutenção (só com alavancagem e posições abertas). */
  needsLiquidation(): boolean { const inv = this.invested(); return this.leverage > 1 && this.opts.marginMode !== 'Isolada' && inv > 0 && this.equityNow() <= (0.5 / this.leverage) * inv; }
  /** Liquida todas as posições ao último fecho (menos `feePct` %). */
  liquidateAll(t: number, feePct: number, reason?: string): void { for (const m of this.members) if (m.openCount() > 0) m.liquidate(t, feePct, reason); this.liquidations++; }
  /** Margem isolada: liquida as posições que já não cobrem a margem de manutenção da própria posição; devolve quantas. */
  liquidateIsolated(t: number, feePct: number): number {
    if (!(this.leverage > 1) || this.opts.marginMode !== 'Isolada') return 0;
    let n = 0; for (const m of this.members) n += m.liquidateUnder(t, feePct, 0.5 / this.leverage);
    this.liquidations += n; return n;
  }
  /**
   * Razão para recusar uma entrada de custo `cost` (de que `need` sai do saldo livre; `member` = o ativo que a faz), ou null. Por esta ordem: máximo de posições,
   * exposição global (% da equity), exposição por ativo (% da equity), reserva mínima de saldo livre e, com alavancagem cruzada, o poder de compra.
   */
  limitReason(cost: number, member?: PoolMember, need = cost): string | null {
    if (this.maxPositions > 0 && this.openCount() >= this.maxPositions) return 'limite de posições';
    const eq = this.equityNow(); const inv = this.invested();
    if (this.maxInvestedPct > 0 && eq > 0 && ((inv + cost) / eq) * 100 > this.maxInvestedPct + 1e-9) return 'limite de exposição';
    const pa = this.opts.maxPerAssetPct ?? 0;
    if (pa > 0 && member && eq > 0 && ((member.positionValue() + cost) / eq) * 100 > pa + 1e-9) return 'limite por ativo';
    const rs = this.opts.reservePct ?? 0;
    if (rs > 0 && eq > 0 && this.cash - need < (rs / 100) * eq - 1e-9) return 'reserva mínima';
    if (this.leverage > 1 && this.opts.marginMode !== 'Isolada' && inv + cost > this.leverage * eq + 1e-9) return 'sem margem';
    return null;
  }
}

export interface Rejection { t: number; qty: number; cost: number; reason: string }

interface PendingEntry { qty: number; comment: string; alert: string }
interface PendingClose { comment: string; alert: string }
interface StopOrder { price: number; comment: string; alert: string }

export class Broker {
  positionSize = 0; avgPrice = NaN; netProfit = 0; commissionsPaid = 0; rejected = 0;
  /** Último preço de fecho conhecido (marca a posição na carteira). */
  lastMark = NaN;
  readonly trades: Trade[] = [];
  readonly rejections: Rejection[] = [];
  private entry: PendingEntry | null = null; private close: PendingClose | null = null; private stop: StopOrder | null = null;
  private open: { t: number; price: number; qty: number; commission: number; comment: string; alert: string; barIndex: number; debt: number; interest: number } | null = null;
  private barIndex = 0;
  private readonly decimals: number;
  constructor(readonly cfg: BrokerConfig, private readonly pool: SharedPool | null = null) { pool?.register(this); this.decimals = Math.min(12, Math.max(0, Math.ceil(-Math.log10(cfg.tick) - 1e-9))); }
  /** Preços na grelha do tick, sem ruído de vírgula flutuante (`7240.160000000001` → `7240.16`). */
  /** Preço de um *stop* de venda: arredonda-se para BAIXO ao tick (medido contra o TradingView: 51720,6969 → 51720,69, não 51720,70). */
  private floorTick(x: number): number { return Number((Math.floor(x / this.cfg.tick + 1e-9) * this.cfg.tick).toFixed(this.decimals)); }
  private snap(x: number): number { return Number((Math.round(x / this.cfg.tick) * this.cfg.tick).toFixed(this.decimals)); }

  get hasPendingEntry(): boolean { return this.entry !== null; }
  get hasPendingClose(): boolean { return this.close !== null; }
  get hasStop(): boolean { return this.stop !== null; }
  get stopPrice(): number { return this.stop?.price ?? NaN; }
  get pendingEntryQty(): number { return this.entry?.qty ?? NaN; }
  /** Instante (abertura da vela) e preço da execução da entrada da posição aberta. */
  get openEntry(): { t: number; price: number; comment: string } | null { return this.open ? { t: this.open.t, price: this.open.price, comment: this.open.comment } : null; }
  /** Índice (da vela) em que a entrada foi executada (`strategy.opentrades.entry_bar_index(0)`). */
  get openEntryBarIndex(): number { return this.open?.barIndex ?? NaN; }

  /** `strategy.entry(id, long, qty)`: substitui uma entrada pendente. */
  placeEntry(qty: number, comment: string, alert: string): void { this.entry = { qty, comment, alert }; }
  /** `strategy.close(id)`: venda a mercado de toda a posição. */
  placeClose(comment: string, alert: string): void { this.close = { comment, alert }; }
  /** `strategy.exit(id, from_entry, stop=...)`: cada chamada substitui a anterior. O preço arredonda-se para baixo ao tick. */
  placeExit(stop: number, comment: string, alert: string): void { this.stop = { price: this.floorTick(stop), comment, alert }; }

  /** Derrapagem desta execução: ticks (valor fixo) + % do preço. */
  private slip(price: number): number { return this.cfg.slippage + ((this.cfg.slippagePct ?? 0) / 100) * price; }
  private fee(price: number, qty: number): number { return (price * qty * this.cfg.commissionPct) / 100; }

  private doSell(b: BrokerBar, fills: Fill[], price: number, comment: string, alert: string): void {
    const o = this.open!; const qty = o.qty; const commission = this.fee(price, qty);
    const gross = (price - o.price) * qty; const net = gross - o.commission - commission - o.interest;
    this.trades.push({ id: this.trades.length + 1, entryT: o.t, entryPrice: o.price, entryComment: o.comment, entryAlert: o.alert, exitT: b.t, exitPrice: price, exitComment: comment, exitAlert: alert, qty, entryCommission: o.commission, exitCommission: commission, gross, net, bars: this.barIndex - o.barIndex, ...(o.interest !== 0 ? { financing: o.interest } : {}) });
    this.netProfit += net; this.commissionsPaid += commission; if (this.pool) this.pool.cash += price * qty - commission - o.debt; this.positionSize = 0; this.avgPrice = NaN; this.open = null; this.stop = null;
    fills.push({ t: b.t, kind: 'exit', comment, alert, price, qty, commission });
  }
  private fillsNow: Fill[] = []; private closedAtOpen = false;

  /**
   * Executa as ordens colocadas ao fecho da vela anterior contra a vela `b` (open → extremos), em três fases que uma carteira pode intercalar
   * entre ativos: `openSells` (venda a mercado à abertura; liberta saldo) → `openBuys` (entrada à abertura) → `intrabar` (stop dentro da vela). Um só ativo usa `processBar`.
   */
  openSells(b: BrokerBar): void {
    this.fillsNow = []; this.closedAtOpen = false;
    if (this.close && this.positionSize > 0) { this.doSell(b, this.fillsNow, this.snap(b.o - this.slip(b.o)), this.close.comment, this.close.alert); this.closedAtOpen = true; }
  }
  openBuys(b: BrokerBar): void {
    const fills = this.fillsNow;
    if (!this.closedAtOpen && this.entry && this.positionSize === 0 && this.pool && !this.pool.entryAllowed(b.t)) return;   // antes do início do período: a ordem desaparece, sem registo
    if (!this.closedAtOpen && this.entry && this.positionSize === 0) {
      const price = this.snap(b.o + this.slip(b.o)); const qty = this.entry.qty; const commission = this.fee(price, qty);
      const cost = price * qty + commission; const need = this.pool ? this.pool.marginFor(cost) : cost; const avail = this.pool ? this.pool.cash : this.netProfit + this.cfg.initialCapital;
      const reason = qty <= 0 ? 'quantidade nula' : need > avail + 1e-9 ? 'sem saldo' : this.pool?.limitReason(cost, this, need) ?? null;
      if (reason === null) {
        if (this.pool) this.pool.cash -= need;
        this.positionSize = qty; this.avgPrice = price; this.lastMark = price; this.commissionsPaid += commission;
        this.open = { t: b.t, price, qty, commission, comment: this.entry.comment, alert: this.entry.alert, barIndex: this.barIndex, debt: cost - need, interest: 0 };
        fills.push({ t: b.t, kind: 'entry', comment: this.entry.comment, alert: this.entry.alert, price, qty, commission });
      } else { this.rejected++; this.rejections.push({ t: b.t, qty, cost, reason }); }
    }
  }
  intrabar(b: BrokerBar): Fill[] {
    const fills = this.fillsNow;
    this.entry = null; this.close = null;
    if (this.positionSize > 0 && this.stop) {
      const s = this.stop.price;
      const hit = b.o <= s ? b.o : b.l <= s ? s : NaN;
      if (!Number.isNaN(hit)) this.doSell(b, fills, this.snap(hit - this.slip(hit)), this.stop.comment, this.stop.alert);
    }
    if (this.positionSize === 0) this.stop = null;
    this.barIndex++;
    return fills;
  }
  processBar(b: BrokerBar): Fill[] { this.openSells(b); this.openBuys(b); return this.intrabar(b); }

  /** Para a carteira: valor da posição ao último fecho e quantas posições abertas (0 ou 1). */
  positionValue(): number { return this.positionSize > 0 ? this.positionSize * this.lastMark : 0; }
  openCount(): number { return this.positionSize > 0 ? 1 : 0; }
  debtValue(): number { return this.open?.debt ?? 0; }
  accrue(factor: number): number { const o = this.open; if (!o || o.debt <= 0) return 0; const i = o.debt * factor; o.debt += i; o.interest += i; return i; }
  fund(rate: number): number { const o = this.open; if (!o) return 0; const c = this.positionSize * this.lastMark * rate; o.debt += c; o.interest += c; return c; }
  /** Liquidação (ou vencimento): vende tudo ao último fecho menos a taxa (`feePct` %), sem esperar pela abertura seguinte. */
  liquidate(t: number, feePct: number, reason = 'LIQUIDAÇÃO'): void {
    if (!this.open) return;
    this.entry = null; this.close = null;
    this.doSell({ t, o: this.lastMark, h: this.lastMark, l: this.lastMark, c: this.lastMark }, [], this.lastMark * (1 - feePct / 100), reason, '');
  }
  liquidateUnder(t: number, feePct: number, maint: number): number {
    if (!this.open) return 0; const v = this.positionSize * this.lastMark;
    if (v - this.open.debt <= maint * v) { this.liquidate(t, feePct); return 1; }
    return 0;
  }
  /** Base do dimensionamento por % da equity (numa carteira, sem reinvestimento, limitada ao capital inicial). */
  sizingBase(c: number): number { return this.pool ? this.pool.sizingEquity() : this.equity(c); }
  /** Base do dimensionamento por % do saldo livre (só numa carteira; sozinho é a equity). */
  freeCash(c: number): number { return this.pool ? this.pool.sizingCash() : this.equity(c); }

  /** `strategy.equity` ao preço `c`. */
  equity(c: number): number { return this.pool ? this.pool.equityAtClose : this.cfg.initialCapital + this.netProfit + this.openProfit(c); }
  /** Lucro aberto ao preço `c`, líquido da comissão de entrada já paga. */
  openProfit(c: number): number { return this.open ? (c - this.open.price) * this.open.qty - this.open.commission - this.open.interest : 0; }
}
