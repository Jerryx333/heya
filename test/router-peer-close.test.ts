// a task on another computer closed by `heya task close` (marked closing here) must be
// closed there, not forwarded as if still open, which left it closing in Heya for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { Store, type AgentTask } from '../src/store/index.ts';

for (const [marked, action] of [['closing', 'close'], ['stopping', 'stop']] as const) test(`a stand-in marked ${marked} here is sent ${action} on its computer, not forwarded`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-close-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const forwarded: number[] = [], actions: [number, string][] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1_000, log: () => {},
    herdr: { async prompt() {}, async getAgent() { return undefined; }, async sendKeys() {} } as never,
    sessions: { async ensure() { return { state: 'busy' } as never; } },
    away: {
      forward(task: AgentTask) { forwarded.push(task.id); },
      action(task: AgentTask, what: 'stop' | 'close' | 'reopen' | 'interrupt') {
        actions.push([task.id, what]);
        store.setAgentTaskStatus(task.id, what === 'close' ? 'closed' : 'stopped', 1_000);
        return { status: store.agentTask(task.id)!.status };
      },
    } });
  const open = store.createAgentTask({ title: 'open', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  const ended = store.createAgentTask({ title: 'ended', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  store.setAgentTaskStatus(ended.id, marked, 1_000);
  await router.pump();
  assert.deepEqual(actions, [[ended.id, action]]);
  assert.ok(forwarded.includes(open.id));
  assert.ok(!forwarded.includes(ended.id));
  assert.equal(store.agentTask(ended.id)!.status, action === 'close' ? 'closed' : 'stopped');
  // Once closed it is no longer open: the next pass leaves it alone.
  await router.pump();
  assert.equal(actions.length, 1);
});

test('/stop <n> of a stand-in stops it on its computer, not only here', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-stop-'));
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const actions: [number, string][] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1_000, log: () => {},
    herdr: { async prompt() {}, async getAgent() { return undefined; }, async sendKeys() {} } as never,
    sessions: { async ensure() { return { state: 'busy' } as never; } },
    away: {
      forward() {},
      action(task: AgentTask, what: 'stop' | 'close' | 'reopen' | 'interrupt') {
        actions.push([task.id, what]);
        store.setAgentTaskStatus(task.id, what === 'close' ? 'closed' : 'stopped', 1_000);
        return { status: store.agentTask(task.id)!.status };
      },
    } });
  const task = store.createAgentTask({ title: 'away', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  assert.equal(router.answer({ id: 'm1', requestId: 'discord:m1', authorId: 'owner', dm: true, content: `/stop ${task.id}` }), 'command');
  await router.pump();
  assert.deepEqual(actions, [[task.id, 'stop']]);
  assert.equal(store.agentTask(task.id)!.status, 'stopped');
});
