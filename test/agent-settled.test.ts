import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/index.ts';
import { isSettled, notSettled, SETTLED_RECHECK_MS, settledView, settledViewRecheck, tellSettledParent } from '../src/agent/settled.ts';
import { SETTLED_TELL_GAP_MS, tellParent } from '../src/agent/task-family.ts';
import { markTaskPlan, setTaskPlan } from '../src/store/task-plans.ts';
import { setTaskDirWait } from '../src/store/task-dir-lock.ts';
import { addColumn } from '../src/store/columns.ts';

// 「已停稳」 by the facts, not by a 「收工」 line: an idle task with nothing queued or sent, no
// card or held queue, a plain report event that asks the owner nothing, no background work that is
// not a service, no directory wait, no unfinished schedule of its own, no child still at work, and no plan
// step left unticked. A child that settles tells its parent once per report.
const N = 10_000_000;

function fixture() {
  const store = new Store(':memory:');
  let serial = 0;
  const make = (title: string, parent?: number) => {
    const task = store.createAgentTask({ title, ...(parent ? { parent } : {}), cwd: '/nonexistent', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '', N);
    // The first dispatch is answered so the task can sit idle, as it does between turns.
    store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${task.id}`);
    store.setAgentTaskStatus(task.id, 'idle', N);
    return task.id;
  };
  // A normal round reports its destination: done, unless the case is about an ask/error.
  const report = (id: number, text: string, at: number, event: 'report' | 'error' | 'blocked' = 'report') => {
    store.reportAgentTask(`r${id}-${++serial}`, [], id, text, 'answered', at, event);
    if (event === 'report') store.setTaskDestination(id, 'done', '', at);
    store.setAgentTaskStatus(id, 'idle', at);
  };
  const facts = (id: number, now = N + 1000) => settledView(store, store.agentTask(id)!, now).facts;
  const session = (id: number) => store.createAgentSession({ logical: `task:${id}`, kind: 'claude', agentName: `pal-task-${id}`, cwd: '/nonexistent', tokenHash: id.toString(16).padStart(64, '0') }, N + 500);
  return { store, make, report, facts, session };
}

test('a plain report with nothing left under it is settled', t => {
  const f = fixture(); t.after(() => f.store.close());
  const id = f.make('S');
  f.report(id, '已经改好了，没有别的事。', N + 1000);
  assert.equal(notSettled(f.facts(id)), undefined);
  assert.equal(isSettled(f.facts(id)), true);
});

test('a task still running, or with words waiting, is not settled', t => {
  const f = fixture(); t.after(() => f.store.close());
  const running = f.make('R');
  f.report(running, '还在改。', N + 1000);
  f.store.setAgentTaskStatus(running, 'running', N + 1100);
  assert.equal(notSettled(f.facts(running)), 'status');
  const queued = f.make('Q');
  f.report(queued, '还在改。', N + 1000);
  f.store.sendAgentTask(queued, '再改一处', N + 1100);
  f.store.setAgentTaskStatus(queued, 'idle', N + 1200);
  assert.equal(notSettled(f.facts(queued)), 'queued');
});

test('a card, a held queue or a pending approval keeps it from settling', t => {
  const f = fixture(); t.after(() => f.store.close());
  const held = f.make('Held');
  f.report(held, '还在改。', N + 1000);
  f.store.holdAgentQueue(`task:${held}`, N + 1100);
  assert.equal(notSettled(f.facts(held)), 'card');
  const approval = f.make('Approval');
  f.report(approval, '还在改。', N + 1000);
  const s = f.session(approval);
  f.store.createApproval(`agent:${s.id}:toolu_1`, 'Bash', {}, 'app', N + 60_000, N + 1100);
  assert.equal(notSettled(f.facts(approval)), 'card');
});

test('background work is not settled; a service left up is', t => {
  const f = fixture(); t.after(() => f.store.close());
  const id = f.make('B');
  f.report(id, '跑起来了。', N + 1000);
  const s = f.session(id);
  f.store.setAgentBackground(s.id, JSON.stringify([{ id: 'b1', kind: 'command', label: '跑构建', startedAt: N + 1100 }]));
  assert.equal(notSettled(f.facts(id, N + 2000)), 'work');
  f.store.setAgentBackground(s.id, JSON.stringify([{ id: 'b2', kind: 'command', label: '服务', startedAt: N + 1100, service: true }]));
  assert.equal(notSettled(f.facts(id, N + 2000)), undefined);
});

test('a task with no report yet, or one waiting for its directory, is not settled', t => {
  const f = fixture(); t.after(() => f.store.close());
  const empty = f.make('Empty');
  assert.equal(notSettled(f.facts(empty)), 'no-report');
  const dir = f.make('Dir');
  f.report(dir, '等目录。', N + 1000);
  setTaskDirWait(f.store.db, dir, { root: '/work/x', since: N + 1100, holder: { kind: 'task', task: 99, title: '别的任务' } });
  assert.equal(notSettled(f.facts(dir)), 'dir');
});

test('its own schedule, an open child, or an unticked plan is not settled', t => {
  const f = fixture(); t.after(() => f.store.close());
  const scheduled = f.make('Scheduled');
  f.report(scheduled, '等明天再看。', N + 1000);
  f.store.createAgentSchedule({ title: '明天再看', rule: { at: '2026-11-17 10:00' }, prompt: '看一眼' }, null, 'app', N + 1100, scheduled);
  assert.equal(notSettled(f.facts(scheduled)), 'scheduled');
  const parent = f.make('Parent');
  f.report(parent, '派了子任务。', N + 1000);
  f.make('Child', parent);
  assert.equal(notSettled(f.facts(parent)), 'children');
  const planned = f.make('Planned');
  f.report(planned, '做了一半。', N + 1000);
  setTaskPlan(f.store.db, planned, ['第一步', '第二步'], N + 1100);
  markTaskPlan(f.store.db, planned, [1], true, N + 1200);
  assert.equal(notSettled(f.facts(planned)), 'plan');
  markTaskPlan(f.store.db, planned, [2], true, N + 1300);
  assert.equal(notSettled(f.facts(planned)), undefined);
});

// 老板 2026-11-20 #1241：任务不再自己关，做完的子任务会一直开着；它已停稳就不再挡住上级，只有还在
// 干活的子任务算「下面还有事」。
test('a child that settled but stays open does not keep its parent from settling', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('Parent');
  f.report(parent, '派了子任务，都做完了。', N + 1000);
  const child = f.make('Child', parent);
  f.report(child, '已经做完了，没有别的事。', N + 2000);
  assert.equal(isSettled(f.facts(child, N + 3000)), true);
  assert.equal(f.store.agentTask(child)!.status, 'idle', 'no task closes on its own');
  assert.equal(notSettled(f.facts(parent, N + 3000)), undefined, 'a settled child still open holds nothing back');
  // A child that wrote 收工 is settled too, and stays open the same way.
  const done = f.make('Done');
  f.report(done, '做完了。\n收工', N + 2000);
  assert.equal(isSettled(f.facts(done, N + 3000)), true);
  assert.equal(f.store.agentTask(done)!.status, 'idle');
  // Spoken to again, the child is at work and holds the parent once more.
  f.store.sendAgentTask(child, '再改一处', N + 4000);
  f.store.setAgentTaskStatus(child, 'idle', N + 5000);
  assert.equal(notSettled(f.facts(parent, N + 6000)), 'children');
  // Running, it does too.
  f.store.setAgentTaskStatus(child, 'running', N + 7000);
  assert.equal(notSettled(f.facts(parent, N + 8000)), 'children');
  // A parent with a settled child still under it counts as settled, and tells its own parent so.
  const top = f.make('Top'), mid = f.make('Mid', top), leaf = f.make('Leaf', mid);
  f.report(mid, '都做完了，没有别的事。', N + 1000);
  f.report(leaf, '都做完了，没有别的事。', N + 2000);
  assert.equal(notSettled(f.facts(mid, N + 3000)), undefined);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(mid)!, N + 3000), true);
});

test('a report that asks the owner, one that hands pal a command, or an error/blocked notice is not settled', t => {
  const f = fixture(); t.after(() => f.store.close());
  const decide = f.make('Decide');
  f.report(decide, '要你定：上不上线。', N + 1000);
  assert.equal(notSettled(f.facts(decide)), 'asks');
  const question = f.make('Question');
  f.report(question, '问你：用哪个名字？', N + 1000);
  assert.equal(notSettled(f.facts(question)), 'asks');
  const does = f.make('Does');
  f.report(does, '要你做：在手机上点一下确认。', N + 1000);
  assert.equal(notSettled(f.facts(does)), 'asks');
  const handed = f.make('Handoff');
  f.report(handed, '改好了，还要 pal 重启一下：\n\n交给 pal：\n```\npal daemon restart --if-idle\n```', N + 1000);
  assert.equal(notSettled(f.facts(handed)), 'asks');
  const failed = f.make('Failed');
  f.report(failed, '出错了。', N + 1000, 'error');
  assert.equal(notSettled(f.facts(failed)), 'event');
  const blocked = f.make('Blocked');
  f.report(blocked, '卡住了。', N + 1000, 'blocked');
  assert.equal(notSettled(f.facts(blocked)), 'event');
});

test('a settled child tells its parent once per report, and again after a new one', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P'), child = f.make('C', parent);
  const notes = () => (f.store.db.prepare("SELECT content FROM agent_requests WHERE logical=? ORDER BY rowid").all(`task:${parent}`) as { content: string }[]);
  f.report(child, '已经做完了，没有别的事。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000), true);
  assert.equal(notes().length, 2, 'its first dispatch and the note');
  assert.match(notes()[1]!.content, /停下了，没有在跑的东西，也没问老板/);
  assert.match(notes()[1]!.content, /已经做完了，没有别的事。/);
  // The same report tells it no more.
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1100), false);
  assert.equal(notes().length, 2);
  // Said something to, it runs again; a new report tells the parent again, once the ten-minute gap is over.
  f.store.sendAgentTask(child, '再改一处', N + 2000);
  f.store.setAgentTaskStatus(child, 'running', N + 2000);
  f.store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${child}`);
  const later = N + 1000 + SETTLED_TELL_GAP_MS;
  f.report(child, '又改了一处，这次停了。', later);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, later), true);
  assert.equal(notes().length, 3);
  assert.match(notes()[2]!.content, /又改了一处，这次停了。/);
});

