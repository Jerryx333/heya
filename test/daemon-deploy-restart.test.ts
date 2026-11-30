import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/store/index.ts';
import { recordAccountsRestart, recordAccountsRestartDeadline, recordDeployBoot } from '../src/daemon/deploy-restart.ts';

test('账号退出收据记录清理失败和关停超时，并由同提交的下一次启动承接', () => {
  const store = new Store(':memory:');
  const commit = 'a'.repeat(40);
  try {
    for (const cleanupError of ['error', 'deadline'] as const) {
      const boot = recordDeployBoot(store, commit);
      if (cleanupError === 'deadline') recordAccountsRestartDeadline(store, boot);
      else recordAccountsRestart(store, boot, cleanupError);
      const next = recordDeployBoot(store, commit);
      assert.equal(next.sequence, boot.sequence + 1);
      assert.deepEqual(next.lastExit, { pid: boot.pid, sequence: boot.sequence, reason: 'accounts-changed', code: 75, cleanupError });
    }
  } finally { store.close(); }
});
