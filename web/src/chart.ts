import {
  createChart, CandlestickSeries, HistogramSeries, ColorType, CrosshairMode,
  type IChartApi, type ISeriesApi, type UTCTimestamp, type CandlestickData, type HistogramData, type WhitespaceData, type MouseEventParams, type LogicalRange,
} from 'lightweight-charts';
import { api, type CandleDto, type CandlesResponse, type InstrumentDto } from './api.ts';
import { feed } from './feed.ts';
import { decimalsOf, esc, fmt, fmtAmount, fmtPct, isoMin } from './format.ts';
import { barsOf, candleColorAt, initIndicators, legendAt, onCandle as indOnCandle, recolor as indRecolor, resetBars as indReset, setBars as indSetBars, wantedHistory } from './indicators.ts';
import { flowOnData, flowRepaint, initFlow } from './flow.ts';
import { events, settings, ui } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const TF_MS: Record<string, number> = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5, M: 2592e6 };
const tfToMs = (tf: string) => Number(tf.slice(0, -1)) * TF_MS[tf.slice(-1)]!;

let chart: IChartApi;
let candles: ISeriesApi<'Candlestick'>;
let volume: ISeriesApi<'Histogram'>;
let candleData: Array<CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> = [];
let volumeData: HistogramData<UTCTimestamp>[] = [];
const byTime = new Map<number, CandleDto>();
let allGaps: CandlesResponse['gaps'] = [];
let lastCandle: CandleDto | null = null;
let oldestTs: number | null = null;
let hasMore = false;
let loadingMore = false;
let tailPatched = false;
let rangeReady = false;
let epoch = 0;
let current: { key: string; tf: string; inst: InstrumentDto | null } | null = null;
let lastPrice = 0;

const legend = () => $('legend');

export function initChart(): void {
  chart = createChart($('chart'), {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: css('--bg1') }, textColor: css('--text3'), fontFamily: "'Fira Sans', system-ui, sans-serif", fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
    crosshair: { mode: CrosshairMode.Normal, vertLine: { color: css('--line2'), labelBackgroundColor: css('--bg3') }, horzLine: { color: css('--line2'), labelBackgroundColor: css('--bg3') } },
    rightPriceScale: { borderColor: css('--line'), scaleMargins: { top: 0.06, bottom: 0.2 } },
    timeScale: { borderColor: css('--line'), timeVisible: true, secondsVisible: false, rightOffset: 8, barSpacing: 8 },
    localization: { timeFormatter: (t: number) => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' },
  });
  candles = chart.addSeries(CandlestickSeries, { borderVisible: true, lastValueVisible: true, priceLineVisible: true });
  volume = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: '', lastValueVisible: false, priceLineVisible: false });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  applyTheme();
  initIndicators(chart, candles, () => barsOf([...byTime.values()].sort((a, b) => a.t - b.t)), () => ({ key: current?.key ?? '', timeframe: current?.tf ?? '1m' }), ensureHistory, refreshCandleColors);

  // O painel de fluxo mostra o volume em texto quando os números cabem: nesse caso o histograma do gráfico é redundante e o espaço passa para as velas.
  events.on('flow-volume', (hide) => {
    volume.applyOptions({ visible: hide !== true });
    chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: hide === true ? 0.05 : 0.2 } });
  });
  initFlow({
    chart, count: () => candleData.length, timeAt: (i) => { const d = candleData[i]; return d ? (d.time as number) * 1000 : null; },
    candleAt: (t) => byTime.get(t), ctx: () => (current ? { key: current.key, tf: current.tf, inst: current.inst } : null),
  });
  chart.subscribeCrosshairMove((p: MouseEventParams) => {
    const t = p.time as number | undefined;
    renderLegend(t !== undefined ? byTime.get(t * 1000) ?? lastCandle : lastCandle);
  });
  chart.timeScale().subscribeVisibleLogicalRangeChange((r: LogicalRange | null) => {
    if (rangeReady && r && r.from < 30) void loadOlder();
    updateNowButton();
  });
  $('btn-now').addEventListener('click', () => { chart.timeScale().scrollToRealTime(); resetPriceScale(); });
  $('btn-auto').addEventListener('click', () => { resetPriceScale(); });
  events.on('feed-reconnected', () => { if (current) void load(current.key, current.tf); });
  (window as unknown as { __ctl: unknown }).__ctl = { chart, candles: () => candleData.length, oldest: () => oldestTs, hasMore: () => hasMore, series: () => ({ candles, volume }), load, legendAt };
}

