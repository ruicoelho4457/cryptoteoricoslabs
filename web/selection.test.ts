import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, HttpErr, installFetch, installMatchMedia, installWebSocket, mountDom, tick } from './helpers.ts';

// O gráfico (Lightweight Charts) precisa de canvas; aqui só interessa o fluxo de seleção, por isso é substituído.
const chart = vi.hoisted(() => ({
  load: vi.fn(),
  initChart: vi.fn(), applyTheme: vi.fn(), fitNow: vi.fn(), resizeSoon: vi.fn(), screenshot: vi.fn(), gapCount: vi.fn(() => 0),
}));
vi.mock('../../web/src/chart.ts', () => chart);

const inst = (key: string) => ({ key, exchange: key.split(':')[0], marketType: key.split(':')[1], contractType: 'linear', symbol: key.split(':').slice(2).join(':'), base: key.split(':')[2]!.split('/')[0], quote: 'USDT', volumeUnit: 'base' });
const loaded = (key: string) => ({ inst: inst(key), response: { source: { exchange: key.split(':')[0], history: 'REST', live: 'WS' } } });

interface World { counts?: Record<string, number>; countsByEx?: Record<string, Record<string, number>>; instruments?: Record<string, string[]>; slowMarketTypes?: Record<string, Promise<unknown>>; failExchanges?: boolean; rows?: unknown[] }

function boot(world: World = {}): string[] {
  const exchanges = [{ id: 'binance', name: 'Binance', enabled: true, validated: true }, { id: 'kraken', name: 'Kraken', enabled: true, validated: true }];
  return installFetch(async (u) => {
    const p = u.pathname;
    if (p === '/api/exchanges') { if (world.failExchanges) throw new HttpErr(500, 'sem servidor'); return { exchanges }; }
    const ex = /^\/api\/exchanges\/(\w+)\//.exec(p)?.[1] ?? '';
    if (p.endsWith('/market-types')) { await world.slowMarketTypes?.[ex]; return { counts: world.countsByEx?.[ex] ?? world.counts ?? { spot: 5, swap: 3, future: 0 } }; }
    if (p.endsWith('/capabilities')) return { timeframes: ['1m', '5m', '1h', '1d'], categories: {}, notes: [] };
    if (p.endsWith('/instruments')) return { instruments: (world.instruments?.[ex] ?? [`${ex}:spot:ETH/USDT`, `${ex}:spot:BTC/USDT`]).map((key) => ({ key, symbol: key.split(':').slice(2).join(':') })) };
    if (p.endsWith('/tickers')) return { rows: world.rows ?? [], total: (world.rows ?? []).length };
    return { ok: true };
  });
}

const $ = (id: string) => document.getElementById(id)!;
const loadedKeys = () => chart.load.mock.calls.map((c) => c[0]);

