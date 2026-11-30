import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HerdrAgent } from '../src/agent/herdr.ts';
import { terminalResolver } from '../src/daemon/terminal.ts';
import { Store, type AgentTaskStatus } from '../src/store/index.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-terminal-resolve-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  store.createAgentTask({ title: 'Task', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'Work');
  let serial = 0;
  const start = (logical: string, agentName: string) => store.createAgentSession({
    logical, agentName, kind: 'claude', cwd: home, tokenHash: (++serial).toString(16).padStart(64, '0'),
  });
  const main = start('main', 'heya-main');
  const task = start('task:1', 'heya-task-1');
  const status = (value: AgentTaskStatus) => { store.db.prepare('UPDATE agent_tasks SET status=? WHERE id=1').run(value); };
  const signal = new AbortController().signal;
  return { store, start, main, task, status, signal };
}

test('daemon terminal resolve: done and every other agent status keep running/idle task terminals available', async t => {
  const f = fixture(t);
  for (const taskStatus of ['running', 'idle'] as const) {
    f.status(taskStatus);
    for (const agent_status of ['done', 'idle', 'working', 'blocked', 'unknown', undefined] as const) {
      const resolve = terminalResolver(f.store, { async getAgent(name, signal) {
        assert.equal(signal, f.signal);
        assert.ok(name === 'heya-main' || name === 'heya-task-1');
        return agent_status === undefined ? {} : { agent_status };
      } });
      assert.equal(await resolve('task:1', f.signal), 'heya-task-1', `${taskStatus}/${agent_status}`);
      assert.equal(await resolve('main', f.signal), 'heya-main');
    }
  }
});

test('daemon terminal resolve: missing agents/sessions and inactive tasks are unavailable', async t => {
  const f = fixture(t);
  let calls = 0, agent: HerdrAgent | undefined;
  const resolve = terminalResolver(f.store, { async getAgent() { calls++; return agent; } });
  assert.equal(await resolve('task:1', f.signal), undefined);
  agent = { agent_status: 'done' };
  for (const status of ['closing', 'stopping', 'closed', 'stopped'] as const) {
    f.status(status);
    assert.equal(await resolve('task:1', f.signal), undefined);
  }
  assert.equal(await resolve('task:2', f.signal), undefined);
  f.store.setAgentSessionStatus(f.main.id, 'ended');
  assert.equal(await resolve('main', f.signal), undefined);
  assert.equal(calls, 1);
});

test('daemon terminal resolve: rechecks session identity and task state after herdr lookup', async t => {
  for (const change of ['session-ended', 'session-replaced', 'task-closed'] as const) {
    await t.test(change, async t => {
      const f = fixture(t);
      f.status('idle');
      const resolve = terminalResolver(f.store, { async getAgent() {
        if (change === 'task-closed') f.status('closed');
        else {
          f.store.setAgentSessionStatus(f.task.id, 'ended');
          if (change === 'session-replaced') f.start('task:1', 'heya-task-new');
        }
        return { agent_status: 'done' };
      } });
      assert.equal(await resolve('task:1', f.signal), undefined);
    });
  }
});
