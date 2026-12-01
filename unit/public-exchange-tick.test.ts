import ccxt from 'ccxt';
import { describe, expect, it } from 'vitest';
import { PublicExchange } from '../../src/connector/public-exchange.ts';
import { silentLogger } from '../../src/logger.ts';

function make(fake: Record<string, unknown>): PublicExchange {
  const ex = { has: {}, options: {}, timeframes: {}, markets: {}, ...fake };
  return new PublicExchange({ exchangeId: 'binance', venue: 'binance', marketTypes: ['spot', 'swap'], builderFee: false, log: silentLogger, exchange: ex });
}

describe('PublicExchange.priceTick', () => {
  it('devolve precision.price em modo TICK_SIZE', () => {
    const e = make({ precisionMode: ccxt.TICK_SIZE, markets: { 'BTC/USDT': { precision: { price: 0.01 } } } });
    expect(e.priceTick('BTC/USDT')).toBe(0.01);
  });
  it('devolve null em modo DECIMAL_PLACES (o valor seria nº de casas, não um tick)', () => {
    const e = make({ precisionMode: ccxt.DECIMAL_PLACES, markets: { 'BTC/USDT': { precision: { price: 2 } } } });
    expect(e.priceTick('BTC/USDT')).toBeNull();
  });
  it('devolve null com mercado em falta, precisão 0 ou não numérica', () => {
    const e = make({ precisionMode: ccxt.TICK_SIZE, markets: { A: { precision: { price: 0 } }, B: { precision: {} } } });
    expect(e.priceTick('X')).toBeNull();
    expect(e.priceTick('A')).toBeNull();
    expect(e.priceTick('B')).toBeNull();
  });
});

describe('PublicExchange.amountStep (equivalente a syminfo.mincontract)', () => {
  it('devolve precision.amount em modo TICK_SIZE e null nos outros casos', () => {
    expect(make({ precisionMode: ccxt.TICK_SIZE, markets: { 'BTC/USDT': { precision: { amount: 0.00001 } } } }).amountStep('BTC/USDT')).toBe(0.00001);
    expect(make({ precisionMode: ccxt.DECIMAL_PLACES, markets: { 'BTC/USDT': { precision: { amount: 5 } } } }).amountStep('BTC/USDT')).toBeNull();
    const e = make({ precisionMode: ccxt.TICK_SIZE, markets: { A: { precision: { amount: 0 } }, B: { precision: {} } } });
    expect([e.amountStep('X'), e.amountStep('A'), e.amountStep('B')]).toEqual([null, null, null]);
  });
});
