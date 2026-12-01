import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PublicExchange } from '../../src/connector/public-exchange.ts';
import { silentLogger } from '../../src/logger.ts';
// @ts-expect-error módulo .mjs sem tipos
import { auditReadOnly } from '../../scripts/audit-readonly.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('política só-leitura (docs/SECURITY.md)', () => {
  it('o código-fonte não contém ordens, contas, fundos ou credenciais e o ccxt está confinado à fachada', () => {
    expect(auditReadOnly(root)).toEqual([]);
  });
  it('a auditoria deteta violações (teste negativo)', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ctl-audit-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'x.ts'), "import ccxt from 'ccxt';\nawait ex.createOrder('BTC/USDT','market','buy',1);\nconst k = cfg.apiKey;\n");
      const v = auditReadOnly(dir) as Array<{ rule: string }>;
      expect(v.map((x) => x.rule)).toEqual(expect.arrayContaining(['ccxt só pode ser importado pela fachada de leitura', 'símbolo proibido: createOrder', 'símbolo proibido: apiKey']));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('a auditoria também apanha import() dinâmico do ccxt e ficheiros .js/.mjs/.cjs', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'ctl-audit-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'a.ts'), "const c = await import('ccxt');\n");
      writeFileSync(join(dir, 'src', 'b.mjs'), "export const w = ex.withdraw;\n");
      const v = auditReadOnly(dir) as Array<{ file: string; rule: string }>;
      expect(v.map((x) => `${x.file}:${x.rule}`)).toEqual(expect.arrayContaining(['src/a.ts:ccxt só pode ser importado pela fachada de leitura', 'src/b.mjs:símbolo proibido: withdraw']));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('a fachada não expõe a instância CCXT nem métodos de conta/ordens', () => {
    const ex = new PublicExchange({ exchangeId: 'binance', venue: 'binance', marketTypes: ['spot'], builderFee: false, log: silentLogger });
    const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(ex));
    for (const bad of ['createOrder', 'withdraw', 'transfer', 'fetchBalance', 'cancelOrder', 'ex']) expect(surface).not.toContain(bad);
    expect(Object.keys(ex)).not.toContain('apiKey');
  });
  it('builderFee=false é aplicado nas exchanges que declaram a opção (Hyperliquid) e ignorado nas restantes', () => {
    const hl = new PublicExchange({ exchangeId: 'hyperliquid', venue: 'hyperliquid', marketTypes: ['spot'], builderFee: false, log: silentLogger });
    expect(hl.builderFeeOptionPresent).toBe(true);
    expect(hl.builderFeeValue).toBe(false);
    const hlDefault = new PublicExchange({ exchangeId: 'hyperliquid', venue: 'hyperliquid', marketTypes: ['spot'], builderFee: true, log: silentLogger });
    expect(hlDefault.builderFeeValue).toBe(true);
    const bn = new PublicExchange({ exchangeId: 'binance', venue: 'binance', marketTypes: ['spot'], builderFee: false, log: silentLogger });
    expect(bn.builderFeeOptionPresent).toBe(false);
  });
  it('recusa exchanges desconhecidas', () => {
    expect(() => new PublicExchange({ exchangeId: 'nao-existe', venue: 'nao-existe', marketTypes: ['spot'], builderFee: false, log: silentLogger })).toThrow();
  });
});
