import type { InstrumentDto } from './api.ts';

export type Theme = 'auto' | 'dark' | 'light';
export interface IndicatorSetting { on: boolean; params: Record<string, unknown> }
export interface FlowSettings { on: boolean; volume: boolean; cvd: boolean; delta: boolean; liq: boolean }
export interface Settings { theme: Theme; colorblind: boolean; hollow: boolean; bookLevels: number; marketsOpen: boolean; sideOpen: boolean; indicators: Record<string, IndicatorSetting>; strategies: Record<string, IndicatorSetting>; flow: FlowSettings }
export interface Selection { exchange: string; marketType: 'spot' | 'swap' | 'future'; instKey: string | null; tf: string }

type Handler = (payload?: unknown) => void;
const handlers = new Map<string, Set<Handler>>();
export const events = {
  on(name: string, fn: Handler): () => void {
    let s = handlers.get(name);
    if (!s) { s = new Set(); handlers.set(name, s); }
    s.add(fn);
    return () => { s!.delete(fn); };
  },
  emit(name: string, payload?: unknown): void {
    handlers.get(name)?.forEach((fn) => { try { fn(payload); } catch (err) { console.error(`handler de ${name} falhou`, err); } });
  },
};

const KEY = 'ctl.ui.v2';
const defaults = { sel: { exchange: 'binance', marketType: 'spot', instKey: null, tf: '1m' } as Selection, settings: { theme: 'auto', colorblind: false, hollow: false, bookLevels: 12, marketsOpen: true, sideOpen: true, indicators: {}, strategies: {}, flow: { on: true, volume: true, cvd: true, delta: true, liq: true } } as Settings, favs: [] as string[], panelTab: 'tape' };

function load(): typeof defaults {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { ...defaults }; }
}
const saved = load();

export const sel: Selection = { ...defaults.sel, ...saved.sel };
export const settings: Settings = { ...defaults.settings, ...saved.settings };
// Definições guardadas por versões anteriores não têm `flow` (ou só parte dele): completa-se com os valores por omissão.
settings.flow = { ...defaults.settings.flow, ...(saved.settings as Partial<Settings>).flow };
export const favs = new Set<string>(saved.favs);
export const ui = { panelTab: saved.panelTab, inst: null as InstrumentDto | null, pricePrec: 2, volumeLabel: '' };

export function persist(): void {
  try { localStorage.setItem(KEY, JSON.stringify({ sel, settings, favs: [...favs], panelTab: ui.panelTab })); } catch { /* armazenamento indisponível */ }
}

export function toggleFav(key: string): boolean {
  const on = !favs.has(key);
  if (on) favs.add(key); else favs.delete(key);
  persist();
  events.emit('favs');
  return on;
}
