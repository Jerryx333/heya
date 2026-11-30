import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { legacyConfigDir, providerKey } from '../src/providers/legacy-magpie.ts';

test('legacy：key/keys 对象和 was 读取；CLI 早期分派不需要配置，异常不泄漏', t => {
  const home = mkdtempSync(join(tmpdir(), 'legacy-key-')), key = randomBytes(24).toString('hex');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'providers.json');
  writeFileSync(file, JSON.stringify({ providers: [
    { id: 'new', was: ['old', 'exact'], keys: ['', { key: '' }, { value: key }] },
    { id: 'exact', key: 'exact-key' }, { id: 'empty', keys: [] },
  ] }));
  assert.equal(providerKey(home, 'old'), key);
  assert.equal(providerKey(home, 'exact'), 'exact-key');
  const call = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'magpie', 'key', ...args], {
    env: { PATH: process.env.PATH, HOME: home, HEYA_HOME: home, HEYA_MAGPIE_CONFIG_DIR: home }, encoding: 'utf8', timeout: 10_000,
  });
  const ok = call('old'); assert.equal(ok.status, 0); assert.equal(ok.stdout, `${key}\n`); assert.equal(ok.stderr, '');
  for (const args of [[], ['empty'], ['missing'], ['old', 'extra']]) {
    const result = call(...args); assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.ok(!result.stderr.includes(key));
  }
  writeFileSync(file, `{broken:${key}`);
  const bad = call('old'); assert.equal(bad.status, 1); assert.equal(bad.stdout, ''); assert.ok(!bad.stderr.includes(key));
  assert.equal(bad.stderr, 'magpie: 读不到 magpie 的数据\n');
});

test('legacy：固定路径发现便携数据，不执行程序，不看 PATH', t => {
  const home = mkdtempSync(join(tmpdir(), 'legacy-path-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const local = join(home, '.local', 'bin'), data = join(local, 'data'), apps = join(home, 'apps');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(local, 'magpie'), '#!/bin/sh\nexit 99\n');
  writeFileSync(join(local, '.portable'), '');
  assert.equal(realpathSync(legacyConfigDir(home, join(home, 'heya'), apps)), realpathSync(data));
  rmSync(join(local, 'magpie'));
  mkdirSync(join(home, '.config', 'magpie'), { recursive: true });
  assert.equal(realpathSync(legacyConfigDir(home, join(home, 'heya'), apps)), realpathSync(join(home, '.config', 'magpie')));
});
