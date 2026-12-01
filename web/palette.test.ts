import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFetch, mountDom } from './helpers.ts';

const hit = { key: 'binance:spot:SOL/USDT', exchange: 'binance', symbol: 'SOL/USDT', marketType: 'spot', base: 'SOL', quote: 'USDT' };

describe('paleta de comandos', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('Enter logo depois de escrever (antes do debounce de 110 ms) executa o resultado da pesquisa NOVA, não um item da lista antiga', async () => {
    vi.resetModules(); mountDom();
    installFetch((u) => (u.pathname === '/api/search' ? { instruments: [hit] } : {}));
    const mod = await import('../../web/src/palette.ts');
    const picked: string[] = []; const acted: string[] = [];
    mod.initPalette([{ id: 'theme', label: 'Alternar tema', run: () => acted.push('tema') }], (k) => picked.push(k));
    mod.toggle();
    await vi.advanceTimersByTimeAsync(50);
    const input = document.getElementById('pal-input') as HTMLInputElement;
    input.value = 'sol'; input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); // imediatamente
    await vi.advanceTimersByTimeAsync(300);
    expect(acted).toEqual([]);
    expect(picked).toEqual([hit.key]);
  });
  it('Enter duas vezes enquanto a pesquisa corre executa o item uma só vez', async () => {
    vi.resetModules(); mountDom();
    installFetch((u) => (u.pathname === '/api/search' ? { instruments: [hit] } : {}));
    const mod = await import('../../web/src/palette.ts');
    const picked: string[] = [];
    mod.initPalette([], (k) => picked.push(k));
    mod.toggle();
    await vi.advanceTimersByTimeAsync(50);
    const input = document.getElementById('pal-input') as HTMLInputElement;
    input.value = 'sol'; input.dispatchEvent(new Event('input'));
    const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    enter(); enter();
    await vi.advanceTimersByTimeAsync(300);
    expect(picked).toEqual([hit.key]);
  });
});
