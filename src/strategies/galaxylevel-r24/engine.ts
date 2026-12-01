/**
 * «Galaxylevel r24 — Backtest» — porte vela a vela do Pine do utilizador, pela MESMA ordem de avaliação: 1) o broker executa as ordens colocadas ao
 * fecho da vela anterior; 2) o script corre ao fecho com o estado do broker; 3) coloca ordens. `na` = NaN. As primitivas com memória atualizam-se SEMPRE.
 * Só o que influencia ordens ou desenho foi portado: as divergências de baixa, BOOM/DUMP, upthrust, SPRING-sem-squeeze, «bull bias» e os restantes
 * desenhos desligados (constantes `false` no Pine) não têm efeito nas ordens nem no gráfico.
 */
import { Atr, Ema, Extreme, NA, Rsi, Sma, Stdev, na } from '../../indicators/obfvg/pine.ts';
import { isPivot } from '../../indicators/rsidiv.ts';
import { Broker, type Fill, type SharedPool } from '../broker.ts';
import { STAKE_FIXA, STAKE_LIVRE, type GlParams } from './params.ts';

export interface GlBar { t: number; o: number; h: number; l: number; c: number; v: number }
/** Valores do BTC (contexto) na vela do mesmo instante: `ta.ema(close, 50)` e `ta.rsi(close, 14)` calculados sobre a série do BTC. */
export interface BtcBar { t: number; c: number; ema: number; rsi: number }

/** Contexto do BTC por instante: `ta.ema(close, 50)` e `ta.rsi(close, 14)` sobre a série do próprio BTC (velas fechadas, mesmo timeframe). */
export function btcContext(ctx: ReadonlyArray<{ t: number; c: number }>): Map<number, BtcBar> {
  const m = new Map<number, BtcBar>(); const e = new Ema(50); const r = new Rsi(14);
  for (const k of ctx) m.set(k.t, { t: k.t, c: k.c, ema: e.update(k.c), rsi: r.update(k.c) });
  return m;
}

const ID_ESTRELA = 'BUY ★'; const ID_RUTURA = 'BUY ★★';

/** `ta.linreg(source, len, 0)`: reta de mínimos quadrados nas últimas `len` velas, avaliada na última (`intercept + slope × (len − 1)`); `na` com `na` na janela. */
export class Linreg {
  private readonly w: number[] = [];
  constructor(private readonly len: number) {}
  update(y: number): number {
    this.w.push(y); if (this.w.length > this.len) this.w.shift();
    if (this.w.length < this.len) return NA;
    const n = this.len; let sy = 0; let sxy = 0;
    for (let i = 0; i < n; i++) { const v = this.w[i]!; if (na(v)) return NA; sy += v; sxy += i * v; }
    const sx = (n * (n - 1)) / 2; const sxx = ((n - 1) * n * (2 * n - 1)) / 6;
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx); const intercept = (sy - slope * sx) / n;
    return intercept + slope * (n - 1);
  }
}

export interface GlRec {
  barIndex: number; t: number;
  ema21: number; ema72: number; ema200: number; entryPrice: number; velasPosicao: number;
  score: number; sqzMom: number; bbwp: number; fish: number; rsi: number; atr14: number; volRatio: number; btcRsi: number; btcUp: number;
  buyRaw: number; starQualified: number; sigS: number; r24Breakout: number; position: number; equity: number;
}
export type GlMark = 'buyStar' | 'buyRutura' | 'holdStar' | 'holdRutura' | 'exitStar' | 'exitRutura';

