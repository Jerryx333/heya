import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiwSourceRefusal } from '../src/agent/aiw-source.ts';
import { readAiwTable } from '../src/agent/aiw-config.ts';

test('嵌套环境操作和转发覆盖不能改变实际配置来源', () => {
  for (const command of [
    'AIW_FORWARD=other aiw alpha . 30 prompt --no-fallback',
    'unset AIW_CONFIG; aiw alpha . 30 prompt --no-fallback',
    'bash -c "env -i aiw alpha . 30 prompt --no-fallback"',
    'env - aiw alpha . 30 prompt --no-fallback',
    'env -P /other aiw alpha . 30 prompt --no-fallback',
    'env --chdir=/other aiw alpha . 30 prompt --no-fallback',
    'env --unset=AIW_CONFIG aiw alpha . 30 prompt --no-fallback',
    'zsh -lc "aiw alpha . 30 prompt --no-fallback"',
    'bash --login -c "aiw alpha . 30 prompt --no-fallback"',
    'BASH_ENV=/mock/x bash -c "aiw alpha . 30 prompt --no-fallback"',
    'export ZDOTDIR=/mock/z; zsh -c "aiw alpha . 30 prompt --no-fallback"',
    'env ENV=/mock/x aiw alpha . 30 prompt --no-fallback',
    'arch -e BASH_ENV=/mock/x bash -c "aiw alpha . 30 prompt"',
    'arch -e AIW_CONFIG=/other aiw alpha . 30 prompt',
    'arch -d AIW_CONFIG aiw alpha . 30 prompt',
    'arch -c aiw alpha . 30 prompt',
    'timeout --signal KILL 5 env AIW_CONFIG=/x aiw alpha . 30 prompt',
    'builtin export BASH_ENV=/mock/x; bash -c "aiw alpha . 30 prompt"',
    'builtin source /mock/x; aiw alpha . 30 prompt',
    'export AIW_CONFIG=/other; aiw alpha . 30 prompt',
    'source /other; aiw alpha . 30 prompt',
    'QWEN_BIN=/tmp/qwen aiw alpha . 30 prompt --ro',
    'env QWEN_HOME=/tmp/config aiw alpha . 30 prompt --ro',
  ]) assert.ok(aiwSourceRefusal(command), command);
  for (const command of ['aiw alpha . 30 prompt --attach /mock/aiw',
    'AIW_NO_FORWARD=1 aiw alpha . 30 prompt --ro', 'echo AIW_CONFIG=example; aiw alpha . 30 prompt',
    'bash -c "aiw alpha . 30 prompt --no-fallback"']) assert.equal(aiwSourceRefusal(command), undefined, command);
});
test('只在程序位置检查真实路径，配置按执行端语义合并', t => {
  const dir = mkdtempSync(join(tmpdir(), 'aiw-source-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'aiw'), link = join(dir, 'link');
  writeFileSync(bin, ''); symlinkSync(bin, link);
  assert.equal(aiwSourceRefusal(`${bin} alpha . 30 p`, link), undefined);
  assert.ok(aiwSourceRefusal('/other/aiw alpha . 30 p', bin));
  const publicPath = join(dir, 'public.json'), localPath = join(dir, 'local.json');
  writeFileSync(publicPath, JSON.stringify({ seats: { beta: { kind: 'cli', nested: { a: 1, b: 2 } } }, fallback: { beta: ['old'] } }));
  writeFileSync(localPath, JSON.stringify({ seats: { alpha: { base: 'beta', nested: { b: 3 } } }, fallback: { beta: [] } }));
  const table = readAiwTable(localPath, publicPath);
  assert.deepEqual(JSON.parse(JSON.stringify(table.seats.alpha)), { kind: 'cli', nested: { a: 1, b: 3 } });
  assert.deepEqual(table.fallback.beta, []);
});

// Generated catalogs are complete tables, never patches against public seats.
test('完整 Agent 配置不混入公共接收者，内容变动必须拒绝', async t => {
  const { buildRuntimeTable } = await import('../src/agents/aiw-table.ts');
  const dir = mkdtempSync(join(tmpdir(), 'agent-source-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const local = join(dir, 'runtime.json'), pub = join(dir, 'public.json');
  const runtime = buildRuntimeTable({}, [], { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  writeFileSync(local, JSON.stringify(runtime));
  writeFileSync(pub, JSON.stringify({ seats: { extra: {} }, fallback: { extra: ['other'] } }));
  assert.deepEqual(Object.keys(readAiwTable(local, pub).seats), []);
  assert.equal(readAiwTable(local, '/missing/public').digest, runtime.version);
  runtime.seats.extra = {};
  writeFileSync(local, JSON.stringify(runtime));
  assert.throws(() => readAiwTable(local, pub), /Agent 运行配置无效/);
});
