import { keepFocus } from './focus.ts';
import type { IChartApi, MouseEventParams, LogicalRange } from 'lightweight-charts';
import { formatCompact, withCvd } from '../../src/flow/formulas.ts';
import { api, type CandleDto, type FlowResponse, type FlowSupportDto, type InstrumentDto } from './api.ts';
import { esc } from './format.ts';
import { events, persist, settings } from './state.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Painel de fluxo sob o gráfico: Volume, CVD, Delta e Liq Δ por vela, alinhados com as velas (mesma escala de tempo do gráfico). */
export interface FlowDeps {
  chart: IChartApi;
  /** Nº de pontos da série de velas (inclui pontos vazios de lacunas) e o instante (ms) de cada um. */
  count(): number;
  timeAt(index: number): number | null;
  candleAt(t: number): CandleDto | undefined;
  ctx(): { key: string; tf: string; inst: InstrumentDto | null } | null;
}

export interface FlowBarRec { t: number; volume: number | null; buy: number | null; sell: number | null; delta: number | null; cvd: number | null; liqBuy: number | null; liqSell: number | null; liqDelta: number | null; forming: boolean }

const ROW_H = 22;
const TAIL_MS = 3_000;
const MARGIN_BARS = 80;
const MAX_REQ_BARS = 1500;
/** Largura mínima por vela para caber o texto completo (−14.2M) ou o curto (−14M); abaixo disso só a cor e os valores no cursor. */
const TEXT_FULL_SPACING = 50;
const TEXT_SHORT_SPACING = 34;

type RowId = 'volume' | 'cvd' | 'delta' | 'liq';
const ROWS: Array<{ id: RowId; label: string; title: string }> = [
  { id: 'volume', label: 'Volume', title: 'Volume negociado (o histograma do gráfico fica escondido enquanto esta linha está visível)' },
  { id: 'cvd', label: 'CVD', title: 'Delta acumulado desde o início da janela carregada' },
  { id: 'delta', label: 'Delta', title: 'Compra agressiva − venda agressiva' },
  { id: 'liq', label: 'Liq Δ', title: 'Liquidações forçadas de compra (shorts) − de venda (longs)' },
];

let d: FlowDeps;
let canvas: HTMLCanvasElement;
let g: CanvasRenderingContext2D | null = null;
let epoch = 0;
let cur: { key: string; tf: string } | null = null;
const bars = new Map<number, FlowBarRec>();
let support: FlowSupportDto | null = null;
let unit = '';
let recording = { trades: false, liquidations: false };
let covFrom: number | null = null;
let covTo: number | null = null;
let inflight = false;
let error: string | null = null;
let hoverT: number | null = null;
let raf = 0;
let ensureTimer: number | undefined;
let tailTimer: number | undefined;

const enabledRows = (): RowId[] => ROWS.filter((r) => settings.flow[r.id]).map((r) => r.id);
const active = (): boolean => settings.flow.on && enabledRows().length > 0;

/** Valor de uma linha numa vela (CVD já recalculado sobre todas as velas carregadas). */
function valueOf(b: FlowBarRec | undefined, row: RowId, c?: CandleDto): number | null {
  if (row === 'volume') return volumeOf(b, c);
  if (!b) return null;
  return row === 'cvd' ? b.cvd : row === 'delta' ? b.delta : b.liqDelta;
}

/**
 * Volume do painel. Binance: volume exato em moeda de cotação (klines) para TODAS as velas. Nas restantes o volume em moeda de cotação só existiria
 * para as velas gravadas (misturar unidades na mesma linha enganaria), por isso usa-se o volume da própria vela, na unidade do gráfico.
 */
function volumeOf(b: FlowBarRec | undefined, c: CandleDto | undefined): number | null {
  return support?.delta === 'binance-klines' ? (b?.volume ?? null) : (c?.v ?? null);
}

function volumeUnitLabel(): string {
  if (support?.delta === 'binance-klines') return unit;
  const i = d.ctx()?.inst;
  return !i ? '' : i.volumeUnit === 'base' ? i.base : i.volumeUnit === 'contracts' ? 'contratos' : i.volumeUnit === 'quote' ? i.quote : 'unid.';
}

/** O CVD é relativo ao início da janela carregada: recalcula-se sobre todas as velas em memória (uma vela sem Delta recomeça o acumulado). */
function recomputeCvd(): void {
  const ts = [...bars.keys()].sort((a, b) => a - b);
  const withC = withCvd(ts.map((t) => bars.get(t)!));
  withC.forEach((b) => { bars.get(b.t)!.cvd = b.cvd; });
}

