import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computerTaskAction, routerComputerTaskAction } from '../src/daemon/computer-task-action.ts';
import type { ComputersOptions } from '../src/computers/index.ts';

// These must remain type errors: normal TS callback assignability allows them.
if (false) {
  // @ts-expect-error missing cascade argument in the implementation
  computerTaskAction(async (_id, _action) => {});
  // @ts-expect-error unverified callback cannot bypass the arity check
  const action: ComputersOptions['taskAction'] = async (_id, _action) => {};
  void action;
}

test('daemon computer wiring refuses actions before router initialization', async () => {
  await assert.rejects(routerComputerTaskAction(() => undefined)(1, 'close', false), /Router unavailable/);
});
