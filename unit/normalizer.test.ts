import { describe, expect, it } from 'vitest';
import { normalizeLiquidation, normalizeMarket, normalizeOhlcv, normalizeTrade, tradeDedupKey } from '../../src/normalizer/normalizer.ts';
import { instrumentKey, parseInstrumentKey } from '../../src/contracts/index.ts';

const ctx = { exchange: 'binance', instrumentKey: 'binance:spot:BTC/USDT', timeframe: '1m', origin: 'rest' as const, method: 'fetchOHLCV' };

describe('instrumentos', () => {
  it('distingue spot de perpétuo linear com o mesmo ativo', () => {
    const spot = normalizeMarket('binance', { id: 'BTCUSDT', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT', type: 'spot', spot: true, active: true });
    const perp = normalizeMarket('binance', { id: 'BTCUSDT', symbol: 'BTC/USDT:USDT', base: 'BTC', quote: 'USDT', settle: 'USDT', type: 'swap', swap: true, linear: true, inverse: false, active: true, contractSize: 1 });
    expect(spot!.key).toBe('binance:spot:BTC/USDT');
    expect(perp!.key).toBe('binance:swap:BTC/USDT:USDT');
    expect(spot!.key).not.toBe(perp!.key);
    expect(perp!.contractType).toBe('linear');
    expect(perp!.settle).toBe('USDT');
  });
  it('classifica inverso e só declara a unidade do volume onde foi medida', () => {
    const inv = normalizeMarket('binance', { id: 'BTCUSD_PERP', symbol: 'BTC/USD:BTC', base: 'BTC', quote: 'USD', settle: 'BTC', type: 'swap', swap: true, linear: false, inverse: true });
    expect(inv!.contractType).toBe('inverse');
    expect(inv!.volumeUnit).toBe('base'); // medido: 3119 contratos na API crua → 4,0132 BTC no CCXT
    const okxSwap = normalizeMarket('okx', { id: 'BTC-USDT-SWAP', symbol: 'BTC/USDT:USDT', base: 'BTC', quote: 'USDT', settle: 'USDT', type: 'swap', swap: true, linear: true, contractSize: 0.01 });
    expect(okxSwap!.volumeUnit).toBe('base'); // medido: 4104,54 contratos → 41,0454 BTC
    const okxFuture = normalizeMarket('okx', { id: 'BTC-USDT-261225', symbol: 'BTC/USDT:USDT-261225', base: 'BTC', quote: 'USDT', settle: 'USDT', type: 'future', future: true, linear: true });
    expect(okxFuture!.volumeUnit).toBe('unknown'); // não medido: não se assume
    const unknownExchange = normalizeMarket('gemini', { id: 'x', symbol: 'BTC/USD', base: 'BTC', quote: 'USD', type: 'spot', spot: true });
    expect(unknownExchange!.volumeUnit).toBe('unknown');
  });
  it('ignora tipos desconhecidos', () => {
    expect(normalizeMarket('binance', { id: 'x', symbol: 'X', base: 'X', quote: 'Y', type: 'margin' })).toBeNull();
  });
  it('chave de instrumento faz round-trip (símbolos com ":" e "/")', () => {
    const k = instrumentKey('binance', 'future', 'BTC/USDT:USDT-261225');
    expect(parseInstrumentKey(k)).toEqual({ exchange: 'binance', marketType: 'future', symbol: 'BTC/USDT:USDT-261225' });
    expect(parseInstrumentKey('lixo')).toBeNull();
  });
});

describe('normalizeOhlcv', () => {
  const T = Date.UTC(2026, 0, 1, 0, 0);
  it('marca fechadas todas menos a última em formação', () => {
    const now = T + 2 * 60_000 + 30_000;
    const out = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10], [T + 60_000, 1.5, 2, 1, 1.2, 5], [T + 120_000, 1.2, 1.3, 1.1, 1.25, 1]], { ...ctx, receivedTs: now });
    expect(out.map((c) => c.state)).toEqual(['closed', 'closed', 'forming']);
    expect(out[0]!.reconciled).toBe(true); // fechada por REST
    expect(out[2]!.reconciled).toBe(false);
  });
  it('vela fechada lida por REST mas ainda "a assentar" não é confirmada (só passados 30 s do fecho)', () => {
    const fresh = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10]], { ...ctx, receivedTs: T + 60_000 + 5_000 });
    expect([fresh[0]!.state, fresh[0]!.reconciled]).toEqual(['closed', false]);
    const settled = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10]], { ...ctx, receivedTs: T + 60_000 + 31_000 });
    expect(settled[0]!.reconciled).toBe(true);
  });
  it('a última é fechada se o período já terminou', () => {
    const out = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10]], { ...ctx, receivedTs: T + 60_000 });
    expect(out[0]!.state).toBe('closed');
  });
  it('velas WebSocket nunca nascem reconciliadas', () => {
    const out = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10]], { ...ctx, origin: 'websocket', method: 'watchOHLCV', receivedTs: T + 120_000 });
    expect(out[0]!.state).toBe('closed');
    expect(out[0]!.reconciled).toBe(false);
  });
  it('descarta linhas inválidas sem inventar valores', () => {
    const out = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10], [T + 60_000, NaN, 2, 1, 1, 1], [T + 120_000, 1, 2, 1, 1] as unknown as number[], null], { ...ctx, receivedTs: T });
    expect(out).toHaveLength(1);
  });
  it('assinala OHLC incoerente em vez de corrigir', () => {
    const out = normalizeOhlcv([[T, 1, 0.9, 0.5, 1.5, 10]], { ...ctx, receivedTs: T });
    expect(out[0]!.quality.notes).toContain('ohlc-inconsistent');
    expect(out[0]!.high).toBe(0.9);
  });
  it('preserva metadados de qualidade e origem', () => {
    const out = normalizeOhlcv([[T, 1, 2, 0.5, 1.5, 10]], { ...ctx, receivedTs: T, recovered: true });
    expect(out[0]!.quality).toMatchObject({ method: 'fetchOHLCV', recovered: true });
    expect(out[0]!.origin).toBe('rest');
  });
});

