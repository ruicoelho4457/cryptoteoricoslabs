import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'web');
await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'fonts'), { recursive: true });
await build({
  entryPoints: [join(root, 'web', 'src', 'main.ts')],
  outfile: join(out, 'app.js'),
  bundle: true, format: 'esm', target: 'es2022', sourcemap: true, minify: true, legalComments: 'linked',
});
// Worker isolado dos scripts do utilizador (ver web/src/script-worker.ts)
await build({
  entryPoints: [join(root, 'web', 'src', 'script-worker.ts')],
  outfile: join(out, 'script-worker.js'),
  bundle: true, format: 'esm', target: 'es2022', sourcemap: false, minify: true, legalComments: 'none',
});
await cp(join(root, 'web', 'index.html'), join(out, 'index.html'));
await cp(join(root, 'web', 'style.css'), join(out, 'style.css'));
// Fontes locais (Fira Sans e Fira Code, OFL-1.1): sem pedidos a CDNs.
for (const [pkg, names] of [['fira-sans', ['400', '500', '600', '700']], ['fira-code', ['400', '500', '600']]]) {
  for (const w of names) await cp(join(root, 'node_modules', '@fontsource', pkg, 'files', `${pkg}-latin-${w}-normal.woff2`), join(out, 'fonts', `${pkg}-${w}.woff2`));
}
console.log('web construído em dist/web');
