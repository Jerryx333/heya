import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { due } from '../src/computers/outbox.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { taskMeteredOk, localRefusal } from '../src/models/task-local.ts';
import { reopenTask } from '../src/agent/reopen.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { registerRoster } from '../src/team/context.ts';
import type { AgentConfig } from '../src/config/index.ts';

// a metered task another computer handed here keeps the owner's yes, so closing and reopening it works.
const agents = { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { deepseek: { label: 'DeepSeek', cost: 'metered', private: true,
  models: [{ id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', maker: 'deepseek', efforts: ['low', 'high', 'max'] },
    { id: 'other-model', label: '测试备用模型', maker: 'deepseek', efforts: ['low'] }] } } } };
function host(t: import('node:test').TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-metered-reopen-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 }, agents }));
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const handoff = new Handoff({ store, heyaHome: home, taskDir: () => join(home, 'tasks'), now: () => 1000, kinds: ['claude'], log: () => {},
    outlet: () => 'app', poke: () => {}, taskAction: async () => {}, send: async () => [] });
  const start = (id: string, meteredOk?: boolean) => handoff.inbox('A', { envelopes: [{ id, task: 1, epoch: 0, kind: 'start-exact',
    selection: { model: { ns: 'deepseek', id: 'deepseek-flash' }, effort: 'low' }, ...(meteredOk === undefined ? {} : { meteredOk }),
    prompt: '开始', policy: buildGuard({}, [], 60_000) }] });
  return { home, store, start };
}

test('跨机按量任务在接收端记下同意，关掉再打开照样能用', async t => {
  const { home, store, start } = host(t);
  start('paid', true);
  const task = store.openAgentTasks()[0]!;
  assert.equal(task.seat, 'claude-code/deepseek:deepseek-flash@low');
  assert.equal(taskMeteredOk(store, task.id), true);
  assert.equal(localRefusal(store, task, home), undefined);
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(task.id);
  const reopened = await reopenTask(store, home, task.id, activeSeats(store, agents as any), new Set(), 2000, true);
  assert.ok(!('error' in reopened), JSON.stringify(reopened));
  assert.equal(store.agentTask(task.id)!.status, 'idle');
});

test('没带同意的按量任务照旧拒收，也不留同意记录', t => {
  const { store, start } = host(t);
  start('unpaid');
  assert.deepEqual(store.openAgentTasks(), []);
  assert.deepEqual(due(store.db, 'A').map(e => [e.kind, e.reason]), [['refused', 'metered-consent']]);
  assert.equal(store.prepare("SELECT count(*) AS n FROM metadata WHERE key LIKE 'task-metered:%'").get()!.n, 0);
});

test('reopen replacement keeps an exact model contract on the replacement on later reopens', async t => {
  const { home, store, start } = host(t);
  start('paid', true);
  const task = store.openAgentTasks()[0]!;
  const seats = activeSeats(store, agents as any), fallback = 'claude-code/deepseek:other-model@low';
  registerRoster(store, { seats, agent: { seat: fallback } as AgentConfig });
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(task.id);
  const result = await reopenTask(store, home, task.id, seats, new Set([task.seat!]), 2000);
  assert.ok(!('error' in result), JSON.stringify(result));
  assert.equal(result.why, 'seat');
  assert.equal(store.agentTask(task.id)!.seat, fallback);
  assert.equal(JSON.parse(store.agentTask(task.id)!.selection!).model.id, 'other-model');
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=3000 WHERE id=?").run(task.id);
  const again = await reopenTask(store, home, task.id, seats, new Set(), 4000);
  assert.ok(!('error' in again), JSON.stringify(again));
  assert.equal(store.agentTask(task.id)!.seat, fallback);
  assert.equal(taskMeteredOk(store, task.id), true);
});

test('交走后作废的副本不能重新打开', async t => {
  const { home, store, start } = host(t);
  start('paid', true);
  const task = store.openAgentTasks()[0]!;
  store.prepare('INSERT INTO computer_retired(task,origin,originTask) VALUES (?,?,?)').run(task.id, 'A', 1);
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(task.id);
  const reopened = await reopenTask(store, home, task.id, activeSeats(store, agents as any), new Set(), 2000, true);
  assert.ok('error' in reopened && reopened.error === 'task-state');
  assert.equal(reopened.status, 'closed');
  assert.match(reopened.note, /任务已交给另一台电脑.*在那台电脑上打开/);
  assert.equal(store.agentTask(task.id)!.status, 'closed');
});

for (const failure of ['model-missing', 'effort-unsupported']) test(`selection ${failure} reopens on default and updates the model contract`, async t => {
  const { home, store, start } = host(t);
  start('paid', true);
  const task = store.openAgentTasks()[0]!;
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  const models = config.agents['claude-code'].accounts.deepseek.models;
  if (failure === 'model-missing') models.shift(); else models[0].efforts = ['high'];
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  const seats = activeSeats(store, config.agents), fallback = 'claude-code/deepseek:other-model@low';
  registerRoster(store, { seats, agent: { seat: fallback } as AgentConfig });
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(task.id);
  assert.equal(localRefusal(store, store.agentTask(task.id)!, home), failure);
  const result = await reopenTask(store, home, task.id, seats, new Set(), 2000);
  assert.ok(!('error' in result), JSON.stringify(result));
  assert.equal(result.why, 'seat');
  assert.match(result.note!, /原来的模型.*用不了.*已换成/);
  assert.doesNotMatch(result.note!, /claude-code\/|@low|座位/);
  assert.equal(store.agentTask(task.id)!.seat, fallback);
  assert.equal(JSON.parse(store.agentTask(task.id)!.selection!).model.id, 'other-model');
});

for (const failure of ['metered-consent', 'model-missing']) test(`selection fallback refusal explains original and default: ${failure}`, async t => {
  const { home, store, start } = host(t);
  start('paid', true);
  const task = store.openAgentTasks()[0]!;
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  config.agents['claude-code'].accounts.deepseek.models.shift();
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  store.prepare('DELETE FROM metadata WHERE key=?').run(`task-metered:${task.id}`);
  const seats = { ...activeSeats(store, config.agents), legacy: { adapter: 'claude' as const, label: '旧备用', model: 'legacy-model', canLead: true, canMain: true, private: true, cost: 'paid' as const } };
  const fallback = failure === 'model-missing' ? 'legacy' : 'claude-code/deepseek:other-model@low';
  registerRoster(store, { seats, agent: { seat: fallback } as AgentConfig });
  store.prepare("UPDATE agent_tasks SET status='closed', closedAt=1000 WHERE id=?").run(task.id);
  const before = store.agentTask(task.id);
  const result = await reopenTask(store, home, task.id, seats, new Set(), 2000);
  assert.ok('error' in result && result.error === 'task-state');
  assert.match(result.note, /原来的模型.*这台没有这个模型.*默认模型.*用不了/);
  assert.match(result.note, failure === 'metered-consent' ? /按量付费需要重新确认/ : /默认模型.*这台没有这个模型/);
  assert.doesNotMatch(result.note, /重新开一单|claude-code\/|座位/);
  assert.deepEqual(store.agentTask(task.id), before);
});
