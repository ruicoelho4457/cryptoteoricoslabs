import { describe, expect, it } from 'vitest';
import { filterTickerRows, quoteSummary, type TickerRow } from '../../src/market-data-service.ts';

const r = (base: string, quote: string, volumeUsd: number | null, over: Partial<TickerRow> = {}): TickerRow => ({
  key: `x:spot:${base}/${quote}`, symbol: `${base}/${quote}`, base, quote, marketType: 'spot', last: 1, changePct: 0, high: null, low: null, bid: null, ask: null,
  baseVolume: null, quoteVolume: null, volumeUsd, ts: 1, ...over,
});
const rows = [r('NEAR', 'USDT', 5), r('NEAR', 'USDC', 2), r('BTC', 'USDT', 100), r('BTC', 'USDC', 50), r('ETH', 'BTC', 30), r('USDC', 'USDT', 9e9), r('SOL', 'EUR', 1)];

describe('filtro por moeda de cotação', () => {
  it('resume as cotações com contagem sobre todos os mercados: as habituais primeiro, o resto por nº de mercados', () => {
    expect(quoteSummary(rows)).toEqual([{ quote: 'USDT', count: 3 }, { quote: 'USDC', count: 2 }, { quote: 'EUR', count: 1 }, { quote: 'BTC', count: 1 }]);
    const exotic = [r('A', 'TRY', 1), r('B', 'TRY', 1), r('C', 'IDR', 1), r('D', 'USDT', 1)];
    expect(quoteSummary(exotic).map((x) => x.quote)).toEqual(['USDT', 'TRY', 'IDR']);
  });
  it('filtra pela cotação exata, sem diferenciar maiúsculas, e mantém a ordenação por volume', () => {
    expect(filterTickerRows(rows, { quote: 'usdt' }).map((x) => x.symbol)).toEqual(['BTC/USDT', 'NEAR/USDT', 'USDC/USDT']); // stable/stable no fim
    expect(filterTickerRows(rows, { quote: 'USDC' }).map((x) => x.symbol)).toEqual(['BTC/USDC', 'NEAR/USDC']);
  });
  it('não confunde cotação com base (BTC como cotação ≠ BTC como base)', () => {
    expect(filterTickerRows(rows, { quote: 'BTC' }).map((x) => x.symbol)).toEqual(['ETH/BTC']);
  });
  it('combina com a pesquisa por texto', () => {
    expect(filterTickerRows(rows, { quote: 'USDC', q: 'near' }).map((x) => x.symbol)).toEqual(['NEAR/USDC']);
    expect(filterTickerRows(rows, { quote: 'EUR', q: 'near' })).toEqual([]);
  });
  it('sem filtro devolve tudo e não altera o array original', () => {
    const copy = [...rows];
    expect(filterTickerRows(rows, {})).toHaveLength(rows.length);
    expect(rows).toEqual(copy);
  });
});