/** Lê as cores do tema CSS (e da paleta daltónica / velas ocas) e aplica-as ao gráfico. */
export function applyTheme(): void {
  const up = css('--up'); const down = css('--down');
  chart.applyOptions({
    layout: { background: { type: ColorType.Solid, color: css('--bg1') }, textColor: css('--text3') },
    grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
    rightPriceScale: { borderColor: css('--line') }, timeScale: { borderColor: css('--line') },
    crosshair: { vertLine: { color: css('--line2'), labelBackgroundColor: css('--bg3') }, horzLine: { color: css('--line2'), labelBackgroundColor: css('--bg3') } },
  });
  candles.applyOptions({
    upColor: settings.hollow ? 'transparent' : up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down,
  });
  if (volumeData.length) recolorVolume();
  indRecolor();
}

function setPrecision(cs: CandleDto[]): void {
  let d = 0;
  for (const c of cs.slice(-200)) d = Math.max(d, decimalsOf(c.o), decimalsOf(c.h), decimalsOf(c.l), decimalsOf(c.c));
  d = Math.min(d, 10);
  ui.pricePrec = d;
  candles.applyOptions({ priceFormat: { type: 'price', precision: d, minMove: Number((10 ** -d).toFixed(d)) } });
}

/** Cor da vela imposta por um indicador (barcolor do Pine); sem indicador a pintar, a série usa as cores normais. */
const toCandle = (c: CandleDto): CandlestickData<UTCTimestamp> => {
  const base = { time: (c.t / 1000) as UTCTimestamp, open: c.o, high: c.h, low: c.l, close: c.c };
  const col = candleColorAt(c.t);
  return col ? { ...base, color: col, borderColor: col, wickColor: col } : base;
};
const volColor = (c: CandleDto) => (c.c >= c.o ? css('--up-vol') : css('--down-vol'));
const toVolume = (c: CandleDto): HistogramData<UTCTimestamp> => ({ time: (c.t / 1000) as UTCTimestamp, value: c.v, color: volColor(c) });
function recolorVolume(): void {
  volumeData = volumeData.map((v) => { const c = byTime.get((v.time as number) * 1000); return c ? { ...v, color: volColor(c) } : v; });
  volume.setData(volumeData);
}

/** Períodos em falta ficam como pontos vazios (sem vela): nunca se interpolam nem se inventam dados. */
function buildSeries(cs: CandleDto[], gaps: CandlesResponse['gaps'], tfMs: number): void {
  indSetBars(barsOf(cs)); // primeiro: as cores impostas pelos indicadores têm de estar calculadas antes de pintar as velas
  const out: Array<CandlestickData<UTCTimestamp> | WhitespaceData<UTCTimestamp>> = cs.map(toCandle);
  let budget = 3000;
  for (const g of gaps) for (let t = g.from; t <= g.to && budget > 0; t += tfMs, budget--) out.push({ time: (t / 1000) as UTCTimestamp });
  out.sort((a, b) => (a.time as number) - (b.time as number));
  candleData = out;
  volumeData = cs.map(toVolume);
  candles.setData(candleData);
  volume.setData(volumeData);
}

function volumeLabel(inst: InstrumentDto): string {
  return inst.volumeUnit === 'base' ? inst.base : inst.volumeUnit === 'contracts' ? 'contratos' : inst.volumeUnit === 'quote' ? inst.quote : 'unid.';
}

function renderLegend(c: CandleDto | null): void {
  const el = legend();
  if (!c || !current?.inst) { el.innerHTML = ''; $('legend-ind').innerHTML = ''; return; }
  $('legend-ind').innerHTML = legendAt(c.t);
  const chg = c.o !== 0 ? ((c.c - c.o) / c.o) * 100 : 0;
  const cls = c.c >= c.o ? 'up' : 'down';
  const state = c.s === 'f' ? '<span class="tag live">em formação</span>' : c.r ? '<span class="tag ok" title="Fechada e confirmada pela exchange (REST)">confirmada</span>' : '<span class="tag" title="Fechada; a confirmar com a exchange">fechada</span>';
  const p = (n: number) => fmt(n, Math.min(10, Math.max(ui.pricePrec, decimalsOf(n))));
  el.innerHTML =
    `<span class="lg-time">${isoMin(c.t)} UTC</span>` +
    `<span class="lg-i"><i>A</i><b>${p(c.o)}</b></span><span class="lg-i"><i>M</i><b>${p(c.h)}</b></span><span class="lg-i"><i>m</i><b>${p(c.l)}</b></span>` +
    `<span class="lg-i"><i>F</i><b class="${cls}">${p(c.c)}</b></span><span class="lg-i ${cls}">${fmtPct(chg)}</span>` +
    `<span class="lg-i"><i>Vol</i><b>${fmtAmount(c.v)}</b> <em>${esc(volumeLabel(current.inst))}</em></span>${state}`;
}

