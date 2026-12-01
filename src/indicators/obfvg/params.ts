/**
 * Parâmetros que alteram o CÁLCULO do OB/FVG v14.7.4-R (nomes e valores por omissão idênticos aos `input.*` do Pine).
 * Cores, tamanhos e estilos de desenho não entram aqui (ficam fixos nos valores do Pine).
 */
export interface ObFvgParams {
  // zonas
  obMaxBoxSet: number; fvgMaxBoxSet: number; rjbMaxBoxSet: number; bosMaxBoxSet: number;
  filterMitOB: boolean; filterMitFVG: boolean; filterMitRJB: boolean;
  pivotLookup: number; useHighLowForBullishBoS: boolean; useHighLowForBearishBoS: boolean; bosBoxFlag: boolean; bosBoxLength: number;
  hvbEMAPeriod: number; hvbMultiplier: number;
  // EMAs, compressão, CVD, estocástico
  emaFastLength: number; emaSlowLength: number;
  compressionThreshold: number; compressionATRLen: number; compressionATRAvg: number;
  cvdLookback: number; cvdSmoothing: number; useLTFDelta: boolean; ltfMode: string;
  stochK: number; stochD: number; stochSmooth: number; stochOversold: number; stochOverbought: number;
  // reversão
  extThreshold: number; rocLength: number; rsiLength: number; divLookback: number; bbLength: number; bbMult: number;
  // pontuação
  minScoreCont: number; minScoreRev: number; scoreMode: string; flatMinC: number; flatMinR: number;
  catTrend: boolean; catOsc: boolean; catExh: boolean; catFlow: boolean; catStruct: boolean; catPattern: boolean;
  // filtros e geometria
  useStructGate: boolean; zoneTolATR: number; useAliveOnly: boolean; useStretchGate: boolean; maxStretchATR: number;
  useHTF: boolean; htfMode: string; htfManual: string; blockComp: boolean;
  useRRGate: boolean; minRR: number; swingLen: number; stopBufferATR: number; minRiskATR: number; minStopATR: number; maxStopATR: number;
  maxTargetATR: number; useMagnetGate: boolean; magnetMaxATR: number; rrFallback: number; requireStructTP: boolean; tpCapR: number;
  cooldownBars: number; requireBodyDir: boolean; reentryATR: number;
  refineEntry: boolean; fillBars: number;
  // famílias, qualidade, travões
  revOnly: boolean; useCellFilter: boolean; minCellN: number; hardHideTop: boolean;
  minQuality: number; bandAmin: number; cntBars: number;
  useExtremeGate: boolean; structLookback: number; useDecayGate: boolean; htfStrict: boolean;
  // regime, explosão, combustível, climax, SUPER SELL, SUPER BUY refinado
  useRegime: boolean; atrRegLen: number; expThr: number; exitThr: number; slopeLen: number; slopeMin: number; blockRevTrend: boolean;
  useBrk: boolean; brkLen: number; brkVolMult: number; brkBodyATR: number; brkClosePct: number; brkCompBars: number;
  useLiqTop: boolean; liqVolMult: number; liqRangeATR: number; liqSpentFrac: number; liqLookback: number;
  useClimax: boolean; clxVolMult: number; clxWickPct: number; clxClosePct: number; clxRangeATR: number; clxExtATR: number; clxLen: number;
  clxMinRej: number; clxConfirm: boolean; clxDryMult: number; clxDryFade: number;
  ssMode: string; ssWarn: boolean; stMssWin: number; stLhWin: number; stUseLH: boolean; stTgtR: number; armWin: number; topRelock: number;
  sbRefOn: boolean; sbRuleBrk: boolean; sbRefOsc: string; sbRefLvl: number; sbRuleBot: boolean; sbRetLen: number; sbRefTfOnly: boolean;
  // estatística e simulação
  trackBars: number; trackTargetR: number; panelBase: number;
  simOn: boolean; simFrom: number; simEur: number; simPct: number; simFee: number;
  // saídas consolidadas (gestão long por lotes)
  xEnabled: boolean; xUseFrom: boolean; xFrom: number; xMode: string; xBank: number; xBudget: number; xFeePct: number; xSlipTicks: number;
}

