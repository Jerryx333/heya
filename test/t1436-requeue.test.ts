import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/index.ts';
import { setTaskSafeguard } from '../src/store/task-safeguards.ts';
import { setTaskDestination } from '../src/store/task-destinations.ts';

test('requeue selects only expired idle tasks, and only explicit send enqueues once', async () => {
  const { requeueExpired } = await import('../src/agent/task-requeue-expired.ts');
  const store = new Store(':memory:');
  try {
    function task(title: string, status: 'idle' | 'running', note: string, item = '') {
      const { id } = store.createAgentTask({ title, cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 100);
      store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${id}`);
      store.setAgentTaskStatus(id, status, 200);
      setTaskDestination(store.db, id, 'do', note, 200, undefined, item);
      return id;
    }
    const note = task('note', 'idle', '审批卡已过期');
    const item = task('item', 'idle', '', '超时未批');
    task('running', 'running', '审批卡过期');
    task('unrelated', 'idle', '证书过期');
    const done = task('done', 'idle', '审批卡过期');
    setTaskDestination(store.db, done, 'done', '审批卡过期', 200);
    const hosted = task('hosted', 'idle', '审批卡过期');
    store.prepare("UPDATE agent_tasks SET via='peer' WHERE id=?").run(hosted);
    const blocked = task('blocked', 'idle', '审批卡过期');
    setTaskSafeguard(store, blocked, '停住', 'fixture', false);
    assert.deepEqual(requeueExpired(store), { ok: true, tasks: [note, item], sent: [] });
    assert.equal(store.dispatchableAgentRequests(`task:${note}`).length, 0);
    assert.deepEqual(requeueExpired(store, true), { ok: false, error: 'not-asked' });
    assert.deepEqual(requeueExpired(store, true, 'main:owner', (id, text, cause) => {
      assert.equal(cause, 'main:owner');
      return store.sendAgentTask(id, text, 300, undefined, { cause });
    }), { ok: true, tasks: [note, item], sent: [note, item] });
    assert.match(store.dispatchableAgentRequests(`task:${note}`)[0]!.content, /请等批准后再执行/);
    assert.deepEqual(requeueExpired(store, true, 'main:owner', () => assert.fail('duplicate send')), { ok: true, tasks: [], sent: [] });
  } finally { store.close(); }
});