function updateNowButton(): void {
  const pos = chart.timeScale().scrollPosition();
  $('btn-now').hidden = !(pos < -4);
}

export interface LoadedInfo { inst: InstrumentDto; response: CandlesResponse }

export async function load(key: string, tf: string): Promise<LoadedInfo | null> {
  const my = ++epoch;
  feed.unsubscribe('chart');
  rangeReady = false;
  current = { key, tf, inst: current?.key === key ? current.inst : null };
  candleData = []; volumeData = []; byTime.clear(); lastCandle = null; hasMore = false; oldestTs = null; allGaps = []; tailPatched = false;
  candles.setData([]); volume.setData([]); indReset(); renderLegend(null);
  flowOnData('reset');
  events.emit('chart-state', { state: 'loading' });
  try {
    const r = await api<CandlesResponse>(`/api/candles?instrument=${encodeURIComponent(key)}&timeframe=${encodeURIComponent(tf)}&limit=${Math.max(1000, wantedHistory())}`);
    if (my !== epoch) return null;
    current = { key, tf, inst: r.instrument };
    ui.inst = r.instrument;
    ui.volumeLabel = volumeLabel(r.instrument);
    r.candles.forEach((c) => byTime.set(c.t, c));
    setPrecision(r.candles);
    resetPriceScale(); // a escala do ativo anterior (ex.: BTC a 77 000) não pode ficar presa ao carregar outro (ex.: NEAR a 3,9)
    buildSeries(r.candles, r.gaps, tfToMs(tf));
    flowOnData('loaded');
    hasMore = r.hasMore;
    oldestTs = r.candles[0]?.t ?? null;
    lastCandle = r.candles[r.candles.length - 1] ?? null;
    allGaps = [...r.gaps];
    renderLegend(lastCandle);
    if (r.candles.length) chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, candleData.length - 160), to: candleData.length + 8 });
    requestAnimationFrame(() => requestAnimationFrame(() => { if (my === epoch) rangeReady = true; }));
    if (lastCandle) { lastPrice = lastCandle.c; events.emit('price', { last: lastPrice, ts: lastCandle.t }); }
    events.emit('chart-state', { state: r.candles.length ? 'ready' : 'empty', response: r });
    feed.subscribe('chart', { channel: 'candles', instrument: key, timeframe: tf }, onMsg);
    return { inst: r.instrument, response: r };
  } catch (err) {
    if (my !== epoch) return null;
    events.emit('chart-state', { state: 'error', message: (err as Error).message });
    return null;
  }
}

function onMsg(m: { type: string; candle?: CandleDto; candles?: CandleDto[]; status?: { state: string } }): void {
  if (m.type === 'candle' && m.candle) applyLive(m.candle);
  else if (m.type === 'candles' && m.candles) m.candles.forEach(applyLive);
  else if ((m.type === 'status' || m.type === 'subscribed') && m.status?.state === 'live' && !tailPatched) { tailPatched = true; void patchTail(epoch); }
}

/**
 * O histórico (REST) e o tempo real (WebSocket) são dois canais: o que acontecer entre o pedido do histórico e a ligação ficar `live`
 * não chega por nenhum deles. Quando a recolha fica `live` pede-se de novo a cauda e aplica-se por cima (por tempo, sem duplicar).
 */
async function patchTail(my: number): Promise<void> {
  if (!current) return;
  const { key, tf } = current;
  try {
    const r = await api<CandlesResponse>(`/api/candles?instrument=${encodeURIComponent(key)}&timeframe=${encodeURIComponent(tf)}&limit=5`);
    if (my !== epoch || !current) return;
    for (const c of r.candles) applyLive(c);
  } catch (err) { console.warn('atualização da cauda falhou', err); }
}