export const OBFVG_DEFAULTS: ObFvgParams = {
  obMaxBoxSet: 10, fvgMaxBoxSet: 10, rjbMaxBoxSet: 10, bosMaxBoxSet: 10,
  filterMitOB: false, filterMitFVG: false, filterMitRJB: false,
  pivotLookup: 1, useHighLowForBullishBoS: false, useHighLowForBearishBoS: false, bosBoxFlag: false, bosBoxLength: 3,
  hvbEMAPeriod: 12, hvbMultiplier: 1.5,
  emaFastLength: 21, emaSlowLength: 72,
  compressionThreshold: 0.003, compressionATRLen: 14, compressionATRAvg: 14,
  cvdLookback: 50, cvdSmoothing: 5, useLTFDelta: true, ltfMode: 'Auto',
  stochK: 14, stochD: 3, stochSmooth: 3, stochOversold: 25, stochOverbought: 75,
  extThreshold: 2.5, rocLength: 3, rsiLength: 14, divLookback: 10, bbLength: 20, bbMult: 2,
  minScoreCont: 3, minScoreRev: 4, scoreMode: 'Categorias (v11.1)', flatMinC: 6, flatMinR: 7,
  catTrend: true, catOsc: true, catExh: true, catFlow: true, catStruct: true, catPattern: true,
  useStructGate: true, zoneTolATR: 0.5, useAliveOnly: true, useStretchGate: true, maxStretchATR: 2.0,
  useHTF: true, htfMode: 'Auto', htfManual: '240', blockComp: true,
  useRRGate: true, minRR: 1.5, swingLen: 10, stopBufferATR: 0.25, minRiskATR: 0.8, minStopATR: 0.3, maxStopATR: 3.0,
  maxTargetATR: 12.0, useMagnetGate: true, magnetMaxATR: 6.0, rrFallback: 2.0, requireStructTP: false, tpCapR: 3.0,
  cooldownBars: 6, requireBodyDir: true, reentryATR: 1.5,
  refineEntry: true, fillBars: 10,
  revOnly: false, useCellFilter: true, minCellN: 30, hardHideTop: false,
  minQuality: 50, bandAmin: 85, cntBars: 300,
  useExtremeGate: true, structLookback: 20, useDecayGate: true, htfStrict: false,
  useRegime: true, atrRegLen: 50, expThr: 1.25, exitThr: 1.0, slopeLen: 10, slopeMin: 0.5, blockRevTrend: true,
  useBrk: true, brkLen: 20, brkVolMult: 2.0, brkBodyATR: 1.0, brkClosePct: 0.70, brkCompBars: 30,
  useLiqTop: false, liqVolMult: 1.2, liqRangeATR: 4.0, liqSpentFrac: 0.40, liqLookback: 20,
  useClimax: true, clxVolMult: 2.0, clxWickPct: 0.35, clxClosePct: 0.50, clxRangeATR: 1.5, clxExtATR: 2.0, clxLen: 20,
  clxMinRej: 2, clxConfirm: true, clxDryMult: 0.70, clxDryFade: 20,
  ssMode: 'Estrutural (v14.6)', ssWarn: true, stMssWin: 30, stLhWin: 40, stUseLH: true, stTgtR: 2.0, armWin: 6, topRelock: 10,
  sbRefOn: true, sbRuleBrk: true, sbRefOsc: 'RSI configurado', sbRefLvl: 60, sbRuleBot: true, sbRetLen: 100, sbRefTfOnly: false,
  trackBars: 20, trackTargetR: 1.5, panelBase: 3,
  simOn: true, simFrom: Date.UTC(2025, 0, 1), simEur: 1000, simPct: 25, simFee: 0.055,
  xEnabled: true, xUseFrom: false, xFrom: Date.UTC(2025, 0, 1), xMode: '2 — Sem parcial', xBank: 10000, xBudget: 1000, xFeePct: 0.20, xSlipTicks: 1,
};
