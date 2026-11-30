// Turns the engine's heya into V8 bytecode: the Heya.app a friend
// gets carries no heya source. Each bin/ entry point is bundled by esbuild into one CommonJS
// file (heya and the node_modules it loads), compiled by the engine's own Node into a V8
// code cache (.jsc) and only that ships; src/ keeps just a stub at each entry path, so
// bin/*, launchd, the review runner and Heya's heyacli start heya exactly as before.
//
// How a .jsc runs without its source (what bytenode does): V8 accepts a code cache for any
// source of the same length, so the loader hands it spaces of the recorded length. Two
// flags make that safe:
//   --no-lazy at compile time: every function is compiled into the cache, none is left to
//     compile later from the (blank) source.
//   --no-flush-bytecode at run time: V8 otherwise drops the bytecode of functions idle for
//     a while and recompiles them from source; with blank source that crashes (seen under
//     --stress-flush-code on Node 26.12.1).
// The flag hash in the cache header is the compiling process's; the loader overwrites it
// with its own, since the flags above differ between the two.
//
// import.meta does not exist in CommonJS, so every import.meta.url / dirname / filename is
// rewritten to the file's original path under the engine's heya directory, where bin/,
// prompts/ and node_modules still are.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

// Entry path under heya/ → its bundle's name in heya/dist.
export const bundleName = (entry: string) => entry.replace(/^src\//, '').replace(/\.ts$/, '').replaceAll('/', '-');

// The source of a file with import.meta rewritten; rel is its path under heya/. Anything
// else under import.meta stops the build: it would be undefined in CommonJS.
export function rewriteImportMeta(text: string, rel: string): string {
  const posix = rel.split(sep).join('/');
  const out = text
    .replaceAll('import.meta.url', `__heyaUrl(${JSON.stringify(posix)})`)
    .replaceAll('import.meta.dirname', `__heyaPath(${JSON.stringify(dirname(posix))})`)
    .replaceAll('import.meta.filename', `__heyaPath(${JSON.stringify(posix)})`);
  const left = out.match(/import\.meta\b[.\w]*/);
  if (left) throw new Error(`engine: ${rel} 用了 ${left[0]}，字节码版里没有它；先改掉或在 engine-bytecode.ts 里补上换法`);
  return out;
}

// CommonJS has no top-level await, which heya's entry files use: their imports stay on top
// and the rest runs in an async function. A rejection is rethrown outside the promise so
// it ends the process the way an uncaught top-level await rejection does.
export function wrapEntry(text: string, ts: typeof import('typescript')): string {
  const file = ts.createSourceFile('entry.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let split = 0;
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement) || ts.isExportAssignment(statement)
      || ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      throw new Error('engine: 入口文件不该有 export');
    }
    if (ts.isImportDeclaration(statement)) {
      if (text.slice(split, statement.getFullStart()).trim()) throw new Error('engine: 入口文件的 import 要都在最前面');
      split = statement.getEnd();
    }
  }
  return `${text.slice(0, split)}\n(async () => {${text.slice(split)}\n})().catch(error => setImmediate(() => { throw error; }));\n`;
}

// Prepended to every bundle: __dirname is heya/dist (the loader passes it).
const BANNER = [
  'var __heyaRoot = require("node:path").join(__dirname, "..");',
  'var __heyaPath = rel => require("node:path").join(__heyaRoot, rel);',
  'var __heyaUrl = rel => require("node:url").pathToFileURL(__heyaPath(rel)).href;',
].join('\n');

// What heya/dist/load.cjs is: load(name) runs dist/<name>.jsc as a CommonJS module.
export const LOADER = `'use strict';
// Runs heya's bytecode bundles (scripts/engine-bytecode.ts explains how).
const v8 = require('node:v8'), vm = require('node:vm'), fs = require('node:fs'), path = require('node:path'), { createRequire } = require('node:module');
v8.setFlagsFromString('--no-flush-bytecode');
module.exports = name => {
  const file = path.join(__dirname, name + '.jsc'), data = fs.readFileSync(file);
  new vm.Script('').createCachedData().copy(data, 12, 12, 16);
  const script = new vm.Script(' '.repeat(data.readUInt32LE(8)), { filename: file, cachedData: data,
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });
  if (script.cachedDataRejected) throw new Error('heya: ' + name + '.jsc 和这个 Node（' + process.version + '）对不上，重装 Heya');
  const mod = { exports: {}, filename: file, id: file };
  script.runInThisContext()(mod.exports, createRequire(file), mod, file, __dirname);
};
`;

// What stays at an entry path in src/: it loads the entry's bundle.
export function stub(entry: string): string {
  const up = relative(dirname(entry), 'dist/load.cjs').split(sep).join('/');
  return `// heya 的字节码版入口（scripts/engine-bytecode.ts）\nimport { createRequire } from 'node:module';\ncreateRequire(import.meta.url)(${JSON.stringify(up)})(${JSON.stringify(bundleName(entry))});\n`;
}

// Compiles one bundle with --no-lazy in the engine's Node and writes its .jsc.
const COMPILE = `const v8 = require('node:v8'), vm = require('node:vm'), fs = require('node:fs'), Module = require('node:module');
v8.setFlagsFromString('--no-lazy');
const [src, out] = process.argv.slice(1);
const script = new vm.Script(Module.wrap(fs.readFileSync(src, 'utf8')), { filename: out });
fs.writeFileSync(out, script.createCachedData());`;