function applyLive(c: CandleDto): void {
  if (!current) return;
  const last = candleData.length ? (candleData[candleData.length - 1]!.time as number) * 1000 : 0;
  if (oldestTs !== null && c.t < oldestTs && c.t < last) return;
  byTime.set(c.t, c);
  const rewrote = indOnCandle(c); // antes de pintar: a cor da vela depende do indicador já atualizado
  const cd = toCandle(c); const vd = toVolume(c);
  // Velas anteriores à última (reconciliações) só se atualizam com `historicalUpdate`; um erro aqui não pode parar o resto do lote.
  const historical = c.t < last;
  try { candles.update(cd, historical); volume.update(vd, historical); } catch (err) { console.warn('atualização de vela ignorada', c.t, err); return; }
  if (rewrote) refreshCandleColors();
  if (c.t >= last) { if (c.t > last || !candleData.length) candleData.push(cd); else candleData[candleData.length - 1] = cd; }
  else { const idx = candleData.findIndex((d) => d.time === cd.time); if (idx >= 0) candleData[idx] = cd; }
  const vi = volumeData.findIndex((d) => d.time === vd.time);
  if (vi >= 0) volumeData[vi] = vd; else volumeData.push(vd);
  flowRepaint();
  if (!lastCandle || c.t >= lastCandle.t) {
    lastCandle = c; renderLegend(c);
    if (c.c !== lastPrice) { lastPrice = c.c; events.emit('price', { last: c.c, ts: Date.now() }); }
  }
}

async function loadOlder(): Promise<void> {
  if (!current || !hasMore || loadingMore || oldestTs === null) return;
  loadingMore = true;
  const my = epoch;
  try {
    const r = await api<CandlesResponse>(`/api/candles?instrument=${encodeURIComponent(current.key)}&timeframe=${encodeURIComponent(current.tf)}&limit=1000&before=${oldestTs}`);
    if (my !== epoch || !current) return;
    hasMore = r.hasMore;
    if (!r.candles.length) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    r.candles.forEach((c) => byTime.set(c.t, c));
    const uniq = [...byTime.values()].sort((a, b) => a.t - b.t);
    const prevLen = candleData.length;
    allGaps = [...allGaps, ...r.gaps];
    buildSeries(uniq, allGaps, tfToMs(current.tf));
    oldestTs = uniq[0]!.t;
    flowOnData('older');
    if (range) chart.timeScale().setVisibleLogicalRange({ from: range.from + (candleData.length - prevLen), to: range.to + (candleData.length - prevLen) });
  } catch (err) { console.warn('histórico anterior falhou', err); } finally { loadingMore = false; }
}

/** Repinta todas as velas (um indicador ligou/desligou ou mudou as cores). */
function refreshCandleColors(): void {
  if (!candleData.length) return;
  candleData = candleData.map((d) => { if (!('open' in d)) return d; const c = byTime.get((d.time as number) * 1000); return c ? toCandle(c) : d; });
  candles.setData(candleData);
}

/** Garante um mínimo de velas carregadas (indicadores que dependem do histórico): pede páginas anteriores até lá chegar ou acabar. */
async function ensureHistory(n: number): Promise<void> {
  for (let guard = 0; guard < 12 && current && hasMore && byTime.size < n; guard++) {
    const before = byTime.size;
    await loadOlder();
    if (byTime.size === before) break;
  }
}

/** Reativa a escala automática do eixo de preços (fica desligada quando o utilizador arrasta o eixo). */
export function resetPriceScale(): void {
  chart.priceScale('right').applyOptions({ autoScale: true });
  candles.priceScale().applyOptions({ autoScale: true });
}
export function gapCount(): number { return allGaps.reduce((n, g) => n + g.missing, 0); }
export function lastLoadedPrice(): number { return lastPrice; }
export function screenshot(): void {
  const cv = chart.takeScreenshot(true, true);
  const a = document.createElement('a');
  a.download = `${(current?.key ?? 'grafico').replace(/[^A-Za-z0-9._-]+/g, '_')}_${current?.tf ?? ''}.png`;
  a.href = cv.toDataURL('image/png');
  a.click();
}
export function fitNow(): void { chart.timeScale().scrollToRealTime(); }
export function resizeSoon(): void { requestAnimationFrame(() => chart.resize(($('chart').clientWidth), ($('chart').clientHeight))); }
