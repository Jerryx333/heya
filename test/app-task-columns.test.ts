import { COLUMN_WAIT_KIND, ownWaitReason } from '../src/channels/app/task-wait-reason.ts';
import { YOU_REASONS, youActivity } from '../src/channels/app/task-you-actions.ts';
import { TASK_ROUTES } from '../src/channels/app/tasks.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LONG_COMMAND_MS, QUIET_STUCK_MS, logColumnFailure, logColumns, longWorkCheck, taskColumn, taskFacts, type TaskFacts } from '../src/channels/app/task-columns.ts';
import { Store } from '../src/store/index.ts';
import { setTaskDestination } from '../src/store/task-destinations.ts';

// 2026-11-14 18:01 (Jakarta), the moment of the owner's screenshot in #890.
const NOW = Date.UTC(2026, 10, 14, 11, 1);
const MIN = 60_000;
// A fact builder: `destination` is what the report plainly says unless the case names one, and
// `executing` stands for a request really in a turn (the old `status: running` cases).
const facts = (over: Partial<TaskFacts>): TaskFacts => ({
  status: 'idle', card: false, lastEvent: 'report', reportAt: NOW - 10 * MIN, ownerSpokeSince: false, asks: false, does: false,
  incomplete: false, work: [], dirWait: false, scheduled: false, lastActivity: 0, halfwayAsked: true, now: NOW,
  destination: over.destination ?? (over.asks ? 'ask' : over.does ? 'do' : over.scheduled ? 'external' : undefined), executing: over.status === 'running',
  undelivered: false, legacy: false, ...over,
});

test('every owner reason has a reason and applicable actions', () => {
  const examples = {
    card: { card: true },
    error: { lastEvent: 'error' },
    stuck: { lastEvent: 'blocked' },
    undelivered: { undelivered: true, undeliveredSince: NOW - QUIET_STUCK_MS },
    'quiet-stuck': { status: 'running', lastActivity: NOW - QUIET_STUCK_MS },
    'long-command': { work: [{ startedAt: NOW - LONG_COMMAND_MS }], askedAt: NOW - QUIET_STUCK_MS, reportAt: NOW - 40 * MIN },
    halfway: {},
    decide: { asks: true },
    do: { does: true },
    reopened: { lastEvent: 'reopened' },
  } satisfies Record<keyof typeof YOU_REASONS, Partial<TaskFacts>>;
  for (const [reason, example] of Object.entries(examples)) {
    const column = taskColumn(facts(example));
    if (column.column !== 'you') assert.fail(`${reason} must be in you`);
    assert.equal(column.reason, reason);
    const who = { id: 12, title: '子任务' }, context = { cards: 0, paused: false, now: NOW };
    const child = youActivity(10, who, column.reason, context), own = youActivity(12, who, column.reason, context);
    assert.deepEqual(child.who, who);
    assert.ok(child.why.startsWith('子任务 #12 '));
    assert.ok(own.why.length > 0);
    for (const platform of ['mac', 'ios', 'legacy'] as const) {
      for (const id of [10, 12]) assert.ok(youActivity(id, who, column.reason, context, undefined, platform).actions.length > 0,
        `${platform} ${id} ${reason}`);
    }
    assert.ok(own.actions.length > 0);
    assert.ok(child.actions.length > 0);
    for (const action of child.actions) {
      if (action.method === 'open' || action.method === 'client') assert.equal(action.path, '/api/tasks/12');
      else {
        assert.ok(action.path.startsWith('/api/tasks/12/'));
        assert.ok(TASK_ROUTES.has(`POST ${action.path.split('/').at(-1)}`));
      }
    }
  }
});

