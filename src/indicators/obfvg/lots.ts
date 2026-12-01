/**
 * Gestão long por lotes («SAÍDAS CONSOLIDADAS», Pine linhas 2584–2786): cada SUPER BUY confirmado abre um lote na abertura da vela seguinte;
 * saídas por stop, TP (cenário 1: 50 % no TP; cenário 2: sem parcial), break-even e fecho abaixo da EMA rápida. Simulação por OHLC; não é saldo real.
 */
import { na } from './pine.ts';

export interface LotsParams { xEnabled: boolean; xUseFrom: boolean; xFrom: number; xMode: string; xBank: number; xBudget: number; xFeePct: number; xSlipTicks: number; /** Só numa carteira: % da equity por lote (0 = stake fixa `xBudget`). */ xStakePct?: number; /** Só numa carteira: base da % da stake (`cash` = saldo livre; por omissão a equity). */ xStakeBase?: string; /** Comissão (%) das saídas por ordem limite (o TP parcial); por omissão a mesma das outras. */ xMakerPct?: number; /** Derrapagem adicional, % do preço de cada execução. */ xSlipPct?: number }
export interface LotBar { t: number; o: number; h: number; l: number; c: number; emaFast: number; stLong: boolean; sigSL: number; sigTP: number }

/** Uma venda (total ou parcial) de um lote. `code`: SL, SL gap (a vela abriu abaixo do stop), BE / BE gap (stop de equilíbrio depois do TP), EMA ou TP50 (parcial). */
export interface LotExit { t: number; bar: number; price: number; portion: number; fee: number; code: string }
export interface Lot {
  id: string; entry: number; stop: number; target: number; qty: number;
  remain: number; realized: number; tpDone: boolean; xQueued: boolean; xBelow: number;
  /** Só para o relatório (não entram no cálculo): quando e a que vela se comprou, a comissão de compra e as vendas. */
  entryT: number; entryBar: number; entryFee: number; exits: LotExit[];
  /** Stake deste lote (comissão incluída; fixa ou % da equity da carteira), a dívida que ainda lhe corresponde (capital emprestado + juro) e o juro acumulado (alavancagem). */
  budget: number; debt: number; interest: number; financing: number;
}
/** Lote já totalmente vendido: uma «operação» do relatório. `net` = lucro realizado líquido (a stake já inclui a comissão de compra). */
export interface LotTrade {
  id: string; entryT: number; entryPrice: number; qty: number; exitT: number; exitPrice: number; exitComment: string;
  entryCommission: number; exitCommission: number; gross: number; net: number; bars: number; financing?: number;
}
export interface LotEvent { t: number; lot: string; kind: 'compra' | 'saida-sl' | 'saida-ema' | 'tp-parcial' | 'tp-atingido' | 'decisao-ema' | 'rejeitado' | 'liquidacao'; price: number; detail: string }
export interface LotsOut { cash: number; equity: number; openLots: number; realized: number }
/** Saldo (e limites opcionais) partilhado: numa carteira de vários ativos é o mesmo objeto para todos. */
export interface LotsPool {
  cash: number; limitReason?(cost: number, member?: unknown, need?: number): string | null; entryAllowed?(t: number): boolean;
  /** Equity da carteira ao último fecho (dimensiona o lote quando é % da equity) e parte do custo que sai do saldo (o resto é dívida). */
  equityAtClose?: number; marginFor?(cost: number): number;
  /** Bases do dimensionamento (equity / saldo livre, limitadas ao capital sem reinvestimento). */
  sizingEquity?(): number; sizingCash?(): number;
}
export interface LotRejection { t: number; qty: number; cost: number; reason: string }

export class LotsSim {
  readonly lots: Lot[] = [];
  realized = 0; paidFees = 0; closed = 0; wins = 0; losses = 0; rejected = 0;
  pending = false; pendingSL = NaN; pendingTP = NaN; pendingId = '';
  /** Juro acumulado nos lotes (alavancagem), para o relatório. */
  interestAccrued = 0;
  peak: number; maxDD = 0;
  readonly events: LotEvent[] = [];
  /** Lotes fechados, por ordem de fecho. */
  readonly closedLots: LotTrade[] = [];
  readonly rejections: LotRejection[] = [];
  /** Último fecho conhecido (marca as posições numa carteira). */
  lastMark = NaN;
  private barNo = -1;
  private readonly pool: LotsPool;
  private readonly fee: number; private readonly makerFee: number; private readonly slip: number; private readonly slipPct: number;
  /** Derrapagem de uma execução ao preço `price`: ticks (valor fixo) + % do preço. */
  private slipAt(price: number): number { return this.slip + (this.slipPct / 100) * price; }
  /** `pool`: saldo partilhado de uma carteira; sem ele, a banca é só deste ativo (`xBank`). */
  constructor(private readonly p: LotsParams, private readonly minTick: number, pool: LotsPool | null = null) {
    this.pool = pool ?? { cash: p.xBank }; this.peak = p.xBank; this.fee = p.xFeePct / 100.0; this.makerFee = (p.xMakerPct ?? p.xFeePct) / 100.0; this.slip = p.xSlipTicks * minTick; this.slipPct = p.xSlipPct ?? 0;
  }
  get cash(): number { return this.pool.cash; }
  set cash(v: number) { this.pool.cash = v; }