describe('seleção de exchange, mercado e ativo', () => {
  beforeEach(() => {
    vi.resetModules();
    chart.load.mockReset();
    chart.load.mockImplementation(async (key: string) => loaded(key));
    mountDom(); installWebSocket(); installMatchMedia(false);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  const start = async () => { await import('../../web/src/main.ts'); await vi.waitFor(() => expect(chart.load).toHaveBeenCalled()); };

  it('arranca no BTC/USDT da Binance e guarda a escolha', async () => {
    boot();
    await start();
    expect(chart.load).toHaveBeenCalledWith('binance:spot:BTC/USDT', '1m');
    await vi.waitFor(() => expect($('hd-base').textContent).toBe('BTC'));
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).sel.instKey).toBe('binance:spot:BTC/USDT');
    expect($('ex-tabs').querySelector('[data-ex="binance"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('um instrumento guardado que já não existe (deslistado) recomeça no padrão da exchange', async () => {
    boot();
    localStorage.setItem('ctl.ui.v2', JSON.stringify({ sel: { exchange: 'binance', marketType: 'spot', instKey: 'binance:spot:MORTO/USDT', tf: '1m' } }));
    chart.load.mockImplementation(async (key: string) => (key.includes('MORTO') ? null : loaded(key)));
    await start();
    await vi.waitFor(() => expect(loadedKeys()).toContain('binance:spot:BTC/USDT'));
    expect(loadedKeys()[0]).toBe('binance:spot:MORTO/USDT');
    await vi.waitFor(() => expect($('hd-base').textContent).toBe('BTC'));
  });

  it('se o ativo preferido não existir usa o primeiro da lista', async () => {
    boot({ instruments: { binance: ['binance:spot:AAA/USDT', 'binance:spot:BBB/USDT'] } });
    await start();
    expect(chart.load).toHaveBeenCalledWith('binance:spot:AAA/USDT', '1m');
  });

  it('trocar de exchange rapidamente: ganha sempre a última escolha, mesmo que a anterior responda depois', async () => {
    const slow = deferred<unknown>();
    const calls = boot({ slowMarketTypes: { kraken: slow.promise }, countsByEx: { kraken: { spot: 0, swap: 4, future: 0 } } });
    await start();
    chart.load.mockClear();
    const tab = (id: string) => $('ex-tabs').querySelector<HTMLElement>(`[data-ex="${id}"]`)!;
    tab('kraken').click();   // fica à espera dos tipos de mercado
    tab('binance').click();  // o utilizador muda de ideias
    await vi.waitFor(() => expect(loadedKeys()).toContain('binance:spot:BTC/USDT'));
    slow.resolve(undefined); // a resposta atrasada da Kraken chega agora
    await tick(30);
    expect(loadedKeys().every((k) => String(k).startsWith('binance:'))).toBe(true);
    expect((await import('../../web/src/state.ts')).sel).toMatchObject({ exchange: 'binance', marketType: 'spot' }); // a Kraken (só perpétuos) não contamina o estado
    expect(document.querySelector<HTMLButtonElement>('#mk-types [data-type="spot"]')!.disabled).toBe(false);
    expect(calls.filter((c) => c.startsWith('/api/exchanges/kraken/') && !c.endsWith('/market-types'))).toEqual([]); // a escolha abandonada não continua a trabalhar
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).sel.exchange).toBe('binance');
    expect($('ex-tabs').querySelector('[data-ex="binance"]')!.getAttribute('aria-selected')).toBe('true');
    expect($('ex-tabs').querySelector('[data-ex="kraken"]')!.getAttribute('aria-selected')).toBe('false');
  });

  it('escolher um mercado da lista abre esse ativo sem mudar de exchange', async () => {
    boot({ rows: [{ key: 'binance:spot:SOL/USDT', symbol: 'SOL/USDT', base: 'SOL', quote: 'USDT', marketType: 'spot', last: 150, changePct: 2, high: null, low: null, bid: null, ask: null, baseVolume: null, quoteVolume: null, volumeUsd: 1e6, ts: 1 }] });
    await start();
    await vi.waitFor(() => expect(document.querySelector('#mk-list [data-key]')).not.toBeNull());
    chart.load.mockClear();
    document.querySelector<HTMLElement>('#mk-list [data-key="binance:spot:SOL/USDT"]')!.click();
    await vi.waitFor(() => expect(chart.load).toHaveBeenCalledWith('binance:spot:SOL/USDT', '1m'));
    await vi.waitFor(() => expect($('hd-base').textContent).toBe('SOL'));
    expect(document.querySelector('#mk-list [data-key="binance:spot:SOL/USDT"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('mudar o timeframe recarrega o gráfico do mesmo ativo', async () => {
    boot();
    await start();
    await vi.waitFor(() => expect($('tf-group').querySelector('[data-tf="1h"]')).not.toBeNull());
    chart.load.mockClear();
    $('tf-group').querySelector<HTMLElement>('[data-tf="1h"]')!.click();
    await vi.waitFor(() => expect(chart.load).toHaveBeenCalledWith('binance:spot:BTC/USDT', '1h'));
  });

  it('se o timeframe guardado não existir na exchange, cai para 1m', async () => {
    boot();
    localStorage.setItem('ctl.ui.v2', JSON.stringify({ sel: { exchange: 'binance', marketType: 'spot', instKey: null, tf: '3d' } }));
    await start();
    expect(chart.load).toHaveBeenCalledWith('binance:spot:BTC/USDT', '1m');
  });

  it('servidor indisponível: mostra a mensagem e o botão para tentar de novo', async () => {
    boot({ failExchanges: true });
    await import('../../web/src/main.ts');
    await vi.waitFor(() => expect($('overlay').textContent).toContain('Servidor local indisponível'));
    expect($('overlay').hidden).toBe(false);
    expect($('retry')).not.toBeNull();
    expect(chart.load).not.toHaveBeenCalled();
  });

  it('ocultar mercados e livro: botões, atalhos [ e ] e persistência', async () => {
    boot();
    await start();
    expect($('shell').dataset.markets).toBe('open');
    $('btn-markets').click();
    expect($('shell').dataset.markets).toBe('closed');
    expect($('btn-markets').getAttribute('aria-pressed')).toBe('false');
    $('btn-side').click();
    expect($('shell').dataset.side).toBe('closed');
    const saved = () => JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings;
    expect(saved()).toMatchObject({ marketsOpen: false, sideOpen: false });
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    expect($('shell').dataset.markets).toBe('open');
    expect($('shell').dataset.side).toBe('open');
    // a escrever na pesquisa os atalhos não disparam
    $('mk-search').dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    expect($('shell').dataset.markets).toBe('open');
  });

  it('modo gráfico esconde/mostra os painéis laterais', async () => {
    boot();
    await start();
    $('btn-focus').click();
    expect($('shell').dataset.focus).toBe('1');
    $('btn-focus').click();
    expect($('shell').dataset.focus).toBe('0');
  });
});

describe('ecrã estreito: mercados numa gaveta', () => {
  beforeEach(() => {
    vi.resetModules();
    chart.load.mockReset();
    chart.load.mockImplementation(async (key: string) => loaded(key));
    mountDom(); installWebSocket(); installMatchMedia(true);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('começa fechada, abre pelo botão sem alterar a definição guardada e fecha ao escolher um ativo', async () => {
    boot({ rows: [{ key: 'binance:spot:SOL/USDT', symbol: 'SOL/USDT', base: 'SOL', quote: 'USDT', marketType: 'spot', last: 1, changePct: 0, high: null, low: null, bid: null, ask: null, baseVolume: null, quoteVolume: null, volumeUsd: 1, ts: 1 }] });
    await import('../../web/src/main.ts');
    await vi.waitFor(() => expect(chart.load).toHaveBeenCalled());
    expect($('shell').dataset.markets).toBe('closed');
    $('btn-markets').click();
    expect($('shell').dataset.markets).toBe('open');
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).settings.marketsOpen).toBe(true);
    await vi.waitFor(() => expect(document.querySelector('#mk-list [data-key]')).not.toBeNull());
    document.querySelector<HTMLElement>('#mk-list [data-key]')!.click();
    expect($('shell').dataset.markets).toBe('closed');
  });
});
