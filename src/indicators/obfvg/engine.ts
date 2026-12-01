/**
 * OB/FVG v14.7.4-R — porte vela a vela do script Pine do utilizador. Mantém a ORDEM de avaliação do Pine; tudo o que é `var` é estado do motor.
 * `na` = NaN (ver `pine.ts`). Fase 1: base, regime, CVD, HTF, reversão, zonas, pontuação, sinais, níveis (ver docs/superpowers/plans/2026-11-08-obfvg-indicator.md).
 */
import type { ObFvgParams } from './params.ts';
import { LotsSim, type LotBar, type LotsPool } from './lots.ts';
import { Measure, SimAB, mGeometry as mGeo, mResolve as mRes } from './stats.ts';
import { ZoneBook, edgeAbove, edgeBelow, magnetAbove, magnetBelow, zoneAboveBT, zoneBelowBT, zoneNear } from './zones.ts';
import { Atr, Bb, Cross, Ema, Extreme, Hist, NA, Rsi, Sma, Stoch, SumWin, na, nz, pineRound } from './pine.ts';

export interface Kline { t: number; o: number; h: number; l: number; c: number; v: number }
export interface LtfBar { o: number; c: number; v: number }
export interface HtfValue { fast: number; slow: number; k: number }

export interface BarRec {
  barIndex: number; t: number;
  emaFast: number; emaSlow: number; atr: number; rsi: number; slowK: number;
  cvdProxy: number; cvdDelta: number; cvdLtfUsed: number; volAvg: number; volExp: number; regime: number; compression: number;
  htfFast: number; htfSlow: number; htfK: number;
  [k: string]: number;
}

/** Um sinal emitido (SUPER / REV / CONT) com o seu plano; o resultado (ensaio A a `trackTargetR`) preenche-se quando se resolve. */
export interface SignalRec {
  t: number; barIndex: number; dir: 1 | -1; type: 0 | 1 | 2; name: string; source: number; star: boolean;
  quality: number; score: number; close: number; e: number; sl: number; tp: number; rr: number; planOk: boolean; hasRef: boolean; regime: number;
}

export class ObFvgEngine {
  private n = 0;
  readonly recs: BarRec[] = [];
  // séries do gráfico
  readonly ho = new Hist(); readonly hh = new Hist(); readonly hl = new Hist(); readonly hc = new Hist(); readonly hv = new Hist();
  // base
  private readonly emaF: Ema; private readonly emaS: Ema; private readonly atr14 = new Atr(14);
  readonly hEmaFast = new Hist();
  private readonly atrComp: Atr; private readonly atrAvg: Sma;
  private lastCompressionBar = -999;
  // CVD
  private readonly cvdSum: SumWin; private readonly cvdEma: Ema; readonly hCvd = new Hist();
  // estocástico, RSI, BB, volume
  private readonly stoch: Stoch; private readonly slowKsma: Sma; private readonly slowDsma: Sma; private readonly crossKD = new Cross();
  private readonly rsiS: Rsi; readonly hRsi = new Hist();
  private readonly bb: Bb;
  private readonly hEmaDev = new Hist(); private readonly hRoc = new Hist();
  private readonly lowShift: Extreme; private readonly rsiLowShift: Extreme; private readonly highShift: Extreme; private readonly rsiHighShift: Extreme;
  private readonly volSma20 = new Sma(20); readonly hVolAvg = new Hist();
  // regime
  private readonly atrLong: Atr; private regimeState = 0;
  // pivôs e zonas
  readonly zones: ZoneBook;
  private readonly pvtHi = new Hist(); private readonly pvtLo = new Hist();
  private top = NA; private bottom = NA; readonly hTop = new Hist(); readonly hBottom = new Hist();
  private readonly crossBullBos = new Cross(); private readonly crossBearBos = new Cross();
  // stops, explosão, combustível, climax, SUPER SELL
  private readonly lowSwing: Extreme; private readonly highSwing: Extreme;
  private readonly brkHiEx: Extreme; private readonly brkLoEx: Extreme; private readonly hBrkHi = new Hist(); private readonly hBrkLo = new Hist();
  private readonly clxHiEx: Extreme; private readonly clxLoEx: Extreme;
  private readonly hClxNewHi = new Hist(); private readonly hClxSigUp = new Hist(); private readonly hClxNewLo = new Hist(); private readonly hClxSigDn = new Hist();
  private readonly structHiEx: Extreme; private readonly structLoEx: Extreme;
  private lqPx: number[] = []; private lqWt: number[] = []; private readonly liqHi: Extreme;
  private topArmed = true; private topSigLow = NA; private topSigHi = NA; private topSigBar = -999;
  private armHi = NA; private armBar = -999; private armOI = NA;
  private stPivLo = NA; private stPivLoBar = -1; private stState = 0; private stTopHi = NA; private stTopBar = -1; private stLeg = NA; private stLegBar = -1; private stMss = -1; private stProof = 0;
  private readonly vol5 = new SumWin(5); private readonly hStVol5 = new Hist();
  // sinais
  private lastSignalBar = -999; private lastSignalDir = 0; private lastSignalScore = 0; private lastSignalPrice = NA;
  // contadores de células (qualidade) e fila de candidatos brutos (secção 24)
  readonly bWins = new Array<number>(8).fill(0); readonly bLoss = new Array<number>(8).fill(0); readonly bExp = new Array<number>(8).fill(0);
  readonly pQueue: Array<{ d: number; e: number; rk: number; tier: number; ty: number; born: number; qb: number }> = [];
  readonly qbW = [0, 0, 0, 0, 0]; readonly qbL = [0, 0, 0, 0, 0]; readonly qbX = [0, 0, 0, 0, 0]; readonly qbU = [0, 0, 0, 0, 0]; readonly qbN = [0, 0, 0, 0, 0]; readonly qbReject = [0, 0, 0, 0, 0];
  pAuxConflicts = 0;
  readonly lots: LotsSim;
  readonly measure: Measure; readonly sim: SimAB;
  private readonly cntSig: SumWin; private readonly cntRaw: SumWin;
  readonly signals: SignalRec[] = [];
  lastE = NA; lastSL = NA; lastTP = NA; lastRR = NA; lastTy = '—';

  /** `pool`: saldo partilhado de uma carteira. Com ele as fases de abertura dos lotes (`lots.openSells` / `lots.openBuys`) são chamadas pelo orquestrador ANTES de `step`, e `step` só faz a fase da vela e o fecho. */
  private readonly lotsExternal: boolean; private pendingLotBar: LotBar | null = null;
  constructor(readonly p: ObFvgParams, private readonly chartSeconds: number, private readonly minTick: number, private readonly htfSeconds: number = NA, pool: LotsPool | null = null) {
    this.lotsExternal = pool !== null;
    this.emaF = new Ema(p.emaFastLength); this.emaS = new Ema(p.emaSlowLength);
    this.atrComp = new Atr(p.compressionATRLen); this.atrAvg = new Sma(p.compressionATRAvg);
    this.cvdSum = new SumWin(p.cvdLookback); this.cvdEma = new Ema(p.cvdSmoothing);
    this.stoch = new Stoch(p.stochK); this.slowKsma = new Sma(p.stochSmooth); this.slowDsma = new Sma(p.stochD);
    this.rsiS = new Rsi(p.rsiLength); this.bb = new Bb(p.bbLength, p.bbMult);
    this.atrLong = new Atr(p.atrRegLen);
    this.zones = new ZoneBook({ obMax: p.obMaxBoxSet, fvgMax: p.fvgMaxBoxSet, rjbMax: p.rjbMaxBoxSet, bosMax: p.bosMaxBoxSet, bosBoxFlag: p.bosBoxFlag, bosBoxLength: p.bosBoxLength });
    this.lots = new LotsSim(p, minTick, pool);
    this.measure = new Measure({ trackTargetR: p.trackTargetR, trackBars: p.trackBars, fillBars: p.fillBars }); this.sim = new SimAB(p);
    this.cntSig = new SumWin(p.cntBars); this.cntRaw = new SumWin(p.cntBars);
    this.lowSwing = new Extreme(p.swingLen, 'min'); this.highSwing = new Extreme(p.swingLen, 'max');
    this.brkHiEx = new Extreme(p.brkLen, 'max'); this.brkLoEx = new Extreme(p.brkLen, 'min');
    this.clxHiEx = new Extreme(p.clxLen, 'max'); this.clxLoEx = new Extreme(p.clxLen, 'min');
    this.structHiEx = new Extreme(p.structLookback, 'max'); this.structLoEx = new Extreme(p.structLookback, 'min');
    this.liqHi = new Extreme(p.liqLookback, 'max');
    this.lowShift = new Extreme(p.divLookback, 'min'); this.rsiLowShift = new Extreme(p.divLookback, 'min');
    this.highShift = new Extreme(p.divLookback, 'max'); this.rsiHighShift = new Extreme(p.divLookback, 'max');
  }