  private sell(q: Lot, portion: number, rawPrice: number, kind: LotEvent['kind'], t: number, why: string, exact = false, code?: string): [number, number, number] {
    const before = q.remain; const w = Math.min(portion, before);
    const px = exact ? rawPrice : Math.max(0.0, rawPrice - this.slipAt(rawPrice));
    const gross = q.qty * w * px; const fees = gross * (kind === 'tp-parcial' ? this.makerFee : this.fee);   // o TP parcial é ordem limite (maker); as restantes saídas são a mercado
    const share = before > 0 ? w / before : 1; const repay = q.debt * share; const intShare = q.interest * share;
    q.debt -= repay; q.interest -= intShare; q.financing += intShare;
    const net = gross - fees - repay;                         // o que fica no saldo depois de saldar a dívida do lote
    const profit = gross - fees - q.budget * w - intShare;     // lucro realizado do lote (a dívida é só financiamento: o que conta é o juro)
    q.remain = Math.max(0.0, q.remain - w); q.realized += profit;
    const base = kind === 'saida-ema' ? 'EMA' : q.tpDone ? 'BE' : 'SL';
    q.exits.push({ t, bar: this.barNo, price: px, portion: w, fee: fees, code: code ?? (kind === 'liquidacao' ? 'LIQ' : kind === 'tp-parcial' ? 'TP50' : base + (kind === 'saida-sl' && why.includes('gap') ? ' gap' : '')) });
    this.events.push({ t, lot: q.id, kind, price: px, detail: why });
    return [net, profit, fees];
  }
  private apply(r: [number, number, number]): void { this.cash += r[0]; this.realized += r[1]; this.paidFees += r[2]; }

  /** Valor líquido de liquidação e custo base das posições abertas ao preço `c` (resumo «Realizado / em aberto» do painel). */
  valuation(c: number): { value: number; basis: number } {
    let value = 0.0; let basis = 0.0;
    for (const q of this.lots) { value += q.qty * q.remain * Math.max(0.0, c - this.slipAt(c)) * (1 - this.fee); basis += q.budget * q.remain; }
    return { value, basis };
  }
  /** Para a carteira: valor líquido de liquidação das posições ao último fecho e quantidade de lotes abertos. */
  positionValue(): number { return this.lots.length ? this.valuation(this.lastMark).value : 0; }
  openCount(): number { return this.lots.length; }
  debtValue(): number { return this.lots.reduce((a, q) => a + q.debt, 0); }
  accrue(factor: number): number { let tot = 0; for (const q of this.lots) { if (q.debt > 0) { const i = q.debt * factor; q.debt += i; q.interest += i; tot += i; } } this.interestAccrued += tot; return tot; }
  /** Liquidação ou vencimento: vende todos os lotes ao último fecho menos a taxa (`feePct` %), sem esperar pela abertura seguinte. */
  liquidate(t: number, feePct: number, reason = 'LIQUIDAÇÃO'): void {
    for (let xi = this.lots.length - 1; xi >= 0; xi--) { const q = this.lots[xi]!; if (q.remain > 0) this.forceSell(q, xi, t, feePct, reason); }
    this.pending = false;
  }
  private forceSell(q: Lot, xi: number, t: number, feePct: number, reason: string): void {
    this.apply(this.sell(q, q.remain, this.lastMark * (1 - feePct / 100), 'liquidacao', t, reason === 'VENCIMENTO' ? 'VENCIMENTO do contrato: liquidação ao último fecho' : 'LIQUIDAÇÃO: equity abaixo da margem de manutenção', true, reason === 'VENCIMENTO' ? 'VENC' : 'LIQ'));
    this.closeLot(q, xi);
  }
  /** Funding (perpétuos): `rate` × valor de cada lote, acrescentado à dívida do lote. */
  fund(rate: number): number { let tot = 0; for (const q of this.lots) { const c = q.qty * q.remain * this.lastMark * rate; q.debt += c; q.interest += c; tot += c; } this.interestAccrued += tot; return tot; }
  /** Margem isolada: cada lote responde só pela sua margem. */
  liquidateUnder(t: number, feePct: number, maint: number): number {
    let n = 0;
    for (let xi = this.lots.length - 1; xi >= 0; xi--) {
      const q = this.lots[xi]!; const v = q.qty * q.remain * Math.max(0.0, this.lastMark - this.slipAt(this.lastMark)) * (1 - this.fee);
      if (q.remain > 0 && v - q.debt <= maint * v) { this.forceSell(q, xi, t, feePct, 'LIQUIDAÇÃO'); n++; }
    }
    return n;
  }
  private closeLot(q: Lot, xi: number): void {
    this.closed++;
    if (q.realized > 0) this.wins++; else if (q.realized < 0) this.losses++;
    this.closedLots.push(this.lotTrade(q));
    this.lots.splice(xi, 1);
  }

