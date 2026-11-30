// scripts/engine.ts: which node_modules files the engine in Heya.app keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AIW, CHECKED, ENTRIES, NODE, NODE_TARGETS, OWNER_ONLY, dropOwnerOnly, dynamicLoads, engineTarget, installWindowsNode, keepList, packageWindowsPal } from '../scripts/engine.ts';
import { bundleName } from '../scripts/engine-bytecode.ts';
import { execFileSync } from 'node:child_process';

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pal-engine-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('engine keeps the loaded files and every package.json above them, nothing outside node_modules', t => {
  const root = tree({
    'node_modules/a/package.json': '{"type":"module"}',
    'node_modules/a/dist/index.js': '',
    'node_modules/a/dist/esm/package.json': '{"type":"module"}',
    'node_modules/a/dist/esm/x.js': '',
    'node_modules/a/node_modules/b/package.json': '{}',
    'node_modules/a/node_modules/b/lib/b.js': '',
    'node_modules/unused/package.json': '{}',
    'src/cli.ts': '',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const keep = keepList(root, ['src/cli.ts', 'node_modules/a/dist/esm/x.js', 'node_modules/a/node_modules/b/lib/b.js']);
  assert.deepEqual([...keep].sort(), [
    'node_modules/a/dist/esm/package.json', 'node_modules/a/dist/esm/x.js', 'node_modules/a/node_modules/b/lib/b.js',
    'node_modules/a/node_modules/b/package.json', 'node_modules/a/package.json',
  ]);
});

test('engine finds code that loads files by computed paths, and knows which ones were checked', t => {
  const root = tree({
    'node_modules/a/w.js': 'const w = new Worker(file);\nconst u = new URL("./x.wasm", import.meta.url);',
    'node_modules/a/r.cjs': 'require.resolve(name)',
    'node_modules/a/types.d.ts': 'new Worker(x)',
    'node_modules/a/plain.js': 'export const x = 1;',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const hits = dynamicLoads(root, ['node_modules/a/w.js', 'node_modules/a/r.cjs', 'node_modules/a/types.d.ts', 'node_modules/a/plain.js']);
  assert.deepEqual(hits, [
    'node_modules/a/w.js: new Worker(', 'node_modules/a/w.js: new URL("./x.wasm", import.meta.url)', 'node_modules/a/r.cjs: require.resolve(',
  ]);
  assert.ok(hits.every(hit => !(hit in CHECKED)), 'unknown hits stop the build');
});

test('the engine\'s aiw keeps what it runs and leaves its docs, tests and installers', () => {
  const kept = ['agent_forward.py', 'tools.json', 'seats_config.py', 'ai_worker.py', 'dispatch.py', 'bin', 'seats.json', 'router-rules.json', 'CLAUDE.md', 'AGENTS.harness.md', 'agent_use_setup.sh', 'LICENSE'];
  const left = ['docs', 'tests', 'assets', 'shims', 'state', '.github', 'README.md', 'README.zh-CN.md', 'install.sh', 'uninstall.sh'];
  assert.deepEqual(kept.filter(name => AIW.leave.test(name)), []);
  assert.deepEqual(left.filter(name => !AIW.leave.test(name)), []);
});

test('engine pins the aiw commit for each target', () => {
  assert.equal(AIW.commit['darwin-arm64'], '50a795e0112cc4b0e8ee1c31d260f82abe0f7d5a');
  assert.equal(AIW.commit['win-x64'], 'c8d4c165497b2e2dea8860434aa8184cb915ee0f');
});

test('the engine leaves out the owner\'s own tools, keeping the rest of bin', t => {
  const root = tree({ 'bin/repo-sync': '#!/bin/bash', 'bin/pal': '#!/bin/sh', 'bin/agent/rm': '#!/bin/zsh' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.ok(OWNER_ONLY.includes('bin/repo-sync'));
  dropOwnerOnly(root);
  assert.equal(existsSync(join(root, 'bin/repo-sync')), false);
  assert.ok(existsSync(join(root, 'bin/pal')) && existsSync(join(root, 'bin/agent/rm')));
  dropOwnerOnly(root); // already gone: no error
});

test('engine defaults to the existing Mac runtime and pins the Windows ZIP separately', () => {
  assert.equal(engineTarget(), 'darwin-arm64');
  assert.equal(engineTarget('win-x64'), 'win-x64');
  assert.throws(() => engineTarget(''), /不支持的目标/);
  assert.throws(() => engineTarget('linux-x64'), /不支持的目标/);
  assert.deepEqual(Object.keys(NODE_TARGETS), ['darwin-arm64', 'win-x64']);
  assert.deepEqual(NODE_TARGETS['darwin-arm64'], { ...NODE, archive: 'tar.xz' });
  assert.deepEqual(NODE_TARGETS['win-x64'], {
    version: '26.12.1', arch: 'win-x64', archive: 'zip',
    sha256: 'b3efd5c70cba3308ed46e7e699a9b8aac075bbc6b027fcb39c84c31acc25e2b4',
  });
});

test('engine refuses a Windows archive with the wrong digest before extracting it', async t => {
  const archive = 'node-v26.12.1-win-x64.zip';
  const root = tree({ [`cache/${archive}`]: 'bad cache' });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('bad download'));
  await assert.rejects(installWindowsNode(join(root, 'cache'), root), /SHA-256 对不上/);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0]!.arguments[0], `https://nodejs.org/dist/v26.12.1/${archive}`);
  assert.equal(existsSync(join(root, 'cache', archive)), false);
  assert.equal(existsSync(join(root, 'node.exe')), false);
});

test('Windows engine ships runnable JS at the standard entry paths and uses its own Node', async t => {
  const launcher = readFileSync(new URL('../bin/pal.cmd', import.meta.url), 'utf8');
  const root = tree({
    'pal/package.json': '{"type":"module","version":"0.1.0"}',
    'pal/bin/pal.cmd': launcher,
    'pal/src/helper.ts': 'export const version = "packed";',
    ...Object.fromEntries(ENTRIES.map(entry => [`pal/${entry}`, ''])),
    'pal/src/cli.ts': 'import { version } from "./helper.ts";\nawait Promise.resolve();\nconsole.log(version);',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const palDir = join(root, 'pal');
  await packageWindowsPal(palDir, 'pal-commit', 'aiw-commit');
  const { builtAt, ...manifest } = JSON.parse(readFileSync(join(root, 'engine.json'), 'utf8'));
  assert.ok(Number.isFinite(Date.parse(builtAt)));
  assert.deepEqual(manifest, {
    pal: { version: '0.1.0', commit: 'pal-commit' }, aiw: 'aiw-commit',
    node: '26.12.1', arch: 'win-x64', bytecode: false,
  });
  assert.deepEqual(readdirSync(join(palDir, 'dist')).sort(), ENTRIES.map(entry => `${bundleName(entry)}.cjs`).sort());
  for (const entry of ENTRIES) assert.ok(existsSync(join(palDir, entry)));
  assert.equal(existsSync(join(palDir, 'src', 'helper.ts')), false);
  assert.equal(
    readFileSync(join(palDir, 'bin', 'pal.cmd'), 'utf8'),
    launcher.replace('if not defined PAL_NODE set "PAL_NODE=node.exe"', 'if not defined PAL_NODE set "PAL_NODE=%~dp0..\\..\\node.exe"'),
  );
  assert.equal(execFileSync(process.execPath, [join(palDir, 'src', 'cli.ts')], { encoding: 'utf8' }).trim(), 'packed');
});