function merge(r: FlowResponse): void {
  const ix = Object.fromEntries(r.columns.map((c, i) => [c, i])) as Record<string, number>;
  for (const row of r.rows) {
    const t = row[ix.t!] as number;
    bars.set(t, {
      t, volume: row[ix.volume!] ?? null, buy: row[ix.buy!] ?? null, sell: row[ix.sell!] ?? null, delta: row[ix.delta!] ?? null, cvd: null,
      liqBuy: row[ix.liqBuy!] ?? null, liqSell: row[ix.liqSell!] ?? null, liqDelta: row[ix.liqDelta!] ?? null, forming: row[ix.forming!] === 1,
    });
  }
  support = r.support; unit = r.unit; recording = r.recording;
  recomputeCvd();
}

async function fetchRange(from: number, to: number): Promise<boolean> {
  const c = cur;
  if (!c) return false;
  const my = epoch;
  try {
    const r = await api<FlowResponse>(`/api/flow?instrument=${encodeURIComponent(c.key)}&timeframe=${encodeURIComponent(c.tf)}&from=${from}&to=${to}`);
    if (my !== epoch) return false;
    merge(r); error = null;
    return true;
  } catch (err) {
    if (my !== epoch) return false;
    error = (err as Error).message; // fica visível no cabeçalho; os dados anteriores mantêm-se
    return false;
  } finally { schedulePaint(); updateHeader(); }
}

/** Pede à API só o que falta para as velas visíveis (mais uma margem); a cauda é atualizada à parte. */
async function ensure(): Promise<void> {
  if (!active() || !cur) return;
  if (inflight) { scheduleEnsure(); return; } // um pedido em curso (p.ex. a cauda): volta a tentar logo a seguir
  const n = d.count();
  if (n === 0) return;
  const range = d.chart.timeScale().getVisibleLogicalRange();
  const lo = Math.max(0, Math.floor(range?.from ?? n - 160) - MARGIN_BARS);
  const hi = Math.min(n - 1, Math.ceil(range?.to ?? n) + 20);
  const tLoRaw = d.timeAt(Math.max(lo, hi - MAX_REQ_BARS)); const tHi = d.timeAt(hi);
  const tailStart = d.timeAt(Math.max(0, n - 4)); // as últimas velas são da responsabilidade da sondagem da cauda
  if (tLoRaw === null || tHi === null || tailStart === null) return;
  const settled = Math.min(tHi, tailStart);
  inflight = true;
  try {
    if (covFrom === null || covTo === null) {
      if (await fetchRange(tLoRaw, tHi)) { covFrom = tLoRaw; covTo = settled; }
    } else {
      if (tLoRaw < covFrom && await fetchRange(tLoRaw, covFrom - 1)) covFrom = tLoRaw;
      if (settled > covTo && await fetchRange(covTo + 1, tHi)) covTo = settled;
    }
  } finally { inflight = false; }
}

async function pollTail(): Promise<void> {
  if (!active() || !cur || document.visibilityState !== 'visible') return;
  const n = d.count();
  if (n === 0 || inflight) return;
  const from = d.timeAt(Math.max(0, n - 3)); const to = d.timeAt(n - 1);
  if (from === null || to === null) return;
  inflight = true;
  try { await fetchRange(from, to); } finally { inflight = false; }
  if (covFrom === null) scheduleEnsure(); // o primeiro pedido falhou (p.ex. API em baixo): tenta de novo sem esperar que o utilizador mexa no gráfico
}

/** `reset` (outro instrumento/timeframe), `loaded` (velas carregadas), `older` (histórico anterior carregado). */
export function flowOnData(kind: 'reset' | 'loaded' | 'older'): void {
  if (kind === 'reset') {
    epoch++; bars.clear(); support = null; unit = ''; recording = { trades: false, liquidations: false }; covFrom = null; covTo = null; error = null; inflight = false; cur = null;
    schedulePaint(); updateHeader();
    return;
  }
  const c = d.ctx();
  if (kind === 'loaded' && c) cur = { key: c.key, tf: c.tf };
  scheduleEnsure();
}

export function flowRepaint(): void { schedulePaint(); }

function scheduleEnsure(): void {
  window.clearTimeout(ensureTimer);
  ensureTimer = window.setTimeout(() => { void ensure().then(updateHeader); }, 120);
}

// ------------------------------------------------------------------------ desenho
function schedulePaint(): void {
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; syncChartVolume(); paint(); });
}

/** Largura de cada vela no ecrã (px), ou null se o gráfico ainda não tem escala. */
function candleSpacing(): number | null {
  const ts = d.chart.timeScale();
  if (!ts.getVisibleLogicalRange() || d.count() === 0) return null;
  const x0 = ts.logicalToCoordinate(0 as never); const x1 = ts.logicalToCoordinate(1 as never);
  return x0 === null || x1 === null ? null : x1 - x0;
}

