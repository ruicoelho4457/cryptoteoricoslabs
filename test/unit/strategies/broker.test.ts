import { describe, expect, it } from 'vitest';
import { Broker, type BrokerBar } from '../../../src/strategies/broker.ts';

const bar = (t: number, o: number, h: number, l: number, c: number): BrokerBar => ({ t, o, h, l, c });
const mk = () => new Broker({ initialCapital: 10000, commissionPct: 0.8, slippage: 0.02, tick: 0.01 });

describe('Broker · emulador de ordens do TradingView (histórico, ordens ao fecho executam na abertura seguinte)', () => {
  it('compra ao open + derrapagem, comissão de 0,80 %, e o stop NÃO vale na vela de entrada', () => {
    const b = mk();
    b.placeEntry(1, 'BUY', '{"a":1}');
    const f = b.processBar(bar(1, 100, 105, 99, 104));
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ kind: 'entry', price: 100.02, qty: 1, comment: 'BUY' });
    expect(f[0]!.commission).toBeCloseTo(100.02 * 0.008, 12);
    expect(b.positionSize).toBe(1); expect(b.avgPrice).toBe(100.02);
    expect(b.equity(104)).toBeCloseTo(10000 + (104 - 100.02) - 100.02 * 0.008, 9);
  });
  it('stop intrabar: executa ao preço do stop − derrapagem; lucro líquido de ambas as comissões', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); b.processBar(bar(1, 100, 105, 99, 104));
    b.placeExit(98, 'STOP', '{"s":1}');
    const f = b.processBar(bar(2, 101, 102, 97, 100));
    expect(f).toHaveLength(1); expect(f[0]).toMatchObject({ kind: 'exit', price: 97.98, comment: 'STOP' });
    expect(b.positionSize).toBe(0);
    const t = b.trades[0]!;
    expect(t.net).toBeCloseTo((97.98 - 100.02) - 100.02 * 0.008 - 97.98 * 0.008, 9);
    expect(b.netProfit).toBeCloseTo(t.net, 12); expect(t.entryT).toBe(1); expect(t.exitT).toBe(2);
    expect(b.equity(100)).toBeCloseTo(10000 + t.net, 9);
  });
  it('gap abaixo do stop: executa ao open − derrapagem (e não ao stop)', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); b.processBar(bar(1, 100, 101, 99, 100));
    b.placeExit(98, 'STOP', ''); const f = b.processBar(bar(2, 95, 96, 94, 95));
    expect(f[0]!.price).toBeCloseTo(94.98, 12);
  });
  it('stop acima do open (breakeven acima do mercado): executa logo ao open − derrapagem', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); b.processBar(bar(1, 100, 101, 99, 100));
    b.placeExit(102, 'STOP', ''); const f = b.processBar(bar(2, 101, 103, 100.5, 102));
    expect(f[0]!.price).toBeCloseTo(100.98, 12);
  });
  it('stop não tocado (mínimo acima do stop): nada acontece', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); b.processBar(bar(1, 100, 101, 99, 100));
    b.placeExit(98, 'STOP', ''); expect(b.processBar(bar(2, 100, 101, 98.5, 100))).toHaveLength(0); expect(b.positionSize).toBe(1);
  });
  it('mínimo exatamente igual ao stop toca (low <= stop)', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); b.processBar(bar(1, 100, 101, 99, 100));
    b.placeExit(98, 'STOP', ''); expect(b.processBar(bar(2, 100, 101, 98, 100))[0]!.price).toBeCloseTo(97.98, 12);
  });
  it('strategy.close executa ao open − derrapagem e anula o stop pendente (mesmo com gap)', () => {
    const b = mk(); b.placeEntry(2, 'BUY', ''); b.processBar(bar(1, 100, 101, 99, 100));
    b.placeExit(98, 'STOP', ''); b.placeClose('SELL', '{"c":1}');
    const f = b.processBar(bar(2, 95, 96, 94, 95));
    expect(f).toHaveLength(1); expect(f[0]).toMatchObject({ comment: 'SELL' }); expect(f[0]!.price).toBeCloseTo(94.98, 12);
    expect(b.trades[0]!.exitComment).toBe('SELL'); expect(b.hasStop).toBe(false);
  });
  it('sem posição, strategy.close e stop pendentes não fazem nada; entrada pendente com posição aberta é ignorada (pyramiding 0)', () => {
    const b = mk(); b.placeClose('SELL', ''); expect(b.processBar(bar(1, 100, 101, 99, 100))).toHaveLength(0);
    b.placeEntry(1, 'BUY', ''); b.processBar(bar(2, 100, 101, 99, 100)); b.placeEntry(1, 'BUY', '');
    expect(b.processBar(bar(3, 100, 101, 99, 100))).toHaveLength(0); expect(b.positionSize).toBe(1);
  });
  it('entrada recusada quando o custo excede os fundos (margem 100 %)', () => {
    const b = mk(); b.placeEntry(200, 'BUY', ''); const f = b.processBar(bar(1, 100, 101, 99, 100));
    expect(f).toHaveLength(0); expect(b.positionSize).toBe(0); expect(b.rejected).toBe(1);
  });
  it('estado de saída: o stop é limpo quando a posição fecha, e as ordens são só para a vela seguinte', () => {
    const b = mk(); b.placeEntry(1, 'BUY', ''); expect(b.hasPendingEntry).toBe(true);
    b.processBar(bar(1, 100, 101, 99, 100)); expect(b.hasPendingEntry).toBe(false);
    b.placeExit(98, 'STOP', ''); b.processBar(bar(2, 100, 101, 97, 100)); expect(b.hasStop).toBe(false);
  });
});

describe('Broker · arredondamento do preço do stop (medido contra o TradingView)', () => {
  it('o stop arredonda-se para BAIXO ao tick e a derrapagem aplica-se depois: 51720,6969 → 51720,69 → 51720,67', () => {
    const b = mk(); b.placeEntry(0.1, 'BUY', ''); b.processBar(bar(1, 68249.9, 69000, 67000, 68000)); expect(b.positionSize).toBe(0.1);
    b.placeExit(51720.696881, 'STOP', ''); expect(b.stopPrice).toBe(51720.69);
    const f = b.processBar(bar(2, 58161, 58500, 49000, 50000));
    expect(f[0]!.price).toBe(51720.67);
  });
  it('um preço já no tick não muda (sem ruído de vírgula flutuante)', () => {
    const b = mk(); b.placeExit(98.07, 'STOP', ''); expect(b.stopPrice).toBe(98.07); b.placeExit(0.29, 'STOP', ''); expect(b.stopPrice).toBe(0.29);
  });
});
