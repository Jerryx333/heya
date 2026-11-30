import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { agyHooksPath, ensureHeyaHooks, removeHeyaHooks, shimPath } from '../src/agent/runners/agy-hooks.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'agy-hooks-')), path = agyHooksPath(home);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(dirname(path), { recursive: true });
  return { home, path };
}

test('heya replaces only its own group, backs up once and leaves equal content untouched', t => {
  const { home, path } = fixture(t);
  const original = '{\n  "herdr" : { "escaped": "\\u0061" },\n  "other-status": [ 1, 2 ]\n}';
  writeFileSync(path, original);
  assert.equal(ensureHeyaHooks(home), 'written');
  const installed = readFileSync(path, 'utf8');
  assert.ok(installed.startsWith(original.slice(0, -1)));
  assert.equal(readFileSync(path + '.heya-bak', 'utf8'), original);
  const ino = statSync(path).ino;
  assert.equal(ensureHeyaHooks(home), 'unchanged');
  assert.equal(statSync(path).ino, ino);
  assert.match(readFileSync(shimPath(home), 'utf8'), /exec "\$HEYA_HOOK_BIN" agy "\$1"/);
  assert.equal(execFileSync(shimPath(home), ['PreToolUse'], { env: {}, encoding: 'utf8' }).trim(), '{}');
  removeHeyaHooks(home);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), JSON.parse(original));
});

test('invalid JSON leaves hooks and shim untouched', t => {
  const { home, path } = fixture(t);
  writeFileSync(path, '{bad');
  assert.throws(() => ensureHeyaHooks(home), { name: 'HooksUnreadable' });
  assert.equal(readFileSync(path, 'utf8'), '{bad');
  assert.throws(() => statSync(shimPath(home)), { code: 'ENOENT' });
});

test('concurrent installers share the lock', async t => {
  const { home, path } = fixture(t);
  writeFileSync(path, '{"other-status":{}}');
  const install = () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e',
      "import { ensureHeyaHooks } from './src/agent/runners/agy-hooks.ts'; console.log(ensureHeyaHooks(process.argv[1]));", home]);
    let output = '';
    child.stdout.on('data', value => { output += value; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error('install failed')));
  });
  assert.deepEqual((await Promise.all([install(), install()])).sort(), ['unchanged', 'written']);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8'))['other-status'], {});
});

test('an empty hooks.json counts as having no groups', t => {
  const { home, path } = fixture(t);
  writeFileSync(path, '  \n');
  assert.equal(ensureHeyaHooks(home), 'written');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8'))), ['heya']);
  removeHeyaHooks(home);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {});
});
