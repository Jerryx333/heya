// old request text moves to heya-archive.db; everything that reads it reads the same.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, taskLogical } from '../src/store/index.ts';
import { ARCHIVE_FILE, ARCHIVE_MISSING, archiveRequests, unarchiveRequests } from '../src/store/request-archive.ts';
import { taskPrompt, taskReportText, relayPrompt } from '../src/agent/tasks.ts';
import { taskTrace } from '../src/agent/history.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';
import { searchApp } from '../src/channels/app/search.ts';
import { taskOutputs } from '../src/channels/app/pages.ts';
import { dailyBackup } from '../src/backup/index.ts';

const day = 86_400_000, now = Date.parse('2026-12-20T03:00:00Z'), old = now - 40 * day;
const UTC = { timezone: 'UTC' };

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-archive-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const output = join(home, '成果.md');
  writeFileSync(output, '# 成果\n');
  // A task that ended 35 days ago: its start (with the long task rules), a report
  // naming a file, a follow-up and its report.
  const done = store.createAgentTask({ title: '归档测试', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' },
    id => taskPrompt(id, '把旧记录挪走，关键字 蓝鲸'), old);
  const report = (task: { id: number; title: string }, source: string, ids: string[], body: string, at: number) =>
    store.reportAgentTask(source, ids, task.id, taskReportText(task, 'report', body), 'answered', at);
  report(done, 'done-1', [`task:${done.id}:1`], `做完了，蓝鲸搬好了\n成果：${output}\n念：搬好了`, old + 1000);
  store.enqueueAgentRequest({ requestId: `task:${done.id}:2`, logical: taskLogical(done.id), destination: 'app', replyTo: 'app', content: relayPrompt(done.id, '再核对一遍') }, old + 2000);
  report(done, 'done-2', [`task:${done.id}:2`], '核对过了，蓝鲸没少', old + 3000);
  store.setAgentTaskStatus(done.id, 'closed', now - 35 * day);
  // A task still open, its old rows stay.
  const open = store.createAgentTask({ title: '还在做', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, '慢慢做 蓝鲸'), old);
  report(open, 'open-1', [`task:${open.id}:1`], '第一轮 蓝鲸', old + 1000);
  // The main session: an old answered message, an old one still waiting, a young one.
  const main = (requestId: string, content: string, at: number) => store.enqueueAgentRequest({ requestId, logical: 'main', destination: 'app', replyTo: 'app', content }, at);
  main('app:old', '老板很久以前说的 蓝鲸', old);
  store.db.prepare("UPDATE agent_requests SET status='answered',updatedAt=? WHERE requestId='app:old'").run(old);
  main('app:queued', '还排着的 蓝鲸', old);
  main('app:young', '最近说的 蓝鲸', now - 2 * day);
  store.db.prepare("UPDATE agent_requests SET status='answered',updatedAt=? WHERE requestId='app:young'").run(now - 2 * day);
  store.addCard('fact', '蓝鲸', '老板的项目代号是蓝鲸', old);
  return { home, store, done, open, output };
}

// Everything the issue lists that reads requests, as the owner and heya see it.
function views(store: Store, ids: { done: number; open: number }) {
  const requests = store.db.prepare('SELECT requestId FROM agent_requests ORDER BY rowid').all().map(row => String(row.requestId));
  return {
    trace: taskTrace(store, ids.done, UTC),
    timeline: [ids.done, ids.open].map(id => taskTimeline(store, id, true)),
    page: taskTimeline(store, ids.done),
    search: searchApp(store, '蓝鲸'),
    outputs: taskOutputs(store),
    first: store.firstAgentRequest(taskLogical(ids.done)),
    requests: requests.map(id => store.agentRequest(id)),
    byRowid: store.agentRequestByRowid(1),
    memory: store.searchCards('蓝鲸'),
    rowids: store.db.prepare('SELECT rowid AS r, requestId FROM agent_requests ORDER BY rowid').all().map(row => ({ ...row })),
  };
}

test('archiving moves only finished old text and every reader reads the same as before', t => {
  const { home, store, done, open } = fixture(t);
  const before = views(store, { done: done.id, open: open.id });
  assert.ok((before.outputs as unknown[]).length === 1 && before.search.hits.length > 0, 'the fixture has outputs and hits');
  const result = archiveRequests(store.db, now);
  const moved = store.db.prepare("SELECT requestId FROM agent_requests WHERE archivedAt IS NOT NULL ORDER BY rowid").all().map(row => String(row.requestId));
  assert.deepEqual(moved.filter(id => !id.startsWith('task-report:')), [`task:${done.id}:1`, `task:${done.id}:2`, 'app:old']);
  assert.equal(moved.filter(id => id.startsWith('task-report:')).length, 2, "the ended task's two reports; the open task's report stays");
  assert.equal(result.archived, 5);
  assert.ok(result.bytesOut < result.bytesIn);
  assert.equal(Number(store.db.prepare("SELECT count(*) n FROM agent_requests WHERE archivedAt IS NOT NULL AND content<>''").get()!.n), 0, 'heya.db keeps no text of them');
  assert.ok(existsSync(join(home, ARCHIVE_FILE)));
  assert.deepEqual(views(store, { done: done.id, open: open.id }), before);
  // Another connection (the CLI) reads the same; a second run moves nothing.
  const cli = new Store(join(home, 'heya.db'));
  try { assert.deepEqual(views(cli, { done: done.id, open: open.id }), before); } finally { cli.close(); }
  assert.equal(archiveRequests(store.db, now).archived, 0);
  assert.deepEqual(views(store, { done: done.id, open: open.id }), before);
});

