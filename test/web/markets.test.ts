import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TickerRowDto } from '../../web/src/api.ts';
import { deferred, HttpErr, installFetch, mountDom, tick } from './helpers.ts';

const row = (base: string, over: Partial<TickerRowDto> = {}): TickerRowDto => ({
  key: `binance:spot:${base}/USDT`, symbol: `${base}/USDT`, base, quote: 'USDT', marketType: 'spot', last: 10, changePct: 1, high: 11, low: 9,
  bid: 9.9, ask: 10.1, baseVolume: 100, quoteVolume: 1000, volumeUsd: 1000, ts: 1, ...over,
});

type Markets = typeof import('../../web/src/markets.ts');
type State = typeof import('../../web/src/state.ts');

describe('painel de mercados', () => {
  let m: Markets;
  let st: State;
  let onSelect: ReturnType<typeof vi.fn>;
  let calls: string[];
  let body: () => unknown;

  beforeEach(async () => {
    vi.resetModules();
    mountDom();
    body = () => ({ rows: [], total: 0 });
    calls = installFetch(() => body());
    m = await import('../../web/src/markets.ts');
    st = await import('../../web/src/state.ts');
    onSelect = vi.fn();
    m.initMarkets(onSelect as (k: string) => void);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const list = () => document.getElementById('mk-list')!;
  const keys = () => [...list().querySelectorAll<HTMLElement>('[data-key]')].map((r) => r.dataset.key);

  it('ordena por volume (maior primeiro) e muda a ordem ao clicar no cabeçalho', async () => {
    body = () => ({ rows: [row('SMALL', { volumeUsd: 5 }), row('BIG', { volumeUsd: 9e9 }), row('MID', { volumeUsd: 1e6 })], total: 3 });
    await m.refresh(true);
    expect(keys()).toEqual(['binance:spot:BIG/USDT', 'binance:spot:MID/USDT', 'binance:spot:SMALL/USDT']);
    document.querySelector<HTMLElement>('#mk-head [data-sort="name"]')!.click();
    expect(keys()).toEqual(['binance:spot:BIG/USDT', 'binance:spot:MID/USDT', 'binance:spot:SMALL/USDT'].sort());
    expect(document.querySelector('#mk-head [data-sort="name"]')!.getAttribute('aria-sort')).toBe('ascending');
    document.querySelector<HTMLElement>('#mk-head [data-sort="name"]')!.click();
    expect(document.querySelector('#mk-head [data-sort="name"]')!.getAttribute('aria-sort')).toBe('descending');
  });

  it('mostra o total e quantos estão a ser mostrados', async () => {
    body = () => ({ rows: [row('A')], total: 1500 });
    await m.refresh(true);
    expect(document.getElementById('mk-count')!.textContent).toContain('1500');
    expect(document.getElementById('mk-count')!.textContent).toContain('1 mostrados');
  });

  it('não injeta HTML vindo da exchange (símbolo malicioso)', async () => {
    body = () => ({ rows: [row('<img src=x onerror=alert(1)>', { key: 'binance:spot:"><script>x</script>' })], total: 1 });
    await m.refresh(true);
    expect(list().querySelector('img')).toBeNull();
    expect(list().querySelector('script')).toBeNull();
    expect(list().textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('clicar na linha seleciona; clicar na estrela só alterna o favorito', async () => {
    body = () => ({ rows: [row('SOL')], total: 1 });
    await m.refresh(true);
    list().querySelector<HTMLElement>('[data-key]')!.click();
    expect(onSelect).toHaveBeenCalledWith('binance:spot:SOL/USDT');
    onSelect.mockClear();
    list().querySelector<HTMLElement>('[data-fav]')!.click();
    expect(onSelect).not.toHaveBeenCalled();
    expect(st.favs.has('binance:spot:SOL/USDT')).toBe(true);
    expect(JSON.parse(localStorage.getItem('ctl.ui.v2')!).favs).toContain('binance:spot:SOL/USDT');
    expect(list().querySelector('[data-fav]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('teclado: Enter seleciona e as setas movem o foco', async () => {
    body = () => ({ rows: [row('A', { volumeUsd: 3 }), row('B', { volumeUsd: 2 })], total: 2 });
    await m.refresh(true);
    const [a, b] = [...list().querySelectorAll<HTMLElement>('[data-key]')];
    a!.focus();
    a!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(b);
    b!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(onSelect).toHaveBeenCalledWith('binance:spot:B/USDT');
  });

  it('descarta a resposta atrasada de um pedido anterior (não sobrepõe a mais recente)', async () => {
    const first = deferred<unknown>(); const second = deferred<unknown>();
    const queue = [first, second];
    calls = installFetch(() => queue.shift()!.promise);
    const p1 = m.refresh(true); const p2 = m.refresh(true);
    second.resolve({ rows: [row('NOVO')], total: 1 });
    await p2;
    first.resolve({ rows: [row('VELHO')], total: 1 });
    await p1;
    expect(keys()).toEqual(['binance:spot:NOVO/USDT']);
  });

  it('assinala a subida e a descida do preço entre duas atualizações', async () => {
    body = () => ({ rows: [row('UP', { last: 10 }), row('DN', { last: 10 })], total: 2 });
    await m.refresh(true);
    body = () => ({ rows: [row('UP', { last: 11 }), row('DN', { last: 9 })], total: 2 });
    await m.refresh(false);
    const num = (base: string) => list().querySelector(`[data-key="binance:spot:${base}/USDT"] .num`)!;
    expect(num('UP').classList.contains('flash-up')).toBe(true);
    expect(num('DN').classList.contains('flash-down')).toBe(true);
  });

  it('mostra o erro quando a API falha e uma mensagem quando não há resultados', async () => {
    body = () => { throw new HttpErr(502, 'exchange em baixo'); };
    await m.refresh(true);
    expect(list().textContent).toContain('exchange em baixo');
    body = () => ({ rows: [], total: 0 });
    await m.refresh(true);
    expect(list().textContent).toContain('Nenhum mercado encontrado');
  });

  it('a pesquisa espera 220 ms e envia o termo codificado', async () => {
    vi.useFakeTimers();
    const input = document.getElementById('mk-search') as HTMLInputElement;
    input.value = 'S&L ';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const before = calls.length;
    vi.advanceTimersByTime(219);
    expect(calls.length).toBe(before);
    vi.advanceTimersByTime(2);
    expect(calls.at(-1)).toContain('q=S%26L');
  });

  it('desativa os tipos de mercado que a exchange não tem', () => {
    m.setMarketCounts({ spot: 10, swap: 0, future: 0 });
    const dis = (t: string) => document.querySelector<HTMLButtonElement>(`#mk-types [data-type="${t}"]`)!.disabled;
    expect([dis('spot'), dis('swap'), dis('future')]).toEqual([false, true, true]);
  });

  it('favoritos: filtra só os da exchange atual e explica quando não há nenhum', async () => {
    document.getElementById('mk-fav')!.click();
    await tick(5);
    expect(list().textContent).toContain('Ainda não tens favoritos');
    st.favs.add('binance:swap:BTC/USDT:USDT'); st.favs.add('kraken:spot:BTC/USD');
    body = () => ({ rows: [row('BTC', { key: 'binance:swap:BTC/USDT:USDT', marketType: 'swap' })], total: 1 });
    await m.refresh(true);
    const fav = calls.filter((c) => c.includes('keys='));
    expect(fav).toHaveLength(1);
    expect(decodeURIComponent(fav[0]!)).toContain('keys=binance:swap:BTC/USDT:USDT');
    expect(fav[0]).not.toContain('kraken');
    expect(list().querySelector('.sym small')?.textContent).toBe('Perp');
  });

  it('filtro por moeda de cotação: chips vindos da API, pedido com &quote= e reposição ao mudar de mercado', async () => {
    const quotes = [{ quote: 'USDT', count: 700 }, { quote: 'USDC', count: 90 }];
    body = () => ({ rows: [row('A')], total: 1, quotes });
    await m.refresh(true);
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>('#mk-quotes button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]);
    expect(chips()).toEqual([['Todas', 'true'], ['USDT', 'false'], ['USDC', 'false']]);
    expect((document.getElementById('mk-quotes') as HTMLElement).hidden).toBe(false);
    document.querySelector<HTMLElement>('#mk-quotes [data-quote="USDC"]')!.click();
    await tick(5);
    expect(calls.at(-1)).toContain('quote=USDC');
    expect(chips()[2]).toEqual(['USDC', 'true']);
    st.sel.marketType = 'swap'; // outro tipo de mercado: a escolha deixa de valer
    await m.refresh(true);
    expect(calls.at(-1)).not.toContain('quote=');
    expect(chips()[0]).toEqual(['Todas', 'true']);
  });

  it('esconde os chips quando só há uma moeda de cotação', async () => {
    body = () => ({ rows: [row('A')], total: 1, quotes: [{ quote: 'USD', count: 300 }] });
    await m.refresh(true);
    expect((document.getElementById('mk-quotes') as HTMLElement).hidden).toBe(true);
  });

  it('nome longo: a linha traz o símbolo completo no title', async () => {
    body = () => ({ rows: [row('1000SATS')], total: 1 });
    await m.refresh(true);
    expect(list().querySelector('.mrow')!.getAttribute('title')).toBe('1000SATS/USDT');
  });
});