let volumeHidden = false;
/** O histograma de volume do gráfico fica escondido sempre que a linha Volume do painel está visível (seria redundante); desligar o painel ou a linha repõe-no. */
function syncChartVolume(): void {
  const hide = active() && settings.flow.volume;
  if (hide === volumeHidden) return;
  volumeHidden = hide;
  events.emit('flow-volume', hide);
}

function sizeCanvas(): { w: number; h: number } {
  const wrap = $('flow-body');
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(0, wrap.clientWidth); const h = Math.max(0, wrap.clientHeight);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); canvas.style.width = `${w}px`; canvas.style.height = `${h}px`; }
  g?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { w, h };
}

/** Motivo pelo qual uma linha não existe neste instrumento (em vez de uma linha vazia sem explicação); null = existe. */
function unavailable(row: RowId): string | null {
  if (!support) return null;
  if ((row === 'cvd' || row === 'delta') && support.delta === null) return 'sem lado agressor validado nesta exchange';
  if (row === 'liq' && !support.liquidations) return 'só em perpétuos e futuros de Binance, Bybit e OKX';
  return null;
}

function rowColor(row: RowId, v: number, c: CandleDto | undefined): string {
  if (row === 'volume') return c && c.c < c.o ? css('--down-text') : css('--up-text');
  return v >= 0 ? css('--up-text') : css('--down-text');
}

type TextMode = 'full' | 'short' | 'none';
const modeFor = (spacing: number): TextMode => (spacing >= TEXT_FULL_SPACING ? 'full' : spacing >= TEXT_SHORT_SPACING ? 'short' : 'none');

function paint(): void {
  if (!g || !active()) return;
  const { w, h } = sizeCanvas();
  if (w === 0 || h === 0) return;
  const rows = enabledRows();
  const ts = d.chart.timeScale();
  const psw = d.chart.priceScale('right').width();
  const plotW = w - psw;
  const mono = css('--mono') || 'monospace';
  const line = css('--line'); const muted = css('--text3'); const neutral = css('--text2');
  g.clearRect(0, 0, w, h);
  g.textBaseline = 'middle';

  // fundo das linhas
  rows.forEach((_r, i) => {
    const y = i * ROW_H;
    g!.fillStyle = i % 2 ? css('--bg1') : css('--bg2'); g!.fillRect(0, y, w, ROW_H);
    g!.fillStyle = line; g!.fillRect(0, y, w, 1);
  });
  g.fillStyle = line; g.fillRect(plotW, 0, 1, h);

  const n = d.count();
  const range: LogicalRange | null = ts.getVisibleLogicalRange();
  const x0 = range && n ? ts.logicalToCoordinate(0 as never) : null; const x1 = range && n ? ts.logicalToCoordinate(1 as never) : null;
  let mode: TextMode = 'none';
  if (range && x0 !== null && x1 !== null) {
    const spacing = x1 - x0;
    mode = modeFor(spacing);
    const lo = Math.max(0, Math.floor(range.from) - 1); const hi = Math.min(n - 1, Math.ceil(range.to) + 1);
    // escala de intensidade por linha (máximo visível) — só usada quando o texto não cabe
    const maxAbs: Partial<Record<RowId, number>> = {};
    for (let i = lo; i <= hi; i++) { const t = d.timeAt(i); if (t === null) continue; const b = bars.get(t); const c = d.candleAt(t); for (const r of rows) { const v = valueOf(b, r, c); if (v !== null) maxAbs[r] = Math.max(maxAbs[r] ?? 0, Math.abs(v)); } }
    const skip = new Set(rows.filter((r) => unavailable(r) !== null));
    g.font = `${mode === 'full' ? 12 : 10.5}px ${mono}`;
    g.textAlign = 'center';
    g.save();
    g.beginPath(); g.rect(0, 0, plotW, h); g.clip();
    for (let i = lo; i <= hi; i++) {
      const t = d.timeAt(i); if (t === null) continue;
      const cx = ts.logicalToCoordinate(i as never); if (cx === null) continue;
      const b = bars.get(t); const c = d.candleAt(t);
      if (t === hoverT) { g.fillStyle = css('--accent-soft'); g.fillRect(cx - spacing / 2, 0, spacing, h); }
      rows.forEach((r, ri) => {
        if (skip.has(r)) return;
        const y = ri * ROW_H; const cy = y + ROW_H / 2 + 0.5;
        const v = valueOf(b, r, c);
        if (v === null) { if (mode !== 'none' && c) { g!.fillStyle = muted; g!.globalAlpha = 0.45; g!.fillText('—', cx, cy); g!.globalAlpha = 1; } return; }
        const col = rowColor(r, v, c);
        const dim = b?.forming ? 0.7 : 1;
        if (mode === 'none') {
          // sem espaço para texto: todas as linhas viram células de intensidade (Volume neutro; as outras com a cor do sinal)
          const k = Math.min(1, Math.abs(v) / (maxAbs[r] || 1));
          g!.fillStyle = col;
          g!.fillStyle = r === 'volume' ? neutral : col; // o Volume é neutro (só intensidade, sem barras); as outras linhas têm a cor do sinal
          g!.globalAlpha = (r === 'volume' ? 0.06 + 0.3 * k : 0.12 + 0.4 * k) * dim; g!.fillRect(cx - spacing / 2 + 0.5, y + 1, Math.max(1, spacing - 1), ROW_H - 1);
          g!.globalAlpha = 1;
        } else {
          g!.fillStyle = r === 'volume' ? neutral : col; g!.globalAlpha = dim;
          g!.fillText(formatCompact(v, { signed: r !== 'volume', short: true }), cx, cy);
          g!.globalAlpha = 1;
        }
      });
    }
    g.restore();
  }

  // rótulos à esquerda (sobre um fundo translúcido, como no exemplo) e notas das linhas indisponíveis
  g.font = `11px ${mono}`; g.textAlign = 'left';
  const labelW = Math.max(...rows.map((r) => g!.measureText(ROWS.find((x) => x.id === r)!.label).width)) + 14;
  rows.forEach((r, i) => {
    const y = i * ROW_H;
    g!.globalAlpha = 0.88; g!.fillStyle = i % 2 ? css('--bg1') : css('--bg2'); g!.fillRect(0, y + 1, labelW, ROW_H - 1); g!.globalAlpha = 1;
    g!.fillStyle = muted; g!.fillText(ROWS.find((x) => x.id === r)!.label, 7, y + ROW_H / 2 + 0.5);
    const why = unavailable(r);
    if (why) { g!.globalAlpha = 0.8; g!.fillText(`— ${why}`, labelW + 8, y + ROW_H / 2 + 0.5); g!.globalAlpha = 1; }
  });
  $('flow-head').classList.toggle('narrow', mode === 'none');
}

