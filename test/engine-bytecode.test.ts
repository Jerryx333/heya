import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { bundleName, rewriteImportMeta, stub, wrapEntry } from '../scripts/engine-bytecode.ts';

test('import.meta becomes the file\'s original path; anything else under it stops the build', () => {
  const out = rewriteImportMeta("new URL('../../bin/heya', import.meta.url); join(import.meta.dirname, '..'); import.meta.filename", 'src/agent/tasks.ts');
  assert.equal(out, 'new URL(\'../../bin/heya\', __heyaUrl("src/agent/tasks.ts")); join(__heyaPath("src/agent"), \'..\'); __heyaPath("src/agent/tasks.ts")');
  assert.throws(() => rewriteImportMeta('if (import.meta.main) run()', 'src/x.ts'), /import\.meta\.main/);
  assert.throws(() => rewriteImportMeta('import.meta.resolve("x")', 'src/x.ts'), /import\.meta\.resolve/);
});

test('an entry keeps its imports on top and runs the rest in an async function; exports and late imports stop the build', () => {
  const out = wrapEntry("// head\nimport { a } from './a.ts';\nimport b from 'b';\nconst x = await a();\nconsole.log(x, b);\n", ts);
  assert.ok(out.startsWith("// head\nimport { a } from './a.ts';\nimport b from 'b';\n(async () => {"));
  assert.ok(out.includes('const x = await a();'));
  assert.ok(out.trimEnd().endsWith('})().catch(error => setImmediate(() => { throw error; }));'));
  assert.throws(() => wrapEntry('export const x = 1;\n', ts), /export/);
  assert.throws(() => wrapEntry("import a from 'a';\nrun();\nimport b from 'b';\n", ts), /import/);
});

test('each entry\'s stub loads its bundle from dist by a path relative to the stub', () => {
  assert.equal(bundleName('src/agent/hook-cli.ts'), 'agent-hook-cli');
  assert.equal(bundleName('src/cli.ts'), 'cli');
  assert.match(stub('src/cli.ts'), /createRequire\(import\.meta\.url\)\("\.\.\/dist\/load\.cjs"\)\("cli"\);/);
  assert.match(stub('src/agent/hook-cli.ts'), /\("\.\.\/\.\.\/dist\/load\.cjs"\)\("agent-hook-cli"\);/);
});