test('a child that wrote 收工 keeps the old done note, and does not add a settled one', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P'), child = f.make('C', parent);
  const notes = () => (f.store.db.prepare("SELECT content FROM agent_requests WHERE logical=? ORDER BY rowid").all(`task:${parent}`) as { content: string }[]);
  f.report(child, '做完了。\n收工', N + 1000);
  assert.equal(notes().length, 2, 'its first dispatch and the done note');
  assert.match(notes()[1]!.content, /已收工/);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1100), false);
  assert.equal(notes().length, 2);
});

test('a child with no parent, or one that is not settled, tells no one', t => {
  const f = fixture(); t.after(() => f.store.close());
  const alone = f.make('Alone');
  f.report(alone, '做完了。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(alone)!, N + 1000), false);
  const parent = f.make('P'), child = f.make('C', parent);
  f.report(child, '要你定：上不上线。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000), false);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM agent_requests WHERE logical=? AND content LIKE '%停下了，没有在跑的东西%'").get(`task:${parent}`)!.n, 0,
    'nothing settled is told; the question went to the parent as askParent says');
});

test('a child whose live session has not ended its turn tells its parent nothing yet', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P'), child = f.make('C', parent);
  const session = f.session(child);
  f.store.updateAgentSessionIds(session.id, { workspaceId: 'ws-1' });
  f.store.setAgentSessionStatus(session.id, 'active', N);
  f.report(child, '做完了，没有别的事。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000), false, 'no Stop yet');
  // An end from an earlier turn is not this report's Stop.
  f.store.recordAgentTurn(session.id, undefined, N - 10_000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1100), false);
  // The Stop that wrote the report: its end is that same moment (ingest.ts records both with one now).
  f.store.recordAgentTurn(session.id, undefined, N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1200), true);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM agent_requests WHERE logical=? AND content LIKE '%停下了，没有在跑的东西%'").get(`task:${parent}`)!.n, 1);
});