  /** Lotes ainda abertos ao preço `c`: quantidade que resta, valor líquido de liquidação e lucro em aberto (inclui o que já se realizou numa venda parcial). */
  openLotsAt(c: number): Array<{ id: string; entryT: number; entry: number; qty: number; value: number; unrealized: number }> {
    return this.lots.map((q) => { const value = q.qty * q.remain * Math.max(0.0, c - this.slipAt(c)) * (1 - this.fee); return { id: q.id, entryT: q.entryT, entry: q.entry, qty: q.qty * q.remain, value, unrealized: value - q.budget * q.remain + q.realized - q.interest }; });
  }

  private lotTrade(q: Lot): LotTrade {
    const portion = q.exits.reduce((a, e) => a + e.portion, 0) || 1; const last = q.exits[q.exits.length - 1]!;
    const main = last.code; const comment = q.exits.some((e) => e.code === 'TP50') && main !== 'TP50' ? `TP50 + ${main}` : main;
    const exitFee = q.exits.reduce((a, e) => a + e.fee, 0); const net = q.realized;
    return {
      id: q.id, entryT: q.entryT, entryPrice: q.entry, qty: q.qty, exitT: last.t, exitPrice: q.exits.reduce((a, e) => a + e.price * e.portion, 0) / portion, exitComment: comment,
      entryCommission: q.entryFee, exitCommission: exitFee, gross: net + q.entryFee + exitFee + q.financing, net, bars: last.bar - q.entryBar, ...(q.financing !== 0 ? { financing: q.financing } : {}),
    };
  }

  /** Fase 1 da vela: vendas devidas à abertura (stop com *gap*, saída pela EMA decidida ontem, TP na abertura); libertam saldo antes das compras. */
  openSells(b: Pick<LotBar, 't' | 'o'>): void {
    this.barNo++;
    const p = this.p;
    if (!p.xEnabled) return;
    // X_PHASE_OPEN: receitas devidas na abertura podem financiar a compra
    for (const q of this.lots) {
      if (q.remain > 0) {
        if (q.xQueued || b.o <= q.stop) this.apply(this.sell(q, q.remain, b.o, q.xQueued ? 'saida-ema' : 'saida-sl', b.t, q.xQueued ? 'SAIDA EMA na abertura' : 'SAIDA SL com gap'));
        else if (!q.tpDone && b.o >= q.target) {
          q.tpDone = true;
          if (p.xMode === '1 — 50% no TP') this.apply(this.sell(q, 0.5, b.o, 'tp-parcial', b.t, 'PARCIAL TP na abertura'));
          else this.events.push({ t: b.t, lot: q.id, kind: 'tp-atingido', price: b.o, detail: 'TP ATINGIDO: manter 100%; stop de equilibrio ativo na vela seguinte' });
        }
      }
    }
  }

