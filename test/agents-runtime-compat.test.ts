import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertRuntimeCompatibility } from '../src/agents/runtime-compat.ts';
import { buildRuntimeTable } from '../src/agents/aiw-table.ts';
import type { Catalog } from '../src/agents/types.ts';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

test('cutover rejects changed binary, arguments, account, environment and disabled state', () => {
  const def = { kind: 'cli', adapter: 'codex', bin: 'example', model: 'model', argv_rw: ['write'], argv_ro: ['read'] };
  const cat: Catalog = { codex: { label: 'Codex', runner: 'codex', accounts: { local: { label: 'Local', cost: 'subscription', private: true, models: [{ id: 'model', label: 'Model' }] } } } };
  const table = buildRuntimeTable(cat, [{ name: 'old', use: '*', pickKey: 'codex/local:model' }], { version: 1, capabilities: ['tool-templates-v1'], tools: { codex: def } });
  assert.doesNotThrow(() => assertRuntimeCompatibility({ seats: { old: def } }, table));
  for (const patch of [{ bin: 'custom' }, { argv_rw: ['read'] }, { disabled: true }, { disabled_by_user: 'x' }, { model: 'other', effort: 'high' }, { models: ['a', 'b'] }, { preflight: ['check'] }, { account: { codex_home: '/example' } }, { env: { ENDPOINT: 'https://example.invalid' } }]) {
    assert.throws(() => assertRuntimeCompatibility({ seats: { old: { ...def, ...patch } } }, table), /runtime-legacy/);
  }
  assert.throws(() => assertRuntimeCompatibility({ seats: { missing: def } }, table), /name-missing/);
});

test('generated table validates in the paired execution tool', { skip: !process.env.HEYA_TEST_AIW_DIR }, () => {
  const root = process.env.HEYA_TEST_AIW_DIR!;
  assert.ok(existsSync(root));
  const cat: Catalog = { codex: { label: '示例', runner: 'codex', accounts: { local: { label: '本机', cost: 'subscription', private: true, models: [{ id: '@default', label: '默认' }] } } } };
  const table = buildRuntimeTable(cat, [], JSON.parse(readFileSync(join(root, 'tools.json'), 'utf8')));
  const result = spawnSync('python3', ['-I', '-c', 'import sys,json;sys.path.insert(0,sys.argv[1]);import seats_config as s;t=json.load(sys.stdin);r=s.combine(s.load_public(),t);e=s.validate(r);print(e);sys.exit(bool(e))', root], { input: JSON.stringify(table), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
