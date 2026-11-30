import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workCapability } from '../src/team/work-capabilities.ts';
import { workLane } from '../src/team/pick-work.ts';
import type { ModelSeat } from '../src/team/types.ts';

const seat: ModelSeat = { seat: 'test', label: 'Test', source: 'test', maker: null,
  cost: null, canWrite: true, state: 'idle', paused: false };

test('shell-only is research; only explicit review selects the review lane', () => {
  assert.equal(workLane(['shell'], false), 'draft');
  assert.equal(workLane(['shell'], true), 'review');
  assert.equal(workLane(['write', 'shell'], false), 'write');
  assert.equal(workLane([], false), 'draft');
  assert.equal(workLane([], true), 'review');
});

test('write recipe uses argv_rw, falling back to legacy argv only when absent', () => {
  const row = { kind: 'cli', adapter: 'claude', argv: ['--tools', 'Read,Bash'] };
  assert.equal(workCapability(seat, { ...row, argv_rw: ['--tools', 'Read,Grep,Glob'] }, 'shell', false), false);
  assert.equal(workCapability(seat, { ...row, argv: ['--tools', 'Read'], argv_rw: ['--tools', 'Read,Bash'] }, 'shell', false), true);
  assert.equal(workCapability(seat, row, 'shell', false), true);
  assert.equal(workCapability(seat, { ...row, argv: ['--tools', 'Read'] }, 'shell', false), false);
});

test('Claude --tools accepts Bash in both flag forms, respecting denials and effective ro', () => {
  for (const argv_ro of [['--tools', 'Read,Grep,Glob,Bash'], ['--tools=Read,Grep,Glob,Bash']]) {
    const row = { kind: 'cli', adapter: 'claude', argv_rw: ['--tools', 'Read'], argv_ro };
    assert.equal(workCapability(seat, row, 'shell', true), true);
    assert.equal(workCapability(seat, { ...row, argv_ro: [...argv_ro, '--disallowedTools', 'Bash'] }, 'shell', true), false);
  }
  const row = { kind: 'cli', adapter: 'claude', argv_rw: ['--tools', 'Bash'], argv_ro: ['--tools', 'Read'] };
  for (const forced of [{ ro_only: true }, { force_mode: 'ro' }])
    assert.equal(workCapability(seat, { ...row, ...forced }, 'shell', false), false);
  assert.equal(workCapability({ ...seat, readOnly: true }, row, 'shell', false), false);
});

test('qwen, pi and WorkBuddy read-only agent-use require explicit shell capability', () => {
  for (const adapter of ['qwen', 'pi', 'workbuddy']) {
    const row = { kind: 'agent_use', adapter, workspace: true };
    assert.equal(workCapability(seat, row, 'shell', true), false, adapter);
    assert.equal(workCapability(seat, { ...row, argv_ro: ['--tools', 'Bash'] }, 'shell', true), false);
    for (const forced of [{ ro_only: true }, { force_mode: 'ro' }])
      assert.equal(workCapability(seat, { ...row, ...forced }, 'shell', false), false);
    assert.equal(workCapability({ ...seat, readOnly: true }, row, 'shell', false), false);
    assert.equal(workCapability(seat, { ...row, capabilities: ['shell'] }, 'shell', true), true);
    assert.equal(workCapability(seat, { ...row, capabilities: ['shell'], workspace: false }, 'shell', true), false);
    assert.equal(workCapability(seat, { ...row, capabilities: ['shell'], force_mode: 'text' }, 'shell', true), false);
    assert.equal(workCapability(seat, row, 'shell', false), true, 'write mode keeps its existing inference');
  }
});
