import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computerOp } from '../src/computers/hook-ops.ts';

// moving a task is the owner's word: the main session, or a task's turn the owner wrote into; never itself.
test('who may move a task between computers', async () => {
  const moved: unknown[] = [];
  const computers = { borrow: async () => ({ ok: false as const, error: 'x' }), mover: { move: async (id: number, to: string) => { moved.push([id, to]); return { ok: true as const, to }; } } } as never;
  const session = (logical: string) => ({ logical }) as never;
  assert.deepEqual(await computerOp(computers, 'move', session('main'), { id: 5, to: 'local' }), { ok: true, to: 'local' });
  assert.deepEqual(await computerOp(computers, 'move', session('task:9'), { id: 5, to: 'local' }), { ok: false, error: 'main-only' });
  assert.deepEqual(await computerOp(computers, 'move', session('task:9'), { id: 5, to: 'local', ownerAsked: true }), { ok: true, to: 'local' });
  assert.deepEqual(await computerOp(computers, 'move', session('task:9'), { id: 9, to: 'local', ownerAsked: true }), { ok: false, error: 'self' });
  assert.deepEqual(moved, [[5, 'local'], [5, 'local']]);
});
