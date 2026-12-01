import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFetch, mountDom } from './helpers.ts';

describe('cabeçalho do instrumento', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('ao trocar de instrumento o último preço do anterior desaparece (nunca fica sob o símbolo novo)', async () => {
    vi.resetModules(); mountDom(); installFetch(() => ({}));
    const chrome = await import('../../web/src/chrome.ts');
    const last = document.getElementById('hd-last')!;
    last.textContent = '77 000,10'; last.dataset.dir = 'up';
    chrome.setHeaderInstrument('binance:spot:ETH/USDT', null, true);
    expect(last.textContent).toBe('—');
    expect(last.dataset.dir).toBeUndefined();
  });
});