// The review of #1042: a task that never settles must not be read again every second, even when
// another write moves the store token the memo is kept under.
test('a task that is not settled is read again a minute on, not every pass', t => {
  const f = fixture(); t.after(() => f.store.close());
  const id = f.make('Planned');
  f.report(id, '做了一半。', N + 1000);
  setTaskPlan(f.store.db, id, ['第一步'], N + 1100);
  const first = settledViewRecheck(f.store, f.store.agentTask(id)!, N + 2000)!;
  assert.equal(notSettled(first.facts), 'plan');
  f.make('Other');
  assert.equal(settledViewRecheck(f.store, f.store.agentTask(id)!, N + 2000 + SETTLED_RECHECK_MS - 1), undefined, 'skipped within the minute');
  assert.equal(notSettled(settledViewRecheck(f.store, f.store.agentTask(id)!, N + 2000 + SETTLED_RECHECK_MS)!.facts), 'plan', 'read again a minute on');
});

test('a settled note does not stop a later closed or stopped note', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P');
  const notes = (child: number) => (f.store.db.prepare("SELECT content FROM agent_requests WHERE logical=? ORDER BY rowid").all(`task:${parent}`) as { content: string }[])
    .filter(row => row.content.includes(`任务 #${child}「`));
  const stoppedChild = f.make('S', parent);
  f.report(stoppedChild, '先停一下。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(stoppedChild)!, N + 1000), true);
  f.store.setAgentTaskStatus(stoppedChild, 'stopped', N + 2000);
  assert.match(notes(stoppedChild).at(-1)!.content, /已被停下/);
  const closedChild = f.make('C', parent);
  f.report(closedChild, '做完了。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(closedChild)!, N + 1000), true);
  f.store.setAgentTaskStatus(closedChild, 'closed', N + 2000);
  assert.doesNotMatch(notes(closedChild).at(-1)!.content, /已被关闭/);
  // Another report's closed note is not blocked by the settled row.
  const later = f.make('L', parent);
  f.report(later, '一。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(later)!, N + 1000), true);
  const reportId = f.store.latestAppTaskReport(later)!;
  assert.equal(tellParent(f.store, f.store.agentTask(later)!, 'closed', '结果', N + 2000, `${reportId}-other`), true);
  // The same end on the same report is once; another end on it still goes.
  assert.equal(tellParent(f.store, f.store.agentTask(later)!, 'stopped', '结果', N + 3000, reportId), true);
  assert.equal(tellParent(f.store, f.store.agentTask(later)!, 'stopped', '结果', N + 4000, reportId), false);
  assert.equal(tellParent(f.store, f.store.agentTask(later)!, 'closed', '结果', N + 5000, reportId), true);
});

// The review of #1042: a parent that answers each settled note with more work must not ping-pong the
// child every turn; two settled notes are ten minutes apart.
test('two settled notes for one child are ten minutes apart', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P'), child = f.make('C', parent);
  f.report(child, '第一件做完了。', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000), true);
  f.report(child, '第二件也做完了。', N + 2000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 2000), false, 'too soon');
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000 + SETTLED_TELL_GAP_MS - 1), false);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000 + SETTLED_TELL_GAP_MS), true);
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM agent_requests WHERE logical=? AND content LIKE '%停下了，没有在跑的东西%'").get(`task:${parent}`)!.n, 2);
});