// ---------------------------------------------------------------------- cabeçalho
function updateHeader(): void {
  const el = $('flow-head');
  if (!active()) return;
  const parts: string[] = [];
  if (!support) parts.push(error ? `<span class="fl-err">Fluxo indisponível: ${esc(error)}</span>` : '<span class="muted">a carregar…</span>');
  else {
    parts.push(`<b>Fluxo</b>`);
    const dot = (ok: boolean) => `<i class="fl-dot ${ok ? 'ok' : 'warn'}"></i>`;
    if (support.delta === null) parts.push('<span class="fl-chip warn" title="Esta exchange não identifica o lado agressor das transações com rigor: sem Delta nem CVD.">sem Delta</span>');
    else if (support.delta === 'recorded-trades') parts.push(`<span class="fl-chip" title="${recording.trades ? 'A gravar as transações em direto.' : 'Sem ligação às transações: os minutos em falta ficam em —.'} O Delta só existe desde que a app começou a seguir este instrumento.">${dot(recording.trades)}gravado</span>`);
    else parts.push('<span class="fl-chip" title="Klines nativos da Binance com o volume de compra agressiva: exato e com histórico."><i class="fl-dot ok"></i>exato</span>');
    if (support.liquidations) parts.push(`<span class="fl-chip" title="Liquidações gravadas em direto (${recording.liquidations ? 'ligado' : 'sem ligação'}). Cobertura parcial por desenho das exchanges: nunca é o total do mercado.">${dot(recording.liquidations)}Liq parcial</span>`);
    const vu = volumeUnitLabel();
    parts.push(`<span class="fl-unit" title="Volume em ${esc(vu)}. Delta, CVD e Liq Δ em ${esc(unit)}.">${vu === unit ? esc(unit) : `Vol ${esc(vu)} · Δ ${esc(unit)}`}</span>`);
    parts.push('<button type="button" class="fl-hint" id="flow-zoom" title="Aproxima o zoom até os números caberem em cada vela">ver valores</button>');
    if (error) parts.push(`<span class="fl-err" title="${esc(error)}">atualização falhou</span>`);
  }
  parts.push(`<span class="fl-read" id="flow-read">${readout()}</span>`);
  el.innerHTML = parts.join('');
}