// Local names are minified too (keepNames leaves function and class names, which stacks
// and some libraries read). The source maps go to mapsDir, outside the engine, to read a
// friend's crash stack against.
async function bundleSources(heyaDir: string, entries: string[], external: string[], staging: string, rootFromDist: string): Promise<void> {
  // esbuild hands plugins real paths: a heyaDir under a symlink (/var → /private/var, where
  // build-dist.sh's mktemp is) would make every path relative to it wrong.
  heyaDir = realpathSync(heyaDir);
  const esbuild = await import('esbuild'), ts = (await import('typescript')).default;
  const result = await esbuild.build({
    absWorkingDir: heyaDir, entryPoints: entries.map(entry => ({ in: join(heyaDir, entry), out: bundleName(entry) })),
    bundle: true, write: true, outdir: staging, platform: 'node', format: 'cjs', target: 'node22', mainFields: ['main'], conditions: [],
    external, banner: { js: BANNER.replace('join(__dirname, "..")', `join(__dirname, ${JSON.stringify(rootFromDist)})`) }, logLevel: 'silent', legalComments: 'none',
    minifyIdentifiers: true, minifySyntax: true, keepNames: true, sourcemap: 'external',
    plugins: [{ name: 'import-meta', setup(build) {
      build.onLoad({ filter: /\.(c|m)?[jt]s$/ }, args => {
        const rel = relative(heyaDir, args.path), entry = entries.includes(rel);
        let text = readFileSync(args.path, 'utf8');
        if (!entry && !text.includes('import.meta')) return undefined;
        if (entry) text = wrapEntry(text, ts);
        return { contents: rewriteImportMeta(text, rel), loader: args.path.endsWith('.ts') ? 'ts' : 'js' };
      });
    } }],
  });
  if (result.errors.length) throw new Error(`engine: 打包失败\n${result.errors.map(e => e.text).join('\n')}`);
}

export function compileCachedBundles(node: string, entries: string[], sources: string, extension: string, dist: string, invocation?: { cwd: string; nodeArgs: string[] }): void {
  const distPath = resolve(invocation?.cwd ?? '', dist);
  mkdirSync(distPath, { recursive: true });
  for (const entry of entries) {
    const name = bundleName(entry);
    execFileSync(node, [...(invocation?.nodeArgs ?? []), '-e', COMPILE, join(sources, name + extension), join(dist, `${name}.jsc`)], {
      cwd: invocation?.cwd, stdio: ['ignore', 'inherit', 'inherit'],
    });
  }
  writeFileSync(join(distPath, 'load.cjs'), LOADER);
}

export async function compileBundles(heyaDir: string, node: string, entries: string[], external: string[], mapsDir: string, dist: string, rootFromDist = '..'): Promise<void> {
  const staging = join(dist, '.bundle');
  await bundleSources(heyaDir, entries, external, staging, rootFromDist);
  compileCachedBundles(node, entries, staging, '.js', dist);
  mkdirSync(mapsDir, { recursive: true });
  for (const entry of entries) cpSync(join(staging, `${bundleName(entry)}.js.map`), join(mapsDir, `${bundleName(entry)}.js.map`));
  rmSync(staging, { recursive: true, force: true });
}

export async function compileEngine(heyaDir: string, node: string, entries: string[], external: string[], mapsDir: string): Promise<void> {
  await compileBundles(heyaDir, node, entries, external, mapsDir, join(heyaDir, 'dist'));
  replaceSources(heyaDir, entries, stub);
}

export async function bundleEngineJs(heyaDir: string, entries: string[], external: string[]): Promise<void> {
  const dist = join(heyaDir, 'dist');
  const staging = join(dist, '.bundle');
  await bundleSources(heyaDir, entries, external, staging, '..');
  for (const entry of entries) {
    const name = bundleName(entry);
    cpSync(join(staging, `${name}.js`), join(dist, `${name}.cjs`));
  }
  rmSync(staging, { recursive: true, force: true });
  replaceSources(heyaDir, entries, entry => {
    const path = relative(dirname(entry), `dist/${bundleName(entry)}.cjs`).split(sep).join('/');
    return `import ${JSON.stringify(path)};\n`;
  });
}

function replaceSources(heyaDir: string, entries: string[], renderStub: (entry: string) => string): void {
  rmSync(join(heyaDir, 'src'), { recursive: true, force: true });
  for (const entry of entries) {
    mkdirSync(dirname(join(heyaDir, entry)), { recursive: true });
    writeFileSync(join(heyaDir, entry), renderStub(entry));
  }
}

// Every .ts/.js file left outside node_modules and dist besides the stubs: none should be.
export function strayCode(heyaDir: string, entries: string[]): string[] {
  const walk = (dir: string): string[] => readdirSync(join(heyaDir, dir), { withFileTypes: true }).flatMap(entry => {
    const rel = join(dir, entry.name);
    if (entry.isDirectory()) return rel === 'node_modules' || rel === 'dist' ? [] : walk(rel);
    return /\.(c|m)?[jt]s$/.test(entry.name) && !entries.includes(rel.split(sep).join('/')) ? [rel] : [];
  });
  return walk('');
}
