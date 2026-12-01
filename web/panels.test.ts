import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeWebSocket, installFetch, installWebSocket, mountDom } from './helpers.ts';

type Panels = typeof import('../../web/src/panels.ts');
type State = typeof import('../../web/src/state.ts');
type Feed = typeof import('../../web/src/feed.ts');

const BTC = 'binance:spot:BTC/USDT';
const ETH = 'binance:spot:ETH/USDT';
const PERP = 'binance:swap:BTC/USDT:USDT';
const book = { t: 1, rt: 1_700_000_000_000, seq: 7, b: [[100, 1], [99, 2]], a: [[101, 1], [102, 3]], n: [] };

describe('painéis: livro, negócios, derivados', () => {
  let p: Panels; let st: State; let ws: FakeWebSocket;
  beforeEach(async () => {
    vi.resetModules();
    mountDom(); installWebSocket();
    installFetch(() => ({ categories: {}, notes: [], aggressorSideValidated: false }));
    st = await import('../../web/src/state.ts');
    p = await import('../../web/src/panels.ts');
    const { feed } = await import('../../web/src/feed.ts') as Feed;
    p.initPanels();
    feed.connect();
    ws = FakeWebSocket.last; ws.open();
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  const $ = (id: string) => document.getElementById(id)!;
  const bookMsg = (i: string, b = book) => ws.receive({ id: 'book', type: 'book', i, book: b });

  it('liquidações: o lado não depende só da cor (triângulo + texto para leitores de ecrã)', () => {
    st.sel.marketType = 'swap';
    p.bindInstrument(PERP); p.setTab('liq');
    ws.receive({ id: 'liq', type: 'liquidation', i: PERP, liquidation: { t: 1, p: 100, a: 1, q: 100, side: 'sell' } });
    ws.receive({ id: 'liq', type: 'liquidation', i: PERP, liquidation: { t: 2, p: 100, a: 1, q: 100, side: 'buy' } });
    const lis = [...$('liq-body').querySelectorAll('li')];
    expect(lis).toHaveLength(2);
    expect(lis[0]!.querySelector('.tri.buy')).not.toBeNull(); expect(lis[0]!.textContent).toMatch(/compra forçada/);
    expect(lis[1]!.querySelector('.tri.sell')).not.toBeNull(); expect(lis[1]!.textContent).toMatch(/venda forçada/);
  });

  it('subscreve livro (e negócios) para o instrumento e desenha níveis, ponto médio e spread', () => {
    p.bindInstrument(BTC);
    expect(ws.sent.filter((m) => m.op === 'subscribe').map((m) => [m.id, m.channel])).toEqual(expect.arrayContaining([['book', 'book'], ['tape', 'trades']]));
    bookMsg(BTC);
    expect($('book-body').querySelectorAll('.lvl.ask')).toHaveLength(2);
    expect($('book-body').querySelectorAll('.lvl.bid')).toHaveLength(2);
    expect($('book-body').textContent).toContain('100,50');
    expect($('book-body').textContent).toContain('spread 1,00');
    expect($('book-meta').textContent).toContain('seq 7');
  });

  it('o livro do ativo anterior que chega tarde nunca aparece no ativo novo', () => {
    p.bindInstrument(BTC);
    p.bindInstrument(ETH);
    bookMsg(BTC, { ...book, b: [[77_000, 1]], a: [[77_001, 1]] });
    expect($('book-body').querySelector('.lvl.ask')).toBeNull();
    bookMsg(ETH);
    expect($('book-body').textContent).toContain('100,50');
    expect($('book-body').textContent).not.toContain('77');
  });

  it('mensagens de erro do servidor são mostradas como texto, nunca como HTML', () => {
    p.bindInstrument(BTC);
    ws.receive({ id: 'book', type: 'error', message: '<img src=x onerror=alert(1)>' });
    expect($('book-body').querySelector('img')).toBeNull();
    expect($('book-body').textContent).toContain('Indisponível: <img src=x onerror=alert(1)>');
  });

  it('alternar para profundidade esconde a lista e desenha o gráfico SVG', () => {
    p.bindInstrument(BTC);
    bookMsg(BTC);
    document.querySelector<HTMLElement>('#book-mode [data-mode="depth"]')!.click();
    expect(($('book-body') as HTMLElement).hidden).toBe(true);
    expect(($('depth-body') as HTMLElement).hidden).toBe(false);
    expect($('depth-body').querySelector('svg path.d-bid')).not.toBeNull();
    expect($('depth-body').querySelector('svg path.d-ask')).not.toBeNull();
  });

  it('respeita o nº de níveis das definições', () => {
    st.settings.bookLevels = 1;
    p.bindInstrument(BTC);
    bookMsg(BTC);
    expect($('book-body').querySelectorAll('.lvl.ask')).toHaveLength(1);
    expect($('book-body').querySelectorAll('.lvl.bid')).toHaveLength(1);
  });

  it('negócios: o lado agressor só é mostrado quando a exchange o valida', () => {
    p.bindInstrument(BTC);
    ws.receive({ id: 'tape', type: 'subscribed', i: BTC, sideValidated: false });
    ws.receive({ id: 'tape', type: 'trades', i: BTC, trades: [{ t: 1, p: 100, a: 1, s: 'buy', id: '1' }] });
    expect($('tape-body').querySelector('.tri')).toBeNull();
    expect($('tape-body').querySelector('li')!.className).not.toMatch(/up|down/);
    expect($('tape-meta').textContent).toContain('não validado');
    ws.receive({ id: 'tape', type: 'subscribed', i: BTC, sideValidated: true });
    ws.receive({ id: 'tape', type: 'trades', i: BTC, trades: [{ t: 2, p: 101, a: 1, s: 'sell', id: '2' }] });
    expect($('tape-body').querySelector('.tri.sell')).not.toBeNull();
    expect($('tape-body').querySelector('li')!.className).toContain('down');
  });

  it('só guarda os 40 negócios mais recentes visíveis', () => {
    p.bindInstrument(BTC);
    ws.receive({ id: 'tape', type: 'subscribed', i: BTC, sideValidated: true });
    ws.receive({ id: 'tape', type: 'trades', i: BTC, trades: Array.from({ length: 100 }, (_, n) => ({ t: n, p: 100 + n, a: 1, s: 'buy', id: String(n) })) });
    expect($('tape-body').querySelectorAll('li')).toHaveLength(40);
  });

  it('em spot, os separadores de derivados ficam escondidos e pedir um deles volta aos negócios', () => {
    st.sel.marketType = 'spot';
    p.bindInstrument(BTC);
    expect(($('t-deriv') as HTMLElement).hidden).toBe(true);
    expect(($('t-liq') as HTMLElement).hidden).toBe(true);
    p.setTab('deriv');
    expect(st.ui.panelTab).toBe('tape');
    expect(($('tab-deriv') as HTMLElement).hidden).toBe(true);
    expect(($('tab-tape') as HTMLElement).hidden).toBe(false);
  });

  it('em perpétuos subscreve derivados e desenha mark, prémio, funding e fonte', () => {
    st.sel.marketType = 'swap';
    p.bindInstrument(PERP);
    expect(ws.sent.some((m) => m.id === 'deriv' && m.channel === 'derivatives')).toBe(true);
    p.setTab('deriv');
    ws.receive({ id: 'deriv', type: 'derivatives', i: PERP, data: { t: 1, oi: 1000, oiValue: 5e7, funding: 0.0001, nextFunding: null, mark: 101, index: 100, src: 'x', method: 'REST', notes: ['<b>nota</b>'] } });
    const t = $('deriv-body').textContent!;
    expect(t).toContain('+1,000%');
    expect(t).toContain('+0,0100%');
    expect($('deriv-body').querySelector('b')).toBeNull(); // nota escapada
    p.setTab('liq');
    expect(ws.sent.some((m) => m.id === 'liq' && m.channel === 'liquidations')).toBe(true);
  });

  it('campos que a exchange não fornece aparecem como "—" com explicação, nunca como 0', () => {
    st.sel.marketType = 'swap';
    p.bindInstrument(PERP);
    p.setTab('deriv');
    ws.receive({ id: 'deriv', type: 'derivatives', i: PERP, data: { t: 1, oi: null, oiValue: null, funding: null, nextFunding: null, mark: 50, index: null, src: 'x', method: 'WS', notes: [] } });
    expect($('deriv-body').querySelectorAll('.na').length).toBeGreaterThanOrEqual(4);
  });

  it('contagem decrescente do próximo funding', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_700_000_000_000);
    st.sel.marketType = 'swap';
    p.bindInstrument(PERP);
    ws.receive({ id: 'deriv', type: 'derivatives', i: PERP, data: { t: 1, oi: null, oiValue: null, funding: 0, nextFunding: 1_700_000_000_000 + 3_661_000, mark: 1, index: 1, src: '', method: '', notes: [] } });
    expect(p.fundingCountdown()).toBe('1h 01m 01s');
    vi.setSystemTime(1_700_000_000_000 + 4_000_000);
    expect(p.fundingCountdown()).toBe('a calcular…');
  });

  it('mudar de instrumento limpa o estado do anterior', () => {
    st.sel.marketType = 'swap';
    p.bindInstrument(PERP);
    ws.receive({ id: 'tape', type: 'subscribed', i: PERP, sideValidated: true });
    ws.receive({ id: 'tape', type: 'trades', i: PERP, trades: [{ t: 1, p: 1, a: 1, s: 'buy', id: '1' }, { t: 2, p: 1, a: 1, s: 'buy', id: '2' }] });
    ws.receive({ id: 'deriv', type: 'derivatives', i: PERP, data: { t: 1, oi: null, oiValue: null, funding: 0, nextFunding: null, mark: 1, index: 1, src: '', method: '', notes: [] } });
    expect(p.lastDeriv).not.toBeNull();
    p.bindInstrument(BTC);
    expect($('tape-body').children).toHaveLength(0);
    expect(p.lastDeriv).toBeNull();
    ws.receive({ id: 'tape', type: 'subscribed', i: BTC, sideValidated: true });
    ws.receive({ id: 'tape', type: 'trades', i: BTC, trades: [{ t: 3, p: 5, a: 1, s: 'sell', id: '3' }] });
    expect($('tape-body').children).toHaveLength(1); // sem restos dos negócios do instrumento anterior
  });
});