export class GalaxylevelR24 {
  readonly broker: Broker;
  readonly recs: GlRec[] = [];
  readonly marks: Array<{ t: number; kind: GlMark }> = [];
  readonly supported: boolean;
  private n = 0;
  // histórico
  private readonly C: number[] = []; private readonly H: number[] = []; private readonly L: number[] = []; private readonly O: number[] = [];
  private readonly cvdA: number[] = []; private readonly obvA: number[] = []; private readonly rsiA: number[] = []; private readonly phSmc: number[] = []; private readonly wA: number[] = [];
  // indicadores
  private readonly e21 = new Ema(21); private readonly e72 = new Ema(72); private readonly e200 = new Ema(200); private readonly e50 = new Ema(50);
  private readonly atr14 = new Atr(14); private readonly atr20 = new Atr(20); private readonly sma20 = new Sma(20); private readonly sd20 = new Stdev(20);
  private readonly hh20 = new Extreme(20, 'max'); private readonly ll20 = new Extreme(20, 'min'); private readonly lin = new Linreg(20);
  private readonly fishLo = new Extreme(10, 'min'); private readonly fishHi = new Extreme(10, 'max');
  private readonly rsi14 = new Rsi(14); private readonly volSma20 = new Sma(20); private readonly volFastS = new Sma(20); private readonly volSlowS = new Sma(100);
  private readonly cvdHi = new Extreme(50, 'max'); private readonly obvHi = new Extreme(50, 'max'); private readonly brk = new Extreme(20, 'max');
  private readonly rangeHi = new Extreme(100, 'max'); private readonly rangeLo = new Extreme(100, 'min'); private readonly lowest20 = new Extreme(20, 'min');
  // estado `var` do Pine
  private prevEma72 = NA; private prevEma21 = NA; private prevVolFast = NA; private prevCvdHi = NA; private prevObvHi = NA; private prevBrk = NA; private prevLowest20 = NA;
  private squeezeBars = 0; private maxSqzBarsRecent = 0; private barsOutSqz = 1000; private sqzArmed = false;
  private fx = NA; private cvd = 0; private obv = NA;
  private lastPriceLowD = NA; private prevPriceLowD = NA; private lastCvdLow = NA; private prevCvdLow = NA; private lastPriceLowBar = NA;
  private lastObvLow = NA; private prevObvLow = NA; private lastRsiLow = NA; private prevRsiLow = NA;
  private scBarIdx = NA;
  private starQualifiedPrev = false; private lastQualifiedStarBar = NA; private r24Prev = false; private r24LastSignal = NA;
  private atrDoSinal = NA; private maximoPosicao = NA; private prolongou = false; private ordemAtiva = '';

  /** `pool`: saldo partilhado de uma carteira (a equity para dimensionar e o dinheiro das entradas são os da carteira). */
  constructor(readonly p: GlParams, readonly tick: number, private readonly amountStep: number | null, tf: string, pool: SharedPool | null = null) {
    this.supported = tf === '1d';
    this.broker = new Broker({ initialCapital: p.initialCapital, commissionPct: p.commissionPct, slippage: p.slippageTicks * tick, slippagePct: p.slippagePct ?? 0, tick }, pool);
  }
  get length(): number { return this.n; }

