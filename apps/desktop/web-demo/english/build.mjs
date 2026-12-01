// Bundles entry.ts into english-demo.js for the website demo:
//   node build.mjs <english-learn dir> <out file>
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const [learn, out] = process.argv.slice(2);
if (!learn || !out) { console.error('usage: node build.mjs <english-learn dir> <out file>'); process.exit(2); }
const here = dirname(fileURLToPath(import.meta.url));
// esbuild is the repo's (a worktree has no node_modules: HEYA_NODE_ROOT names the checkout that does).
const root = process.env.HEYA_NODE_ROOT || resolve(here, '../../../..');
const { build } = createRequire(join(root, 'package.json'))('esbuild');
await build({
  entryPoints: [join(here, 'entry.ts')], outfile: out, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'none',
  alias: { 'english-learn': resolve(learn, 'node'), 'node:fs': join(here, 'fs.ts'), 'node:path': join(here, 'path.ts'), 'node:crypto': join(here, 'crypto.ts') },
  logLevel: 'warning',
});