// The nine tasks of the screenshot as they stood then: five wait
// on the owner, four are under way, one waits for its 10:00 schedule.
const screenshot: [string, TaskFacts, string][] = [
  ['#887 billing error on the other Mac', facts({ lastEvent: 'error' }), 'you:error'],
  ['#886 billing error on the other Mac', facts({ lastEvent: 'error' }), 'you:error'],
  ['#807 held by the usage-limit dialog for 30 hours', facts({ status: 'running', lastEvent: 'blocked', reportAt: NOW - 32 * 60 * MIN, lastActivity: NOW - 33 * 60 * MIN, incomplete: true }), 'you:stuck'],
  ['#871 needs the owner to sign in', facts({ does: true, incomplete: true }), 'you:do'],
  ['#869 needs the owner to press 交给 Heya', facts({ does: true, incomplete: true }), 'you:do'],
  ['#882 packing in the background after its report', facts({ incomplete: true, work: [{ startedAt: NOW - MIN }] }), 'running:background'],
  ['#881 on a step', facts({ status: 'running', lastActivity: NOW - 9 * MIN }), 'running:running'],
  ['#883 on a step', facts({ status: 'running', lastActivity: NOW - 9 * MIN }), 'running:running'],
  ['#885 on a step', facts({ status: 'running', lastActivity: NOW - 3 * MIN }), 'running:running'],
  ['#876 waits for Apple, its schedule at 10:00', facts({ incomplete: true, scheduled: true }), 'waiting:scheduled'],
];

test('the screenshot of #890 lands five in 等你, four in 进行中, one in 在等别的', () => {
  for (const [name, f, want] of screenshot) {
    const got = taskColumn(f);
    assert.equal(`${got.column}:${got.reason}`, want, name);
  }
  const count = (column: string) => screenshot.filter(([, f]) => taskColumn(f).column === column).length;
  assert.deepEqual([count('you'), count('running'), count('waiting')], [5, 4, 1]);
});

test('no destination and no plan waits for Heya to ask', () => {
  // The ask has not gone out yet: the task waits in 在等别的, it is not done and not the owner's.
  assert.deepEqual(taskColumn(facts({ incomplete: true, halfwayAsked: false })), { column: 'waiting', reason: 'asking' });
  // Asked and a later report still unclear: the owner's.
  assert.deepEqual(taskColumn(facts({ incomplete: true, halfwayAsked: true, askedAt: NOW - 10 * MIN, reportAt: NOW - MIN })), { column: 'you', reason: 'halfway' });
});

test('the owner answering a report takes the task out of 等你', () => {
  assert.equal(taskColumn(facts({ asks: true, ownerSpokeSince: true })).column, 'done');
  assert.equal(taskColumn(facts({ lastEvent: 'error', ownerSpokeSince: true })).column, 'done');
  assert.equal(taskColumn(facts({ asks: true })).reason, 'decide');
});

test('what waits on the owner comes before work still running', () => {
  assert.equal(taskColumn(facts({ card: true, status: 'running' })).reason, 'card');
  assert.equal(taskColumn(facts({ lastEvent: 'error', work: [{ startedAt: NOW - MIN }] })).reason, 'error');
  assert.equal(taskColumn(facts({ asks: true, work: [{ startedAt: NOW - MIN }] })).reason, 'decide');
});

test('stuck: a blocked notice until the turn moves on, quiet with nothing running, a long command', () => {
  assert.equal(taskColumn(facts({ status: 'running', lastEvent: 'blocked', lastActivity: NOW - MIN, reportAt: NOW - 5 * MIN })).column, 'running');
  assert.equal(taskColumn(facts({ status: 'running', lastActivity: NOW - QUIET_STUCK_MS })).reason, 'quiet-stuck');
  assert.equal(taskColumn(facts({ status: 'running', lastActivity: NOW - QUIET_STUCK_MS + MIN })).reason, 'running');
  assert.equal(taskColumn(facts({ status: 'running', lastActivity: 0 })).reason, 'quiet-stuck');
  assert.equal(taskColumn(facts({ status: 'running', lastActivity: NOW - QUIET_STUCK_MS, work: [{ startedAt: NOW - MIN }] })).reason, 'running');
  assert.equal(taskColumn(facts({ work: [{ startedAt: NOW - LONG_COMMAND_MS }], askedAt: NOW - QUIET_STUCK_MS, reportAt: NOW - 40 * MIN })).reason, 'long-command');
});