  private fills: Fill[] = [];
  /** Fase de abertura: executa as ordens colocadas ao fecho anterior (numa carteira, o orquestrador chama-a para todos os ativos antes de qualquer fecho). */
  begin(bar: GlBar): Fill[] { this.fills = this.broker.processBar({ t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c }); return this.fills; }
  /** Numa carteira o broker corre em fases entre ativos; entrega-se aqui o que ele executou antes de chamar `finish`. */
  setFills(f: Fill[]): void { this.fills = f; }
  step(bar: GlBar, btc: BtcBar | undefined): { fills: Fill[]; rec: GlRec } { this.begin(bar); return this.finish(bar, btc); }
  /** Fase de fecho: o script corre ao fecho da vela e coloca as ordens para a seguinte. */
  finish(bar: GlBar, btc: BtcBar | undefined): { fills: Fill[]; rec: GlRec } {
    const p = this.p; const { t, o, h, l, c, v } = bar; const i = this.n; const fills = this.fills;
    this.C.push(c); this.H.push(h); this.L.push(l); this.O.push(o);

    // EMAs, ATR e inclinação da EMA72
    const ema21 = this.e21.update(c); const ema72 = this.e72.update(c); const ema200 = this.e200.update(c); const ema50 = this.e50.update(c);
    const trendBear = ema21 < ema72;
    const atr14 = this.atr14.update(h, l, c);
    const ema72Slope = (ema72 - this.prevEma72) / Math.max(atr14, 1e-10);
    const ema72NotHardDown = ema72Slope > -0.15;

    // BB squeeze (Bollinger dentro do Keltner), momento (linreg) e BBWP
    const bbBasis = this.sma20.update(c); const bbDev = 2.0 * this.sd20.update(c);
    const bbUpper = bbBasis + bbDev; const bbLower = bbBasis - bbDev;
    const kcSma = bbBasis; const kcAtr = this.atr20.update(h, l, c);
    const kcUpper = kcSma + 1.5 * kcAtr; const kcLower = kcSma - 1.5 * kcAtr;
    const sqzON = bbLower > kcLower && bbUpper < kcUpper; const sqzOFF = bbLower < kcLower && bbUpper > kcUpper;
    const midHL = (this.hh20.update(h) + this.ll20.update(l)) / 2.0;
    const sqzMom = this.lin.update(c - (midHL + kcSma) / 2.0);
    const momBull = sqzMom > 0.0;
    const bbWidthPct = (bbUpper - bbLower) / Math.max(bbBasis, 1e-10); this.wA.push(bbWidthPct);
    const bbwpN = Math.min(252, i - (20 - 1)); const bbwpLenA = Math.max(bbwpN, 1);
    let bbwpRaw = NA;
    if (!na(bbWidthPct)) { let cnt = 0; for (let j = Math.max(0, i - bbwpLenA); j < i; j++) if (this.wA[j]! <= bbWidthPct) cnt++; bbwpRaw = (100 * cnt) / bbwpLenA; }
    const bbwp = bbwpN < 50 ? NA : bbwpRaw;
    const extremeSqz = sqzON && bbwp < 20.0;

    // contadores do squeeze (a ordem das instruções é a do Pine)
    if (sqzON) { this.squeezeBars += 1; this.maxSqzBarsRecent = this.sqzArmed ? Math.max(this.maxSqzBarsRecent, this.squeezeBars) : this.squeezeBars; this.barsOutSqz = 0; this.sqzArmed = true; }
    else { this.squeezeBars = 0; this.barsOutSqz += 1; }
    const sqzRelease = sqzOFF && this.sqzArmed && this.barsOutSqz <= 3;
    if (!sqzON && (sqzOFF || this.barsOutSqz >= 3)) this.sqzArmed = false;
    const sqzQuality = this.squeezeBars >= 20 ? 3 : this.squeezeBars >= 12 ? 2 : this.squeezeBars >= 6 ? 1 : 0;
    const relStrong = sqzRelease && this.maxSqzBarsRecent >= 6;
    const sqzQualityOk = this.squeezeBars >= 6 || relStrong;

    // Fisher («v6»: fecho, 0,66, sem suavização)
    const fishLow = this.fishLo.update(l); const fishHigh = this.fishHi.update(h); const fishRng = fishHigh - fishLow;
    const rawFx = 0.66 * ((c - fishLow) / Math.max(fishRng, 1e-10) - 0.5) + 0.66 * (na(this.fx) ? 0 : this.fx);
    this.fx = Math.max(Math.min(rawFx, 0.999), -0.999);
    const fish = 0.5 * Math.log((1.0 + this.fx) / (1.0 - this.fx));
    const fishBull = fish > 0.0;

    // volume, CVD aproximado, OBV, RSI
    const volSma20 = this.volSma20.update(v);
    const hlRange = h - l; const buyVol = hlRange === 0 ? 0.0 : ((c - l) / hlRange) * v; const sellVol = hlRange === 0 ? 0.0 : ((h - c) / hlRange) * v;
    this.cvd += buyVol - sellVol; const cvd = this.cvd; this.cvdA.push(cvd);
    const change = i === 0 ? NA : c - this.C[i - 1]!; const sgn = na(change) ? NA : change > 0 ? 1 : change < 0 ? -1 : 0;
    this.obv = na(sgn) ? NA : (na(this.obv) ? 0 : this.obv) + sgn * v; const obvVal = this.obv; this.obvA.push(obvVal);
    const rsiVal = this.rsi14.update(c); this.rsiA.push(rsiVal);

    // divergências de alta (pivôs de mínimo do preço, esquerda/direita 5): RSI/CVD/OBV lidos na vela do pivô
    const divR = 5; const win = (a: number[]): number[] => a.slice(Math.max(0, a.length - (divR + divR + 1)));
    const newPriceLow = isPivot(win(this.L), divR, divR, 'low');
    if (newPriceLow) {
      this.prevPriceLowD = this.lastPriceLowD; this.lastPriceLowD = this.L[i - divR]!; this.lastPriceLowBar = i - divR;
      this.prevCvdLow = this.lastCvdLow; this.lastCvdLow = this.cvdA[i - divR]!; this.prevObvLow = this.lastObvLow; this.lastObvLow = this.obvA[i - divR]!;
      this.prevRsiLow = this.lastRsiLow; this.lastRsiLow = this.rsiA[i - divR]!;
    }
    const bullDivAge = !na(this.lastPriceLowBar) ? i - this.lastPriceLowBar : 999; const bullDivDecay = bullDivAge > 20 ? 0.7 : 1.0;
    const inLook = !na(this.lastPriceLowBar) && i - this.lastPriceLowBar <= 60;
    const priceLower = this.lastPriceLowD < this.prevPriceLowD;
    const cvdBullDiv = !na(this.prevPriceLowD) && !na(this.prevCvdLow) && priceLower && this.lastCvdLow > this.prevCvdLow && inLook;
    const obvBullDiv = !na(this.prevPriceLowD) && !na(this.prevObvLow) && priceLower && this.lastObvLow > this.prevObvLow && inLook;
    const rsiBullDiv = !na(this.prevPriceLowD) && !na(this.prevRsiLow) && priceLower && this.lastRsiLow > this.prevRsiLow && rsiVal < 55 && inLook;

    // Wyckoff selling climax, spring
    const bigVol = v > 2.0 * volSma20; const wideRange = h - l > 1.5 * atr14; const closeUpperHalf = c > l + (h - l) * 0.5; const inDowntrend = c < ema50 && ema21 < ema72;
    if (bigVol && wideRange && closeUpperHalf && inDowntrend) this.scBarIdx = i;
    const recentSC = !na(this.scBarIdx) && i - this.scBarIdx <= 100;
    const lowest20 = this.lowest20.update(l); const priorLow = this.prevLowest20;
    const springUp = l < priorLow && c > priorLow && c > (h + l) / 2.0 && v > volSma20 * 0.7;

    // CHoCH de alta (último swing: pivô de máximo mais recente nos últimos 50 velas)
    this.phSmc.push(isPivot(win(this.H), 5, 5, 'high') ? this.H[i - 5]! : NA);
    let lastPhVal = NA; for (let k = 0; k < 50 && i - k >= 0; k++) { const x = this.phSmc[i - k]!; if (!na(x)) { lastPhVal = x; break; } }
    const prevClose = i > 0 ? this.C[i - 1]! : NA;
    const chochBull = trendBear && !na(lastPhVal) && c > lastPhVal && prevClose <= lastPhVal;

    // pontuação 0–100 (mesma ordem de somas do Pine)
    let score = 0.0;
    score += extremeSqz ? 15.0 : sqzON ? 8.0 : 0.0;
    score += sqzQuality >= 2 ? 10.0 : sqzQuality >= 1 ? 5.0 : 0.0;
    score += rsiBullDiv ? 12.0 * bullDivDecay : 0.0; score += cvdBullDiv ? 10.0 * bullDivDecay : 0.0; score += obvBullDiv ? 8.0 * bullDivDecay : 0.0;
    score += recentSC ? 10.0 : 0.0; score += springUp ? 10.0 : 0.0; score += chochBull ? 5.0 : 0.0;
    score += fishBull ? 8.0 : 0.0; score += momBull ? 7.0 : 0.0; score += ema72NotHardDown ? 5.0 : 0.0;

    // contexto do BTC (mesmo instante) e filtros do BUY
    const btcTime = btc?.t ?? NA; const btcClose = btc?.c ?? NA; const btcEma = btc?.ema ?? NA; const btcRsi = btc?.rsi ?? NA;
    const btcUp = btcClose > btcEma; const lowCond = rsiVal < 55 && c <= o; const goodCond = btcUp && !lowCond;
    const volFast = this.volFastS.update(v); const volSlow = this.volSlowS.update(v);
    const volRatio = volSlow > 0 ? volFast / volSlow : NA; const volDry = volRatio < 0.8;
    const cvdHi = this.cvdHi.update(cvd); const obvHiV = this.obvHi.update(obvVal);
    const accHi = cvd >= this.prevCvdHi || obvVal >= this.prevObvHi;
    const brkV = this.brk.update(h); const brkHi = c > this.prevBrk;
    const starSetup = btcUp && volDry && (accHi || brkHi);
    const rHi = this.rangeHi.update(h); const rLo = this.rangeLo.update(l); const rangePos = rHi > rLo ? (c - rLo) / (rHi - rLo) : NA;
    const starCtx = btcRsi >= 70.0 || rangePos <= 0.15;
    const flowDiv = cvdBullDiv || obvBullDiv;
    const buyBase = fishBull && momBull && sqzQualityOk && ema72NotHardDown && score >= 50.0;
    const buyRaw = buyBase && flowDiv;

    // BUY ★ (acumulação ou rutura + contexto) e BUY ★★ (rutura com expansão de volume), com cooldown e gatilho por flanco
    const starLocalLevel = i > 0 ? this.H[i - 1]! : NA;
    const starLocalTrigger = c > starLocalLevel && c > ema21 && ema21 > this.prevEma21;
    const starReady = i >= 100 && !na(btcTime) && btcTime === t && !na(btcClose) && !na(btcEma) && !na(btcRsi) && !na(volSlow) && volSlow > 0 && !na(v) && v > 0 && !na(atr14) && atr14 > 0 && !na(starLocalLevel);
    const starQualified = this.supported && starReady && ((starSetup && starCtx) || (buyRaw && goodCond && starCtx)) && starLocalTrigger;
    const cooldownClear = na(this.lastQualifiedStarBar) || i - this.lastQualifiedStarBar > 10;
    const sigS = starQualified && !this.starQualifiedPrev && cooldownClear;
    this.starQualifiedPrev = starQualified; if (sigS) this.lastQualifiedStarBar = i;
    const r24Rvol = this.prevVolFast > 0 ? v / this.prevVolFast : NA; const r24ClosePosition = h > l ? (c - l) / (h - l) : 0.0;
    const r24Qualified = this.supported && starReady && starLocalTrigger && btcUp && starCtx && !volDry && brkHi && c > o && r24ClosePosition >= 0.70 && r24Rvol >= 2.0;
    const r24CooldownClear = na(this.r24LastSignal) || i - this.r24LastSignal > 10;
    const r24Breakout = r24Qualified && !this.r24Prev && r24CooldownClear && !sigS;
    if (sigS || r24Breakout) this.r24LastSignal = i;
    this.r24Prev = r24Qualified;

    // estratégia: uma posição LONG por símbolo; saída às 20 velas, ou às 40 se a posição se prolongou
    const estrelaDisponivel = sigS && p.modoEntradas !== 'Só BUY ★★'; const ruturaDisponivel = r24Breakout && p.modoEntradas !== 'Só BUY ★';
    const janela = t >= p.inicioEntradas && t <= p.fimEntradas;
    const openLong = this.broker.positionSize > 0;
    let ordemEstrela = false; let ordemRutura = false; let manter40 = false; let sair20 = false; let sair40 = false; let velasPosicao = NA;
    if (this.supported) {
      if (openLong) {
        velasPosicao = i - this.broker.openEntryBarIndex + 1;
        this.maximoPosicao = Math.max(na(this.maximoPosicao) ? h : this.maximoPosicao, h);
        const precoEntrada = this.broker.avgPrice;
        if (velasPosicao === 20) {
          this.prolongou = this.maximoPosicao >= precoEntrada + 3.0 * this.atrDoSinal && c >= precoEntrada + 1.5 * this.atrDoSinal && c >= ema21;
          manter40 = this.prolongou; sair20 = !this.prolongou;
        } else if (velasPosicao === 40 && this.prolongou) sair40 = true;
        if (sair20 || sair40) this.broker.placeClose(this.ordemAtiva === ID_ESTRELA ? 'EXIT ★' : 'EXIT ★★', '');
      } else {
        this.maximoPosicao = NA; this.prolongou = false;
        if (janela && (estrelaDisponivel || ruturaDisponivel) && this.broker.equity(c) > 0 && c > 0) {
          const pct = (estrelaDisponivel ? p.pesoEstrela : p.pesoRutura) / 100.0;
          const valor = p.tipoStake === STAKE_FIXA ? p.stake : p.tipoStake === STAKE_LIVRE ? this.broker.freeCash(c) * pct : this.broker.sizingBase(c) * pct;
          const qtdBruta = valor / (c * 1);
          const lote = this.amountStep ?? 0; const quantidade = lote > 0 ? Math.floor(qtdBruta / lote) * lote : qtdBruta;
          if (quantidade > 0) {
            this.atrDoSinal = atr14; this.ordemAtiva = estrelaDisponivel ? ID_ESTRELA : ID_RUTURA;
            this.broker.placeEntry(quantidade, this.ordemAtiva, '');
            ordemEstrela = estrelaDisponivel; ordemRutura = !estrelaDisponivel;
          }
        }
      }
    }
    const gestaoEstrela = this.ordemAtiva === ID_ESTRELA; const gestaoRutura = this.ordemAtiva === ID_RUTURA;
    if (ordemEstrela) this.marks.push({ t, kind: 'buyStar' }); if (ordemRutura) this.marks.push({ t, kind: 'buyRutura' });
    if (manter40 && gestaoEstrela) this.marks.push({ t, kind: 'holdStar' }); if (manter40 && gestaoRutura) this.marks.push({ t, kind: 'holdRutura' });
    if ((sair20 || sair40) && gestaoEstrela) this.marks.push({ t, kind: 'exitStar' }); if ((sair20 || sair40) && gestaoRutura) this.marks.push({ t, kind: 'exitRutura' });

    const rec: GlRec = {
      barIndex: i, t, ema21, ema72, ema200, entryPrice: openLong ? this.broker.avgPrice : NA, velasPosicao,
      score, sqzMom, bbwp, fish, rsi: rsiVal, atr14, volRatio, btcRsi, btcUp: btcUp ? 1 : 0,
      buyRaw: buyRaw ? 1 : 0, starQualified: starQualified ? 1 : 0, sigS: sigS ? 1 : 0, r24Breakout: r24Breakout ? 1 : 0, position: this.broker.positionSize, equity: this.broker.equity(c),
    };
    // memória `[1]` para a vela seguinte
    this.prevEma72 = ema72; this.prevEma21 = ema21; this.prevVolFast = volFast; this.prevCvdHi = cvdHi; this.prevObvHi = obvHiV; this.prevBrk = brkV; this.prevLowest20 = lowest20;
    this.recs.push(rec); this.n++;
    return { fills, rec };
  }
}
