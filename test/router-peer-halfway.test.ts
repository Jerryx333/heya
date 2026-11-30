// a stand-in for a task on another computer is asked where it stopped from here, where its
// report is kept. The router used to return on the peer branch before the ask ran, so nothing asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { Store, type AgentTask } from '../src/store/index.ts';

test('a stand-in for another computer is asked where it stopped before it is forwarded', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-halfway-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const forwarded: number[] = [], asked: number[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1_000, log: () => {},
    halfway: task => { asked.push(task.id); },
    herdr: { async prompt() {}, async getAgent() { return undefined; }, async sendKeys() {} } as never,
    sessions: { async ensure() { return { state: 'busy' } as never; } },
    away: {
      forward(task: AgentTask) { forwarded.push(task.id); },
      action() { return { status: 'idle' }; },
    } });
  const task = store.createAgentTask({ title: 'away', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  store.setAgentTaskStatus(task.id, 'idle', 1_000);
  await router.pump();
  assert.deepEqual(asked, [task.id], 'the ask runs on the Mac that keeps the report');
  assert.ok(forwarded.includes(task.id), 'and the question still goes over');
  // A turn under way is not asked; only an idle stand-in is.
  store.setAgentTaskStatus(task.id, 'running', 1_000);
  await router.pump();
  assert.deepEqual(asked, [task.id]);
});