test('a lost archive reads as a notice, never an error; a crash between the two writes is redone', t => {
  const { home, store, done } = fixture(t);
  // As if the archive was written and heya stopped before heya.db was: a stale copy.
  archiveRequests(store.db, now);
  const archive = new DatabaseSync(join(home, ARCHIVE_FILE));
  archive.prepare("UPDATE archived_requests SET body=X'00' WHERE requestId='app:old'").run();
  store.db.prepare("UPDATE agent_requests SET content='老板很久以前说的 蓝鲸', archivedAt=NULL WHERE requestId='app:old'").run();
  assert.equal(archiveRequests(store.db, now).archived, 1);
  assert.equal(store.agentRequest('app:old')!.content, '老板很久以前说的 蓝鲸');
  archive.close();
  for (const name of readdirSync(home)) if (name.startsWith(ARCHIVE_FILE)) rmSync(join(home, name));
  const cli = new Store(join(home, 'heya.db'));
  try {
    assert.equal(cli.agentRequest('app:old')!.content, ARCHIVE_MISSING);
    assert.equal(cli.firstAgentRequest(taskLogical(done.id)), ARCHIVE_MISSING);
    assert.doesNotThrow(() => taskTrace(cli, done.id, UTC));
  } finally { cli.close(); }
});

test('a request whose batch is still open stays', t => {
  const { store } = fixture(t);
  store.db.prepare("UPDATE agent_requests SET batchId='b1' WHERE requestId IN ('app:old','app:queued')").run();
  archiveRequests(store.db, now);
  assert.equal(store.db.prepare("SELECT archivedAt FROM agent_requests WHERE requestId='app:old'").get()!.archivedAt, null);
});

test('the daily backup archives after backing up, and carries the archive from then on', async t => {
  const { home, store } = fixture(t);
  const core = { backup: async (path: string) => { writeFileSync(path, ''); } };
  const at = new Date('2026-12-20T04:30:00Z'), config = { at: '04:00', keep: 5 };
  await dailyBackup(home, config, 'UTC', at, core, store, () => {});
  assert.deepEqual(readdirSync(join(home, 'backups', '2026-12-20')).sort(), ['heya.db.gz', 'state.db.gz'], 'no archive yet at the first backup');
  assert.equal(store.readMetadata('archiveDate'), '2026-12-20');
  assert.ok(existsSync(join(home, ARCHIVE_FILE)));
  await dailyBackup(home, config, 'UTC', new Date('2026-12-21T04:30:00Z'), core, store, () => {});
  assert.deepEqual(readdirSync(join(home, 'backups', '2026-12-21')).sort(), ['heya-archive.db.gz', 'heya.db.gz', 'state.db.gz']);
});

test('a task reopened between the pick and the clear keeps its text', t => {
  const { store, done } = fixture(t);
  // The clear re-checks the whole choice: reopen the task as the first archive write commits.
  const original = DatabaseSync.prototype.exec;
  t.after(() => { DatabaseSync.prototype.exec = original; });
  let reopened = false;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (sql === 'COMMIT' && this !== store.db && !reopened) { reopened = true; store.db.prepare("UPDATE agent_tasks SET status='running' WHERE id=?").run(done.id); }
    return original.call(this, sql);
  };
  archiveRequests(store.db, now);
  assert.ok(reopened);
  assert.equal(store.db.prepare('SELECT archivedAt FROM agent_requests WHERE requestId=?').get(`task:${done.id}:1`)!.archivedAt, null);
  assert.ok(String(store.db.prepare('SELECT content FROM agent_requests WHERE requestId=?').get(`task:${done.id}:1`)!.content).includes('蓝鲸'));
});

test('before a code rollback every archived text goes back into heya.db', t => {
  const { store, done, open } = fixture(t);
  const before = views(store, { done: done.id, open: open.id });
  archiveRequests(store.db, now);
  assert.deepEqual(unarchiveRequests(store.db), { restored: 5, missing: 0 });
  assert.equal(Number(store.db.prepare('SELECT count(*) n FROM agent_requests WHERE archivedAt IS NOT NULL').get()!.n), 0);
  // What older code reads, plain SQL, has the text again.
  assert.match(String(store.db.prepare("SELECT content FROM agent_requests WHERE requestId='app:old'").get()!.content), /蓝鲸/);
  assert.deepEqual(views(store, { done: done.id, open: open.id }), before);
});
