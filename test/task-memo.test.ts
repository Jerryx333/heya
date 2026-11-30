import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { memoInScope, memoOpenTasks, memoScope, memoSession, memoTask } from '../src/store/task-memo.ts';

function fixture(t: { after: (fn: () => void) => void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-memo-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const id = Number(store.db.prepare("INSERT INTO agent_tasks(title,cwd,kind,outlet,status,turns,createdAt,updatedAt) VALUES ('T',?,'claude','app','idle',1,1,1)").run(home).lastInsertRowid);
  return { home, store, id };
}

test('a kept read follows this connection\'s writes and nothing else reads twice', t => {
  const { store, id } = fixture(t);
  let reads = 0;
  const read = store.agentTask.bind(store);
  store.agentTask = (n: number) => { reads++; return read(n); };
  assert.equal(memoTask(store, id)?.title, 'T');
  assert.equal(memoTask(store, id)?.title, 'T');
  assert.equal(reads, 1);
  store.db.prepare('UPDATE agent_tasks SET title=? WHERE id=?').run('U', id);
  assert.equal(memoTask(store, id)?.title, 'U');
  assert.equal(reads, 2);
});

test('another connection\'s commit is seen at once', t => {
  const { home, store, id } = fixture(t);
  assert.equal(memoOpenTasks(store).length, 1);
  const other = new Store(join(home, 'heya.db'));
  try { other.db.prepare("UPDATE agent_tasks SET status='closed' WHERE id=?").run(id); } finally { other.close(); }
  assert.equal(memoOpenTasks(store).length, 0);
});

test('nothing read inside a transaction outlives its rollback', t => {
  const { store, id } = fixture(t);
  assert.equal(memoTask(store, id)?.title, 'T');
  assert.throws(() => store.transaction(() => {
    store.db.prepare('UPDATE agent_tasks SET title=? WHERE id=?').run('U', id);
    assert.equal(memoTask(store, id)?.title, 'U');
    throw new Error('undo');
  }));
  assert.equal(memoTask(store, id)?.title, 'T');
});

test('each caller gets its own copy', t => {
  const { home, store, id } = fixture(t);
  store.createAgentSession({ logical: `task:${id}`, kind: 'claude', agentName: 'a', cwd: home, tokenHash: '0'.repeat(64) }, 1);
  const first = memoSession(store, `task:${id}`)!;
  first.agentName = 'changed';
  assert.equal(memoSession(store, `task:${id}`)?.agentName, 'a');
  memoOpenTasks(store)[0]!.title = 'changed';
  assert.equal(memoOpenTasks(store)[0]!.title, 'T');
});

test('a scope asks for the token once, and the next read outside sees what changed', t => {
  const { store, id } = fixture(t);
  let tokens = 0;
  const token = store.changeToken.bind(store);
  store.changeToken = () => { tokens++; return token(); };
  memoScope(store, () => { for (let i = 0; i < 5; i++) memoTask(store, id); memoOpenTasks(store); });
  assert.equal(tokens, 1);
  store.db.prepare('UPDATE agent_tasks SET title=? WHERE id=?').run('U', id);
  assert.equal(memoTask(store, id)?.title, 'U');
});

// the roster (aiw's run files, the clock) was built once per listed task, 200+ ms a Heya frame.
test('a read kept for one scope is read once inside it and again in the next, never outside', t => {
  const { store } = fixture(t);
  let reads = 0;
  const roster = () => memoInScope(store, 'roster', () => ++reads);
  memoScope(store, () => { assert.equal(roster(), 1); assert.equal(roster(), 1); memoScope(store, () => assert.equal(roster(), 1)); });
  assert.equal(reads, 1);
  memoScope(store, () => assert.equal(roster(), 2));
  assert.equal(roster(), 3);
  assert.equal(roster(), 4);
});
