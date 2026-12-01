/**
 * Funções e constantes do Pine (v5/v6) para o código transpilado (`pine.ts`): cada função tem os nomes dos parâmetros do Pine (posicionais ou nomeados) e usa o motor
 * (`engine.ts`). O que o Pine tem e a app não tem (tabelas, etiquetas, linhas, caixas, alertas…) aceita-se sem efeito, com uma nota, para o script correr.
 */
import { COLORS, unwrap, type Runtime, type Series } from './engine.ts';
import { tfSeconds } from '../indicators/obfvg/mtf.ts';

type Impl = (...a: any[]) => unknown;
interface Def { params: string[]; impl: Impl }
const PINE_TF: Record<string, string> = { '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '45': '45m', '60': '1h', '120': '2h', '180': '3h', '240': '4h', D: '1d', '1D': '1d', W: '1w', '1W': '1w', M: '1M', '1M': '1M' };
/** Timeframe do Pine («D», «60», «4h»…) → o da app («1d», «1h», «4h»…). */
export function pineTf(tf: string): string { const t = String(tf).trim(); return PINE_TF[t] ?? (/^\d+[smhdwM]$/.test(t) ? t : /^\d+$/.test(t) ? `${Number(t) % 60 === 0 && Number(t) >= 60 ? Number(t) / 60 + 'h' : t + 'm'}` : t); }
const tfLabel = (tf: string): string => { const m = /^(\d+)([mhdwM])$/.exec(tf); if (!m) return tf; const n = Number(m[1]); return m[2] === 'm' ? String(n) : m[2] === 'h' ? String(n * 60) : m[2] === 'd' ? (n === 1 ? 'D' : `${n}D`) : m[2] === 'w' ? (n === 1 ? 'W' : `${n}W`) : n === 1 ? 'M' : `${n}M`; };

/** Enumerações do Pine (display.*, format.*, currency.*…): valem como texto, sem efeito. */
const ENUM_ROOTS = new Set(['display', 'format', 'currency', 'size', 'extend', 'plot', 'hline', 'text', 'position', 'xloc', 'yloc', 'order', 'location', 'shape', 'barmerge', 'font', 'scale', 'session', 'adjustment', 'backadjustment', 'settlement_as_close', 'dividends', 'earnings', 'splits']);
const NOOP_NS = ['label', 'line', 'box', 'table', 'linefill', 'polyline', 'chart', 'alert', 'alertcondition', 'barcolor', 'fill', 'plotbar', 'plotcandle', 'bgcolor_noop', 'max_bars_back', 'indicator_noop'];

export interface PineApi { names(): string[]; call(name: string, pos: unknown[], named: Record<string, unknown> | undefined): unknown; konst(name: string): unknown; has(name: string): boolean }

export function pineApi(rt: Runtime, env: Record<string, unknown>): PineApi {
  const defs = new Map<string, Def>(); const consts = new Map<string, () => unknown>(); const warned = new Set<string>();
  const def = (name: string, params: string[], impl: Impl): void => { defs.set(name, { params, impl }); };
  const konst = (name: string, v: () => unknown): void => { consts.set(name, v); };
  const warn = (what: string): void => { if (!warned.has(what)) { warned.add(what); rt.notes.push(`${what} não é suportado e foi ignorado.`); } };
  const num = (x: unknown): number => Number(x);
  const tfs = (): number => tfSeconds(rt.meta.tf);
  const ta = rt.ta as unknown as Record<string, (...a: any[]) => unknown>;
  const bar = (): { t: number; o: number; h: number; l: number; c: number; v: number } => rt.bars[rt.bar]!;

  // ---- ta.*
  for (const [n, p] of [['sma', ['source', 'length']], ['ema', ['source', 'length']], ['rma', ['source', 'length']], ['wma', ['source', 'length']], ['vwma', ['source', 'length']], ['rsi', ['source', 'length']], ['stdev', ['source', 'length']],
    ['sum', ['source', 'length']], ['mom', ['source', 'length']], ['roc', ['source', 'length']], ['cci', ['source', 'length']], ['rising', ['source', 'length']], ['falling', ['source', 'length']], ['percentrank', ['source', 'length']],
    ['crossover', ['source1', 'source2']], ['crossunder', ['source1', 'source2']], ['cross', ['source1', 'source2']], ['correlation', ['source1', 'source2', 'length']], ['linreg', ['source', 'length', 'offset']],
    ['stoch', ['source', 'high', 'low', 'length']], ['bb', ['series', 'length', 'mult']], ['macd', ['source', 'fastlen', 'slowlen', 'siglen']], ['barssince', ['condition']], ['valuewhen', ['condition', 'source', 'occurrence']],
    ['supertrend', ['factor', 'atrPeriod']], ['dmi', ['diLength', 'adxSmoothing']], ['kc', ['series', 'length', 'mult', 'useTrueRange']], ['atr', ['length']], ['cum', ['source']]] as Array<[string, string[]]>) def(`ta.${n}`, p, (...a) => ta[n]!(...a));
  def('ta.tr', ['handle_na'], () => ta['tr']!()); def('ta.obv', [], () => ta['obv']!());
  def('ta.change', ['source', 'length'], (s, l) => ta['change']!(s, l ?? 1));
  def('ta.highest', ['source', 'length'], (a, b) => (b === undefined ? ta['highest']!(bar().h, a) : ta['highest']!(a, b)));
  def('ta.lowest', ['source', 'length'], (a, b) => (b === undefined ? ta['lowest']!(bar().l, a) : ta['lowest']!(a, b)));
  def('ta.pivothigh', ['source', 'leftbars', 'rightbars'], (a, b, c) => (c === undefined ? ta['pivothigh']!(bar().h, a, b) : ta['pivothigh']!(a, b, c)));
  def('ta.pivotlow', ['source', 'leftbars', 'rightbars'], (a, b, c) => (c === undefined ? ta['pivotlow']!(bar().l, a, b) : ta['pivotlow']!(a, b, c)));
  def('ta.highestbars', ['source', 'length'], (a, b) => (b === undefined ? ta['highestbars']!(bar().h, a) : ta['highestbars']!(a, b)));
  def('ta.lowestbars', ['source', 'length'], (a, b) => (b === undefined ? ta['lowestbars']!(bar().l, a) : ta['lowestbars']!(a, b)));
  def('math.sum', ['source', 'length'], (a, b) => ta['sum']!(a, b));
  def('timestamp', ['a', 'b', 'c', 'd', 'e', 'f', 'g'], (...a) => { if (typeof a[0] === 'string') return Date.parse(a[0]); const v = a.filter((x) => x !== undefined).map(num); return Date.UTC(v[0]!, (v[1] ?? 1) - 1, v[2] ?? 1, v[3] ?? 0, v[4] ?? 0, v[5] ?? 0); });
  // ---- math.* / conversões
  def('math.abs', ['x'], (x) => Math.abs(num(x))); def('math.max', ['a', 'b', 'c', 'd'], (...a) => Math.max(...a.filter((x) => x !== undefined).map(num))); def('math.min', ['a', 'b', 'c', 'd'], (...a) => Math.min(...a.filter((x) => x !== undefined).map(num)));
  def('math.sqrt', ['x'], (x) => Math.sqrt(num(x))); def('math.pow', ['base', 'exponent'], (a, b) => num(a) ** num(b)); def('math.log', ['x'], (x) => Math.log(num(x))); def('math.log10', ['x'], (x) => Math.log10(num(x)));
  def('math.exp', ['x'], (x) => Math.exp(num(x))); def('math.floor', ['x'], (x) => Math.floor(num(x))); def('math.ceil', ['x'], (x) => Math.ceil(num(x))); def('math.sign', ['x'], (x) => Math.sign(num(x)));
  def('math.sin', ['x'], (x) => Math.sin(num(x))); def('math.cos', ['x'], (x) => Math.cos(num(x))); def('math.tan', ['x'], (x) => Math.tan(num(x))); def('math.atan', ['x'], (x) => Math.atan(num(x)));
  def('math.round', ['x', 'precision'], (x, p) => { const v = num(x); const f = 10 ** (p === undefined ? 0 : num(p)); const r = (q: number): number => (q < 0 ? -Math.round(-q) : Math.round(q)); return r(v * f) / f; });
  def('math.avg', ['a', 'b', 'c', 'd'], (...a) => { const v = a.filter((x) => x !== undefined).map(num); return v.reduce((p, q) => p + q, 0) / v.length; });
  def('math.random', ['min', 'max'], () => { throw new Error('math.random não é suportado (resultados não reproduzíveis)'); });
  def('nz', ['source', 'replacement'], (x, r) => { const v = unwrap(x); return typeof v === 'number' && Number.isNaN(v) ? (r === undefined ? 0 : r) : v; });
  def('na', ['x'], (x) => { const v = unwrap(x); return v === undefined || (typeof v === 'number' && Number.isNaN(v)); });
  def('fixnan', ['source'], (x) => ta['fixnan']!(x));
  def('int', ['x'], (x) => Math.trunc(num(x))); def('float', ['x'], (x) => num(x)); def('bool', ['x'], (x) => Boolean(unwrap(x)));
  // ---- str.*
  const tostr = (x: unknown, f?: unknown): string => { const v = unwrap(x); if (typeof v === 'number') { if (Number.isNaN(v)) return 'NaN'; const m = typeof f === 'string' ? /\.(0+)|\.(#+)/.exec(f) : null; if (m) { const d = (m[1] ?? m[2])!.length; return m[1] ? v.toFixed(d) : String(Number(v.toFixed(d))); } return typeof f === 'number' ? v.toFixed(f) : String(v); } return String(v); };
  def('str.tostring', ['value', 'format'], tostr); def('str.tonumber', ['string'], (x) => Number(x)); def('str.length', ['string'], (x) => String(x).length); def('str.upper', ['string'], (x) => String(x).toUpperCase()); def('str.lower', ['string'], (x) => String(x).toLowerCase());
  def('str.contains', ['source', 'str'], (a, b) => String(a).includes(String(b))); def('str.startswith', ['source', 'str'], (a, b) => String(a).startsWith(String(b))); def('str.endswith', ['source', 'str'], (a, b) => String(a).endsWith(String(b)));
  def('str.replace_all', ['source', 'target', 'replacement'], (a, b, c) => String(a).split(String(b)).join(String(c))); def('str.substring', ['source', 'begin', 'end'], (a, b, c) => String(a).substring(num(b), c === undefined ? undefined : num(c)));
  def('str.format', ['formatString', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5'], (f, ...a) => String(f).replace(/\{(\d+)(?:,[^}]*)?\}/g, (_m, i) => tostr(a[Number(i)])));
  // ---- cores
  for (const [k, v] of Object.entries(COLORS)) konst(`color.${k}`, () => v);
  def('color.new', ['color', 'transp'], (c, t) => (rt.colorApi as any).new(c, t === undefined ? 0 : num(t)));
  def('color.rgb', ['red', 'green', 'blue', 'transp'], (r, g, b, t) => { const h = (x: unknown): string => Math.max(0, Math.min(255, Math.round(num(x)))).toString(16).padStart(2, '0'); return `#${h(r)}${h(g)}${h(b)}${t === undefined || num(t) === 0 ? '' : h(255 * (1 - num(t) / 100))}`; });
  def('color.from_gradient', ['value', 'bottom_value', 'top_value', 'bottom_color', 'top_color'], (v, lo, hi, c1, c2) => (num(v) - num(lo)) / (num(hi) - num(lo)) < 0.5 ? c1 : c2);
  // ---- desenho
  const colorOf = (c: unknown): string | undefined => { const v = unwrap(c); return typeof v === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? v : undefined; };
  def('plot', ['series', 'title', 'color', 'linewidth', 'style', 'trackprice', 'histbase', 'offset', 'join', 'editable', 'show_last', 'display', 'format', 'precision', 'force_overlay'], (v, title, color, width, style, _tp, _hb, _off, _j, _e, _sl, display) => {
    if (typeof display === 'string' && display === 'none') { rt.plot(NaN, { title: String(title ?? 'Plot') }); return undefined; }
    if (color !== undefined && colorOf(color) === undefined) { rt.plot(NaN, { title: title === undefined ? undefined : String(title), width: width === undefined ? undefined : num(width) }); return undefined; }   // color=na: não se desenha
    const c = colorOf(color); rt.plot(v, { title: title === undefined ? undefined : String(title), color: c, width: width === undefined ? undefined : num(width), ...(c === undefined && color !== undefined ? { color: undefined } : {}) });
    void style; return undefined;
  });
  const shape = (cond: unknown, title: unknown, location: unknown, color: unknown, text: unknown, tcolor: unknown): undefined => { rt.plotshape(unwrap(cond), { text: text === undefined ? '' : String(text), location: location === 'below' ? 'below' : 'above', color: colorOf(color), textColor: colorOf(tcolor) }); void title; return undefined; };
  def('plotshape', ['series', 'title', 'style', 'location', 'color', 'offset', 'text', 'textcolor'], (c, ti, _st, loc, col, _o, tx, tc) => shape(c, ti, loc, col, tx, tc));
  def('plotchar', ['series', 'title', 'char', 'location', 'color', 'offset', 'text', 'textcolor'], (c, ti, ch, loc, col, _o, tx, tc) => shape(c, ti, loc, col, tx ?? ch, tc));
  def('plotarrow', ['series', 'title', 'colorup', 'colordown'], (v, ti, up, dn) => { const x = num(v); return shape(x !== 0 && !Number.isNaN(x), ti, x > 0 ? 'below' : 'above', x > 0 ? up : dn, x > 0 ? '▲' : '▼', undefined); });
  def('hline', ['price', 'title', 'color', 'linestyle', 'linewidth'], (p, t, c) => { rt.hline(num(p), { title: t === undefined ? '' : String(t), color: colorOf(c) }); return undefined; });
  def('bgcolor', ['color', 'offset', 'editable', 'show_last', 'title'], (c) => { const col = colorOf(c); rt.bgcolor(col ?? '', col !== undefined); return undefined; });
  for (const ns of NOOP_NS) def(ns, [], () => { warn(ns); return undefined; });
  def('label.new', ['x', 'y', 'text', 'xloc', 'yloc', 'color', 'style', 'textcolor', 'size', 'textalign', 'tooltip'], (x, y, text, xloc, yloc, color, style, tcolor) => {
    const t = xloc === 'xloc.bar_time' ? num(x) : rt.bars[Math.max(0, Math.min(rt.n - 1, Math.trunc(num(x))))]?.t;
    if (t === undefined || Number.isNaN(t) || rt.labels.length >= 3000) { if (rt.labels.length >= 3000) warn('mais de 3000 etiquetas (as seguintes)'); return undefined; }
    const below = typeof style === 'string' && /label_up|arrowup|triangleup/.test(style) || yloc === 'yloc.belowbar';
    rt.labels.push({ t, text: text === undefined ? '' : String(text), below, color: colorOf(color) ?? '#2962ff', textColor: colorOf(tcolor) ?? '#ffffff', ...(yloc === 'yloc.abovebar' || yloc === 'yloc.belowbar' || y === undefined || Number.isNaN(num(y)) ? {} : { price: num(y) }) });
    return undefined;
  });
  def('log.info', ['message'], (m) => rt.log(m)); def('log.warning', ['message'], (m) => rt.log(m)); def('log.error', ['message'], (m) => rt.log(m));
  def('runtime.error', ['message'], (m) => { throw new Error(String(m)); });
  // ---- entradas
  const inp = (kind: 'int' | 'float' | 'bool' | 'string') => (def_: unknown, title: unknown, minval: unknown, maxval: unknown, step: unknown, _tooltip: unknown, _inline: unknown, _group: unknown, options: unknown) =>
    kind === 'bool' ? rt.inputApi.bool(String(title ?? 'Entrada'), Boolean(def_))
      : kind === 'string' ? rt.inputApi.string(String(title ?? 'Entrada'), String(def_ ?? ''), Array.isArray(options) ? { options: options.map(String) } : undefined)
        : (rt.inputApi[kind] as any)(String(title ?? 'Entrada'), num(def_), { min: minval === undefined ? undefined : num(minval), max: maxval === undefined ? undefined : num(maxval), step: step === undefined ? undefined : num(step) });
  const P = ['defval', 'title', 'minval', 'maxval', 'step', 'tooltip', 'inline', 'group', 'options'];
  def('input.int', P, inp('int')); def('input.float', P, inp('float')); def('input.bool', ['defval', 'title', 'tooltip', 'inline', 'group'], (d, t) => inp('bool')(d, t, 0, 0, 0, 0, 0, 0, 0)); def('input.string', ['defval', 'title', 'options', 'tooltip', 'inline', 'group'], (d, t, o) => inp('string')(d, t, 0, 0, 0, 0, 0, 0, o));
  def('input', P, (d, t, ...r) => (typeof d === 'boolean' ? inp('bool')(d, t, 0, 0, 0, 0, 0, 0, 0) : typeof d === 'string' && !/^#[0-9a-f]{6}/i.test(d) ? inp('string')(d, t, 0, 0, 0, 0, 0, 0, r[6]) : Number.isInteger(d) ? inp('int')(d, t, r[0], r[1], r[2], 0, 0, 0, 0) : inp('float')(d, t, r[0], r[1], r[2], 0, 0, 0, 0)));
  def('input.source', ['defval', 'title'], (d, t) => { const name = rt.inputApi.string(String(t ?? 'Fonte'), 'close', { options: ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'volume'] }); return (env[name] as Series) ?? d; });
  for (const k of ['color', 'timeframe', 'symbol', 'time', 'session', 'price']) def(`input.${k}`, ['defval', 'title'], (d, t) => { if (k === 'timeframe' || k === 'symbol' || k === 'session') return rt.inputApi.string(String(t ?? k), String(d ?? '')); if (k === 'color') return d; return k === 'time' || k === 'price' ? rt.inputApi.float(String(t ?? k), num(d)) : d; });
  // ---- estratégia
  const broker = (): NonNullable<Runtime['broker']> => { if (!rt.broker) throw new Error('Falta strategy(...) no início do script para usar strategy.*'); return rt.broker; };
  const Q: Record<string, 'percent_of_equity' | 'cash' | 'fixed'> = { percent_of_equity: 'percent_of_equity', cash: 'cash', fixed: 'fixed' };
  def('strategy', ['title', 'shorttitle', 'overlay', 'format', 'precision', 'scale', 'pyramiding', 'calc_on_order_fills', 'calc_on_every_tick', 'max_bars_back', 'backtest_fill_limits_assumption', 'default_qty_type', 'default_qty_value', 'initial_capital', 'currency', 'slippage', 'commission_type', 'commission_value', 'process_orders_on_close', 'close_entries_rule', 'margin_long', 'margin_short'], (title, _sh, overlay, _f, _p, _s, pyr, _co, _ce, _mb, _bf, qt, qv, cap, _cur, slip, ct, cv, poc) => {
    if (rt.broker) return undefined;   // a declaração corre em todas as velas (o Pine transpilado não tem fase inicial): só vale a 1.ª
    if (pyr !== undefined && num(pyr) > 0) warn('pyramiding > 0 (usa-se 0: uma posição de cada vez)'); if (poc === true) warn('process_orders_on_close (as ordens executam-se na abertura seguinte)');
    if (ct !== undefined && ct !== 'percent') warn(`commission_type ${String(ct)} (só percentagem)`);
    rt.declareStrategy({ name: title === undefined ? undefined : String(title), overlay: overlay !== false, initialCapital: cap === undefined ? undefined : num(cap), commissionPct: cv !== undefined && (ct === undefined || ct === 'percent') ? num(cv) : undefined, slippageTicks: slip === undefined ? undefined : num(slip), qtyType: qt === undefined ? undefined : Q[String(qt)], qtyValue: qv === undefined ? undefined : num(qv) });
    rt.makeBroker(); return undefined;
  });
  def('indicator', ['title', 'shorttitle', 'overlay'], (title, _sh, overlay) => { rt.indicator({ name: title === undefined ? undefined : String(title), overlay: overlay !== false }); return undefined; }); defs.set('study', defs.get('indicator')!);
  def('strategy.entry', ['id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'alert_message', 'disable_alert', 'when'], (id, dir, qty, limit, stop, _on, _ot, comment, _am, _da, when) => {
    if (when !== undefined && !unwrap(when)) return undefined; if (limit !== undefined || stop !== undefined) warn('strategy.entry com limit/stop (entra-se a mercado)');
    rt.strategyApi.entry(String(id), dir === 'short' ? 'short' : 'long', { qty: qty === undefined || Number.isNaN(num(qty)) ? undefined : num(qty), comment: comment === undefined ? String(id) : String(comment) }); return undefined;
  });
  defs.set('strategy.order', { params: defs.get('strategy.entry')!.params, impl: defs.get('strategy.entry')!.impl });
  def('strategy.close', ['id', 'comment', 'qty', 'qty_percent', 'alert_message', 'immediately', 'when'], (id, comment, _q, _qp, _am, _i, when) => { if (when !== undefined && !unwrap(when)) return undefined; rt.strategyApi.close(String(id), { comment: comment === undefined ? `close ${String(id)}` : String(comment) }); return undefined; });
  def('strategy.close_all', ['comment', 'alert_message', 'immediately', 'disable_alert', 'when'], (comment, _a, _i, _d, when) => { if (when !== undefined && !unwrap(when)) return undefined; rt.strategyApi.close_all({ comment: comment === undefined ? 'close' : String(comment) }); return undefined; });
  def('strategy.cancel', ['id'], () => { rt.strategyApi.cancel_all(); return undefined; }); def('strategy.cancel_all', [], () => { rt.strategyApi.cancel_all(); return undefined; });
  def('strategy.exit', ['id', 'from_entry', 'qty', 'qty_percent', 'profit', 'limit', 'loss', 'stop', 'trail_price', 'trail_points', 'trail_offset', 'oca_name', 'comment', 'comment_profit', 'comment_loss', 'comment_trailing', 'alert_message', 'when'],
    (id, from, _q, _qp, profit, limit, loss, stop, trailPrice, trailPoints, trailOffset, _o, comment, cp, cl, ct, _am, when) => {
      if (when !== undefined && !unwrap(when)) return undefined; const b = broker(); const sz = b.positionSize; const avg = b.avgPrice; const tick = rt.meta.mintick; const long = sz >= 0;
      let st = stop === undefined ? NaN : num(stop); let li = limit === undefined ? NaN : num(limit);
      if (sz !== 0 && profit !== undefined && !Number.isNaN(num(profit))) li = long ? avg + num(profit) * tick : avg - num(profit) * tick;
      if (sz !== 0 && loss !== undefined && !Number.isNaN(num(loss))) st = long ? avg - num(loss) * tick : avg + num(loss) * tick;
      const trail = trailOffset !== undefined && !Number.isNaN(num(trailOffset)) && (trailPrice !== undefined || trailPoints !== undefined) ? { offset: num(trailOffset) * tick, activation: trailPrice !== undefined && !Number.isNaN(num(trailPrice)) ? num(trailPrice) : trailPoints !== undefined && sz !== 0 ? (long ? avg + num(trailPoints) * tick : avg - num(trailPoints) * tick) : null } : null;
      if (Number.isNaN(st) && Number.isNaN(li) && !trail) return undefined;
      b.placeExit(String(id), from === undefined || from === '' ? null : String(from), Number.isNaN(st) ? null : st, Number.isNaN(li) ? null : li, comment === undefined ? String(id) : String(comment), trail, { profit: cp === undefined ? null : String(cp), loss: cl === undefined ? null : String(cl), trail: ct === undefined ? null : String(ct) });
      return undefined;
    });
  konst('strategy.long', () => 'long'); konst('strategy.short', () => 'short'); for (const k of ['percent_of_equity', 'cash', 'fixed']) konst(`strategy.${k}`, () => k);
  konst('strategy.commission.percent', () => 'percent'); konst('strategy.commission.cash_per_order', () => 'cash_per_order'); konst('strategy.commission.cash_per_contract', () => 'cash_per_contract');
  konst('strategy.oca.none', () => 'none'); konst('strategy.oca.cancel', () => 'cancel'); konst('strategy.oca.reduce', () => 'reduce');
  konst('strategy.position_size', () => rt.broker?.positionSize ?? 0); konst('strategy.position_avg_price', () => rt.broker?.avgPrice ?? NaN); konst('strategy.equity', () => (rt.broker ? rt.broker.equity(bar().c) : NaN));
  konst('strategy.netprofit', () => rt.broker?.netProfit ?? 0); konst('strategy.closedtrades', () => rt.broker?.trades.length ?? 0); konst('strategy.opentrades', () => (rt.broker && rt.broker.positionSize !== 0 ? 1 : 0));
  konst('strategy.initial_capital', () => rt.broker?.cfg.initialCapital ?? NaN); konst('strategy.openprofit', () => (rt.broker ? rt.broker.openProfit(bar().c) : 0));
  // ---- ambiente do gráfico
  konst('syminfo.prefix', () => 'BINANCE'); konst('timeframe.isseconds', () => tfs() < 60); konst('timeframe.isminutes', () => tfs() >= 60 && tfs() < 3600); konst('timeframe.isticks', () => false);
  konst('syminfo.mintick', () => rt.meta.mintick); konst('syminfo.ticker', () => rt.meta.ticker); konst('syminfo.tickerid', () => rt.meta.tickerId); konst('syminfo.pointvalue', () => 1); konst('syminfo.type', () => 'crypto'); konst('syminfo.currency', () => 'USDT'); konst('syminfo.basecurrency', () => rt.meta.ticker.replace(/USDT?$/, ''));
  konst('timeframe.period', () => tfLabel(rt.meta.tf)); konst('timeframe.multiplier', () => { const m = /^(\d+)/.exec(rt.meta.tf); return m ? Number(m[1]) : 1; });
  def('timeframe.in_seconds', ['timeframe'], (t) => tfSeconds(pineTf(t === undefined ? rt.meta.tf : String(t))));
  konst('timeframe.isintraday', () => tfs() < 86400); konst('timeframe.isdaily', () => tfs() === 86400); konst('timeframe.isweekly', () => tfs() === 604800); konst('timeframe.ismonthly', () => tfs() >= 2_592_000); konst('timeframe.isdwm', () => tfs() >= 86400);
  konst('barstate.isfirst', () => rt.bar === 0); konst('barstate.islast', () => rt.bar === rt.n - 1); konst('barstate.isconfirmed', () => true); konst('barstate.isnew', () => true); konst('barstate.ishistory', () => rt.bar < rt.n - 1); konst('barstate.isrealtime', () => false); konst('barstate.islastconfirmedhistory', () => rt.bar === rt.n - 1);
  konst('last_bar_index', () => rt.n - 1); konst('last_bar_time', () => rt.bars[rt.n - 1]!.t); konst('na', () => NaN); konst('math.pi', () => Math.PI); konst('math.e', () => Math.E);
  for (const [k, f] of [['hour', (d: Date) => d.getUTCHours()], ['minute', (d: Date) => d.getUTCMinutes()], ['dayofweek', (d: Date) => d.getUTCDay() + 1], ['dayofmonth', (d: Date) => d.getUTCDate()], ['month', (d: Date) => d.getUTCMonth() + 1], ['year', (d: Date) => d.getUTCFullYear()], ['weekofyear', (d: Date) => Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7)]] as Array<[string, (d: Date) => number]>) konst(k, () => f(new Date(bar().t)));
  for (const k of ['barmerge.lookahead_on', 'barmerge.lookahead_off', 'barmerge.gaps_on', 'barmerge.gaps_off', 'location.abovebar', 'location.belowbar', 'location.top', 'location.bottom', 'location.absolute', 'size.tiny', 'size.small', 'size.normal', 'size.large', 'size.huge', 'size.auto']) konst(k, () => (k === 'location.belowbar' ? 'below' : k === 'location.abovebar' ? 'above' : k));
  for (const k of ['plot.style_line', 'plot.style_linebr', 'plot.style_stepline', 'plot.style_histogram', 'plot.style_cross', 'plot.style_area', 'plot.style_columns', 'plot.style_circles', 'plot.display_all', 'plot.display_none', 'display.all', 'display.none', 'display.pane', 'extend.right', 'extend.left', 'extend.both', 'extend.none', 'hline.style_dotted', 'hline.style_dashed', 'hline.style_solid',
    'line.style_dotted', 'line.style_dashed', 'line.style_solid', 'label.style_label_left', 'label.style_label_right', 'label.style_label_up', 'label.style_label_down', 'label.style_none', 'label.style_circle', 'label.style_arrowup', 'label.style_arrowdown', 'text.align_left', 'text.align_center', 'text.align_right', 'position.top_left', 'position.top_right', 'position.top_center', 'position.bottom_left', 'position.bottom_right', 'position.bottom_center', 'position.middle_left', 'position.middle_right', 'position.middle_center', 'xloc.bar_index', 'xloc.bar_time', 'yloc.price', 'yloc.abovebar', 'yloc.belowbar', 'order.ascending', 'order.descending'])
    konst(k, () => k);
  for (const k of ['arrowup', 'arrowdown', 'circle', 'cross', 'diamond', 'flag', 'labeldown', 'labelup', 'square', 'triangledown', 'triangleup', 'xcross']) konst(`shape.${k}`, () => k);
  // ---- arrays básicos (JavaScript)
  const A = (x: unknown): unknown[] => { if (!Array.isArray(x)) throw new Error('array: o argumento não é um array'); return x; };
  for (const t of ['float', 'int', 'bool', 'string', 'color']) def(`array.new_${t}`, ['size', 'initial_value'], (n, v) => Array.from({ length: n === undefined ? 0 : num(n) }, () => (v === undefined ? (t === 'bool' ? false : t === 'string' ? '' : NaN) : v)));
  def('array.new', ['size', 'initial_value'], (n, v) => Array.from({ length: n === undefined ? 0 : num(n) }, () => v ?? NaN)); def('array.from', [], (...a) => a);
  def('array.size', ['id'], (a) => A(a).length); def('array.get', ['id', 'index'], (a, i) => { const x = A(a); const k = num(i) < 0 ? x.length + num(i) : num(i); if (!(k >= 0 && k < x.length)) throw new Error(`array.get: índice fora do intervalo (${num(i)} de ${x.length})`); return x[k]; });
  def('array.set', ['id', 'index', 'value'], (a, i, v) => { const x = A(a); const k = num(i); if (!(k >= 0 && k < x.length)) throw new Error('array.set: índice fora do intervalo'); x[k] = unwrap(v); return undefined; });
  def('array.push', ['id', 'value'], (a, v) => { A(a).push(unwrap(v)); return undefined; }); def('array.unshift', ['id', 'value'], (a, v) => { A(a).unshift(unwrap(v)); return undefined; });
  def('array.pop', ['id'], (a) => A(a).pop()); def('array.shift', ['id'], (a) => A(a).shift()); def('array.clear', ['id'], (a) => { A(a).length = 0; return undefined; });
  def('array.first', ['id'], (a) => A(a)[0]); def('array.last', ['id'], (a) => A(a)[A(a).length - 1]); def('array.includes', ['id', 'value'], (a, v) => A(a).includes(unwrap(v))); def('array.indexof', ['id', 'value'], (a, v) => A(a).indexOf(unwrap(v)));
  def('array.remove', ['id', 'index'], (a, i) => A(a).splice(num(i), 1)[0]); def('array.insert', ['id', 'index', 'value'], (a, i, v) => { A(a).splice(num(i), 0, unwrap(v)); return undefined; }); def('array.copy', ['id'], (a) => [...A(a)]);
  def('array.sum', ['id'], (a) => A(a).reduce((p: number, q) => p + num(q), 0)); def('array.avg', ['id'], (a) => A(a).reduce((p: number, q) => p + num(q), 0) / A(a).length);
  def('array.max', ['id'], (a) => Math.max(...A(a).map(num))); def('array.min', ['id'], (a) => Math.min(...A(a).map(num)));
  def('request.security_lower_tf', [], () => { warn('request.security_lower_tf'); return []; });

  return {
    names: () => [...defs.keys(), ...consts.keys()].sort(),
    has: (name) => defs.has(name) || consts.has(name) || NOOP_NS.includes(name.split('.')[0]!) || (ENUM_ROOTS.has(name.split('.')[0]!) && name.includes('.')),
    konst: (name) => { const f = consts.get(name); if (!f) { if (NOOP_NS.includes(name.split('.')[0]!) || ENUM_ROOTS.has(name.split('.')[0]!)) return name; throw new Error(`Constante do Pine não suportada: ${name}`); } return f(); },
    call: (name, pos, named) => {
      const d = defs.get(name); if (!d) { const root = name.split('.')[0]!; if (NOOP_NS.includes(root)) { warn(root); return undefined; } throw new Error(`Função do Pine não suportada: ${name}`); }
      const args = d.params.length ? d.params.map((k, i) => (named && k in named ? named[k] : pos[i])) : [...pos];
      if (named) for (const k of Object.keys(named)) if (d.params.length && !d.params.includes(k)) { /* parâmetro sem efeito aqui (formatação, tooltip…) */ }
      return d.impl(...args);
    },
  };
}
export { tfLabel };
