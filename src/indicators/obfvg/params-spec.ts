/* GERADO por scripts/validation/obfvg/gen_params.py a partir dos `input.*` do Pine v14.7.4-R. Não editar à mão. */
import type { ParamSpec } from '../types.ts';

export interface ObFvgSpec extends ParamSpec { view: boolean }
export const OBFVG_SPECS: readonly ObFvgSpec[] = [
 {
  "key": "cleanMode",
  "label": "MODO LIMPO (só sinais, níveis e zonas)",
  "type": "bool",
  "default": true,
  "view": true,
  "group": "VISUAL"
 },
 {
  "key": "sbRefOn",
  "label": "Marcar o SUPER BUY refinado",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SUPER BUY REFINADO"
 },
 {
  "key": "sbRuleBrk",
  "label": "★ contexto: fecho acima das EMAs com oscilador baixo",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SUPER BUY REFINADO"
 },
 {
  "key": "sbRefOsc",
  "label": "Oscilador do ★ contexto",
  "type": "enum",
  "default": "RSI configurado",
  "view": false,
  "group": "SUPER BUY REFINADO",
  "options": [
   {
    "value": "RSI configurado",
    "label": "RSI configurado"
   },
   {
    "value": "Estocástico %K",
    "label": "Estocástico %K"
   }
  ]
 },
 {
  "key": "sbRefLvl",
  "label": "Oscilador abaixo de",
  "type": "int",
  "default": 60,
  "view": false,
  "group": "SUPER BUY REFINADO",
  "min": 10,
  "max": 95
 },
 {
  "key": "sbRuleBot",
  "label": "★ fundo: clímax confirmado depois de queda",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SUPER BUY REFINADO"
 },
 {
  "key": "sbRetLen",
  "label": "Queda medida contra o fecho de há N velas",
  "type": "int",
  "default": 100,
  "view": false,
  "group": "SUPER BUY REFINADO",
  "min": 10,
  "max": 500
 },
 {
  "key": "sbRefTfOnly",
  "label": "Só de 1H a 4H",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "SUPER BUY REFINADO"
 },
 {
  "key": "plotOB",
  "label": "Plot OB",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "Order Blocks"
 },
 {
  "key": "obMaxBoxSet",
  "label": "Max OB Boxes",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "Order Blocks",
  "min": 1,
  "max": 100
 },
 {
  "key": "filterMitOB",
  "label": "Custom Color Mitigated OB",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Order Blocks"
 },
 {
  "key": "plotFVG",
  "label": "Plot FVG",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "Fair Value Gaps"
 },
 {
  "key": "fvgMaxBoxSet",
  "label": "Max FVG Boxes",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "Fair Value Gaps",
  "min": 1,
  "max": 100
 },
 {
  "key": "filterMitFVG",
  "label": "Custom Color Mitigated FVG",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Fair Value Gaps"
 },
 {
  "key": "plotRJB",
  "label": "Plot RJB",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "Rejection Blocks"
 },
 {
  "key": "rjbMaxBoxSet",
  "label": "Max RJB Boxes",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "Rejection Blocks",
  "min": 1,
  "max": 100
 },
 {
  "key": "filterMitRJB",
  "label": "Custom Color Mitigated RJB",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Rejection Blocks"
 },
 {
  "key": "pivotLookup",
  "label": "Pivot Lookup",
  "type": "int",
  "default": 1,
  "view": false,
  "group": "Pivots",
  "min": 1,
  "max": 5
 },
 {
  "key": "plotBOS",
  "label": "Plot BoS",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "Crossovers"
 },
 {
  "key": "useHighLowForBullishBoS",
  "label": "Use High/Low Bullish BoS",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Crossovers"
 },
 {
  "key": "useHighLowForBearishBoS",
  "label": "Use High/Low Bearish BoS",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Crossovers"
 },
 {
  "key": "bosBoxFlag",
  "label": "BoS Box Length Manually",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "Crossovers"
 },
 {
  "key": "bosBoxLength",
  "label": "BoS Box Length",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "Crossovers",
  "min": 1,
  "max": 5
 },
 {
  "key": "bosMaxBoxSet",
  "label": "Max BoS Boxes",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "Crossovers",
  "min": 1,
  "max": 100
 },
 {
  "key": "hvbEMAPeriod",
  "label": "Volume EMA Period",
  "type": "int",
  "default": 12,
  "view": false,
  "group": "High Volume Bar",
  "min": 1,
  "max": 5000
 },
 {
  "key": "hvbMultiplier",
  "label": "Volume Multiplier",
  "type": "float",
  "default": 1.5,
  "view": false,
  "group": "High Volume Bar",
  "min": 1,
  "max": 100
 },
 {
  "key": "emaFastLength",
  "label": "Fast EMA",
  "type": "int",
  "default": 21,
  "view": false,
  "group": "EMAs & TREND",
  "min": 1,
  "max": 5000
 },
 {
  "key": "emaSlowLength",
  "label": "Slow EMA",
  "type": "int",
  "default": 72,
  "view": false,
  "group": "EMAs & TREND",
  "min": 1,
  "max": 5000
 },
 {
  "key": "compressionThreshold",
  "label": "Threshold (ratio)",
  "type": "float",
  "default": 0.003,
  "view": false,
  "group": "COMPRESSION",
  "min": 0.0
 },
 {
  "key": "compressionATRLen",
  "label": "ATR Length",
  "type": "int",
  "default": 14,
  "view": false,
  "group": "COMPRESSION",
  "min": 1,
  "max": 5000
 },
 {
  "key": "compressionATRAvg",
  "label": "ATR Avg Lookback",
  "type": "int",
  "default": 14,
  "view": false,
  "group": "COMPRESSION",
  "min": 1,
  "max": 5000
 },
 {
  "key": "cvdLookback",
  "label": "CVD Lookback",
  "type": "int",
  "default": 50,
  "view": false,
  "group": "CVD / Volume Delta",
  "min": 1,
  "max": 200
 },
 {
  "key": "cvdSmoothing",
  "label": "CVD Smoothing",
  "type": "int",
  "default": 5,
  "view": false,
  "group": "CVD / Volume Delta",
  "min": 1,
  "max": 50
 },
 {
  "key": "useLTFDelta",
  "label": "Proxy de delta por velas do timeframe inferior",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CVD / Volume Delta"
 },
 {
  "key": "ltfMode",
  "label": "Timeframe inferior",
  "type": "enum",
  "default": "Auto",
  "view": false,
  "group": "CVD / Volume Delta",
  "options": [
   {
    "value": "Auto",
    "label": "Auto"
   },
   {
    "value": "1S",
    "label": "1S"
   },
   {
    "value": "1",
    "label": "1"
   },
   {
    "value": "3",
    "label": "3"
   },
   {
    "value": "5",
    "label": "5"
   },
   {
    "value": "15",
    "label": "15"
   },
   {
    "value": "30",
    "label": "30"
   },
   {
    "value": "60",
    "label": "60"
   }
  ]
 },
 {
  "key": "stochK",
  "label": "%K Length",
  "type": "int",
  "default": 14,
  "view": false,
  "group": "SLOW STOCHASTIC",
  "min": 1,
  "max": 50
 },
 {
  "key": "stochD",
  "label": "%D Smooth",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "SLOW STOCHASTIC",
  "min": 1,
  "max": 20
 },
 {
  "key": "stochSmooth",
  "label": "%K Slow Smooth",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "SLOW STOCHASTIC",
  "min": 1,
  "max": 20
 },
 {
  "key": "stochOversold",
  "label": "Oversold (BUY)",
  "type": "int",
  "default": 25,
  "view": false,
  "group": "SLOW STOCHASTIC",
  "min": 1,
  "max": 49
 },
 {
  "key": "stochOverbought",
  "label": "Overbought (SELL)",
  "type": "int",
  "default": 75,
  "view": false,
  "group": "SLOW STOCHASTIC",
  "min": 51,
  "max": 99
 },
 {
  "key": "extThreshold",
  "label": "Extensao EMA (x ATR)",
  "type": "float",
  "default": 2.5,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 1.0,
  "max": 8.0,
  "step": 0.5
 },
 {
  "key": "rocLength",
  "label": "ROC Length",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 1,
  "max": 10
 },
 {
  "key": "rsiLength",
  "label": "RSI Length",
  "type": "int",
  "default": 14,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 1,
  "max": 5000
 },
 {
  "key": "divLookback",
  "label": "Divergencia Lookback",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 2,
  "max": 30
 },
 {
  "key": "bbLength",
  "label": "BB Length",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 1,
  "max": 5000
 },
 {
  "key": "bbMult",
  "label": "BB Multiplier",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "REVERSAL EXTRAS",
  "min": 0.01
 },
 {
  "key": "minScoreCont",
  "label": "Score mínimo CONT (1-6)",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "CONFLUENCE SCORE",
  "min": 1,
  "max": 6
 },
 {
  "key": "minScoreRev",
  "label": "Score mínimo REV (1-6)",
  "type": "int",
  "default": 4,
  "view": false,
  "group": "CONFLUENCE SCORE",
  "min": 1,
  "max": 6
 },
 {
  "key": "scoreMode",
  "label": "Modo de score",
  "type": "enum",
  "default": "Categorias (v11.1)",
  "view": false,
  "group": "CONFLUENCE SCORE",
  "options": [
   {
    "value": "Categorias (v11.1)",
    "label": "Categorias (v11.1)"
   },
   {
    "value": "Soma plana (v11 original)",
    "label": "Soma plana (v11 original)"
   }
  ]
 },
 {
  "key": "flatMinC",
  "label": "Soma plana · mínimo CONT",
  "type": "int",
  "default": 6,
  "view": false,
  "group": "CONFLUENCE SCORE",
  "min": 1,
  "max": 14
 },
 {
  "key": "flatMinR",
  "label": "Soma plana · mínimo REV",
  "type": "int",
  "default": 7,
  "view": false,
  "group": "CONFLUENCE SCORE",
  "min": 1,
  "max": 14
 },
 {
  "key": "catTrend",
  "label": "C1 · Tendência (CONT) / Extensão (REV)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "catOsc",
  "label": "C2 · Oscilador (zona ou cruzamento K/D)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "catExh",
  "label": "C3 · Exaustão (ROC ou divergência RSI)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "catFlow",
  "label": "C4 · Fluxo (CVD, volume, funding, OI)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "catStruct",
  "label": "C5 · Estrutura (dentro de OB ou FVG)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "catPattern",
  "label": "C6 · Padrão de vela ou Bollinger",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "CONFLUENCE SCORE"
 },
 {
  "key": "useStructGate",
  "label": "Exigir zona (OB / FVG / pivot)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTROS DE ENTRADA"
 },
 {
  "key": "zoneTolATR",
  "label": "Tolerância à zona (ATR)",
  "type": "float",
  "default": 0.5,
  "view": false,
  "group": "FILTROS DE ENTRADA",
  "min": 0.0,
  "max": 5.0,
  "step": 0.1
 },
 {
  "key": "useAliveOnly",
  "label": "Só zonas ainda não tocadas",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTROS DE ENTRADA"
 },
 {
  "key": "useStretchGate",
  "label": "Bloquear entrada esticada",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTROS DE ENTRADA"
 },
 {
  "key": "maxStretchATR",
  "label": "Máx. distância à EMA rápida (ATR)",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "FILTROS DE ENTRADA",
  "min": 0.5,
  "max": 10.0,
  "step": 0.5
 },
 {
  "key": "useHTF",
  "label": "Filtro de timeframe superior",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTROS DE ENTRADA"
 },
 {
  "key": "htfMode",
  "label": "Timeframe superior",
  "type": "enum",
  "default": "Auto",
  "view": false,
  "group": "FILTROS DE ENTRADA",
  "options": [
   {
    "value": "Auto",
    "label": "Auto"
   },
   {
    "value": "Manual",
    "label": "Manual"
   }
  ]
 },
 {
  "key": "blockComp",
  "label": "Não sinalizar em compressão",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTROS DE ENTRADA"
 },
 {
  "key": "useRRGate",
  "label": "Exigir R:R mínimo",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "GEOMETRIA"
 },
 {
  "key": "minRR",
  "label": "R:R mínimo",
  "type": "float",
  "default": 1.5,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.1,
  "max": 20.0,
  "step": 0.1
 },
 {
  "key": "swingLen",
  "label": "Swing para stop",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "GEOMETRIA",
  "min": 2,
  "max": 100
 },
 {
  "key": "stopBufferATR",
  "label": "Folga do stop (ATR)",
  "type": "float",
  "default": 0.25,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.0,
  "max": 3.0,
  "step": 0.05
 },
 {
  "key": "minRiskATR",
  "label": "Risco mínimo do stop (ATR)",
  "type": "float",
  "default": 0.8,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.0,
  "max": 3.0,
  "step": 0.1
 },
 {
  "key": "minStopATR",
  "label": "Stop mínimo (ATR)",
  "type": "float",
  "default": 0.3,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.05,
  "max": 5.0,
  "step": 0.05
 },
 {
  "key": "maxStopATR",
  "label": "Stop máximo (ATR)",
  "type": "float",
  "default": 3.0,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.5,
  "max": 20.0,
  "step": 0.5
 },
 {
  "key": "maxTargetATR",
  "label": "Alvo máximo (ATR)",
  "type": "float",
  "default": 12.0,
  "view": false,
  "group": "GEOMETRIA",
  "min": 1.0,
  "max": 60.0,
  "step": 1.0
 },
 {
  "key": "useMagnetGate",
  "label": "Travão do íman: stop para além de zona não mitigada",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "GEOMETRIA"
 },
 {
  "key": "magnetMaxATR",
  "label": "Alcance do íman (ATR)",
  "type": "float",
  "default": 6.0,
  "view": false,
  "group": "GEOMETRIA",
  "min": 1.0,
  "max": 30.0,
  "step": 0.5
 },
 {
  "key": "rrFallback",
  "label": "R do alvo sem estrutura",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.5,
  "max": 10.0,
  "step": 0.5
 },
 {
  "key": "requireStructTP",
  "label": "Exigir alvo estrutural",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "GEOMETRIA"
 },
 {
  "key": "showLevels",
  "label": "Desenhar SL e TP",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "GEOMETRIA"
 },
 {
  "key": "levelBars",
  "label": "Comprimento das linhas (barras)",
  "type": "int",
  "default": 40,
  "view": true,
  "group": "GEOMETRIA",
  "min": 4,
  "max": 200
 },
 {
  "key": "showSigLabel",
  "label": "Etiqueta com E / SL / TP / R:R",
  "type": "bool",
  "default": true,
  "view": true,
  "group": "GEOMETRIA"
 },
 {
  "key": "cooldownBars",
  "label": "Cooldown entre sinais (barras)",
  "type": "int",
  "default": 6,
  "view": false,
  "group": "SIGNALS",
  "min": 0,
  "max": 50
 },
 {
  "key": "requireBodyDir",
  "label": "Exigir corpo na direcao do sinal",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SIGNALS"
 },
 {
  "key": "reentryATR",
  "label": "Reentrada: distância mínima (ATR)",
  "type": "float",
  "default": 1.5,
  "view": false,
  "group": "SIGNALS",
  "min": 0.0,
  "max": 10.0,
  "step": 0.5
 },
 {
  "key": "showPanel",
  "label": "Mostrar painel técnico detalhado (esquerda)",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "PAINEL"
 },
 {
  "key": "simOn",
  "label": "Experiência de nocional no painel",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SIMULAÇÃO"
 },
 {
  "key": "simEur",
  "label": "Nocional por ordem (moeda de cotação)",
  "type": "float",
  "default": 1000.0,
  "view": false,
  "group": "SIMULAÇÃO",
  "min": 10.0,
  "max": 1000000.0,
  "step": 100.0
 },
 {
  "key": "simPct",
  "label": "Alvo percentual do MODO B (%)",
  "type": "float",
  "default": 25.0,
  "view": false,
  "group": "SIMULAÇÃO",
  "min": 1.0,
  "max": 99.0,
  "step": 1.0
 },
 {
  "key": "simFee",
  "label": "Comissão por lado (%)",
  "type": "float",
  "default": 0.055,
  "view": false,
  "group": "SIMULAÇÃO",
  "min": 0.0,
  "max": 1.0,
  "step": 0.005
 },
 {
  "key": "trackBars",
  "label": "Barras para resolver o sinal",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "PAINEL",
  "min": 3,
  "max": 200
 },
 {
  "key": "trackTargetR",
  "label": "Alvo em R para contar acerto",
  "type": "float",
  "default": 1.5,
  "view": false,
  "group": "PAINEL",
  "min": 0.5,
  "max": 10.0,
  "step": 0.5
 },
 {
  "key": "panelBase",
  "label": "Primeiro escalão da tabela",
  "type": "int",
  "default": 3,
  "view": false,
  "group": "PAINEL",
  "min": 1,
  "max": 12
 },
 {
  "key": "revOnly",
  "label": "Só sinais REV",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "FILTRO DE FAMÍLIA"
 },
 {
  "key": "useCellFilter",
  "label": "Auto-filtro: calar célula abaixo do equilíbrio",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "FILTRO DE FAMÍLIA"
 },
 {
  "key": "minCellN",
  "label": "Amostra mínima para o auto-filtro",
  "type": "int",
  "default": 30,
  "view": false,
  "group": "FILTRO DE FAMÍLIA",
  "min": 5,
  "max": 500
 },
 {
  "key": "hardHideTop",
  "label": "Veto duro ao escalão 6+ (além da qualidade)",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "FILTRO DE FAMÍLIA"
 },
 {
  "key": "minQuality",
  "label": "Corte de qualidade (0-100)",
  "type": "int",
  "default": 50,
  "view": false,
  "group": "QUALIDADE",
  "min": 0,
  "max": 100,
  "step": 5
 },
 {
  "key": "bandAmin",
  "label": "Banda A (ciano) a partir de",
  "type": "int",
  "default": 85,
  "view": false,
  "group": "QUALIDADE",
  "min": 0,
  "max": 100,
  "step": 5
 },
 {
  "key": "cntBars",
  "label": "Janela do contador de sinais (velas)",
  "type": "int",
  "default": 300,
  "view": false,
  "group": "QUALIDADE",
  "min": 50,
  "max": 2000
 },
 {
  "key": "useExtremeGate",
  "label": "A · Não reverter em novo extremo de N barras",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TRAVÕES DE REVERSÃO"
 },
 {
  "key": "structLookback",
  "label": "A · N barras para o extremo",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "TRAVÕES DE REVERSÃO",
  "min": 5,
  "max": 200
 },
 {
  "key": "useDecayGate",
  "label": "B · Exigir extensão já a decair",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TRAVÕES DE REVERSÃO"
 },
 {
  "key": "htfStrict",
  "label": "C · HTF estrito (tendência E oscilador)",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "TRAVÕES DE REVERSÃO"
 },
 {
  "key": "refineEntry",
  "label": "Propor entrada afinada (linha própria)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "ENTRADA AFINADA"
 },
 {
  "key": "fillBars",
  "label": "Barras de validade da ordem limitada",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "ENTRADA AFINADA",
  "min": 1,
  "max": 60
 },
 {
  "key": "useRegime",
  "label": "Motor de regime ligado",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "REGIME"
 },
 {
  "key": "atrRegLen",
  "label": "ATR longo do regime",
  "type": "int",
  "default": 50,
  "view": false,
  "group": "REGIME",
  "min": 20,
  "max": 200
 },
 {
  "key": "expThr",
  "label": "Entra em expansão: ATR14/ATRlongo ≥",
  "type": "float",
  "default": 1.25,
  "view": false,
  "group": "REGIME",
  "min": 1.0,
  "max": 3.0,
  "step": 0.05
 },
 {
  "key": "exitThr",
  "label": "Sai de expansão: ATR14/ATRlongo <",
  "type": "float",
  "default": 1.0,
  "view": false,
  "group": "REGIME",
  "min": 0.5,
  "max": 2.0,
  "step": 0.05
 },
 {
  "key": "slopeLen",
  "label": "Barras da inclinação da EMA",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "REGIME",
  "min": 3,
  "max": 50
 },
 {
  "key": "slopeMin",
  "label": "Inclinação mínima (ATR)",
  "type": "float",
  "default": 0.5,
  "view": false,
  "group": "REGIME",
  "min": 0.0,
  "max": 5.0,
  "step": 0.1
 },
 {
  "key": "blockRevTrend",
  "label": "Proibir reversão contra a expansão",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "REGIME"
 },
 {
  "key": "useBrk",
  "label": "Sinal de explosão ligado",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "EXPLOSÃO"
 },
 {
  "key": "brkLen",
  "label": "Barras do intervalo a romper",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "EXPLOSÃO",
  "min": 5,
  "max": 100
 },
 {
  "key": "brkVolMult",
  "label": "Volume mínimo (x média 20)",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "EXPLOSÃO",
  "min": 1.0,
  "max": 6.0,
  "step": 0.1
 },
 {
  "key": "brkBodyATR",
  "label": "Corpo mínimo da vela (ATR)",
  "type": "float",
  "default": 1.0,
  "view": false,
  "group": "EXPLOSÃO",
  "min": 0.3,
  "max": 4.0,
  "step": 0.1
 },
 {
  "key": "brkClosePct",
  "label": "Fecho no extremo da vela (0-1)",
  "type": "float",
  "default": 0.7,
  "view": false,
  "group": "EXPLOSÃO",
  "min": 0.5,
  "max": 1.0,
  "step": 0.05
 },
 {
  "key": "brkCompBars",
  "label": "Compressão nas últimas N barras (0 = não exigir)",
  "type": "int",
  "default": 30,
  "view": false,
  "group": "EXPLOSÃO",
  "min": 0,
  "max": 200
 },
 {
  "key": "useLiqTop",
  "label": "Exigir combustível gasto no TOPO (filtro extra)",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "LIQUIDAÇÕES · TOPO"
 },
 {
  "key": "liqVolMult",
  "label": "Volume que semeia posições (x média 20)",
  "type": "float",
  "default": 1.2,
  "view": false,
  "group": "LIQUIDAÇÕES · TOPO",
  "min": 0.3,
  "max": 5.0,
  "step": 0.1
 },
 {
  "key": "liqRangeATR",
  "label": "Janela de leitura acima do preço (ATR)",
  "type": "float",
  "default": 4.0,
  "view": false,
  "group": "LIQUIDAÇÕES · TOPO",
  "min": 1.0,
  "max": 15.0,
  "step": 0.5
 },
 {
  "key": "liqSpentFrac",
  "label": "Resto acima abaixo de (fração do pico recente)",
  "type": "float",
  "default": 0.4,
  "view": false,
  "group": "LIQUIDAÇÕES · TOPO",
  "min": 0.05,
  "max": 1.0,
  "step": 0.05
 },
 {
  "key": "liqLookback",
  "label": "Barras para procurar o pico de combustível",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "LIQUIDAÇÕES · TOPO",
  "min": 5,
  "max": 200
 },
 {
  "key": "useClimax",
  "label": "Clímax topo/fundo (não desliga SELL estrutural)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TOPO E FUNDO"
 },
 {
  "key": "clxVolMult",
  "label": "Volume de clímax (x média 20)",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 1.0,
  "max": 6.0,
  "step": 0.1
 },
 {
  "key": "clxWickPct",
  "label": "Mecha mínima (fração do range)",
  "type": "float",
  "default": 0.35,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.15,
  "max": 0.9,
  "step": 0.05
 },
 {
  "key": "clxClosePct",
  "label": "Fecho na metade oposta (fração)",
  "type": "float",
  "default": 0.5,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.15,
  "max": 0.9,
  "step": 0.05
 },
 {
  "key": "clxRangeATR",
  "label": "Range mínimo da vela (ATR)",
  "type": "float",
  "default": 1.5,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.5,
  "max": 5.0,
  "step": 0.1
 },
 {
  "key": "clxExtATR",
  "label": "Extensão mínima da EMA (ATR)",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.5,
  "max": 8.0,
  "step": 0.5
 },
 {
  "key": "clxLen",
  "label": "Barras para o novo extremo",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 5,
  "max": 100
 },
 {
  "key": "clxMinRej",
  "label": "Provas de rejeição exigidas (de 3)",
  "type": "int",
  "default": 2,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 1,
  "max": 3
 },
 {
  "key": "clxConfirm",
  "label": "Aceitar também a confirmação na vela seguinte",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TOPO E FUNDO"
 },
 {
  "key": "clxDryMult",
  "label": "Volume seco (x média 20)",
  "type": "float",
  "default": 0.7,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.2,
  "max": 1.0,
  "step": 0.05
 },
 {
  "key": "clxDryFade",
  "label": "Barras para a média de volume encolher",
  "type": "int",
  "default": 20,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 5,
  "max": 100
 },
 {
  "key": "ssMode",
  "label": "Motor do SUPER SELL",
  "type": "enum",
  "default": "Estrutural (v14.6)",
  "view": false,
  "group": "TOPO E FUNDO",
  "options": [
   {
    "value": "Estrutural (v14.6)",
    "label": "Estrutural (v14.6)"
   },
   {
    "value": "Armado (v14.5.2)",
    "label": "Armado (v14.5.2)"
   },
   {
    "value": "Clássico (v14.5.1)",
    "label": "Clássico (v14.5.1)"
   }
  ]
 },
 {
  "key": "ssWarn",
  "label": "Mostrar o SUPER SELL antigo como aviso ⚠",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TOPO E FUNDO"
 },
 {
  "key": "stMssWin",
  "label": "Estrutural · barras para partir o mínimo depois do topo",
  "type": "int",
  "default": 30,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 5,
  "max": 200
 },
 {
  "key": "stLhWin",
  "label": "Estrutural · barras para o máximo mais baixo depois da quebra",
  "type": "int",
  "default": 40,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 5,
  "max": 200
 },
 {
  "key": "stUseLH",
  "label": "Estrutural · sinalizar também o máximo mais baixo (LH)",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "TOPO E FUNDO"
 },
 {
  "key": "stTgtR",
  "label": "Estrutural · alvo em R",
  "type": "float",
  "default": 2.0,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 0.5,
  "max": 10.0,
  "step": 0.5
 },
 {
  "key": "armWin",
  "label": "Barras para a quebra confirmar o topo",
  "type": "int",
  "default": 6,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 2,
  "max": 30
 },
 {
  "key": "topRelock",
  "label": "Clássico · barras para desbloquear um topo falhado",
  "type": "int",
  "default": 10,
  "view": false,
  "group": "TOPO E FUNDO",
  "min": 3,
  "max": 200
 },
 {
  "key": "tpCapR",
  "label": "Teto do alvo em R (0 = sem teto)",
  "type": "float",
  "default": 3.0,
  "view": false,
  "group": "GEOMETRIA",
  "min": 0.0,
  "max": 20.0,
  "step": 0.5
 },
 {
  "key": "showLegend",
  "label": "Mostrar legenda no gráfico",
  "type": "bool",
  "default": false,
  "view": true,
  "group": "PAINEL"
 },
 {
  "key": "xEnabled",
  "label": "Ativar gestão das saídas long",
  "type": "bool",
  "default": true,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "xUseFrom",
  "label": "Limitar simulação por data inicial",
  "type": "bool",
  "default": false,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "xMode",
  "label": "Cenário de saída",
  "type": "enum",
  "default": "2 — Sem parcial",
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS",
  "options": [
   {
    "value": "1 — 50% no TP",
    "label": "1 — 50% no TP"
   },
   {
    "value": "2 — Sem parcial",
    "label": "2 — Sem parcial"
   }
  ]
 },
 {
  "key": "xBank",
  "label": "Banca simulada deste gráfico",
  "type": "float",
  "default": 10000,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS",
  "min": 1
 },
 {
  "key": "xBudget",
  "label": "Stake por trade, incluindo comissão",
  "type": "float",
  "default": 1000,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS",
  "min": 1
 },
 {
  "key": "xMarksOn",
  "label": "Mostrar vendas efetivas junto às velas",
  "type": "bool",
  "default": true,
  "view": true,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "xPanelOn",
  "label": "Mostrar resumo compacto do ativo",
  "type": "bool",
  "default": true,
  "view": true,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "htfManual",
  "label": "Manual",
  "type": "enum",
  "default": "240",
  "view": false,
  "group": "FILTROS DE ENTRADA",
  "options": [
   {
    "value": "15",
    "label": "15"
   },
   {
    "value": "30",
    "label": "30"
   },
   {
    "value": "60",
    "label": "60"
   },
   {
    "value": "240",
    "label": "240"
   },
   {
    "value": "D",
    "label": "D"
   },
   {
    "value": "W",
    "label": "W"
   },
   {
    "value": "M",
    "label": "M"
   }
  ]
 },
 {
  "key": "simFrom",
  "label": "Simular desde",
  "type": "date",
  "default": 1735689600000,
  "view": false,
  "group": "SIMULAÇÃO"
 },
 {
  "key": "xFrom",
  "label": "Data inicial da simulação",
  "type": "date",
  "default": 1735689600000,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "xFeePct",
  "label": "Comissão em cada lado (%)",
  "type": "float",
  "default": 0.2,
  "min": 0,
  "max": 10,
  "step": 0.01,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "xSlipTicks",
  "label": "Slippage em ticks por execução",
  "type": "int",
  "default": 1,
  "min": 0,
  "max": 100,
  "view": false,
  "group": "SAÍDAS CONSOLIDADAS"
 },
 {
  "key": "history",
  "label": "Histórico para estatísticas (velas)",
  "type": "enum",
  "default": "5000",
  "view": true,
  "group": "ESTATÍSTICA",
  "options": [
   {
    "value": "1000",
    "label": "1000"
   },
   {
    "value": "5000",
    "label": "5000"
   },
   {
    "value": "20000",
    "label": "20000"
   },
   {
    "value": "max",
    "label": "máximo disponível"
   }
  ]
 }
];