describe('normalizeTrade', () => {
  const base = { exchange: 'binance', instrumentKey: 'binance:spot:BTC/USDT', origin: 'websocket' as const, method: 'watchTrades', receivedTs: 1000 };
  it('mantém id, lado agressor validado e dedupKey por id', () => {
    const t = normalizeTrade({ id: '42', timestamp: 999, price: 10, amount: 0.5, side: 'buy' }, base)!;
    expect(t.tradeId).toBe('42');
    expect(t.side).toBe('buy');
    expect(t.dedupKey).toBe('binance:spot:BTC/USDT#42');
  });
  it('omite o lado quando a exchange não está validada', () => {
    const t = normalizeTrade({ id: '1', timestamp: 1, price: 1, amount: 1, side: 'sell' }, { ...base, exchange: 'kraken' })!;
    expect(t.side).toBeUndefined();
  });
  it('sem id usa hash estável do conteúdo', () => {
    const a = tradeDedupKey('k', { timestamp: 1, price: 2, amount: 3, side: 'buy' });
    const b = tradeDedupKey('k', { timestamp: 1, price: 2, amount: 3, side: 'buy' });
    const c = tradeDedupKey('k', { timestamp: 1, price: 2, amount: 3.1, side: 'buy' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
  it('rejeita transações incompletas e só guarda raw se pedido', () => {
    expect(normalizeTrade({ id: '1', price: 1, amount: 1 }, base)).toBeNull();
    const withRaw = normalizeTrade({ id: '1', timestamp: 1, price: 1, amount: 1, info: { a: 1 } }, { ...base, keepRaw: true })!;
    const noRaw = normalizeTrade({ id: '1', timestamp: 1, price: 1, amount: 1, info: { a: 1 } }, base)!;
    expect(withRaw.raw).toEqual({ a: 1 });
    expect(noRaw.raw).toBeUndefined();
  });
});

describe('normalizeLiquidation', () => {
  const linear = (exchange: string, contractSize?: number) => ({ exchange, contractType: 'linear', contractSize });
  it('Binance e OKX: o lado da ordem é o que a exchange envia; Bybit (lado da posição) é invertido — mesma direção em todas', () => {
    // Medido ao vivo: mesma descida de preço => posição longa liquidada => ordem de venda.
    const bin = normalizeLiquidation({ timestamp: 1, price: 2, baseValue: 10, quoteValue: 20, side: 'sell' }, linear('binance'));
    const okx = normalizeLiquidation({ timestamp: 1, price: 2, contracts: 10, side: 'sell' }, linear('okx', 1));
    const byb = normalizeLiquidation({ timestamp: 1, price: 2, baseValue: 10, quoteValue: 20, side: 'buy' }, linear('bybit'));
    expect([bin?.orderSide, okx?.orderSide, byb?.orderSide]).toEqual(['sell', 'sell', 'sell']);
    expect(normalizeLiquidation({ timestamp: 1, price: 2, baseValue: 1, side: 'sell' }, linear('bybit'))?.orderSide).toBe('buy');
  });
  it('OKX: contratos × tamanho do contrato; nocional = quantidade base × preço', () => {
    const n = normalizeLiquidation({ timestamp: 1, price: 50, contracts: 3, side: 'buy' }, linear('okx', 10))!;
    expect(n.amount).toBe(30); expect(n.quoteValue).toBe(1500); expect(n.orderSide).toBe('buy');
  });
  it('contratos inversos: valor em USD = contratos × tamanho do contrato', () => {
    const n = normalizeLiquidation({ timestamp: 1, price: 100, contracts: 5, side: 'sell' }, { exchange: 'okx', contractType: 'inverse', contractSize: 100 })!;
    expect(n.quoteValue).toBe(500); expect(n.amount).toBe(5);
  });
  it('rejeita o que é incompleto ou inválido e nunca inventa lado', () => {
    expect(normalizeLiquidation({ timestamp: 1, price: 0, baseValue: 1 }, linear('binance'))).toBeNull();
    expect(normalizeLiquidation({ price: 1, baseValue: 1 }, linear('binance'))).toBeNull();
    expect(normalizeLiquidation({ timestamp: 1, price: 1 }, linear('binance'))).toBeNull();
    expect(normalizeLiquidation({ timestamp: 1, price: 1, baseValue: 1, side: 'x' }, linear('binance'))?.orderSide).toBeUndefined();
  });
});

describe('normalizeTrade — fantasmas e unidade da quantidade (auditoria 2026-11-08)', () => {
  const ctx = { exchange: 'binance', instrumentKey: 'k', origin: 'websocket' as const, method: 'watchTrades', receivedTs: 1 };
  it('negociações «fantasma» (preço 0 e/ou quantidade 0) e valores negativos nunca chegam ao utilizador', () => {
    for (const t of [{ price: 0, amount: 0 }, { price: 100, amount: 0 }, { price: 0, amount: 1 }, { price: 100, amount: -1 }, { price: -5, amount: 1 }]) {
      expect(normalizeTrade({ id: '1', timestamp: 1, ...t }, ctx), JSON.stringify(t)).toBeNull();
    }
  });
  it('OKX derivados lineares: a quantidade do CCXT são CONTRATOS → × tamanho do contrato em moeda base', () => {
    const t = normalizeTrade({ id: '1', timestamp: 1, price: 76_000, amount: 300, side: 'buy' }, { ...ctx, exchange: 'okx', unit: { marketType: 'swap', contractType: 'linear', contractSize: 0.01 } })!;
    expect(t.amount).toBeCloseTo(3, 12);
  });
  it('KuCoin futuros: a quantidade do CCXT são contratos (parseContractTrade) → × tamanho do contrato (BTC 0,001; ADA 10)', () => {
    const u = (contractSize?: number) => ({ marketType: 'swap', contractType: 'linear', contractSize });
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 76_000, amount: 39 }, { ...ctx, exchange: 'kucoin', unit: u(0.001) })!.amount).toBeCloseTo(0.039, 12);
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 0.5, amount: 7 }, { ...ctx, exchange: 'kucoin', unit: u(10) })!.amount).toBeCloseTo(70, 12);
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, exchange: 'kucoin', unit: u(undefined) })).toBeNull();
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, exchange: 'kucoin', unit: { marketType: 'spot', contractType: 'spot' } })!.amount).toBe(2); // spot não
  });
  it('contratos inversos: contratos × tamanho (USD) ÷ preço = moeda base', () => {
    const t = normalizeTrade({ id: '1', timestamp: 1, price: 50_000, amount: 50 }, { ...ctx, unit: { marketType: 'swap', contractType: 'inverse', contractSize: 100 } })!;
    expect(t.amount).toBeCloseTo(0.1, 12);
  });
  it('spot e lineares da Binance/Bybit já vêm em moeda base: não se converte', () => {
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, unit: { marketType: 'swap', contractType: 'linear', contractSize: 1 } })!.amount).toBe(2);
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, exchange: 'okx', unit: { marketType: 'spot', contractType: 'spot' } })!.amount).toBe(2);
  });
  it('unidade desconhecida (OKX derivados ou inverso sem tamanho de contrato): a transação não se publica como se fosse base', () => {
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, exchange: 'okx', unit: { marketType: 'swap', contractType: 'linear' } })).toBeNull();
    expect(normalizeTrade({ id: '1', timestamp: 1, price: 100, amount: 2 }, { ...ctx, unit: { marketType: 'swap', contractType: 'inverse', contractSize: 0 } })).toBeNull();
  });
});
