import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('Windows init and accounts, agent hooks, CLI version gates and attach notices', () => {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', 'test/fixtures/windows-setup-init.ts'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