function readout(): string {
  const t = hoverT ?? (() => { const n = d.count(); return n ? d.timeAt(n - 1) : null; })();
  if (t === null) return '';
  const b = bars.get(t); const c = d.candleAt(t);
  const f = (v: number | null, signed = true) => (v === null ? '—' : formatCompact(v, { signed }));
  const cls = (v: number | null) => (v === null ? '' : v >= 0 ? 'up' : 'down');
  const vol = f(volumeOf(b, c), false);
  return `Vol <b>${vol}</b> · Δ <b class="${cls(b?.delta ?? null)}">${f(b?.delta ?? null)}</b> · CVD <b class="${cls(b?.cvd ?? null)}">${f(b?.cvd ?? null)}</b> · Liq Δ <b class="${cls(b?.liqDelta ?? null)}">${f(b?.liqDelta ?? null)}</b>`;
}

// ------------------------------------------------------------------- ligação ao DOM
function applyVisibility(): void {
  const on = active();
  syncChartVolume();
  $('flow-panel').hidden = !on;
  $('btn-flow').classList.toggle('on', settings.flow.on);
  $('btn-flow').setAttribute('aria-pressed', String(settings.flow.on));
  if (!on) return;
  $('flow-body').style.height = `${enabledRows().length * ROW_H}px`;
  updateHeader(); schedulePaint(); scheduleEnsure();
}


function renderPop(): void {
  keepFocus($('flow-list'), () => {
    $('flow-list').innerHTML =
      `<div class="set-row"><span class="set-lbl" id="fl-on">Mostrar o painel <small>Sob o gráfico, alinhado com as velas.</small></span><button type="button" class="switch" data-flow="on" role="switch" aria-checked="${settings.flow.on}" aria-labelledby="fl-on"><i></i></button></div>` +
      ROWS.map((r) => `<div class="set-row"><span class="set-lbl" id="fl-${r.id}">${esc(r.label)} <small>${esc(r.title)}</small></span><button type="button" class="switch" data-flow="${r.id}" role="switch" aria-checked="${settings.flow[r.id]}" aria-labelledby="fl-${r.id}"><i></i></button></div>`).join('');
  });
}

export function initFlow(deps: FlowDeps): void {
  d = deps;
  canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  $('flow-body').appendChild(canvas);
  g = canvas.getContext('2d');

  const pop = $('flow-pop'); const btn = $('btn-flow-menu');
  const toggle = (open?: boolean) => { const o = open ?? pop.hidden; pop.hidden = !o; btn.setAttribute('aria-expanded', String(o)); if (o) { renderPop(); (pop.querySelector('button') as HTMLElement | null)?.focus(); } };
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
  document.addEventListener('click', (e) => { if (!pop.hidden && !e.composedPath().includes(pop)) toggle(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.hidden) { toggle(false); btn.focus(); } });
  pop.addEventListener('click', (e) => {
    const sw = (e.target as HTMLElement).closest<HTMLElement>('[data-flow]'); if (!sw) return;
    const k = sw.dataset.flow as 'on' | RowId;
    settings.flow = { ...settings.flow, [k]: !settings.flow[k] };
    persist(); renderPop(); applyVisibility();
  });
  // Botão do cabeçalho (só visível com zoom pequeno): ajusta o espaçamento das velas para os números caberem.
  $('flow-head').addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('#flow-zoom')) return;
    d.chart.timeScale().applyOptions({ barSpacing: TEXT_FULL_SPACING + 6 });
    d.chart.timeScale().scrollToRealTime();
  });
  $('btn-flow').addEventListener('click', () => { settings.flow = { ...settings.flow, on: !settings.flow.on }; persist(); applyVisibility(); });

  const ts = d.chart.timeScale();
  ts.subscribeVisibleLogicalRangeChange(() => { schedulePaint(); scheduleEnsure(); });
  d.chart.subscribeCrosshairMove((p: MouseEventParams) => {
    const t = p.time !== undefined ? (p.time as number) * 1000 : null;
    if (t === hoverT) return;
    hoverT = t; schedulePaint();
    const r = document.getElementById('flow-read'); if (r) r.innerHTML = readout();
  });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => schedulePaint()).observe($('flow-body'));
  else window.addEventListener('resize', schedulePaint);
  tailTimer = window.setInterval(() => { void pollTail().then(updateHeader); }, TAIL_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { void pollTail().then(updateHeader); schedulePaint(); } });
  applyVisibility();
  (window as unknown as { __flow?: unknown }).__flow = { bars: () => bars, support: () => support, state: () => ({ covFrom, covTo, error, recording, unit, epoch }) };
}
