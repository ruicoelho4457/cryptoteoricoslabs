// Auditoria da política "só leitura" (docs/SECURITY.md): falha se o código-fonte tocar em ordens, contas, fundos ou credenciais,
// ou se o CCXT for importado fora da fachada de leitura. Corre com `npm run audit:readonly` e no teste unitário.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN = [
  'createOrder', 'createOrders', 'createMarketOrder', 'createLimitOrder', 'createStopOrder', 'createPostOnlyOrder', 'createReduceOnlyOrder',
  'editOrder', 'cancelOrder', 'cancelOrders', 'cancelAllOrders', 'fetchBalance', 'fetchOpenOrders', 'fetchClosedOrders', 'fetchOrders', 'fetchMyTrades',
  'fetchPositions', 'fetchPosition', 'watchBalance', 'watchOrders', 'watchMyTrades', 'watchPositions',
  'withdraw', 'transfer', 'createDepositAddress', 'fetchDepositAddress', 'borrowMargin', 'repayMargin', 'setLeverage', 'setMarginMode', 'setPositionMode', 'addMargin', 'reduceMargin',
  'apiKey', 'secret', 'privateKey', 'walletAddress', 'signIn',
];
/** Único ficheiro que pode mencionar nomes de credenciais (para as RECUSAR). */
const CREDENTIAL_GUARD_FILE = ['src', 'connector', 'public-exchange.ts'].join(sep);
const CCXT_IMPORT_ALLOWED = new Set([
  ['src', 'connector', 'public-exchange.ts'].join(sep),
  ['src', 'connector', 'capabilities.ts'].join(sep),
]);

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export function auditReadOnly(rootDir) {
  const violations = [];
  for (const dir of ['src', 'web']) {
    let files = [];
    try { files = walk(join(rootDir, dir)).filter((f) => /\.(ts|js|mjs|cjs)$/.test(f)); } catch { continue; }
    for (const file of files) {
      const rel = relative(rootDir, file);
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, '');
        if (/from\s+['"]ccxt['"]|require\(\s*['"]ccxt['"]\s*\)|import\(\s*['"]ccxt/.test(code) && !CCXT_IMPORT_ALLOWED.has(rel)) {
          violations.push({ file: rel, line: i + 1, rule: 'ccxt só pode ser importado pela fachada de leitura', text: line.trim() });
        }
        for (const word of FORBIDDEN) {
          if (!new RegExp(`\\b${word}\\b`).test(code)) continue;
          const credential = ['apiKey', 'secret', 'privateKey', 'walletAddress'].includes(word);
          if (credential && rel === CREDENTIAL_GUARD_FILE && /CREDENTIAL_FIELDS|Credencial/.test(line)) continue;
          violations.push({ file: rel, line: i + 1, rule: `símbolo proibido: ${word}`, text: line.trim() });
        }
      });
    }
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const v = auditReadOnly(root);
  if (v.length) {
    for (const x of v) console.error(`${x.file}:${x.line}  ${x.rule}\n    ${x.text}`);
    console.error(`\nAuditoria FALHOU: ${v.length} violação(ões).`);
    process.exit(1);
  }
  console.log('Auditoria só-leitura OK (sem ordens, contas, fundos ou credenciais; ccxt confinado à fachada).');
}
