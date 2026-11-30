// 复评 N1、N2：回到本机重新落座时，带上这一单自己的按量同意和私密标记。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { bindLocalTask } from '../src/models/task-local.ts';
import { markPrivateTask } from '../src/security/privacy-state.ts';

function setup(t: test.TestContext, accounts: Record<string, unknown>) {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-local-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out'), failSends: 0 }, outbox: { retryBaseMs: 1000 },
    agents: { claude: { label: 'Claude', runner: 'claude', accounts } } }));
  const task = store.createAgentTask({ title: '回本机', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app',
    selection: JSON.stringify({ model: { ns: 'anthropic', id: 'claude-opus-5-5' }, effort: 'medium' }) }, () => '整理一下周报', 1000);
  return { store, home, task };
}
const opus = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['medium'] }];

test('N1：这一单在新建时同意过按量，回到本机落座照样认，不停住', t => {
  const { store, home, task } = setup(t, { own: { label: 'API', cost: 'metered', private: true, models: opus } });
  assert.equal(bindLocalTask(store, store.agentTask(task.id)!, home, 2000), false, '没同意过就不用按量');
  store.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  store.metadata(`task-metered:${task.id}`, true);
  assert.equal(bindLocalTask(store, store.agentTask(task.id)!, home, 3000), true);
  assert.equal(store.agentTask(task.id)!.seat, 'claude/own:claude-opus-5-5@medium');
});

test('N2：任务后来被标成私密，回到本机不再按账号 privacy 换账号', t => {
  const { store, home, task } = setup(t, {
    aaa: { label: 'Open', cost: 'subscription', private: false, models: opus },
    zzz: { label: 'Private', cost: 'subscription', private: true, models: opus } });
  markPrivateTask(store, task.id);
  assert.equal(bindLocalTask(store, store.agentTask(task.id)!, home, 2000), true);
  assert.equal(store.agentTask(task.id)!.seat, 'claude/aaa:claude-opus-5-5@medium');
});

test('已知小问题：这台跑不了任务选的模型时，重开说清原因，任务保持原样', async t => {
  const { reopenTask } = await import('../src/agent/reopen.ts');
  const { store, home, task } = setup(t, { own: { label: 'Codex only', cost: 'subscription', private: true, models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet' }] } });
  store.prepare("UPDATE agent_tasks SET status='stopped' WHERE id=?").run(task.id);
  const result = await reopenTask(store, home, task.id, undefined, new Set(), 2000, true);
  assert.equal('error' in result && result.error, 'task-state');
  assert.match('note' in result ? String(result.note) : '', /没有重新打开：原来的模型用不了：这台没有这个模型；没有配置默认模型/);
  assert.equal(store.agentTask(task.id)!.status, 'stopped');
  assert.equal(store.agentTask(task.id)!.seat, null);
});

test('任务读取把别名座位投影成落座全名，Heya 换模型菜单直接按 seat 回显', async t => {
  const { taskPresentation } = await import('../src/channels/app/tasks.ts');
  const { store, task } = setup(t, { own: { label: 'Own', cost: 'subscription', private: true, models: opus } });
  store.prepare('UPDATE agent_tasks SET seat=?, lead=? WHERE id=?').run('claude-opus', 'claude/own:claude-opus-5-5@medium', task.id);
  const projected = store.agentTask(task.id)!;
  assert.equal(projected.seat, 'claude/own:claude-opus-5-5@medium');
  assert.equal(projected.lead, projected.seat);
  assert.equal((taskPresentation(store, projected) as { leadPick?: string }).leadPick, undefined, '投影后的座位已是全名，不重复给 leadPick');
  store.prepare('UPDATE agent_tasks SET seat=lead WHERE id=?').run(task.id);
  assert.equal((taskPresentation(store, store.agentTask(task.id)!) as { leadPick?: string }).leadPick, undefined, '座位就是全名时不重复');
});