  static readonly SRC_NAMES = ['', 'rompimento', 'clímax', 'clímax cfm', 'topo · rejeição', 'topo · quebra', 'topo estrutural · quebra', 'topo estrutural · LH'] as const;

  get length(): number { return this.n; }

  /** Só com saldo partilhado: a fase «dentro da vela» dos lotes (stop/TP/EMA e sinal novo) e a marca de fecho, que completam o registo da vela já calculada por `step`. */
  finishLots(): void {
    const lb = this.pendingLotBar; if (!lb) return; this.pendingLotBar = null;
    this.lots.intrabar(lb); const ex = this.lots.mark(lb); const rec = this.recs.at(-1)!; const p = this.p;
    rec['exCash'] = p.xEnabled ? ex.cash : NA; rec['exEquity'] = p.xEnabled ? ex.equity : NA; rec['exOpenLots'] = p.xEnabled ? ex.openLots : NA; rec['exRealized'] = p.xEnabled ? ex.realized : NA;
  }

  /** `ta.pivothigh/pivotlow` com `left = right = L`: o pivô está `L` velas atrás (esquerda inclusiva, direita estrita: com máximos iguais seguidos só o último é pivô — medido contra o TradingView). */
  private isPivot(hist: Hist, L: number, kind: 'high' | 'low'): boolean {
    const c = hist.at(L);
    if (na(c)) return false;
    for (let k = 1; k <= L; k++) {
      const left = hist.at(L + k); const right = hist.at(L - k);
      if (na(left) || na(right)) return false;
      if (kind === 'high' ? !(c >= left && c > right) : !(c <= left && c < right)) return false;
    }
    return true;
  }

