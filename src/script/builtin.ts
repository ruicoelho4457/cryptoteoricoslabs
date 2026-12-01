/**
 * Scripts incluídos na app: aparecem na lista de Indicadores (ou de Estratégias) logo de início, com interruptor e parâmetros, e podem abrir-se no editor.
 * `ver` sobe quando o código muda (a app atualiza a cópia guardada, mantendo o interruptor e os valores do utilizador).
 */
import type { ScriptKind } from './convert.ts';

export interface BuiltinApp { id: string; name: string; kind: ScriptKind; ver: number; code: string }

/** Galaxylevel r24 — só os sinais da estratégia (BUY ★, BUY ★★, HOLD, EXIT), como indicador: sem ordens, capital nem lucros. Gerado a partir do Pine do utilizador (Galaxylevel_r24_Estrategia_Backtest_23112026.pine): o código dos sinais é o mesmo; a gestão de ordens foi trocada por uma posição virtual. */
export const GALAXYLEVEL_R24_INDICADOR = String.raw`//@version=6
// This Pine Script® code is subject to the terms of the Mozilla Public License 2.0 at https://mozilla.org/MPL/2.0/
// © Galaxylevel

indicator("Galaxylevel r24 — Sinais (indicador)", overlay=true, max_labels_count=500)

// ══════════════════════════════════════════════════
// INPUTS
showEmas = input.bool(true, "Mostrar medias", group="Apresentacao")
// r22 CANDIDATA: um unico BUY estrela com confirmacao local em1D.
// Fonte r20 preservada; selecao tecnica nao e precisao garantida.
// Sem metas de lucro, prazo ou queda futura no gerador.
// Hipotese extra de continuacao foi rejeitada na investigacao e nao e usada.
// Confirmacao: close>high[1], close>EMA21, EMA21 crescente.
// Contexto legado BTC/base permanece; qualidadeQ3 da r21 foi retirada.
// Comparacao adicional: melhoria pequena; superioridade nao demonstrada.
// ══════════════════════════════════════════════════
ema21Len = 21
ema72Len = 72
ema200Len = 200
slopeMin = -0.15

bbLen = 20
bbMult = 2.0
kcLen = 20
kcMult = 1.5
bbwpLen = 252
bbwpExtreme = 20.0
bbwpAdapt = true
bbwpMinN = 50
relMaxGap = 3

fishLen = 10
fishMode = "v6"

rsiLen = 14
divLeft = 5
divRight = 5
divLookback = 60

smcLeft = 5
smcRight = 5
smcLook = 50
springLen = 20
chochMode = "Último swing"

scVolMult = 2.0
scRangeMult = 1.5
scLookback = 100
utVolMult = 1.5
utLookback = 20
utRecent = 100
emaWyLen = 50

useVol = false
volLen = 20
volMult = 1.2

buyCool = 5
minScore = 50.0
minSqzBars = 6
minBearScore = 50.0
bearNorm = false
buyNeedFlow = true
btcSym       = input.symbol("BINANCE:BTCUSDT", "BTC de contexto (referencia: Binance)", group="Score / Qualidade")
btcLen = 50

starLook = 50
dryRatio = 0.8
dryFast = 20
drySlow = 100
brkLen = 20
starCool = 10
impulseRsi = 70.0
botLen = 100
botMax = 0.15

showBoom = false
showSpring = false
showBuy      = input.bool(true, "Mostrar BUY",            group="Sinais")
showChoch = false
showScore = false
showDump = false
showUT = false
showBearDots = false
showCloud = false
showWarn     = input.bool(true, "Show Avisos",         group="Sinais")

// ══════════════════════════════════════════════════
// EMAs + SLOPE
// ══════════════════════════════════════════════════
ema21  = ta.ema(close, ema21Len)
ema72  = ta.ema(close, ema72Len)
ema200 = ta.ema(close, ema200Len)

trendBull = ema21 > ema72
trendBear = ema21 < ema72

goldenCross = ta.crossover(ema21,  ema72)
deathCross  = ta.crossunder(ema21, ema72)

// [F12] último cruzamento, para a tabela
var int lastCrossBar = na
var int lastCrossDir = 0
if goldenCross
    lastCrossBar := bar_index
    lastCrossDir := 1
else if deathCross
    lastCrossBar := bar_index
    lastCrossDir := -1

// [F11] ATR(14) único. Com o limiar por omissão (-0.15) o slope só falha com o fecho
// cerca de 5.5 ATR abaixo da EMA72; o limiar fica em input para poder ser testado.
atr14            = ta.atr(14)
ema72Slope       = (ema72 - ema72[1]) / math.max(atr14, 1e-10)
ema72NotHardDown = ema72Slope > slopeMin

// ══════════════════════════════════════════════════
// BB SQUEEZE + BBWP + DURATION COUNTER
// ══════════════════════════════════════════════════
bbBasis = ta.sma(close, bbLen)
bbDev   = bbMult * ta.stdev(close, bbLen)
bbUpper = bbBasis + bbDev
bbLower = bbBasis - bbDev

kcSma   = ta.sma(close, kcLen)
kcAtr   = ta.atr(kcLen)
kcUpper = kcSma + kcMult * kcAtr
kcLower = kcSma - kcMult * kcAtr

sqzON  = bbLower > kcLower and bbUpper < kcUpper
sqzOFF = bbLower < kcLower and bbUpper > kcUpper

midHL  = (ta.highest(high, kcLen) + ta.lowest(low, kcLen)) / 2.0
sqzMom = ta.linreg(close - (midHL + kcSma) / 2.0, kcLen, 0)
momBull = sqzMom > 0.0
momBear = sqzMom < 0.0

// [F8] BBWP: com menos barras do que o lookback usa as que existem (a partir da amostra mínima).
// Com histórico completo o valor é igual ao do v6.
bbWidthPct = (bbUpper - bbLower) / math.max(bbBasis, 1e-10)
bbwpN      = math.min(bbwpLen, bar_index - (bbLen - 1))
bbwpLenA   = bbwpAdapt ? math.max(bbwpN, 1) : bbwpLen
bbwpRaw    = ta.percentrank(bbWidthPct, bbwpLenA)
bbwp       = bbwpAdapt and bbwpN < bbwpMinN ? na : bbwpRaw
extremeSqz = sqzON and bbwp < bbwpExtreme

// maxSqzBarsRecent guarda a duração do squeeze para poder ser avaliada na barra do release
var int  squeezeBars      = 0
var int  maxSqzBarsRecent = 0
var int  barsOutSqz       = 1000
var bool sqzArmed         = false
if sqzON
    squeezeBars      += 1
    maxSqzBarsRecent := sqzArmed ? math.max(maxSqzBarsRecent, squeezeBars) : squeezeBars
    barsOutSqz       := 0
    sqzArmed         := true
else
    squeezeBars := 0
    barsOutSqz  += 1

// [F1] Release = primeiro sqzOFF depois de um squeeze, mesmo que passe pelo estado intermédio
sqzRelease = sqzOFF and sqzArmed and barsOutSqz <= relMaxGap
if not sqzON and (sqzOFF or barsOutSqz >= relMaxGap)
    sqzArmed := false

sqzQuality = (squeezeBars >= 20 ? 3 :
              squeezeBars >= 12 ? 2 :
              squeezeBars >= 6  ? 1 : 0)

// [F2] no release conta a duração do squeeze que acabou (no v6 o release passava sempre)
relStrong    = sqzRelease and maxSqzBarsRecent >= minSqzBars
sqzQualityOk = squeezeBars >= minSqzBars or relStrong

// ══════════════════════════════════════════════════
// FISHER TRANSFORM
// ══════════════════════════════════════════════════
fishLow  = ta.lowest(low,   fishLen)
fishHigh = ta.highest(high, fishLen)
fishRng  = fishHigh - fishLow

// [F15] "v6": fecho, 0.66, sem suavização. "Padrão (Ehlers)": ponto médio, 0.67, suavização de 0.5.
fishStd = fishMode == "Padrão (Ehlers)"
fishSrc = fishStd ? hl2 : close

var float fx = na
rawFx = 0.66 * ((fishSrc - fishLow) / math.max(fishRng, 1e-10) - 0.5) + (fishStd ? 0.67 : 0.66) * nz(fx[1])
fx   := math.max(math.min(rawFx, 0.999), -0.999)
fishRaw = 0.5 * math.log((1.0 + fx) / (1.0 - fx))
var float fish = na
fish := fishStd ? fishRaw + 0.5 * nz(fish[1]) : fishRaw
fishBull = fish > 0.0
fishBear = fish < 0.0

// ══════════════════════════════════════════════════
// VOLUME
// ══════════════════════════════════════════════════
volMa    = ta.sma(volume, volLen)
volSma20 = ta.sma(volume, 20)
rvol     = volMa > 0 ? volume / volMa : na
volOk    = not useVol or rvol >= volMult

// ══════════════════════════════════════════════════
// CVD APROXIMADO
// (pela posição do fecho no range da barra; a fórmula é a da linha Accumulation/Distribution)
// ══════════════════════════════════════════════════
hlRange = high - low
buyVol  = hlRange == 0 ? 0.0 : ((close - low)  / hlRange) * volume
sellVol = hlRange == 0 ? 0.0 : ((high - close) / hlRange) * volume
delta   = buyVol - sellVol
cvd     = ta.cum(delta)

// ══════════════════════════════════════════════════
// RSI + OBV
// ══════════════════════════════════════════════════
rsiVal = ta.rsi(close, rsiLen)
obvVal = ta.obv

// ══════════════════════════════════════════════════
// BULL DIVERGENCES (pivot lows)
// [F3] RSI/CVD/OBV lidos na barra do pivot de preço
// ══════════════════════════════════════════════════
pricePivLowForDiv = ta.pivotlow(low, divLeft, divRight)
newPriceLow       = not na(pricePivLowForDiv)

var float lastPriceLowD   = na
var float prevPriceLowD   = na
var float lastCvdLow      = na
var float prevCvdLow      = na
var int   lastPriceLowBar = na
var float lastObvLow      = na
var float prevObvLow      = na
var float lastRsiLow      = na
var float prevRsiLow      = na

if newPriceLow
    prevPriceLowD   := lastPriceLowD
    lastPriceLowD   := pricePivLowForDiv
    lastPriceLowBar := bar_index - divRight
    prevCvdLow      := lastCvdLow
    lastCvdLow      := cvd[divRight]
    prevObvLow      := lastObvLow
    lastObvLow      := obvVal[divRight]
    prevRsiLow      := lastRsiLow
    lastRsiLow      := rsiVal[divRight]

// Age decay — divergências com > 20 barras perdem 30% do peso
bullDivAge   = not na(lastPriceLowBar) ? bar_index - lastPriceLowBar : 999
bullDivDecay = bullDivAge > 20 ? 0.7 : 1.0

cvdBullDiv = (not na(prevPriceLowD) and not na(prevCvdLow) and
              lastPriceLowD < prevPriceLowD and lastCvdLow > prevCvdLow and
              not na(lastPriceLowBar) and (bar_index - lastPriceLowBar) <= divLookback)

obvBullDiv = (not na(prevPriceLowD) and not na(prevObvLow) and
              lastPriceLowD < prevPriceLowD and lastObvLow > prevObvLow and
              not na(lastPriceLowBar) and (bar_index - lastPriceLowBar) <= divLookback)

rsiBullDiv = (not na(prevPriceLowD) and not na(prevRsiLow) and
              lastPriceLowD < prevPriceLowD and lastRsiLow > prevRsiLow and
              rsiVal < 55 and
              not na(lastPriceLowBar) and (bar_index - lastPriceLowBar) <= divLookback)

// [F4] evento = barra fechada em que o pivot de preço confirma a divergência
rsiBullDivEvt = barstate.isconfirmed and newPriceLow and rsiBullDiv
cvdBullDivEvt = barstate.isconfirmed and newPriceLow and cvdBullDiv
obvBullDivEvt = barstate.isconfirmed and newPriceLow and obvBullDiv

// ══════════════════════════════════════════════════
// BEAR DIVERGENCES (pivot highs) — espelho exato
// ══════════════════════════════════════════════════
pricePivHigh = ta.pivothigh(high, divLeft, divRight)
newPriceHigh = not na(pricePivHigh)

var float lastPriceHighD   = na
var float prevPriceHighD   = na
var float lastCvdHigh      = na
var float prevCvdHigh      = na
var int   lastPriceHighBar = na
var float lastObvHigh      = na
var float prevObvHigh      = na
var float lastRsiHigh      = na
var float prevRsiHigh      = na

if newPriceHigh
    prevPriceHighD   := lastPriceHighD
    lastPriceHighD   := pricePivHigh
    lastPriceHighBar := bar_index - divRight
    prevCvdHigh      := lastCvdHigh
    lastCvdHigh      := cvd[divRight]
    prevObvHigh      := lastObvHigh
    lastObvHigh      := obvVal[divRight]
    prevRsiHigh      := lastRsiHigh
    lastRsiHigh      := rsiVal[divRight]

bearDivAge   = not na(lastPriceHighBar) ? bar_index - lastPriceHighBar : 999
bearDivDecay = bearDivAge > 20 ? 0.7 : 1.0

// Preço faz higher high, indicador faz lower high = distribuição silenciosa
cvdBearDiv = (not na(prevPriceHighD) and not na(prevCvdHigh) and
              lastPriceHighD > prevPriceHighD and lastCvdHigh < prevCvdHigh and
              not na(lastPriceHighBar) and (bar_index - lastPriceHighBar) <= divLookback)

obvBearDiv = (not na(prevPriceHighD) and not na(prevObvHigh) and
              lastPriceHighD > prevPriceHighD and lastObvHigh < prevObvHigh and
              not na(lastPriceHighBar) and (bar_index - lastPriceHighBar) <= divLookback)

rsiBearDiv = (not na(prevPriceHighD) and not na(prevRsiHigh) and
              lastPriceHighD > prevPriceHighD and lastRsiHigh < prevRsiHigh and
              rsiVal > 45 and
              not na(lastPriceHighBar) and (bar_index - lastPriceHighBar) <= divLookback)

rsiBearDivEvt = barstate.isconfirmed and newPriceHigh and rsiBearDiv
cvdBearDivEvt = barstate.isconfirmed and newPriceHigh and cvdBearDiv
obvBearDivEvt = barstate.isconfirmed and newPriceHigh and obvBearDiv

// ══════════════════════════════════════════════════
// WYCKOFF SELLING CLIMAX
// ══════════════════════════════════════════════════
ema50          = ta.ema(close, emaWyLen)
bigVol         = volume > scVolMult * volSma20
wideRange      = (high - low) > scRangeMult * atr14
closeUpperHalf = close > low + (high - low) * 0.5
inDowntrend    = close < ema50 and ema21 < ema72
sellingClimax  = barstate.isconfirmed and bigVol and wideRange and closeUpperHalf and inDowntrend

var int scBarIdx = na
if sellingClimax
    scBarIdx := bar_index
recentSC = not na(scBarIdx) and (bar_index - scBarIdx) <= scLookback

// ══════════════════════════════════════════════════
// WYCKOFF UPTHRUST
// ══════════════════════════════════════════════════
priorHigh   = ta.highest(high, utLookback)[1]
inUptrend   = close > ema50 and ema21 > ema72
utBigVol    = volume > utVolMult * volSma20
upthrustRaw = (barstate.isconfirmed and
               high > priorHigh and
               close < priorHigh and
               close < (high + low) / 2.0 and
               utBigVol and inUptrend)

// [F6] lookback próprio
var int utBarIdx = na
if upthrustRaw
    utBarIdx := bar_index
recentUT = not na(utBarIdx) and (bar_index - utBarIdx) <= utRecent

// ══════════════════════════════════════════════════
// SPRING / LIQUIDITY SWEEP
// ══════════════════════════════════════════════════
priorLow = ta.lowest(low, springLen)[1]

springUp = (barstate.isconfirmed and
            low < priorLow and
            close > priorLow and
            close > (high + low) / 2.0 and
            volume > volSma20 * 0.7)

springSignal = springUp and sqzON
// [F10] o score conta o spring com ou sem squeeze; fora do squeeze fica com marca própria
springOutSqz = springUp and not sqzON

// ══════════════════════════════════════════════════
// CHoCH BULLISH + BEARISH (SMC)
// ══════════════════════════════════════════════════
ph_smc = ta.pivothigh(high, smcLeft, smcRight)
pl_smc = ta.pivotlow(low,   smcLeft, smcRight)

float highestPivVal    = na
int   highestPivBarIdx = na
float lowestPivVal     = na
int   lowestPivBarIdx  = na
float lastPhVal        = na
int   lastPhBarIdx     = na
float lastPlVal        = na
int   lastPlBarIdx     = na

for i = 0 to smcLook - 1
    if not na(ph_smc[i])
        if na(lastPhVal)
            lastPhVal    := ph_smc[i]
            lastPhBarIdx := bar_index - i - smcRight
        if na(highestPivVal) or ph_smc[i] > highestPivVal
            highestPivVal    := ph_smc[i]
            highestPivBarIdx := bar_index - i - smcRight
    if not na(pl_smc[i])
        if na(lastPlVal)
            lastPlVal    := pl_smc[i]
            lastPlBarIdx := bar_index - i - smcRight
        if na(lowestPivVal) or pl_smc[i] < lowestPivVal
            lowestPivVal    := pl_smc[i]
            lowestPivBarIdx := bar_index - i - smcRight

// [F9] nível do CHoCH: último swing confirmado dentro do lookback, ou o extremo do lookback (v6)
chochLast     = chochMode == "Último swing"
chochHiVal    = chochLast ? lastPhVal    : highestPivVal
chochHiBarIdx = chochLast ? lastPhBarIdx : highestPivBarIdx
chochLoVal    = chochLast ? lastPlVal    : lowestPivVal
chochLoBarIdx = chochLast ? lastPlBarIdx : lowestPivBarIdx

chochBull = (barstate.isconfirmed and trendBear and
             not na(chochHiVal) and
             close > chochHiVal and close[1] <= chochHiVal)

chochBear = (barstate.isconfirmed and trendBull and
             not na(chochLoVal) and
             close < chochLoVal and close[1] >= chochLoVal)

// ══════════════════════════════════════════════════
// BULL BIAS COMPOSTO
// ══════════════════════════════════════════════════
bullBiasForte    = ema21 > ema72 and ema72 > ema200 and momBull and fishBull
bullBiasModerate = ema21 > ema72 and not bullBiasForte

// ══════════════════════════════════════════════════
// BULL SCORING 0–100
// ══════════════════════════════════════════════════
float score = 0.0

// Squeeze (máx 25 pts)
score += extremeSqz      ? 15.0 : (sqzON ? 8.0 : 0.0)
score += sqzQuality >= 2 ? 10.0 : (sqzQuality >= 1 ? 5.0 : 0.0)

// Divergências bull (máx 30 pts) — com age decay
score += rsiBullDiv ? 12.0 * bullDivDecay : 0.0
score += cvdBullDiv ? 10.0 * bullDivDecay : 0.0
score += obvBullDiv ?  8.0 * bullDivDecay : 0.0

// Wyckoff / Estrutura (máx 25 pts)
score += recentSC  ? 10.0 : 0.0
score += springUp  ? 10.0 : 0.0
score += chochBull ?  5.0 : 0.0

// Contexto macro (máx 20 pts)
score += fishBull         ?  8.0 : 0.0
score += momBull          ?  7.0 : 0.0
score += ema72NotHardDown ?  5.0 : 0.0

// [F16] Tiers. BTC no mesmo timeframe do gráfico; os sinais só o leem em barra fechada.
[btcTime, btcClose, btcEma, btcRsi] = request.security(btcSym, timeframe.period, [time, close, ta.ema(close, btcLen), ta.rsi(close, 14)], gaps=barmerge.gaps_off, lookahead=barmerge.lookahead_off)
btcUp    = btcClose > btcEma
lowCond  = rsiVal < 55 and close <= open
goodCond = btcUp and not lowCond

// BUY ★ — contexto legado: volume seco, BTC favoravel e acumulacao ou rutura
volFast   = ta.sma(volume, dryFast)
volSlow   = ta.sma(volume, drySlow)
volRatio  = volSlow > 0 ? volFast / volSlow : na
volDry    = volRatio < dryRatio
cvdPrevHi = ta.highest(cvd, starLook)[1]
obvPrevHi = ta.highest(obvVal, starLook)[1]
accHi     = cvd >= cvdPrevHi or obvVal >= obvPrevHi
brkHi     = close > ta.highest(high, brkLen)[1]
starSetup = btcUp and volDry and (accHi or brkHi)

// Filtro de contexto legado; nao representa uma probabilidade calibrada
rangeHi  = ta.highest(high, botLen)
rangeLo  = ta.lowest(low, botLen)
rangePos = rangeHi > rangeLo ? (close - rangeLo) / (rangeHi - rangeLo) : na
starCtx  = btcRsi >= impulseRsi or rangePos <= botMax

// SINAIS COM COOLDOWN
// ══════════════════════════════════════════════════
var int lastBuyBar = na

// [F2] release de squeeze com menos de "Squeeze mín." barras = fraco
boomBuyRaw = (barstate.isconfirmed and sqzRelease and sqzMom > 0.0 and relStrong)
dumpRaw    = (barstate.isconfirmed and sqzRelease and sqzMom < 0.0 and relStrong)
boomWeak   = (barstate.isconfirmed and sqzRelease and sqzMom > 0.0 and not relStrong)
dumpWeak   = (barstate.isconfirmed and sqzRelease and sqzMom < 0.0 and not relStrong)

buyBase = (barstate.isconfirmed and
           fishBull and momBull and
           sqzQualityOk and
           ema72NotHardDown and
           volOk and score >= minScore)

// [F14] com "BUY exige divergência de volume" desligado, o BUY é o do v6 (qualquer divergência)
flowDiv    = cvdBullDiv or obvBullDiv
buyRaw     = buyBase and (buyNeedFlow ? flowDiv : (rsiBullDiv or flowDiv))
buyWeakRaw = buyBase and buyNeedFlow and rsiBullDiv and not flowDiv

buy = buyRaw and (na(lastBuyBar) or bar_index - lastBuyBar > buyCool)

if buy
    lastBuyBar := bar_index

var int lastWeakBar = na
buyWeak = (buyWeakRaw and (na(lastBuyBar) or bar_index - lastBuyBar > buyCool) and
           (na(lastWeakBar) or bar_index - lastWeakBar > buyCool))

if buyWeak
    lastWeakBar := bar_index

// r22: as duas origens usam a mesma qualificacao e o mesmo controlo de eventos.
// BTC continua a ser contexto; nunca substitui a confirmacao local do preco.
starLocalLevel = high[1]
starLocalTrigger = close > starLocalLevel and close > ema21 and ema21 > ema21[1]
starSupported = timeframe.isdaily and timeframe.multiplier == 1 and chart.is_standard
starWarmup = math.max(100, math.max(drySlow, math.max(starLook, math.max(botLen, btcLen))))
starReady = bar_index >= starWarmup and not na(btcTime) and btcTime == time and not na(btcClose) and not na(btcEma) and not na(btcRsi) and
     not na(volSlow) and volSlow > 0 and not na(volume) and volume > 0 and
     not na(atr14) and atr14 > 0 and not na(starLocalLevel)
starRawContext = (starSetup and starCtx) or (buyRaw and goodCond and starCtx)
starQualified = starSupported and starReady and starRawContext and starLocalTrigger
var bool starQualifiedPrev = false
var int lastQualifiedStarBar = na
bool sigS = false
if barstate.isconfirmed
    bool cooldownClear = na(lastQualifiedStarBar) or bar_index - lastQualifiedStarBar > starCool
    sigS := starQualified and not starQualifiedPrev and cooldownClear
    // Candidato ocorrido durante cooldown e consumido; nao reaparece so por passar o tempo.
    starQualifiedPrev := starQualified
    if sigS
        lastQualifiedStarBar := bar_index

// Entrada por rutura com expansao de volume. Estado separado do BUY estrela.
r24PreviousVolume = volFast[1]
r24Rvol = r24PreviousVolume > 0 ? volume / r24PreviousVolume : na
r24ClosePosition = high > low ? (close - low) / (high - low) : 0.0
r24Qualified = starSupported and starReady and starLocalTrigger and btcUp and starCtx and
     not volDry and brkHi and close > open and r24ClosePosition >= 0.70 and r24Rvol >= 2.0

var bool r24PreviousQualification = false
var int r24LastSignal = na
bool r24Breakout = false
if barstate.isconfirmed
    bool r24CooldownClear = na(r24LastSignal) or bar_index - r24LastSignal > starCool
    r24Breakout := r24Qualified and not r24PreviousQualification and r24CooldownClear and not sigS
    if sigS or r24Breakout
        r24LastSignal := bar_index
    r24PreviousQualification := r24Qualified

// BARCOLOR
// ══════════════════════════════════════════════════
// [F5] só em barra fechada

// ══════════════════════════════════════════════════
// PLOTS + EMA CLOUD
// ══════════════════════════════════════════════════
p21 = plot(showEmas ? ema21 : na,  "EMA21",  color=color.new(color.yellow, 20), linewidth=1)
p72 = plot(showEmas ? ema72 : na,  "EMA72",  color=color.new(color.orange,  0), linewidth=2)
plot(showEmas ? ema200 : na, "EMA200", color=color.new(color.gray, 40), linewidth=1)

fill(p21, p72,
     color = showCloud ? (trendBull ? color.new(color.green, 85) : color.new(color.red, 85)) : na,
     title = "EMA Cloud")

// BOOM — [F10] desenhado também na barra de BUY, para coincidir com o alerta

// BOOM fraco — release bullish de squeeze curto

// DUMP — espelho do BOOM

// DUMP fraco

// SPRING

// SPRING fora do squeeze

// UPTHRUST

// ══════════════════════════════════════════════════
// AVISOS
// ══════════════════════════════════════════════════
volCum = ta.cum(nz(volume))
var table warnTbl = table.new(position.bottom_right, 1, 1)

if barstate.islast and showWarn
    string warn = ""
    if not chart.is_standard
        warn := "Grafico nao standard: BUY estrela desativado"
    if volCum == 0
        warn := warn + (warn == "" ? "" : "\n") + "Símbolo sem volume: divergências CVD/OBV, SC, UT e SPRING não funcionam"
    if not (timeframe.isdaily and timeframe.multiplier == 1)
        warn := warn + (warn == "" ? "" : "\n") + "Galaxylevel r24: sinais apenas no diario 1D"
    if warn != ""
        table.cell(warnTbl, 0, 0, warn, text_color=color.black, text_size=size.small,
             bgcolor=color.new(color.orange, 0))
    else
        table.clear(warnTbl, 0, 0)

// ══════════════════════════════════════════════════
// SINAIS COMO INDICADOR · POSIÇÃO VIRTUAL (sem ordens)
// ══════════════════════════════════════════════════
// Versão só de indicador da estratégia: as regras dos sinais BUY ★ / BUY ★★ e da saída às 20/40 velas são as da estratégia;
// em vez de enviar ordens, o indicador segue uma posição virtual (entrada à abertura da vela seguinte ao sinal, saída à abertura
// seguinte ao aviso EXIT). Não mede lucros nem usa capital.
string modoEntradas = input.string("Ambos", "Entradas", options=["Ambos", "Só BUY ★", "Só BUY ★★"], group="Sinais")
int inicioEntradas = input.time(timestamp("01 Jan 2019 00:00 +0000"), "Primeiro dia de sinal", group="Sinais")
int fimEntradas = input.time(timestamp("31 Dec 2099 23:59 +0000"), "Último dia de sinal", group="Sinais")

bool estrelaDisponivel = sigS and modoEntradas != "Só BUY ★★"
bool ruturaDisponivel = r24Breakout and modoEntradas != "Só BUY ★"
bool janelaEntradas = time >= inicioEntradas and time <= fimEntradas

var bool posVirtual = false
var bool entradaPendente = false
var bool saidaPendente = false
var int barraEntrada = na
var float precoEntrada = na
var float atrDoSinal = na
var float maximoPosicao = na
var bool prolongou = false
const string idEstrela = "BUY ★"
const string idRutura = "BUY ★★"
var string ordemAtiva = ""
bool ordemEstrela = false
bool ordemRutura = false
bool manter40 = false
bool sair20 = false
bool sair40 = false
int velasPosicao = na

// o que foi pedido na vela anterior executa-se à abertura desta
if saidaPendente
    posVirtual := false
    saidaPendente := false
if entradaPendente
    posVirtual := true
    entradaPendente := false
    barraEntrada := bar_index
    precoEntrada := open

if barstate.isconfirmed and starSupported
    if posVirtual
        velasPosicao := bar_index - barraEntrada + 1
        maximoPosicao := math.max(nz(maximoPosicao, high), high)
        if velasPosicao == 20
            prolongou := maximoPosicao >= precoEntrada + 3.0 * atrDoSinal and close >= precoEntrada + 1.5 * atrDoSinal and close >= ema21
            manter40 := prolongou
            sair20 := not prolongou
        else if velasPosicao == 40 and prolongou
            sair40 := true
        if sair20 or sair40
            saidaPendente := true
    else
        maximoPosicao := na
        prolongou := false
        if janelaEntradas and (estrelaDisponivel or ruturaDisponivel) and close > 0
            atrDoSinal := atr14
            ordemAtiva := estrelaDisponivel ? idEstrela : idRutura
            entradaPendente := true
            ordemEstrela := estrelaDisponivel
            ordemRutura := not estrelaDisponivel

bool gestaoEstrela = ordemAtiva == idEstrela
bool gestaoRutura = ordemAtiva == idRutura

plotshape(showBuy and ordemEstrela, title="BUY ★", location=location.belowbar,
     style=shape.labelup, color=#00FF88, text="BUY ★", textcolor=color.black, size=size.small)
plotshape(showBuy and ordemRutura, title="BUY ★★", location=location.belowbar,
     style=shape.labelup, color=#007F85, text="BUY ★★", textcolor=color.white, size=size.small)
plotshape(manter40 and gestaoEstrela, title="HOLD ★", location=location.abovebar,
     style=shape.labeldown, color=#2769AD, text="HOLD ★", textcolor=color.white, size=size.small)
plotshape(manter40 and gestaoRutura, title="HOLD ★★", location=location.abovebar,
     style=shape.labeldown, color=#2769AD, text="HOLD ★★", textcolor=color.white, size=size.small)
plotshape(sair20 and gestaoEstrela, title="EXIT ★ · 20", location=location.abovebar,
     style=shape.labeldown, color=#B8444D, text="EXIT ★", textcolor=color.white, size=size.small)
plotshape(sair20 and gestaoRutura, title="EXIT ★★ · 20", location=location.abovebar,
     style=shape.labeldown, color=#B8444D, text="EXIT ★★", textcolor=color.white, size=size.small)
plotshape(sair40 and gestaoEstrela, title="EXIT ★ · 40", location=location.abovebar,
     style=shape.labeldown, color=#B8444D, text="EXIT ★", textcolor=color.white, size=size.small)
plotshape(sair40 and gestaoRutura, title="EXIT ★★ · 40", location=location.abovebar,
     style=shape.labeldown, color=#B8444D, text="EXIT ★★", textcolor=color.white, size=size.small)
`;

export const BUILTIN_APPS: readonly BuiltinApp[] = [
  { id: 'Galaxylevel r24 — Sinais', name: 'Galaxylevel r24 — Sinais', kind: 'indicator', ver: 1, code: GALAXYLEVEL_R24_INDICADOR },
];
