import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskWhere, QUIET_MS } from '../src/computers/where.ts';

test('a moved task names its computer and says when it went quiet; a task here says nothing', () => {
  const now = 1_000_000;
  const rows = [{ id: 'dev-b', name: 'example-mac-b', mode: 'peer' as const, lastOk: now - 1_000, reading: { status: {} as never, receivedAt: now - 1_000 } }];
  assert.equal(taskWhere({ machine: null }, rows, now), undefined);
  assert.equal(taskWhere({ machine: 'mac-2' }, rows, now), undefined, 'an SSH computer of before');
  assert.deepEqual(taskWhere({ machine: 'peer:dev-b' }, rows, now), { name: 'example-mac-b', quiet: false });
  const lost = [{ id: 'dev-b', name: 'example-mac-b', mode: 'peer' as const, lastOk: now - QUIET_MS - 1, error: 'unreachable' }];
  assert.deepEqual(taskWhere({ machine: 'peer:dev-b' }, lost, now), { name: 'example-mac-b', quiet: true, quietSince: now - QUIET_MS - 1 });
  // A verified request still arriving counts even when the status pulls fail: the later of
  // lastOk and lastHeard decides; a recent heard request keeps it out of quiet.
  const heard = [{ id: 'dev-b', name: 'example-mac-b', mode: 'peer' as const, lastOk: now - QUIET_MS - 1, lastHeard: now - 1_000 }];
  assert.deepEqual(taskWhere({ machine: 'peer:dev-b' }, heard, now), { name: 'example-mac-b', quiet: false });
  assert.deepEqual(taskWhere({ machine: 'peer:dev-b' }, [{ ...heard[0]!, lastHeard: now - QUIET_MS - 2 }], now), { name: 'example-mac-b', quiet: true, quietSince: now - QUIET_MS - 1 });
  assert.deepEqual(taskWhere({ machine: 'peer:dev-c' }, rows, now), { name: 'dev-c', quiet: true }, 'one the directory no longer lists');
});

test('quietSince is the last contact, only when quiet and a contact is known', () => {
  const now = 1_000_000;
  const row = { id: 'dev-b', name: 'mac-b', mode: 'peer' as const };
  const task = { machine: 'peer:dev-b' };
  for (const [lastOk, lastHeard] of [[now - 120_000, now - 90_000], [now - 90_000, now - 120_000]]) {
    assert.deepEqual(taskWhere(task, [{ ...row, lastOk, lastHeard }], now), {
      name: 'mac-b', quiet: true, quietSince: now - 90_000,
    });
  }
  assert.deepEqual(taskWhere(task, [{ ...row, lastHeard: now - 1_000 }], now), { name: 'mac-b', quiet: false });
  assert.deepEqual(taskWhere(task, [row], now), { name: 'mac-b', quiet: true });
  assert.deepEqual(taskWhere(task, [{ ...row, lastOk: 0, lastHeard: 0 }], now), { name: 'mac-b', quiet: true });
});