// The review of #1042: a parent already closed (or no longer open) is given up once for that report;
// the pass keeps no longer asking it, and a later report is still new.
test('a child whose parent is no longer open gives that report up once', t => {
  const f = fixture(); t.after(() => f.store.close());
  const parent = f.make('P'), child = f.make('C', parent);
  f.report(child, '做完了。', N + 1000);
  f.store.setAgentTaskStatus(parent, 'closed', N + 1000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 1000), false);
  f.store.prepare('UPDATE agent_tasks SET status=? WHERE id=?').run('idle', parent);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 2000), false, 'given up for this report');
  f.report(child, '又做完了一件。', N + 3000);
  assert.equal(tellSettledParent(f.store, f.store.agentTask(child)!, N + 3000), true);
});

// The review of #1042: two processes may both find a column missing and both ALTER; the loser's
// "duplicate column name" only says the other one won.
test('adding a column that is already there does not throw', t => {
  const store = new Store(':memory:'); t.after(() => store.close());
  store.db.exec('CREATE TABLE dup (id INTEGER PRIMARY KEY)');
  addColumn(store.db, 'ALTER TABLE dup ADD COLUMN note TEXT');
  assert.doesNotThrow(() => addColumn(store.db, 'ALTER TABLE dup ADD COLUMN note TEXT'));
  assert.throws(() => addColumn(store.db, 'ALTER TABLE missing ADD COLUMN note TEXT'), /no such table/);
});