  /** Fase 2: compra na abertura seguinte ao sinal (recusada sem saldo, com SL/TP inválidos ou acima dos limites da carteira). */
  openBuys(b: Pick<LotBar, 't' | 'o'>): void {
    const p = this.p; const tick = this.minTick;
    if (!p.xEnabled || !this.pending) return;
    if (this.pool.entryAllowed && !this.pool.entryAllowed(b.t)) { this.pending = false; return; }   // antes do início do período da carteira: o lote desaparece, sem registo
    // stake do lote: fixa, ou (numa carteira) % da equity da carteira ao último fecho (a do dia do sinal)
    const pct = p.xStakePct ?? 0; const base = p.xStakeBase === 'cash' ? this.pool.sizingCash?.() : (this.pool.sizingEquity?.() ?? this.pool.equityAtClose);
    const stake = pct > 0 && base !== undefined ? (base * pct) / 100 : p.xBudget;
    // X_PHASE_ENTRY: compra na abertura seguinte ao sinal
    const xe = b.o + this.slipAt(b.o);
    const geometry = !na(this.pendingSL) && !na(this.pendingTP) && this.pendingSL > 0 && this.pendingSL < b.o && this.pendingTP > b.o && stake > 0;
    const need = this.pool.marginFor ? this.pool.marginFor(stake) : stake;
    const noCash = !(this.cash + 0.00000001 >= need);
    const limit = geometry && !noCash ? (this.pool.limitReason?.(stake, this, need) ?? null) : null;
    if (geometry && !noCash && limit === null) {
      if (this.lots.length >= 500) throw new Error('Gestão: limite de 500 lotes. Reduza o histórico; nenhum lote foi descartado silenciosamente.');
      const qty = stake / (xe * (1 + this.fee));
      const q: Lot = { id: this.pendingId, entry: xe, stop: Math.floor(this.pendingSL / tick) * tick, target: Math.ceil(this.pendingTP / tick) * tick, qty, remain: 1.0, realized: 0.0, tpDone: false, xQueued: false, xBelow: 0, entryT: b.t, entryBar: this.barNo, entryFee: qty * xe * this.fee, exits: [], budget: stake, debt: stake - need, interest: 0, financing: 0 };
      this.lots.push(q);
      this.cash -= need; this.paidFees += q.qty * xe * this.fee;
      this.lastMark = xe;
      this.events.push({ t: b.t, lot: q.id, kind: 'compra', price: xe, detail: 'OHLC CONFIRMADO: compra de referencia na abertura' });
    } else {
      this.rejected++;
      this.rejections.push({ t: b.t, qty: stake / (xe * (1 + this.fee)), cost: stake, reason: !geometry ? 'SL/TP inválidos' : noCash ? 'sem saldo' : limit! });
      this.events.push({ t: b.t, lot: this.pendingId, kind: 'rejeitado', price: b.o, detail: geometry ? 'LOTE NAO ABERTO: caixa insuficiente' : 'LOTE NAO ABERTO: SL/TP invalidos face a abertura' });
    }
    this.pending = false;
  }

  /** Fase 3: o resto da vela (stop antigo primeiro; o break-even nunca retroage ao dia do TP; contagem de fechos abaixo da EMA) e o sinal novo, que só vale na abertura seguinte. */
  intrabar(b: LotBar): void {
    const p = this.p; const tick = this.minTick;
    if (!p.xEnabled) return;
    for (let xi = this.lots.length - 1; xi >= 0; xi--) {
      const q = this.lots[xi]!;
      if (q.remain > 0) {
        if (b.l <= q.stop) this.apply(this.sell(q, q.remain, q.stop, 'saida-sl', b.t, 'SAIDA SL'));
        else if (!q.tpDone && b.h >= q.target) {
          q.tpDone = true;
          if (p.xMode === '1 — 50% no TP') this.apply(this.sell(q, 0.5, q.target, 'tp-parcial', b.t, 'PARCIAL TP'));
          else this.events.push({ t: b.t, lot: q.id, kind: 'tp-atingido', price: q.target, detail: 'TP ATINGIDO: manter 100%; stop de equilibrio ativo na vela seguinte' });
        }
      }
      if (q.remain > 0) {
        q.xBelow = b.c < b.emaFast ? q.xBelow + 1 : 0;
        if (q.tpDone) {
          let xBE = (q.entry * (1 + this.fee)) / (1 - this.fee) + this.slipAt(q.entry);
          xBE = Math.ceil(xBE / tick - 0.000000001) * tick;
          q.stop = Math.max(q.stop, xBE);
          if (q.xBelow >= 2) { q.xQueued = true; this.events.push({ t: b.t, lot: q.id, kind: 'decisao-ema', price: b.c, detail: 'DECISAO EMA: sair do restante na PROXIMA abertura' }); }
        }
      } else this.closeLot(q, xi);
    }
    if (b.stLong && (!p.xUseFrom || b.t >= p.xFrom)) { this.pending = true; this.pendingSL = b.sigSL; this.pendingTP = b.sigTP; this.pendingId = String(b.t); /* `str.tostring(time)` do Pine: ms */ }
  }

  /** Fecho da vela: marca as posições, a equity (saldo + liquidação líquida) e a queda máxima. */
  mark(b: LotBar): LotsOut {
    this.lastMark = b.c;
    let value = 0.0;
    for (const q of this.lots) value += q.qty * q.remain * Math.max(0.0, b.c - this.slipAt(b.c)) * (1 - this.fee);
    const equity = this.cash + value;
    this.peak = Math.max(this.peak, equity);
    this.maxDD = Math.max(this.maxDD, 100 * (1 - equity / this.peak));
    return { cash: this.cash, equity, openLots: this.lots.length, realized: this.realized };
  }

  /** Uma vela CONFIRMADA (as três fases seguidas, para um só ativo). Devolve os valores para as séries `EX_*`. */
  step(b: LotBar): LotsOut {
    this.openSells(b); this.openBuys(b); this.intrabar(b);
    return this.mark(b);
  }
}
