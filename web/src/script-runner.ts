/** Executa o código de um script no browser: vai buscar as velas, corre-o num Worker isolado (novo em cada execução), trata dos pedidos de outros timeframes/ativos e devolve o resultado. Partilhado pelo editor e pelos scripts adicionados à app. */
import { toStrategyResult } from '../../src/script/result.ts';
import type { ScriptResult } from '../../src/script/run.ts';
import type { StrategyResult } from '../../src/strategies/service.ts';
import { api } from './api.ts';

export const MAX_MS = 20_000;
export interface ScriptContext { key: string; timeframe: string }
export interface BarsDto { instrument: string; timeframe: string; ticker: string; tick: number; amountStep: number | null; bars: number[][]; complete: boolean }
/** Pine se o código declara a versão (`//@version=5`); senão JavaScript. */
export const detectLang = (code: string): 'js' | 'pine' => (/^\s*\/\/\s*@version\s*=\s*\d/m.test(code) ? 'pine' : 'js');

const barsCache = new Map<string, BarsDto>(); const extraCache = new Map<string, number[][]>();
/** Esquece as velas guardadas (nova vela fechada): o próximo cálculo volta a pedi-las. */
export function invalidateBars(): void { barsCache.clear(); }
export async function fetchBars(c: ScriptContext, history: string): Promise<BarsDto> {
  const key = `${c.key}|${c.timeframe}|${history}`; const hit = barsCache.get(key); if (hit) return hit;
  const pending = api<BarsDto>(`/api/script/bars?${new URLSearchParams({ instrument: c.key, timeframe: c.timeframe, history })}`);
  const data = await pending; barsCache.set(key, data); if (barsCache.size > 8) barsCache.delete(barsCache.keys().next().value!); return data;
}

/** Pine: «BINANCE:ETHUSDT», «ETHUSDT», «ETH/USDT»… → chave do instrumento da app (o mesmo mercado e exchange do gráfico, se existir). */
async function resolveSymbol(sym: string, chartKey: string): Promise<string> {
  if (/^[^:]+:(spot|swap|future):[^:]+/.test(sym)) return sym;
  const [ex, mt] = chartKey.split(':'); let t = sym.includes(':') ? sym.split(':').slice(1).join(':') : sym; t = t.replace(/\.P$/i, '').toUpperCase();
  let base = ''; let quote = '';
  if (t.includes('/')) [base, quote] = t.split('/') as [string, string]; else { const m = /^(.+?)(USDT|USDC|BUSD|FDUSD|USD|EUR|BTC|ETH)$/.exec(t); if (!m) throw new Error(`Símbolo desconhecido: ${sym}`); base = m[1]!; quote = m[2]!; }
  const r = await api<{ instruments: Array<{ key: string; base: string; quote: string; exchange: string; marketType: string }> }>(`/api/search?q=${encodeURIComponent(base)}&limit=60`);
  const same = r.instruments.filter((i) => i.base.toUpperCase() === base && i.quote.toUpperCase() === quote);
  const hit = same.find((i) => i.exchange === ex && i.marketType === mt) ?? same.find((i) => i.exchange === ex) ?? same[0];
  if (!hit) throw new Error(`Não encontrei o símbolo ${sym} (${base}/${quote}) nas exchanges da app.`);
  return hit.key;
}
async function fetchExtra(c: ScriptContext, need: { symbol: string | null; tf: string }): Promise<number[][]> {
  const key = need.symbol === null ? c.key : await resolveSymbol(need.symbol, c.key); const ck = `${key}|${need.tf}`;
  const hit = extraCache.get(ck); if (hit) return hit;
  const d = await api<BarsDto>(`/api/script/bars?${new URLSearchParams({ instrument: key, timeframe: need.tf, history: 'max' })}`);
  extraCache.set(ck, d.bars); if (extraCache.size > 12) extraCache.delete(extraCache.keys().next().value!);
  return d.bars;
}

export interface RunOpts { code: string; values: Record<string, unknown>; ctx: ScriptContext; history: string; onStatus?: (msg: string) => void }
export interface RunOut { res: ScriptResult; data: BarsDto; sr: StrategyResult | null }
export interface ScriptRun { promise: Promise<RunOut>; cancel(): void }

export function startRun(o: RunOpts): ScriptRun {
  let cancelled = false; let worker: Worker | null = null; let timer: ReturnType<typeof setTimeout> | null = null; let rejectNow: ((e: Error) => void) | null = null;
  const end = (): void => { worker?.terminate(); worker = null; if (timer) clearTimeout(timer); timer = null; };
  const exec = (data: BarsDto, extra: Record<string, number[][]>): Promise<ScriptResult> => new Promise((resolve, reject) => {
    rejectNow = reject;
    const w = new Worker(new URL('script-worker.js', document.baseURI), { type: 'module' }); worker = w;
    timer = setTimeout(() => { end(); reject(new Error(`O script demorou mais de ${MAX_MS / 1000} s e foi parado.`)); }, MAX_MS + 3000);
    w.onerror = (e) => { end(); reject(new Error(e.message || 'Erro no Worker do script.')); };
    w.onmessage = (e: MessageEvent<{ ok: boolean; result?: ScriptResult; message?: string }>) => { const m = e.data; end(); if (!m.ok || !m.result) reject(new Error(m.message ?? 'Falha ao executar.')); else resolve(m.result); };
    w.postMessage({ code: o.code, lang: detectLang(o.code), bars: data.bars, values: o.values, tick: data.tick, amountStep: data.amountStep, maxMs: MAX_MS, extra, meta: { ticker: data.ticker, tickerId: o.ctx.key, tf: o.ctx.timeframe } });
  });
  const promise = (async (): Promise<RunOut> => {
    const say = (m: string): void => o.onStatus?.(m);
    say('A carregar as velas…'); const data = await fetchBars(o.ctx, o.history); const extra: Record<string, number[][]> = {}; let res: ScriptResult | null = null;
    for (let round = 0; round < 5; round++) {
      if (cancelled) throw new Error('Execução parada.');
      say(round === 0 ? `A executar sobre ${data.bars.length} velas…` : `A executar (a usar ${Object.keys(extra).length} série(s) de outros timeframes)…`);
      res = await exec(data, extra);
      if (res.error || res.needs.length === 0) break;
      say(`A carregar as velas de outros timeframes (${res.needs.map((n) => `${n.symbol ?? 'gráfico'} ${n.tf}`).join(', ')})…`);
      for (const n of res.needs) extra[`${n.symbol ?? ''}|${n.tf}`] = await fetchExtra(o.ctx, n);
    }
    if (!res) throw new Error('Sem resultado.');
    if (res.needs.length > 0 && !res.error) res.notes.push('Algumas séries de outros timeframes não puderam ser carregadas.');
    const bars = data.bars.map((b) => ({ t: b[0]!, o: b[1]!, h: b[2]!, l: b[3]!, c: b[4]!, v: b[5]! }));
    const sr = toStrategyResult(res, bars, { instrument: data.instrument, timeframe: data.timeframe, ticker: data.ticker, tick: data.tick, complete: data.complete, requested: o.history === 'max' ? 'max' : Number(o.history) });
    return { res, data, sr };
  })();
  return { promise, cancel: () => { cancelled = true; end(); rejectNow?.(new Error('Execução parada.')); } };
}