test('long background work: working while it takes steps, Heya asks the task before the owner', () => {
  const long = [{ startedAt: NOW - LONG_COMMAND_MS - 1, label: 'Developer ID 签名公证' }], old = NOW - QUIET_STUCK_MS - MIN;
  // A turn taking steps right now is working, even with a subagent past two hours under it.
  assert.equal(taskColumn(facts({ status: 'running', lastActivity: NOW - 3 * MIN, work: long })).reason, 'running');
  assert.equal(taskColumn(facts({ lastActivity: NOW - 3 * MIN, work: long })).reason, 'background');
  // Its report counts as moving: just reported, not quiet.
  assert.equal(longWorkCheck(facts({ lastActivity: 0, reportAt: NOW - 5 * MIN, work: long })), 'none');
  // An executing turn cannot take a check while it is stuck.
  assert.deepEqual(taskColumn(facts({ status: 'running', lastActivity: NOW - QUIET_STUCK_MS, reportAt: old, work: long })), { column: 'you', reason: 'long-command' });
  // Idle and quiet: Heya asks once before escalating.
  const quiet = facts({ lastActivity: NOW - QUIET_STUCK_MS, work: long, reportAt: old, halfwayAsked: false, askedAt: 0 });
  assert.deepEqual([taskColumn(quiet).reason, longWorkCheck(quiet)], ['asking', 'ask']);
  // A report alone does not renew background activity.
  const answered = facts({ lastActivity: NOW - QUIET_STUCK_MS, work: long, askedAt: old - MIN, reportAt: old });
  assert.deepEqual([taskColumn(answered).reason, longWorkCheck(answered)], ['asking', 'answered']);
  // Asked and no answer since: the owner's.
  const young = facts({ lastActivity: NOW - QUIET_STUCK_MS, work: long, askedAt: NOW - 20 * MIN, reportAt: NOW - 40 * MIN });
  assert.deepEqual([taskColumn(young).reason, longWorkCheck(young)], ['asking', 'none'], 'an ask is not activity');
  const silent = facts({ lastActivity: NOW - QUIET_STUCK_MS, work: long, askedAt: NOW - QUIET_STUCK_MS, reportAt: NOW - 40 * MIN });
  assert.deepEqual([taskColumn(silent).reason, longWorkCheck(silent)], ['long-command', 'unanswered']);
});

test('what the task plainly asked of the owner shows as that, not as stuck', () => {
  const long = [{ startedAt: NOW - LONG_COMMAND_MS - 1 }];
  assert.equal(taskColumn(facts({ does: true, work: long, askedAt: NOW - QUIET_STUCK_MS, reportAt: NOW - 40 * MIN })).reason, 'do');
  assert.equal(taskColumn(facts({ asks: true, work: long, askedAt: NOW - QUIET_STUCK_MS, reportAt: NOW - 40 * MIN })).reason, 'decide');
});

test('closed, finished, directory wait', () => {
  assert.equal(taskColumn(facts({ status: 'closed', lastEvent: 'error' })).column, 'closed');
  assert.equal(taskColumn(facts({ incomplete: true })).reason, 'halfway');
  assert.deepEqual(taskColumn(facts({ lastEvent: 'reopened' })), { column: 'you', reason: 'reopened' });
  assert.equal(taskColumn(facts({ lastEvent: 'reopened', ownerSpokeSince: true })).column, 'done');
  assert.deepEqual(taskColumn(facts({ dirWait: true, incomplete: true })), { column: 'waiting', reason: 'dir' });
});

test('the column log writes a task again only when its column or reason changes', () => {
  const lines: string[] = [], owner = {};
  logColumns(owner, line => lines.push(line), 1, { column: 'running', reason: 'background' });
  logColumns(owner, line => lines.push(line), 1, { column: 'running', reason: 'background' });
  logColumns(owner, line => lines.push(line), 1, { column: 'running', reason: 'running' }, 7);
  assert.deepEqual(lines, ['app task-column task=1 column=running reason=background', 'app task-column task=1 column=running reason=running folded=7']);
});