  /** Processa UMA vela (fechada). `ltf` = velas do timeframe inferior dentro desta; `htf` = valores do timeframe superior para esta vela. */
  step(bar: Kline, ltf: readonly LtfBar[] | undefined, htf: HtfValue | undefined): BarRec {
    const p = this.p;
    const barIndex = this.n;
    const { o, h, l, c, v } = bar;
    this.ho.push(o); this.hh.push(h); this.hl.push(l); this.hc.push(c); this.hv.push(v);

    // 8. EMAs
    const emaFast = this.emaF.update(c); const emaSlow = this.emaS.update(c);
    this.hEmaFast.push(emaFast);
    const atr = this.atr14.update(h, l, c);

    // 9. COMPRESSÃO
    const atrComp = this.atrComp.update(h, l, c);
    const atrAvg = this.atrAvg.update(atrComp);
    const isCompressed = Math.abs(emaFast - emaSlow) / c < p.compressionThreshold && atrComp < atrAvg;
    if (isCompressed) this.lastCompressionBar = barIndex;

    // 10. CVD (delta do timeframe inferior, ou geométrico)
    const range = h - l;
    let buyVol: number; let sellVol: number;
    if (range > 0) { buyVol = (v * (c - l)) / range; sellVol = (v * (h - c)) / range; } else { buyVol = 0; sellVol = 0; }
    const geoBarDelta = buyVol - sellVol;
    const hasLTF = p.useLTFDelta && this.chartSeconds >= 180 && ltf !== undefined && ltf.length > 1;
    let cvdBarDelta = geoBarDelta;
    if (hasLTF) { let d = 0; for (const b of ltf!) d += b.c > b.o ? b.v : b.c < b.o ? -b.v : 0; cvdBarDelta = d; }
    const smoothCVD = this.cvdEma.update(this.cvdSum.update(nz(cvdBarDelta, 0)));
    this.hCvd.push(smoothCVD);
    const cvdSlope = Math.max(1, pineRound(p.cvdSmoothing / 2));
    const cvdRising = smoothCVD > this.hCvd.at(cvdSlope);
    const cvdFalling = smoothCVD < this.hCvd.at(cvdSlope);

    // 11. ESTOCÁSTICO LENTO
    const slowK = this.slowKsma.update(this.stoch.update(c, h, l));
    const slowD = this.slowDsma.update(slowK);
    const kd = this.crossKD.update(slowK, slowD);

    // RSI e volume médio
    const rsiVal = this.rsiS.update(c); this.hRsi.push(rsiVal);
    const volAvg = this.volSma20.update(v); this.hVolAvg.push(volAvg);

    // regime
    const atrLong = this.atrLong.update(h, l, c);
    const volExp = atrLong > 0 ? atr / atrLong : 1.0;
    const emaSlopeR = (emaFast - this.hEmaFast.at(p.slopeLen)) / (atr > 0 ? atr : NA);
    if (volExp >= p.expThr && emaFast > emaSlow && emaSlopeR >= p.slopeMin) this.regimeState = 1;
    else if (volExp >= p.expThr && emaFast < emaSlow && emaSlopeR <= -p.slopeMin) this.regimeState = -1;
    else if (volExp < p.exitThr) this.regimeState = 0;
    const regimeUp = p.useRegime && this.regimeState === 1;
    const regimeDn = p.useRegime && this.regimeState === -1;

    // 12. MECANISMOS DE REVERSÃO
    const emaDeviation = (c - emaSlow) / (atr > 0 ? atr : NA); this.hEmaDev.push(emaDeviation);
    const bullExtended = emaDeviation < -p.extThreshold; const bearExtended = emaDeviation > p.extThreshold;
    const cRocBase = this.hc.at(p.rocLength);
    const roc = ((c - cRocBase) / cRocBase) * 100; this.hRoc.push(roc);
    const momentumExhaustBull = this.hRoc.at(1) < -3.0 && roc > this.hRoc.at(1) && c > o;
    const momentumExhaustBear = this.hRoc.at(1) > 3.0 && roc < this.hRoc.at(1) && c < o;
    // As primitivas com memória atualizam-se SEMPRE (nunca dentro de `&&`/`||`, que em JS e em Pine curto-circuitam).
    const lowestLowPrev = this.lowShift.update(this.hl.at(1)); const lowestRsiPrev = this.rsiLowShift.update(this.hRsi.at(1));
    const highestHighPrev = this.highShift.update(this.hh.at(1)); const highestRsiPrev = this.rsiHighShift.update(this.hRsi.at(1));
    const bullDiv = l < lowestLowPrev && rsiVal > lowestRsiPrev && rsiVal < 50;
    const bearDiv = h > highestHighPrev && rsiVal < highestRsiPrev && rsiVal > 50;
    const [bbMid, bbUpper, bbLower] = this.bb.update(c);
    const touchLowerBB = l <= bbLower; const touchUpperBB = h >= bbUpper;
    const cRange = h - l; const uWick = h - Math.max(o, c); const lWick = Math.min(o, c) - l;
    const bullPin = cRange > 0 && lWick >= 0.55 * cRange && Math.abs(c - o) <= 0.35 * cRange;
    const bearPin = cRange > 0 && uWick >= 0.55 * cRange && Math.abs(c - o) <= 0.35 * cRange;
    const bullEngulf = c > o && c > this.ho.at(1) && o <= this.hc.at(1) && this.ho.at(1) > this.hc.at(1);
    const bearEngulf = c < o && c < this.ho.at(1) && o >= this.hc.at(1) && this.ho.at(1) < this.hc.at(1);
    const volClimaxBull = v > 3.0 * volAvg && c > o; const volClimaxBear = v > 3.0 * volAvg && c < o;
    const volSurge = v > 1.5 * volAvg;
    const stochBull = slowK < p.stochOversold; const stochBear = slowK > p.stochOverbought;
    const stochBullCross = kd.over && slowK < p.stochOversold; const stochBearCross = kd.under && slowK > p.stochOverbought;

    // 16. PIVÔS (`ta.pivothigh/low`: esquerda estrita, direita inclusiva) e `ta.valuewhen`
    const L = p.pivotLookup;
    const pivHigh = this.isPivot(this.hh, L, 'high'); const pivLow = this.isPivot(this.hl, L, 'low');
    if (pivHigh) this.top = this.hh.at(L);
    if (pivLow) this.bottom = this.hl.at(L);
    const top = this.top; const bottom = this.bottom;
    this.hTop.push(top); this.hBottom.push(bottom);

    // 17–20. ZONAS (as caixas existem SEMPRE; os interruptores «Plot» só decidem o desenho)
    const Z = this.zones; const hi1 = this.hh.at(1); const hi2 = this.hh.at(2); const lo1 = this.hl.at(1); const lo2 = this.hl.at(2);
    const c1 = this.hc.at(1); const c2 = this.hc.at(2); const o1 = this.ho.at(1); const o2 = this.ho.at(2);
    const isObUp1 = c2 < o2 && c1 > o1 && c1 > hi2; const isObDown1 = c2 > o2 && c1 < o1 && c1 < lo2;
    if (isObUp1) Z.add(Z.bullOB, p.obMaxBoxSet, { left: barIndex - 2, top: hi2, right: barIndex, bottom: Math.min(lo2, lo1), born: barIndex, family: 'ob', direction: 1, visible: false });
    if (isObDown1) Z.add(Z.bearOB, p.obMaxBoxSet, { left: barIndex - 2, top: Math.max(hi2, hi1), right: barIndex, bottom: lo2, born: barIndex, family: 'ob', direction: -1, visible: false });
    Z.control(Z.bearOB, h, l, 'ob', barIndex); Z.control(Z.bullOB, h, l, 'ob', barIndex);
    if (l > hi2) Z.add(Z.bullFVG, p.fvgMaxBoxSet, { left: barIndex - 2, top: l, right: barIndex, bottom: hi2, born: barIndex, family: 'fvg', direction: 1, visible: false });
    if (h < lo2) Z.add(Z.bearFVG, p.fvgMaxBoxSet, { left: barIndex - 2, top: lo2, right: barIndex, bottom: h, born: barIndex, family: 'fvg', direction: -1, visible: false });
    Z.control(Z.bearFVG, h, l, 'fvg', barIndex); Z.control(Z.bullFVG, h, l, 'fvg', barIndex);
    if (isObDown1 && hi1 < c2 + 0.2 * (hi2 - c2)) Z.add(Z.bearRJB, p.rjbMaxBoxSet, { left: barIndex - 2, top: hi2, right: barIndex, bottom: c2, born: barIndex, family: 'rjb', direction: -1, visible: false });
    if (isObDown1 && hi1 > hi2) Z.add(Z.bearRJB, p.rjbMaxBoxSet, { left: barIndex - 1, top: hi1, right: barIndex, bottom: o1, born: barIndex, family: 'rjb', direction: -1, visible: false });
    if (isObUp1 && lo1 > c2 - 0.2 * (c2 - lo2)) Z.add(Z.bullRJB, p.rjbMaxBoxSet, { left: barIndex - 2, top: c2, right: barIndex, bottom: lo2, born: barIndex, family: 'rjb', direction: 1, visible: false });
    if (isObUp1 && lo1 < lo2) Z.add(Z.bullRJB, p.rjbMaxBoxSet, { left: barIndex - 1, top: o1, right: barIndex, bottom: lo1, born: barIndex, family: 'rjb', direction: 1, visible: false });
    Z.control(Z.bearRJB, h, l, 'rjb', barIndex); Z.control(Z.bullRJB, h, l, 'rjb', barIndex);
    const bosUp = this.crossBullBos.update(p.useHighLowForBullishBoS ? h : c, top).over;
    const bosDn = this.crossBearBos.update(p.useHighLowForBearishBoS ? l : c, bottom).under;
    if (bosUp) Z.add(Z.bullBOS, p.bosMaxBoxSet, { left: barIndex, top, right: p.bosBoxFlag ? barIndex + p.bosBoxLength : barIndex + 1, bottom, born: barIndex, family: 'bos', direction: 1, visible: false });
    if (bosDn) Z.add(Z.bearBOS, p.bosMaxBoxSet, { left: barIndex, top, right: p.bosBoxFlag ? barIndex + p.bosBoxLength : barIndex + 1, bottom, born: barIndex, family: 'bos', direction: -1, visible: false });
    Z.control(Z.bearBOS, h, l, 'bos', barIndex); Z.control(Z.bullBOS, h, l, 'bos', barIndex);

    // 22. proximidade das zonas
    const zoneTol = p.zoneTolATR * atr;
    const nearBullZone = zoneNear(Z.bullOB, zoneTol, barIndex, l, h, p.useAliveOnly) || zoneNear(Z.bullFVG, zoneTol, barIndex, l, h, p.useAliveOnly) || (!na(bottom) && Math.abs(l - bottom) <= zoneTol);
    const nearBearZone = zoneNear(Z.bearOB, zoneTol, barIndex, l, h, p.useAliveOnly) || zoneNear(Z.bearFVG, zoneTol, barIndex, l, h, p.useAliveOnly) || (!na(top) && Math.abs(h - top) <= zoneTol);
    const bullC5 = p.catStruct && nearBullZone; const bearC5 = p.catStruct && nearBearZone;

    // 23. categorias de pontuação (C5, estrutura, depende das zonas)
    const bullC1Cont = p.catTrend && emaFast > emaSlow && c > emaFast; const bearC1Cont = p.catTrend && emaFast < emaSlow && c < emaFast;
    const bullC2 = p.catOsc && (stochBull || stochBullCross); const bearC2 = p.catOsc && (stochBear || stochBearCross);
    const bullC3 = p.catExh && (momentumExhaustBull || bullDiv); const bearC3 = p.catExh && (momentumExhaustBear || bearDiv);
    const bullC4 = p.catFlow && (cvdRising || (volSurge && c > o) || volClimaxBull); const bearC4 = p.catFlow && (cvdFalling || (volSurge && c < o) || volClimaxBear);
    const bullC6 = p.catPattern && (bullPin || bullEngulf || touchLowerBB); const bearC6 = p.catPattern && (bearPin || bearEngulf || touchUpperBB);

    // ═══════ 23. PONTUAÇÃO POR CATEGORIAS ═══════
    const b01 = (x: boolean): number => (x ? 1 : 0);
    const bullC1Rev = p.catTrend && bullExtended; const bearC1Rev = p.catTrend && bearExtended;
    const catBullCont = b01(bullC1Cont) + b01(bullC2) + b01(bullC3) + b01(bullC4) + b01(bullC5) + b01(bullC6);
    const catBullRev = b01(bullC1Rev) + b01(bullC2) + b01(bullC3) + b01(bullC4) + b01(bullC5) + b01(bullC6);
    const catBearCont = b01(bearC1Cont) + b01(bearC2) + b01(bearC3) + b01(bearC4) + b01(bearC5) + b01(bearC6);
    const catBearRev = b01(bearC1Rev) + b01(bearC2) + b01(bearC3) + b01(bearC4) + b01(bearC5) + b01(bearC6);
    const flatOscB = b01(p.catOsc && stochBull) + b01(p.catOsc && stochBullCross); const flatOscS = b01(p.catOsc && stochBear) + b01(p.catOsc && stochBearCross);
    const flatExhB = b01(p.catExh && momentumExhaustBull) + b01(p.catExh && bullDiv); const flatExhS = b01(p.catExh && momentumExhaustBear) + b01(p.catExh && bearDiv);
    // funding/OI (símbolos opcionais, vazios por omissão no Pine) → sempre falsos aqui
    const flatFlowB = b01(p.catFlow && cvdRising) + b01(p.catFlow && volSurge && c > o) + b01(p.catFlow && volClimaxBull);
    const flatFlowS = b01(p.catFlow && cvdFalling) + b01(p.catFlow && volSurge && c < o) + b01(p.catFlow && volClimaxBear);
    const flatPatB = b01(p.catPattern && bullPin) + b01(p.catPattern && bullEngulf) + b01(p.catPattern && touchLowerBB);
    const flatPatS = b01(p.catPattern && bearPin) + b01(p.catPattern && bearEngulf) + b01(p.catPattern && touchUpperBB);
    const flatBullCont = b01(bullC1Cont) + flatOscB + flatExhB + flatFlowB + b01(bullC5) + flatPatB;
    const flatBullRev = b01(bullC1Rev) + flatOscB + flatExhB + flatFlowB + b01(bullC5) + flatPatB;
    const flatBearCont = b01(bearC1Cont) + flatOscS + flatExhS + flatFlowS + b01(bearC5) + flatPatS;
    const flatBearRev = b01(bearC1Rev) + flatOscS + flatExhS + flatFlowS + b01(bearC5) + flatPatS;
    const isFlat = p.scoreMode === 'Soma plana (v11 original)';
    const scoreBullCont = isFlat ? flatBullCont : catBullCont; const scoreBullRev = isFlat ? flatBullRev : catBullRev;
    const scoreBearCont = isFlat ? flatBearCont : catBearCont; const scoreBearRev = isFlat ? flatBearRev : catBearRev;
    const scoreMax = isFlat ? 14 : 6; const useMinCont = isFlat ? p.flatMinC : p.minScoreCont; const useMinRev = isFlat ? p.flatMinR : p.minScoreRev;

    // ═══════ STOP: zona OB ou swing (o mais próximo) + travão do íman ═══════
    const buf = p.stopBufferATR * atr;
    const lowN = this.lowSwing.update(l); const highN = this.highSwing.update(h);
    const obBullBotNear = edgeBelow(Z.bullOB, c, false, barIndex, p.useAliveOnly);
    const obBearTopNear = edgeAbove(Z.bearOB, c, true, barIndex, p.useAliveOnly);
    const swingStopLong = lowN - buf;
    const zoneStopLong = na(obBullBotNear) ? NA : obBullBotNear - buf;
    const stopLongBase = na(zoneStopLong) ? swingStopLong : Math.max(zoneStopLong, swingStopLong);
    const swingStopShort = highN + buf;
    const zoneStopShort = na(obBearTopNear) ? NA : obBearTopNear + buf;
    const stopShortBase = na(zoneStopShort) ? swingStopShort : Math.min(zoneStopShort, swingStopShort);
    const magDist = p.magnetMaxATR * atr;
    const magBullOB = magnetBelow(Z.bullOB, stopLongBase, c, magDist); const magBullFVG = magnetBelow(Z.bullFVG, stopLongBase, c, magDist);
    const magBull = na(magBullOB) ? magBullFVG : na(magBullFVG) ? magBullOB : Math.min(magBullOB, magBullFVG);
    const magBearOB = magnetAbove(Z.bearOB, stopShortBase, c, magDist); const magBearFVG = magnetAbove(Z.bearFVG, stopShortBase, c, magDist);
    const magBear = na(magBearOB) ? magBearFVG : na(magBearFVG) ? magBearOB : Math.max(magBearOB, magBearFVG);
    let stopLong = p.useMagnetGate && !na(magBull) ? Math.min(stopLongBase, magBull - buf) : stopLongBase;
    let stopShort = p.useMagnetGate && !na(magBear) ? Math.max(stopShortBase, magBear + buf) : stopShortBase;

    // ═══════ EXPLOSÃO (rompimento) ═══════
    this.hBrkHi.push(this.brkHiEx.update(h)); this.hBrkLo.push(this.brkLoEx.update(l));
    const brkHi = this.hBrkHi.at(1); const brkLo = this.hBrkLo.at(1);
    const brkRng = Math.max(this.minTick, h - l);
    const brkTop = (c - l) / brkRng >= p.brkClosePct; const brkBot = (h - c) / brkRng >= p.brkClosePct;
    const brkVol = v >= p.brkVolMult * volAvg; const brkBody = Math.abs(c - o) >= p.brkBodyATR * atr;
    const brkComp = p.brkCompBars === 0 || barIndex - this.lastCompressionBar <= p.brkCompBars;
    const brkLongRaw = p.useBrk && c > brkHi && brkVol && brkBody && brkTop && (brkComp || regimeUp);
    const brkShortRaw = p.useBrk && c < brkLo && brkVol && brkBody && brkBot && (brkComp || regimeDn);
    if (brkLongRaw) stopLong = Math.min(l, brkHi) - buf;
    if (brkShortRaw) stopShort = Math.max(h, brkLo) + buf;

    // ═══════ COMBUSTÍVEL DE SHORTS ACIMA DO PREÇO (só topo) ═══════
    {
      const dropBelow = volAvg * 0.02;
      for (let i = this.lqPx.length - 1; i >= 0; i--) {
        const px = this.lqPx[i]!; let w = this.lqWt[i]! * 0.997;
        if (px >= l && px <= h) w = 0.0;
        if (w < dropBelow) { this.lqPx.splice(i, 1); this.lqWt.splice(i, 1); } else this.lqWt[i] = w;
      }
      if (v >= p.liqVolMult * volAvg) {
        const px = (h + l + c) / 3.0; const wt = v / 4.0;
        for (const L of [10.0, 25.0, 50.0, 100.0]) { this.lqPx.push(px * (1.0 + 1.0 / L - 0.005)); this.lqWt.push(wt); }
      }
      while (this.lqPx.length > 400) { this.lqPx.shift(); this.lqWt.shift(); }
    }
    let liqFuelUp = 0.0;
    { const maxDist = p.liqRangeATR * atr; for (let i = 0; i < this.lqPx.length; i++) { const px = this.lqPx[i]!; if (px > c && px - c <= maxDist) liqFuelUp += this.lqWt[i]!; } }
    const liqFuelWas = this.liqHi.update(liqFuelUp);
    const liqRatio = liqFuelWas > 0 ? liqFuelUp / liqFuelWas : 1.0;
    const liqSpent = liqFuelWas > 0 && liqRatio <= p.liqSpentFrac;
    const topLiqOk = !p.useLiqTop || liqSpent;

    // ═══════ TOPO E FUNDO POR CLÍMAX ═══════
    const clxRng = Math.max(this.minTick, h - l);
    const clxUpWk = (h - Math.max(o, c)) / clxRng; const clxDnWk = (Math.min(o, c) - l) / clxRng;
    const clxClsLo = (c - l) / clxRng; const clxClsHi = (h - c) / clxRng;
    const clxVol = v >= p.clxVolMult * volAvg; const clxBig = clxRng >= p.clxRangeATR * atr;
    const clxHighest = this.clxHiEx.update(h); const clxLowest = this.clxLoEx.update(l);
    const clxNewHi = h >= clxHighest; const clxNewLo = l <= clxLowest;
    const clxDry = v <= p.clxDryMult * volAvg && volAvg < this.hVolAvg.at(p.clxDryFade);
    const clxSigUp = (clxVol && clxBig) || clxDry; const clxSigDn = clxVol && clxBig;
    const clxHardUp = clxNewHi && clxSigUp && emaDeviation >= p.clxExtATR;
    const clxHardDn = clxNewLo && clxSigDn && emaDeviation <= -p.clxExtATR;
    const clxRejUp = b01(clxUpWk >= p.clxWickPct) + b01(clxClsLo <= p.clxClosePct) + b01(c < o);
    const clxRejDn = b01(clxDnWk >= p.clxWickPct) + b01(clxClsHi <= p.clxClosePct) + b01(c > o);
    const topBar = p.useClimax && clxHardUp && clxRejUp >= p.clxMinRej && topLiqOk;
    const botBar = p.useClimax && clxHardDn && clxRejDn >= p.clxMinRej;
    this.hClxNewHi.push(b01(clxNewHi)); this.hClxSigUp.push(b01(clxSigUp)); this.hClxNewLo.push(b01(clxNewLo)); this.hClxSigDn.push(b01(clxSigDn));
    const clxPrevHi = this.hClxNewHi.at(1) === 1 && this.hClxSigUp.at(1) === 1; const clxPrevLo = this.hClxNewLo.at(1) === 1 && this.hClxSigDn.at(1) === 1;
    const emaDevPrev = this.hEmaDev.at(1);
    const topCfm = p.useClimax && p.clxConfirm && clxPrevHi && c < lo1 && emaDevPrev >= p.clxExtATR && topLiqOk;
    const botCfm = p.useClimax && p.clxConfirm && clxPrevLo && c > hi1 && emaDevPrev <= -p.clxExtATR;

    // ═══════ SUPER SELL: motores clássico, armado e estrutural ═══════
    const ssStructMode = p.ssMode === 'Estrutural (v14.6)'; const ssClassic = p.ssMode === 'Clássico (v14.5.1)';
    if (!this.topArmed && ((!na(this.topSigLow) && c < this.topSigLow) || (!na(this.topSigHi) && h > this.topSigHi) || barIndex - this.topSigBar >= p.topRelock)) this.topArmed = true;
    const topRawC = (topBar || topCfm) && this.topArmed;
    if (ssClassic && topRawC) { this.topArmed = false; this.topSigLow = l; this.topSigHi = h; this.topSigBar = barIndex; }
    const top1 = this.hTop.at(1);
    const armSig = p.useClimax && clxHardUp && topLiqOk;
    if (!na(this.armHi) && h > this.armHi && !armSig) this.armHi = NA;
    if (armSig) { this.armHi = h; this.armBar = barIndex; this.armOI = NA; }
    const armLive = !na(this.armHi) && barIndex - this.armBar <= p.armWin;
    const armStop = nz(this.armHi) + buf;
    const ssF1 = armSig && (clxRejUp === 3 || (clxRejUp >= p.clxMinRej && !na(top1) && h > top1 && c < top1));
    const ssF2 = armLive && barIndex > this.armBar && c < o && c < lo1 && armStop - c <= p.maxStopATR * atr;
    const topRawN = ssF1 || ssF2;
    if (!ssClassic && topRawN) this.armHi = NA;
    const qualTop = ssStructMode ? 90 : (ssClassic || na(this.armOI) || this.armOI <= 0.02 ? 90 : 45);
    const oldTopRaw = ssClassic ? topRawC : topRawN;
    // estrutural (v14.6)
    const stIsPH = this.hh.at(2) > this.hh.at(3) && this.hh.at(2) > this.hh.at(4) && this.hh.at(2) >= this.hh.at(1) && this.hh.at(2) >= h;
    const stIsPL = this.hl.at(2) < this.hl.at(3) && this.hl.at(2) < this.hl.at(4) && this.hl.at(2) <= this.hl.at(1) && this.hl.at(2) <= l;
    if (stIsPL) { this.stPivLo = this.hl.at(2); this.stPivLoBar = barIndex - 2; }
    const stCtx = h >= clxHighest && emaDeviation >= p.clxExtATR;
    const stVol5 = this.vol5.update(v); this.hStVol5.push(stVol5);
    let stPh = NA; let stPo = 0;
    for (let m = 40; m >= 5; m--) { const hm = this.hh.at(m); if (!na(hm) && (na(stPh) || hm > stPh)) { stPh = hm; stPo = m; } }
    const stHH = !na(stPh) && h > stPh;
    const stPrRsi = stHH && rsiVal < this.hRsi.at(stPo); const stPrCvd = stHH && smoothCVD < this.hCvd.at(stPo);
    const stPrVol = !na(stPh) && stVol5 < this.hStVol5.at(stPo); const stPrWk = clxUpWk >= 0.35;
    const stProofNow = b01(stPrRsi) + b01(stPrCvd) + b01(stPrVol) + b01(stPrWk);
    let stQuebra = false; let stLHnow = false; let stStop = NA;
    if (stCtx && (this.stState === 0 || h > this.stTopHi)) {
      this.stState = 1; this.stTopHi = h; this.stTopBar = barIndex; this.stLeg = this.stPivLo; this.stLegBar = this.stPivLoBar; this.stProof = stProofNow;
    } else if (this.stState !== 0 && h > this.stTopHi) {
      this.stState = 0;
    }
    if (this.stState === 1 && barIndex > this.stTopBar) {
      if (barIndex - this.stTopBar > p.stMssWin) this.stState = 0;
      else if (!na(this.stLeg) && this.stLegBar < this.stTopBar && c < this.stLeg) { this.stState = 2; this.stMss = barIndex; stQuebra = true; stStop = this.stTopHi + buf; }
    } else if (this.stState === 2) {
      if (barIndex - this.stMss > p.stLhWin) this.stState = 0;
      else if (stIsPH && barIndex - 2 > this.stMss && this.hh.at(2) < this.stTopHi && c < this.hh.at(2)) { stLHnow = p.stUseLH; stStop = this.hh.at(2) + buf; this.stState = 0; }
    }
    const stSig = ssStructMode && (stQuebra || stLHnow);
    const topRaw = ssStructMode ? stSig : oldTopRaw;
    const botRaw = botBar || botCfm;
    if (topRaw) {
      if (ssStructMode) stopShort = stStop;
      else {
        stopShort = ssClassic ? Math.max(h, topCfm ? hi1 : h) + buf : armStop;
        stopShort = Math.max(stopShort, c + p.minRiskATR * atr);
      }
    }
    if (botRaw) stopLong = Math.min(l, botCfm ? lo1 : l) - buf;
    stopLong = Math.min(stopLong, l - buf); stopShort = Math.max(stopShort, h + buf);
    const riskLong = c - stopLong; const riskShort = stopShort - c;
    const riskLongOk = riskLong >= p.minStopATR * atr && riskLong <= p.maxStopATR * atr;
    const riskShortOk = riskShort >= p.minStopATR * atr && riskShort <= p.maxStopATR * atr;

    // ═══════ ALVO: primeiro nível real que ainda dá o R:R mínimo ═══════
    const maxTgt = p.maxTargetATR * atr;
    const tgtUp = [edgeAbove(Z.bearOB, c, false, barIndex, p.useAliveOnly), edgeAbove(Z.bearFVG, c, false, barIndex, p.useAliveOnly), top > c ? top : NA, emaFast > c ? emaFast : NA, emaSlow > c ? emaSlow : NA, bbMid > c ? bbMid : NA, bbUpper];
    const tgtDn = [edgeBelow(Z.bullOB, c, true, barIndex, p.useAliveOnly), edgeBelow(Z.bullFVG, c, true, barIndex, p.useAliveOnly), bottom < c ? bottom : NA, emaFast < c ? emaFast : NA, emaSlow < c ? emaSlow : NA, bbMid < c ? bbMid : NA, bbLower];
    const pickAbove = (cands: number[], ref: number, minDist: number, maxDist: number): number => { let best = NA; for (const x of cands) if (!na(x) && x >= ref + minDist && x - ref <= maxDist && (na(best) || x < best)) best = x; return best; };
    const pickBelow = (cands: number[], ref: number, minDist: number, maxDist: number): number => { let best = NA; for (const x of cands) if (!na(x) && x <= ref - minDist && ref - x <= maxDist && (na(best) || x > best)) best = x; return best; };
    const tpLongPick = pickAbove(tgtUp, c, p.minRR * riskLong, maxTgt); const tpShortPick = pickBelow(tgtDn, c, p.minRR * riskShort, maxTgt);
    let tpLongStruct = !na(tpLongPick); let tpShortStruct = !na(tpShortPick);
    const tpLongRaw = tpLongStruct ? tpLongPick : c + Math.min(maxTgt, p.rrFallback * riskLong);
    const tpShortRaw = tpShortStruct ? tpShortPick : c - Math.min(maxTgt, p.rrFallback * riskShort);
    const tpLong = p.tpCapR > 0 ? Math.min(tpLongRaw, c + p.tpCapR * riskLong) : tpLongRaw;
    let tpShort = p.tpCapR > 0 ? Math.max(tpShortRaw, c - p.tpCapR * riskShort) : tpShortRaw;
    const rrLong = riskLong > 0 ? (tpLong - c) / riskLong : 0.0;
    let rrShort = riskShort > 0 ? (c - tpShort) / riskShort : 0.0;
    if (topRaw && ssStructMode && riskShort > 0) { tpShort = c - p.stTgtR * riskShort; rrShort = p.stTgtR; }
    tpLongStruct = tpLongStruct && Math.abs(tpLong - tpLongPick) < this.minTick * 0.5;
    tpShortStruct = tpShortStruct && !(topRaw && ssStructMode) && Math.abs(tpShort - tpShortPick) < this.minTick * 0.5;

    // ═══════ PORTAS ═══════
    const validMarket = !na(atr) && atr > 0 && c > 0 && l > 0 && h >= l;
    const confirmOk = validMarket; // só se processam velas confirmadas
    const compOk = !p.blockComp || !isCompressed;
    const bodyBuy = !p.requireBodyDir || c > o; const bodySell = !p.requireBodyDir || c < o;
    const structBuy = !p.useStructGate || nearBullZone; const structSell = !p.useStructGate || nearBearZone;
    const stretchBuy = !p.useStretchGate || (c - emaFast) / (atr > 0 ? atr : NA) <= p.maxStretchATR;
    const stretchSell = !p.useStretchGate || (emaFast - c) / (atr > 0 ? atr : NA) <= p.maxStretchATR;
    const rrBuyOk = !p.useRRGate || rrLong >= p.minRR; const rrSellOk = !p.useRRGate || rrShort >= p.minRR;
    const tpBuyOk = !p.requireStructTP || tpLongStruct; const tpSellOk = !p.requireStructTP || tpShortStruct;
    const htfFastV = htf?.fast ?? NA; const htfSlowV = htf?.slow ?? NA; const htfKV = htf?.k ?? NA;
    const htfUp = !na(htfFastV) && !na(htfSlowV) && htfFastV > htfSlowV; const htfDown = !na(htfFastV) && !na(htfSlowV) && htfFastV < htfSlowV;
    const htfOS = !na(htfKV) && htfKV < p.stochOversold + 10; const htfOBz = !na(htfKV) && htfKV > p.stochOverbought - 10;
    const htfBuyCont = !p.useHTF || htfUp; const htfSellCont = !p.useHTF || htfDown;
    const htfBuyRev = !p.useHTF || htfUp || htfOS; const htfSellRev = !p.useHTF || htfDown || htfOBz;
    const structHi = this.structHiEx.update(h); const structLo = this.structLoEx.update(l);
    const newHighN = h >= structHi; const newLowN = l <= structLo;
    const extremeSellOk = !p.useExtremeGate || !newHighN; const extremeBuyOk = !p.useExtremeGate || !newLowN;
    const decaySellOk = !p.useDecayGate || emaDeviation < emaDevPrev; const decayBuyOk = !p.useDecayGate || emaDeviation > emaDevPrev;
    const htfBuyRevG = p.htfStrict ? (!p.useHTF || (htfUp && htfOS)) : htfBuyRev; const htfSellRevG = p.htfStrict ? (!p.useHTF || (htfDown && htfOBz)) : htfSellRev;
    const reentryOk = (dir: number, sc: number): boolean => {
      const cdOk = barIndex - this.lastSignalBar >= p.cooldownBars; const newer = this.lastSignalDir !== dir; const better = sc >= this.lastSignalScore + 2;
      const moved = na(this.lastSignalPrice) || Math.abs(c - this.lastSignalPrice) >= p.reentryATR * atr;
      return cdOk && (newer || better || moved);
    };
    const bucket = (tp: number, sc: number): number => tp * 4 + Math.max(0, Math.min(3, sc - p.panelBase));
    const cellOk = (isRev: boolean, sc: number): boolean => {
      let ok = true;
      if (p.useCellFilter) { const idx = bucket(isRev ? 1 : 0, sc); const w = this.bWins[idx]!; const lo = this.bLoss[idx]!; const nn = w + lo; if (nn >= p.minCellN) ok = (w * 1.0) / Math.max(1, nn) > 1.0 / (1.0 + p.trackTargetR); }
      return ok;
    };
    const quality = (isRev: boolean, sc: number, extOk: boolean, decOk: boolean, riskOk: boolean, htfAl: boolean, cOk: boolean): number => {
      let q = 0;
      q += isRev ? (sc === p.panelBase + 1 ? 40 : sc === p.panelBase + 2 ? 26 : sc >= p.panelBase + 3 ? 8 : 16) : (sc >= p.panelBase + 3 ? 4 : sc >= p.panelBase + 2 ? 14 : 6);
      q += isRev ? (extOk ? 14 : 0) : 14; q += isRev ? (decOk ? 10 : 0) : 10; q += riskOk ? 14 : 0; q += htfAl ? 10 : 0; q += cOk ? 12 : 0;
      return q;
    };
    const baseBuy = confirmOk && compOk && bodyBuy && structBuy && stretchBuy && rrBuyOk && riskLongOk && tpBuyOk;
    const baseSell = confirmOk && compOk && bodySell && structSell && stretchSell && rrSellOk && riskShortOk && tpSellOk;
    const buyCont = baseBuy && (htfBuyCont || regimeUp) && scoreBullCont >= useMinCont && reentryOk(1, scoreBullCont) && (!p.blockRevTrend || !regimeDn);
    const sellCont = baseSell && (htfSellCont || regimeDn) && scoreBearCont >= useMinCont && reentryOk(-1, scoreBearCont) && (!p.blockRevTrend || !regimeUp);
    const buyRev = baseBuy && htfBuyRevG && bullC1Rev && scoreBullRev >= useMinRev && reentryOk(1, scoreBullRev) && (!p.blockRevTrend || !regimeDn);
    const sellRev = baseSell && htfSellRevG && bearC1Rev && scoreBearRev >= useMinRev && reentryOk(-1, scoreBearRev) && (!p.blockRevTrend || !regimeUp);
    const buyBrk = brkLongRaw && confirmOk && riskLong > 0 && reentryOk(1, scoreBullCont);
    let sellBrk = brkShortRaw && confirmOk && riskShort > 0 && reentryOk(-1, scoreBearCont);
    const sellBrkWarn = sellBrk && ssStructMode;
    sellBrk = sellBrk && !ssStructMode;
    const sellTop = topRaw && confirmOk && riskShort > 0; const buyBot = botRaw && confirmOk && riskLong > 0;
    const buySignalRaw = buyBot || buyBrk || buyRev || buyCont; const sellSignalRaw = sellTop || sellBrk || sellRev || sellCont;
    const buySignal = buySignalRaw && !(sellTop && !buyBot && !buyBrk); const sellSignal = sellSignalRaw && !buySignal;
    const buyIsRev = buyRev && !buyBrk && !buyBot; const sellIsRev = sellRev && !sellBrk && !sellTop;
    const buySuper = buyBot || buyBrk; const sellSuper = sellTop || sellBrk;
    const buyType = buySuper ? 2 : buyRev ? 1 : 0; const sellType = sellSuper ? 2 : sellRev ? 1 : 0;
    // origem do SUPER (código do `ST_source_code`): 1 rompimento · 2 clímax · 3 clímax cfm · 4 topo rejeição · 5 topo quebra · 6 topo estrutural quebra · 7 topo estrutural LH
    const superSrc = sellTop && !buySignal && ssStructMode ? (stQuebra ? 6 : 7) : sellTop && !buySignal && !ssClassic ? (ssF1 ? 4 : 5) : topCfm || botCfm ? 3 : buyBot || sellTop ? 2 : buyBrk || sellBrk ? 1 : 0;
    const buyScore = buyIsRev ? scoreBullRev : scoreBullCont; const sellScore = sellIsRev ? scoreBearRev : scoreBearCont;
    const noiseBuyOk = riskLong >= p.minRiskATR * atr; const noiseSellOk = riskShort >= p.minRiskATR * atr;
    const qualBuy = buyBot ? 90 : buyBrk ? 45 + (noiseBuyOk ? 14 : 0) + (regimeUp ? 20 : 10) + 12 : quality(buyIsRev, buyScore, extremeBuyOk, decayBuyOk, noiseBuyOk, !p.useHTF || htfUp, cellOk(buyIsRev, buyScore));
    const qualSell = sellTop ? qualTop : sellBrk ? 45 + (noiseSellOk ? 14 : 0) + (regimeDn ? 20 : 10) + 12 : quality(sellIsRev, sellScore, extremeSellOk, decaySellOk, noiseSellOk, !p.useHTF || htfDown, cellOk(sellIsRev, sellScore));
    const buyOk = buySignal && qualBuy >= p.minQuality && (!p.revOnly || buyIsRev) && (!p.hardHideTop || buyScore < p.panelBase + 3);
    const sellOk = sellSignal && qualSell >= p.minQuality && (!p.revOnly || sellIsRev) && (!p.hardHideTop || sellScore < p.panelBase + 3);

    // ═══════ 23b. ENTRADA AFINADA + PLANO CANÓNICO ═══════
    const [zaOBb, zaOBt] = zoneAboveBT(Z.bearOB, c, magDist); const [zaFVb, zaFVt] = zoneAboveBT(Z.bearFVG, c, magDist);
    const zAbvBot = na(zaOBb) ? zaFVb : na(zaFVb) ? zaOBb : Math.min(zaOBb, zaFVb);
    const zAbvTop = na(zaOBb) ? zaFVt : na(zaFVb) ? zaOBt : (zaOBb < zaFVb ? zaOBt : zaFVt);
    const [zbOBb, zbOBt] = zoneBelowBT(Z.bullOB, c, magDist); const [zbFVb, zbFVt] = zoneBelowBT(Z.bullFVG, c, magDist);
    const zBlwTop = na(zbOBt) ? zbFVt : na(zbFVt) ? zbOBt : Math.max(zbOBt, zbFVt);
    const zBlwBot = na(zbOBt) ? zbFVb : na(zbFVt) ? zbOBb : (zbOBt > zbFVt ? zbOBb : zbFVb);
    const hasRefShort = p.refineEntry && !na(zAbvBot) && zAbvBot > c; const refEntShort = hasRefShort ? zAbvBot : c; const refStopShort = hasRefShort ? zAbvTop + buf : stopShort;
    const hasRefLong = p.refineEntry && !na(zBlwTop) && zBlwTop < c; const refEntLong = hasRefLong ? zBlwTop : c; const refStopLong = hasRefLong ? zBlwBot - buf : stopLong;
    const tickDown = (x: number): number => Math.floor(x / this.minTick) * this.minTick; const tickUp = (x: number): number => Math.ceil(x / this.minTick) * this.minTick;
    const planValid = (d: number, e: number, s0: number, t0: number): boolean => !na(e) && !na(s0) && !na(t0) && e > 0 && s0 > 0 && t0 > 0 && ((d === 1 && s0 < e && e < t0) || (d === -1 && t0 < e && e < s0));
    const sigDir = buyOk ? 1 : sellOk ? -1 : 0;
    const sigBaseSL = sigDir === 1 ? tickDown(stopLong) : tickUp(stopShort);
    const sigTP0 = sigDir === 1 ? tickDown(tpLong) : tickUp(tpShort);
    const sigRefE = sigDir === 1 ? tickDown(refEntLong) : tickUp(refEntShort); const sigRefSL = sigDir === 1 ? tickDown(refStopLong) : tickUp(refStopShort);
    const sigRefAvailable = sigDir === 1 ? hasRefLong : hasRefShort;
    const sigHasRef = sigDir !== 0 && sigRefAvailable && planValid(sigDir, sigRefE, sigRefSL, sigTP0);
    let sigE = sigHasRef ? sigRefE : c; let sigSL = sigHasRef ? sigRefSL : sigBaseSL; let sigTP = sigTP0;
    const sigPlanOk = sigDir !== 0 && planValid(sigDir, sigE, sigSL, sigTP);
    const sigRR = sigPlanOk ? Math.abs(sigTP - sigE) / Math.abs(sigE - sigSL) : NA;
    if (!sigPlanOk) { sigE = NA; sigSL = NA; sigTP = NA; }

    // ═══════ SUPER BUY refinado ═══════
    const sbTfOk = !p.sbRefTfOnly || (this.chartSeconds >= 3600 && this.chartSeconds <= 14400);
    const sbAboveE = c > emaFast && c > emaSlow; const sbOscVal = p.sbRefOsc === 'RSI configurado' ? rsiVal : slowK;
    const sbIsBrk = p.sbRuleBrk && sbAboveE && sbOscVal < p.sbRefLvl;
    const sbIsBot = p.sbRuleBot && botCfm && c < this.hc.at(p.sbRetLen);
    const sbRefined = p.sbRefOn && sbTfOk && (sbIsBrk || sbIsBot);

    // ═══════ 23c. ensaios de barreiras dos sinais emitidos (MEASURE) e simulação A/B ═══════
    this.measure.step({ barIndex, time: bar.t, o, h, l, c, buyOk, sellOk, stopLong, stopShort, sigE, sigSL, sigPlanOk, sigHasRef, sigDir });
    const simR = this.sim.step(bar.t, h, l, c, buyOk && buyType === 2, sellOk && sellType === 2);
    const sigCnt = this.cntSig.update(buyOk || sellOk ? 1 : 0); const rawCnt = this.cntRaw.update(buySignal || sellSignal ? 1 : 0);
    if (buyOk || sellOk) {
      const sigType = sigDir === 1 ? buyType : sellType;
      const sigName = sigType === 2 ? (sigDir === 1 ? 'SUPER BUY' : 'SUPER SELL') : sigType === 1 ? (sigDir === 1 ? 'REV long' : 'REV short') : (sigDir === 1 ? 'CONT long' : 'CONT short');
      this.signals.push({ t: bar.t, barIndex, dir: sigDir as 1 | -1, type: sigType as 0 | 1 | 2, name: sigName, source: sigType === 2 ? superSrc : 0, star: sigDir === 1 && sigType === 2 && sbRefined,
        quality: sigDir === 1 ? qualBuy : qualSell, score: sigDir === 1 ? buyScore : sellScore, close: c, e: sigE, sl: sigSL, tp: sigTP, rr: sigRR, planOk: sigPlanOk, hasRef: sigHasRef, regime: regimeUp ? 1 : regimeDn ? -1 : 0 });
      this.lastE = sigE; this.lastSL = sigSL; this.lastTP = sigTP; this.lastRR = sigRR;
      this.lastTy = sigName + (sigType === 2 && superSrc !== 0 ? ' · ' + ObFvgEngine.SRC_NAMES[superSrc] : '') + (sigPlanOk ? '' : ' · níveis indisponíveis');
    }

    // ═══════ 24. fila de candidatos brutos (alimenta o auto-filtro por célula) ═══════
    const mResolve = (d: number, s0: number, t0: number, oo: number, hh2: number, ll2: number, cc: number): number => mRes(d, s0, t0, oo, hh2, ll2, cc, false);
    const mGeometry = mGeo;
    const famInc = (a: number[], qb: number): void => { a[qb] = a[qb]! + 1; if (qb === 4) a[2] = a[2]! + 1; };
    for (let i = this.pQueue.length - 1; i >= 0; i--) {
      const q = this.pQueue[i]!;
      if (barIndex > q.born) {
        const s0 = q.e - q.d * q.rk; const t0 = q.e + q.d * p.trackTargetR * q.rk;
        let result = mResolve(q.d, s0, t0, o, h, l, c);
        if (result === 0 && barIndex - q.born >= p.trackBars) result = 4;
        if (result !== 0) {
          const idx = bucket(q.ty, q.tier);
          if (result === 1) famInc(this.qbW, q.qb); else if (result === 2) famInc(this.qbL, q.qb);
          else if (result === 3) { famInc(this.qbU, q.qb); if (q.qb < 2) this.pAuxConflicts++; } else famInc(this.qbX, q.qb);
          if (q.qb < 2) { if (result === 1) this.bWins[idx]!++; else if (result === 2 || result === 3) this.bLoss[idx]!++; else this.bExp[idx]!++; }
          this.pQueue.splice(i, 1);
        }
      }
    }
    if (buySignal || sellSignal) {
      const d = buySignal ? 1 : -1; const rk = buySignal ? riskLong : riskShort; const sc = buySignal ? buyScore : sellScore;
      const ty = (buySignal ? buyIsRev : sellIsRev) ? 1 : 0;
      const qb = buySignal ? (buyType === 2 ? (sbRefined ? 4 : 2) : buyType) : (sellType === 2 ? 3 : sellType);
      famInc(this.qbN, qb);
      if (rk > 0 && mGeometry(d, c, c - d * rk, c + d * p.trackTargetR * rk)) this.pQueue.push({ d, e: c, rk, tier: sc, ty, born: barIndex, qb });
      else famInc(this.qbReject, qb);
    }
    if (buySignal) { this.lastSignalBar = barIndex; this.lastSignalDir = 1; this.lastSignalScore = buyScore; this.lastSignalPrice = c; }
    if (sellSignal) { this.lastSignalBar = barIndex; this.lastSignalDir = -1; this.lastSignalScore = sellScore; this.lastSignalPrice = c; }

    // ═══════ exportação (`ST_*`): só os SUPER confirmados ═══════
    const stLong = buyOk && buyType === 2; const stShort = sellOk && sellType === 2; const stEvent = stLong || stShort;
    const stDir = stLong ? 1 : stShort ? -1 : 0;
    const lotBar = { t: bar.t, o, h, l, c, emaFast, stLong, sigSL, sigTP };
    let ex: { cash: number; equity: number; openLots: number; realized: number };
    if (this.lotsExternal) { this.pendingLotBar = lotBar; ex = { cash: NA, equity: NA, openLots: NA, realized: NA }; } else ex = this.lots.step(lotBar);

    const rec: BarRec = {
      barIndex, t: bar.t, emaFast, emaSlow, atr, rsi: rsiVal, slowK,
      cvdProxy: smoothCVD, cvdDelta: cvdBarDelta, cvdLtfUsed: hasLTF ? 1 : 0, volAvg, volExp,
      regime: regimeUp ? 1 : regimeDn ? -1 : 0, compression: isCompressed ? 1 : 0,
      htfFast: htf?.fast ?? NA, htfSlow: htf?.slow ?? NA, htfK: htf?.k ?? NA,
      categoryBuyFlags: (bullC1Cont ? 1 : 0) + (bullC2 ? 2 : 0) + (bullC3 ? 4 : 0) + (bullC4 ? 8 : 0),
      categorySellFlags: (bearC1Cont ? 1 : 0) + (bearC2 ? 2 : 0) + (bearC3 ? 4 : 0) + (bearC4 ? 8 : 0),
      exCash: p.xEnabled ? ex.cash : NA, exEquity: p.xEnabled ? ex.equity : NA, exOpenLots: p.xEnabled ? ex.openLots : NA, exRealized: p.xEnabled ? ex.realized : NA,
      simA: simR.aTotal, simB: simR.bTotal, sigCnt, rawCnt,
      direction: stDir, star: stLong && sbRefined ? 1 : 0, sourceCode: stEvent ? superSrc : 0, signalClose: stEvent ? c : NA,
      entry: stEvent ? sigE : NA, sl: stEvent ? sigSL : NA, tp: stEvent ? sigTP : NA, rr: stEvent ? sigRR : NA,
      planOk: stEvent && sigPlanOk ? 1 : 0, hasRef: stEvent && sigHasRef ? 1 : 0,
      qualityBuy: qualBuy, qualitySell: qualSell, scoreBuy: buyScore, scoreSell: sellScore, scoreMax,
      fuelRatio: liqFuelWas > 0 ? liqRatio : NA, structuralProofs: this.stProof, structuralState: this.stState,
      rawFlags: (buyBot ? 1 : 0) + (buyBrk ? 2 : 0) + (sellTop ? 4 : 0) + (sellBrk ? 8 : 0),
      bodyAtr: atr > 0 ? Math.abs(c - o) / atr : NA, closePosition: h > l ? (c - l) / (h - l) : NA,
      buyOk: buyOk ? 1 : 0, sellOk: sellOk ? 1 : 0, buyType, sellType, buySignal: buySignal ? 1 : 0, sellSignal: sellSignal ? 1 : 0,
      htfSeconds: p.useHTF ? this.htfSeconds : NA, minQuality: p.minQuality, minTick: this.minTick, cooldownBars: p.cooldownBars,
      htfEnabled: p.useHTF ? 1 : 0, regimeEnabled: p.useRegime ? 1 : 0, tfSeconds: this.chartSeconds, version: 14704,
      top, bottom, nearZoneFlags: (nearBullZone ? 1 : 0) + (nearBearZone ? 2 : 0), bullC5: bullC5 ? 1 : 0, bearC5: bearC5 ? 1 : 0,
      emaDeviation, bullExtended: bullExtended ? 1 : 0, bearExtended: bearExtended ? 1 : 0, bbMid, bbUpper, bbLower, bullC6: bullC6 ? 1 : 0, bearC6: bearC6 ? 1 : 0,
      cvdRising: cvdRising ? 1 : 0, cvdFalling: cvdFalling ? 1 : 0, slowD, kdOver: kd.over ? 1 : 0, kdUnder: kd.under ? 1 : 0,
    };
    this.recs.push(rec);
    this.n++;
    void na;
    return rec;
  }
}
