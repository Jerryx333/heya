// a host that closed a moved task on its own before the origin heard must not hold the
// task's later envelopes behind a message it can no longer queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';

test('a message to a task the host closed comes back refused and the reopen behind it still runs', async t => {
  const dirs = [mkdtempSync(join(tmpdir(), 'heya-closed-a-')), mkdtempSync(join(tmpdir(), 'heya-closed-b-'))];
  const [a, b] = dirs.map(dir => new Store(join(dir, 'heya.db')));
  for (const s of [a, b]) s.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { a.close(); b.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
  let now = 1_000;
  const actions: [number, string][] = [];
  const base = { now: () => now, kinds: ['claude', 'codex'], log: () => {}, outlet: () => 'app', policy: () => buildGuard({}, [], 60_000) };
  let ha: any, hb: any;
  let hostToOrigin = true;
  ha = new Handoff({ ...base, store: a, heyaHome: dirs[0], taskDir: () => join(dirs[0], 'tasks'), poke: () => {}, taskAction: async () => {},
    send: async (_p: string, envelopes: any[]) => hb.inbox('A', { envelopes }).body.stored });
  hb = new Handoff({ ...base, store: b, heyaHome: dirs[1], taskDir: () => join(dirs[1], 'tasks'), poke: () => {},
    taskAction: async (id: number, action: string) => { actions.push([id, action]); if (action === 'reopen') b.prepare("UPDATE agent_tasks SET status='idle', closedAt=NULL WHERE id=?").run(id); },
    send: async (_p: string, envelopes: any[]) => hostToOrigin ? ha.inbox('B', { envelopes }).body.stored : [] });
  b.taskReportRelays.add(hb.relay.bind(hb));
  const settle = async () => { for (let i = 0; i < 3; i++) { await ha.tick(); await hb.tick(); } };

  const task = a.createAgentTask({ title: 'x', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1_000);
  ha.forward(a.agentTask(task.id)); await settle();
  const hosted = b.openAgentTasks()[0];
  assert.ok(hosted);
  // Host closes it (the owner's Close there); origin has not heard yet.
  hostToOrigin = false;
  b.setAgentTaskStatus(hosted.id, 'closed', 2_000);
  now = 3_000;
  assert.ok(a.sendAgentTask(task.id, '还在吗', now, { requestId: 'owner-1', text: '还在吗' }));
  ha.forward(a.agentTask(task.id)); await settle();
  // Origin now hears the host's 'closed'.
  hostToOrigin = true; await settle();
  // Owner reopens at the origin and writes again.
  ha.action(a.agentTask(task.id), 'reopen');
  a.sendAgentTask(task.id, '重新开始', 4_000, { requestId: 'owner-2', text: '重新开始' });
  ha.forward(a.agentTask(task.id));
  for (let i = 0; i < 10; i++) { now += 5_000; await settle(); }
  assert.ok(actions.some(([, act]) => act === 'reopen'), 'the reopen reaches the host');
  assert.equal(a.db.prepare("SELECT count(*) AS n FROM computer_outbox WHERE peer='B'").get()!.n, 0, 'nothing left owed');
  assert.ok(b.queuedAgentRequests(`task:${hosted.id}`).some((r: { content: string }) => r.content.includes('重新开始')), 'the message after the reopen is queued there');
  assert.ok((a.prepare("SELECT content FROM agent_requests WHERE logical='main'").all() as { content: string }[]).some(r => r.content.includes('任务在那台电脑上已经关闭，这条消息没有执行')), 'the owner hears the first one was not run');
});