test('a failure is logged once until it changes', () => {
  const lines: string[] = [], owner = {};
  for (let i = 0; i < 3; i++) logColumnFailure(owner, line => lines.push(line), 2, 'bad');
  assert.deepEqual(lines, ['app task-column task=2 failed: bad']);
});

// A report that only asks for approval of resolved cards leaves no pending action.
// A separate errand still requires action.
test('a 要你做 that only asks for card approvals does not put the task in you/do', () => {
  const store = new Store(':memory:');
  try {
    const task = (title: string) => store.createAgentTask({ title, cwd: '/nonexistent', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '', 1000);
    const shown = { decide: false, displayState: 'done' };
    const factsOf = (id: number) => taskFacts(store, store.agentTask(id)!, shown, { card: false, background: [], scheduled: false, now: 3000 });
    const cardOnly = task('只批卡'), login = task('扫码登录');
    for (const id of [cardOnly.id, login.id]) {
      store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${id}`);
      store.setAgentTaskStatus(id, 'idle', 1000);
    }
    store.reportAgentTask('r-card', [], cardOnly.id, '要你做：去“需要你”里批掉 #1047 的那两张评审卡。', 'answered', 2000);
    assert.deepEqual(taskColumn(factsOf(cardOnly.id)), { column: 'waiting', reason: 'approval-reported' });
    store.reportAgentTask('r-login', [], login.id, '要你做：用手机扫码登录微信。', 'answered', 2000);
    assert.equal(factsOf(login.id).does, true);
    assert.deepEqual(taskColumn(factsOf(login.id)), { column: 'you', reason: 'do' });
  } finally { store.close(); }
});

test('a valid destination decides a task that is not executing', () => {
  assert.deepEqual(taskColumn(facts({ destination: 'done' })), { column: 'done', reason: 'done' });
  assert.deepEqual(taskColumn(facts({ destination: 'ask' })), { column: 'you', reason: 'decide' });
  assert.deepEqual(taskColumn(facts({ destination: 'do' })), { column: 'you', reason: 'do' });
  assert.deepEqual(taskColumn(facts({ destination: 'external', scheduled: true })), { column: 'waiting', reason: 'scheduled' });
  // The owner answered: ask/do no longer hold the task in 等你.
  assert.equal(taskColumn(facts({ destination: 'ask', ownerSpokeSince: true })).column, 'done');
});

test('a request still waiting to be delivered is not 进行中, and only becomes the owner\'s when it cannot be delivered', () => {
  const young = facts({ status: 'running', executing: false, reportAt: 0, halfwayAsked: false, undelivered: true, undeliveredSince: NOW - 5 * MIN + 1 });
  assert.deepEqual(taskColumn(young), { column: 'waiting', reason: 'undelivered' });
  const old = facts({ status: 'running', executing: false, reportAt: 0, halfwayAsked: false, undelivered: true, undeliveredSince: NOW - QUIET_STUCK_MS });
  assert.deepEqual(taskColumn(old), { column: 'you', reason: 'undelivered' });
  assert.deepEqual(taskColumn({ ...old, deliveryLost: true }), { column: 'you', reason: 'stuck' });
  // Delivered and executing is 进行中 by fact.
  assert.deepEqual(taskColumn(facts({ status: 'running', reportAt: 0, halfwayAsked: false, executing: true, lastActivity: NOW - MIN })).reason, 'running');
});

test('overdue queued messages leave an executing task with recent progress in running', () => {
  const queued = facts({ status: 'running', executing: true, undelivered: true, undeliveredSince: NOW - 6 * MIN });
  const quiet = { ...queued, lastActivity: NOW - QUIET_STUCK_MS - MIN };
  const active = { ...queued, lastActivity: NOW - MIN };
  assert.deepEqual(taskColumn(active), { column: 'running', reason: 'running' });
  assert.deepEqual(taskColumn({ ...quiet, work: [{ startedAt: quiet.lastActivity, activeAt: NOW - MIN }] }), { column: 'running', reason: 'running' });
  assert.deepEqual(taskColumn(quiet), { column: 'you', reason: 'undelivered' });
  assert.deepEqual(taskColumn({ ...active, deliveryLost: true }), { column: 'you', reason: 'stuck' });
  assert.deepEqual(taskColumn({ ...active, executing: false }), { column: 'you', reason: 'undelivered' });
});

test('external counts only while the task has an unfinished schedule of its own', () => {
  assert.equal(taskColumn(facts({ destination: 'external', scheduled: true })).reason, 'scheduled');
  // `effectiveDestination` drops an external whose schedule is gone; the pure rule then falls back.
  assert.equal(taskColumn(facts({ destination: undefined, scheduled: false, halfwayAsked: false })).reason, 'asking');
});

test('a report from before the switch keeps the old rules: only an unfinished plan is asked', () => {
  assert.deepEqual(taskColumn(facts({ legacy: true, incomplete: false, halfwayAsked: false, reportAt: NOW - MIN })), { column: 'done', reason: 'done' });
  assert.deepEqual(taskColumn(facts({ legacy: true, incomplete: true, halfwayAsked: false, reportAt: NOW - MIN })), { column: 'waiting', reason: 'asking' });
  // Text still recognises a destination on an old report, as before.
  assert.equal(taskColumn(facts({ legacy: true, incomplete: true, asks: true })).reason, 'decide');
});

test('a destination stops counting after the owner speaks or a new round starts', () => {
  const store = new Store(':memory:');
  try {
    const task = store.createAgentTask({ title: 'dest', cwd: '/nonexistent', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '', 1000);
    store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${task.id}`);
    store.setTaskDestination(task.id, 'done', '做完了', 2000);
    assert.equal(store.effectiveTaskDestination(task.id, false)?.destination, 'done');
    // The owner says something: a newer request, so it no longer counts.
    store.sendAgentTask(task.id, '再做一处', 3000);
    assert.equal(store.effectiveTaskDestination(task.id, false), undefined);
  } finally { store.close(); }
});

test('an external destination needs an unfinished schedule', () => {
  const store = new Store(':memory:');
  try {
    const task = store.createAgentTask({ title: 'ext', cwd: '/nonexistent', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '', 1000);
    store.db.prepare('UPDATE agent_requests SET status=? WHERE logical=?').run('answered', `task:${task.id}`);
    assert.equal(setTaskDestination(store.db, task.id, 'external', '', 2000).destination, 'external');
    assert.equal(store.effectiveTaskDestination(task.id, false), undefined, 'no schedule: does not count');
    store.createAgentSchedule({ title: 'later', rule: { at: '2026-11-17 10:00' }, prompt: '看一眼' }, null, 'app', 2100, task.id);
    assert.equal(store.effectiveTaskDestination(task.id, true)?.destination, 'external');
  } finally { store.close(); }
});

test('stopped halfway: Heya asks once first (在等别的), and only once asked is it the owner\'s', () => {
  const f = (halfwayAsked: boolean, over: Partial<TaskFacts> = {}) => taskColumn(facts({ incomplete: true, halfwayAsked, ...over }));
  assert.deepEqual([f(false, { reportAt: NOW - MIN }), f(true)], [{ column: 'waiting', reason: 'asking' }, { column: 'you', reason: 'halfway' }]);
});

// the 10-minute 「never asked → the owner's」 rule is gone. A task waits for its ask; only the
// ask itself (delivered and started) and a later report change that.
test('a task waiting for its ask stays waiting, however long', () => {
  const f = (over: Partial<TaskFacts>) => taskColumn(facts({ incomplete: true, halfwayAsked: false, ...over }));
  assert.deepEqual(f({ reportAt: NOW - 10 * MIN }), { column: 'waiting', reason: 'asking' }, 'ten minutes on, still waiting for the ask');
  assert.deepEqual(f({ reportAt: NOW - QUIET_STUCK_MS }), { column: 'waiting', reason: 'asking' }, 'no timeout of its own');
  // Asked and it never reported back: QUIET on from the ask, then the owner's.
  const askedSilent = (age: number) => f({ halfwayAsked: true, askedAt: NOW - age, reportAt: NOW - QUIET_STUCK_MS - MIN });
  assert.deepEqual([askedSilent(MIN), askedSilent(QUIET_STUCK_MS)], [{ column: 'waiting', reason: 'asking' }, { column: 'you', reason: 'halfway' }]);
  // Asked and it reported something, still unclear: the owner's at once.
  assert.deepEqual(f({ halfwayAsked: true, askedAt: NOW - MIN, reportAt: NOW - 30_000 }), { column: 'you', reason: 'halfway' });
});

test('wait reason candidates cover all column reasons, including autopilot', () => {
  assert.deepEqual(COLUMN_WAIT_KIND, {
    closed: undefined, card: 'stuck', error: 'error', stuck: 'stuck', 'quiet-stuck': 'stuck', 'long-command': 'stuck',
    decide: 'question', do: 'do', reopened: undefined, running: undefined, background: undefined, dir: undefined,
    child: undefined, scheduled: 'external', done: undefined, halfway: 'stuck', asking: undefined, undelivered: undefined,
    'approval-reported': undefined,
    accepted: undefined, 'autopilot-held': undefined,
  });
});

test('report waits respect priority and valid external evidence', () => {
  const store = new Store(':memory:');
  try {
    const task = store.createAgentTask({ title: 'task', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'work', NOW);
    const project = (over: Partial<TaskFacts>) => ownWaitReason(store, task, [], facts(over), '本机');
    assert.deepEqual(project({ destination: 'ask', card: true }), { kind: 'question' });
    assert.deepEqual(project({ destination: 'do', lastEvent: 'error' }), { kind: 'do' });
    assert.deepEqual(project({ lastEvent: 'error' }), { kind: 'error' });
    assert.deepEqual(project({ lastEvent: 'blocked' }), { kind: 'stuck' });
    assert.deepEqual(project({ destination: 'external', work: [{ startedAt: NOW - 1 }] }), { kind: 'external' });
    assert.equal(project({ destination: 'external' }), undefined);
  } finally { store.close(); }
});

test('specialized owner actions target the task that needs attention', () => {
  const target = { id: 19, title: '验收' };
  const context = { now: NOW, cards: 0, paused: false, provider: 'claude' };
  const actionIds = (activity: ReturnType<typeof youActivity>) => activity.actions.map(action => action.id);
  assert.deepEqual(actionIds(youActivity(10, target, 'stuck', context, { kind: 'auth', machineName: '测试电脑' })), [
    'copy-login', 'terminal', 'signed-in',
  ]);
  assert.deepEqual(actionIds(youActivity(10, target, 'error', { ...context, safeguarded: '安全拦截' })), ['close', 'new-task']);
  assert.equal(actionIds(youActivity(10, target, 'stuck', { ...context, blocked: true }))[0], 'terminal');
  assert.match(youActivity(10, target, 'do', { ...context, item: '核对记录', moreChildren: 2 }).why, /还有 2 个/);
});


test('a live command with recent output or CPU activity keeps an old turn running', () => {
  const old = NOW - 2 * LONG_COMMAND_MS;
  const f = facts({ status: 'running', lastActivity: old, work: [{ startedAt: old }] });
  assert.deepEqual(taskColumn(f), { column: 'you', reason: 'long-command' });
  assert.deepEqual(taskColumn({ ...f, work: [{ startedAt: old, activeAt: NOW - 29 * MIN }] }), { column: 'running', reason: 'running' });
  const stalled = taskColumn({ ...f, work: [] });
  assert.deepEqual(stalled, { column: 'you', reason: 'quiet-stuck' });
  if (stalled.column === 'you') assert.ok(youActivity(1, { id: 1, title: '观察' }, stalled.reason, { now: NOW, cards: 0, paused: false }).actions.length);
});
