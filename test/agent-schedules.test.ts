import { stopForSafeguard } from '../src/agent/task-safeguards.ts';
import { clearTaskSafeguard } from '../src/store/task-safeguards.ts';

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Store } from '../src/store/index.ts';
import { SCHEDULE_LIMIT } from '../src/store/schedules.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { buildGuard, matchGuard, scheduleAddCommand, writeGuard } from '../src/agent/guard.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { redact, rememberSecret } from '../src/security/redact.ts';
import { deliverAgentSchedules, nextSchedule, parseScheduleAdd, scheduleArgs, scheduleCause, scheduleInstant, scheduleList, scheduleRuleText, type ScheduleAdd } from '../src/agent/schedules.ts';

const ZONE = 'Asia/Jakarta', DAY = 86_400_000;
const NOW = Date.parse('2026-10-23T23:00:00Z'); // Saturday 06:00 WIB
const payload = { action: 'add', title: '查航班', daily: '08:00', prompt: '查一下明天航班的情况，给我结果。' };
const command = `heya schedule add --title '查航班' --daily 08:00 '${payload.prompt}'`;
function fixture(t: TestContext, outlet = 'app') {
  const home = mkdtempSync(join(tmpdir(), 'heya-later-')), path = join(home, 'heya.db');
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  let store = new Store(path), now = NOW, serial = 0;
  const tokens = new Map<string, string>(), logs: string[] = [];
  const session = (logical: string, kind = 'claude') => {
    const token = generateAgentToken(); tokens.set(logical, token);
    const row = store.createAgentSession({ logical, kind, agentName: `heya-${logical.replace(':', '-')}-${++serial}`, cwd: home, tokenHash: hashAgentToken(token) }, now);
    store.updateAgentSessionIds(row.id, { sessionId: `s-${row.id}` });
    store.setAgentSessionStatus(row.id, 'active', now);
    return store.agentSession(row.id)!;
  };
  session('main');
  const guard = buildGuard({}, [], 60_000);
  const server = new AgentHookServer({ store, timezone: ZONE, guard, ownerUserId: 'owner', homeChannelId: 'home',
    destination: () => outlet, now: () => now, log: s => logs.push(s), pollMs: 1 });
  const op = (p: Record<string, unknown>, logical = 'main') => server.handle({ v: 1, op: 'schedule', token: tokens.get(logical)!, payload: p }, new AbortController().signal);
  const bash = (text: string, logical = 'main') => server.handle({ v: 1, op: 'pretool', token: tokens.get(logical)!, payload: {
    session_id: store.currentAgentSession(logical)!.sessionId, tool_name: 'Bash', tool_use_id: `u-${++serial}`, tool_input: { command: text } } }, new AbortController().signal);
  const asked = () => store.list().filter(r => r.approvalId).at(-1)!;
  const decide = (decision: 'approve' | 'reject') => assert.ok(store.decideApproval(asked().approvalId!, decision, 'owner', 'owner', now));
  const approve = async (text = command) => {
    const pending = bash(text); decide('approve');
    if (outlet === 'app') assert.match(String((await pending).reason), /已交老板审批/);
    assert.deepEqual(await (outlet === 'app' ? bash(text) : pending), { decision: 'allow', via: outlet === 'app' ? 'app' : 'discord' });
  };
  // a schedule the owner's own words led to runs without a card.
  const allowed = async (text = command, logical = 'main') => { const cards = store.list().length; assert.deepEqual(await bash(text, logical), { decision: 'allow' }); assert.equal(store.list().length, cards, 'no card'); };
  const batch = (id: string, content: string) => {
    store.enqueueAgentRequest({ requestId: id, logical: 'main', destination: 'owner', replyTo: id, content: redact(content) }, now);
    store.db.prepare("UPDATE agent_requests SET status='sent',batchId='b' WHERE requestId=?").run(id);
  };
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  return { home, get store() { return store; }, server, op, bash, asked, decide, approve, allowed, batch, session, tokens, logs, guard,
    now: () => now, advance: (ms: number) => { now += ms; },
    reopen: () => { store.close(); store = new Store(path); } };
}

test('schedule parsing: three rules, strict argv, lengths, calendar dates, future and 365-day limit', () => {
  for (const [flag, time] of [['at', '2026-10-24 08:00'], ['daily', '08:00'], ['weekdays', '09:30'], ['weekly', 'Sat 09:00']]) {
    const args = ['add', '--title', '查航班', `--${flag}`, time, '查一下'];
    assert.deepEqual(scheduleArgs(args), { action: 'add', title: '查航班', [flag]: time, prompt: '查一下' });
    assert.ok(!('error' in parseScheduleAdd(scheduleArgs(args)!, ZONE, NOW)));
  }
  for (const args of [['add'], ['add', '--title', 'x', '--title', 'y', 'x'], ['add', '--daily', '08:00', '-'], ['list', 'x'], ['cancel', '0']]) assert.equal(scheduleArgs(args), undefined);
  const base = { title: 'x', prompt: 'x' };
  for (const time of ['2026-02-30 08:00', '2026-10-24 05:59', '2026-10-24 06:00', '2027-10-24 06:01', 'tomorrow', '2026-10-24 24:00'])
    assert.deepEqual(parseScheduleAdd({ ...base, at: time }, ZONE, NOW), { error: 'time' }, time);
  assert.ok(!('error' in parseScheduleAdd({ ...base, at: '2027-10-24 06:00' }, ZONE, NOW)));
  for (const value of ['', '24:00', '8:00', '08:60', '08:00:00']) assert.deepEqual(parseScheduleAdd({ ...base, daily: value }, ZONE, NOW), { error: 'time' });
  assert.deepEqual(parseScheduleAdd({ ...base, at: '2026-10-24 08:00', daily: '08:00' }, ZONE, NOW), { error: 'time' });
  for (const title of ['', 'x\ny', 'x'.repeat(101)]) assert.deepEqual(parseScheduleAdd({ ...payload, title }, ZONE, NOW), { error: 'title' });
  for (const prompt of ['', 'x'.repeat(2001)]) assert.deepEqual(parseScheduleAdd({ ...payload, prompt }, ZONE, NOW), { error: 'prompt' });
  assert.ok(!('error' in parseScheduleAdd({ ...payload, title: '😀'.repeat(100), prompt: '😀'.repeat(2000) }, ZONE, NOW)));
  assert.equal(scheduleInstant('2026-10-24 08:00', ZONE), Date.parse('2026-10-24T01:00Z'));
  assert.equal(scheduleInstant('2026-03-08 02:30', 'America/New_York'), undefined);
  assert.equal(scheduleInstant('2026-11-01 01:30', 'America/New_York'), Date.parse('2026-11-01T05:30Z'));
  assert.equal(nextSchedule({ weekdays: '08:00' }, ZONE, NOW), '2026-10-26 08:00');
  // once a week, an English short weekday and a time.
  for (const value of ['09:00', 'sat 09:00', 'Saturday 09:00', '周六 09:00', 'Sat 9:00', 'Sat  09:00', 'Sat 09:00 x'])
    assert.deepEqual(parseScheduleAdd({ ...base, weekly: value }, ZONE, NOW), { error: 'time' }, value);
  assert.deepEqual(parseScheduleAdd({ ...base, weekly: 'Sat 09:00', daily: '08:00' }, ZONE, NOW), { error: 'time' });
  assert.equal(nextSchedule({ weekly: 'Sat 09:00' }, ZONE, NOW), '2026-10-24 09:00');
  assert.equal(nextSchedule({ weekly: 'Sat 09:00' }, ZONE, NOW, true), '2026-10-31 09:00');
  assert.equal(nextSchedule({ weekly: 'Fri 09:00' }, ZONE, NOW), '2026-10-30 09:00');
  assert.equal(scheduleRuleText({ weekly: 'Sat 09:00' }), '每周六 09:00');
});

test('schedule guard: chained commands, wrappers and task sessions deny before cards; active limit is SCHEDULE_LIMIT (50)', async t => {
  const f = fixture(t); f.session('task:1'); f.session('channel:1');
  for (const text of [command + ' && echo ok', 'echo ok; ' + command, command + ' | cat', command + ' > /tmp/out', 'env ' + command, `sh -c "${command}"`, command + ' &', 'rm -rf /tmp/x; ' + command]) {
    assert.equal(scheduleAddCommand(text), undefined, text);
    assert.equal((await f.bash(text)).decision, 'deny', text);
  }
  for (const logical of ['task:1', 'channel:1']) {
    assert.equal((await f.bash(command, logical)).decision, 'deny');
    for (const p of [payload, { action: 'list' }, { action: 'cancel', id: 1 }])
      assert.deepEqual(await f.op(p, logical), { ok: false, error: logical === 'task:1' ? p.action !== 'cancel' ? 'not-asked' : 'no-schedule' : 'not-main' });
  }
  for (const text of ["heya schedule add --title x --at '2026-10-24 05:00' x", "heya schedule add --title x --daily 25:00 x", `heya schedule add --title '${'x'.repeat(101)}' --daily 08:00 x`]) assert.equal((await f.bash(text)).decision, 'deny');
  assert.equal(f.store.list().length, 0);
  for (let n = 0; n < SCHEDULE_LIMIT; n++) f.store.createAgentSchedule({ title: 'T', rule: { daily: '08:00' }, prompt: 'P' }, null, 'owner', NOW);
  assert.match(String((await f.bash(command)).reason), /too-many/);
  assert.equal(f.store.list().length, 0);
  assert.deepEqual(await f.op({ action: 'cancel', id: 1 }), { ok: true, id: 1 });
  await f.approve(); assert.deepEqual(await f.op(payload), { ok: true, id: SCHEDULE_LIMIT + 1 });
  assert.equal(f.store.activeAgentScheduleCount(), SCHEDULE_LIMIT);
  assert.equal(matchGuard(f.guard, 'Bash', { command })!.id, 'schedule-add');
});

test('schedule approval: full action, last owner words, normalized SHA-256 permit bound to session and parameters, once for 120 seconds', async t => {
  const f = fixture(t);
  f.batch('discord:one', '先查天气'); f.batch('app:last', '明天帮我查航班'); f.batch('cron:other', '系统消息');
  assert.deepEqual(await f.op(payload), { ok: false, error: 'needs-approval' });
  await f.allowed();
  for (const change of [{ prompt: '改成买机票' }, { title: '别的标题' }, { daily: '09:00' }]) assert.deepEqual(await f.op({ ...payload, ...change }), { ok: false, error: 'needs-approval' });
  const original = f.store.currentAgentSession('main')!;
  const token = f.tokens.get('main')!;
  f.store.setAgentSessionStatus(original.id, 'ended', f.now());
  const replacement = f.session('main'); assert.deepEqual(await f.op(payload), { ok: false, error: 'needs-approval' });
  f.store.setAgentSessionStatus(replacement.id, 'ended', f.now());
  f.store.setAgentSessionStatus(original.id, 'active', f.now());
  f.tokens.set('main', token);
  const execute = () => f.server.handle({ v: 1, op: 'schedule', token, payload: { ...payload, title: '  查航班 ', prompt: payload.prompt + ' ' } }, new AbortController().signal);
  assert.deepEqual(await execute(), { ok: true, id: 1 });
  assert.deepEqual(await execute(), { ok: false, error: 'needs-approval' });
  assert.equal(f.store.agentSchedules()[0].ownerWords, '明天帮我查航班');
  assert.equal(f.store.agentSchedules()[0].destination, 'channel:home', 'default owner outlet, not the current App outlet');
  await f.allowed(); f.advance(120_000);
  assert.deepEqual(await f.op(payload), { ok: false, error: 'needs-approval' });
});

test('schedule card: only when no owner words led to it; full action, time and source', async t => {
  const f = fixture(t);
  f.batch('cron:other', '系统消息');
  const pending = f.bash(command), card = f.asked();
  assert.match(card.content, /heya 想排一个定时事项 #?\??：查航班/);
  assert.ok(card.content.includes(payload.prompt));
  assert.match(card.content, /每天 08:00，下一次是 2026-10-24 08:00（Asia\/Jakarta）/);
  assert.match(card.content, /这一轮不是用户发起的（来自 定时任务）/);
  assert.match(card.content, /审批不过期/);
  assert.match(String((await pending).reason), /已交老板审批/);
  f.decide('approve'); assert.deepEqual(await f.bash(command), { decision: 'allow', via: 'app' });
  assert.deepEqual(await f.op(payload), { ok: true, id: 1 });
  assert.equal(f.store.agentSchedules()[0].ownerWords, null);
});

test('schedule from a task: only on the owner\'s words in that task, card names the task, runs and cancel stay the task\'s', async t => {
  const f = fixture(t); f.session('task:7');
  f.store.enqueueAgentRequest({ requestId: 'task:7:1', logical: 'task:7', destination: 'app', replyTo: 'task:7', content: '[heya 任务 #7] 头\n\n每天领淘金币', origin: 'owner', originalText: '每天领淘金币' }, f.now());
  f.store.db.prepare("UPDATE agent_requests SET status='sent',batchId='t' WHERE requestId=?").run('task:7:1');
  assert.equal((await f.op({ action: 'list' }, 'task:7')).ok, true);
  await f.allowed(command, 'task:7');
  assert.deepEqual(await f.op(payload, 'main'), { ok: false, error: 'needs-approval' }, 'the permit is the task session\'s');
  assert.deepEqual(await f.op(payload, 'task:7'), { ok: true, id: 1 });
  assert.equal(f.store.agentSchedules()[0].ownerWords, '每天领淘金币');
  assert.equal(f.store.agentSchedules()[0].task, 7);
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run('task:7:1');
  assert.match(String((await f.bash(command, 'task:7')).reason), /用户这一轮没在这个任务里发话/);
  // Its run goes to task #7 while the task is open, not to the main session.
  const task = f.store.createAgentTask({ title: '领淘金币', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', f.now());
  f.store.db.prepare('UPDATE agent_schedules SET task=? WHERE id=1').run(task.id);
  f.store.db.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(task.id);
  assert.match(scheduleList(f.store.agentSchedules(), ZONE, f.now()), new RegExp(`#1 查航班（任务 #${task.id} 排的）`));
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-24T05:00Z')), 1);
  const run = f.store.agentRequest('later:1:2026-10-24')!;
  assert.equal(run.logical, `task:${task.id}`); assert.equal(run.replyTo, `task:${task.id}`);
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
  assert.equal(f.store.queuedAgentRequests('main').length, 0);
  // A task cancels only the ones it set, in any turn; another task cannot.
  const other = f.store.createAgentSchedule({ title: '别的', prompt: 'P', rule: { daily: '09:00' } }, null, 'app', f.now(), 99)!;
  assert.deepEqual(await f.op({ action: 'cancel', id: other }, 'task:7'), { ok: false, error: 'not-own' });
  f.store.db.prepare('UPDATE agent_schedules SET task=7 WHERE id=1').run();
  assert.deepEqual(await f.op({ action: 'cancel', id: 1 }, 'task:7'), { ok: true, id: 1 });
  // Once its task is closed, a run goes to the main session.
  f.store.db.prepare("UPDATE agent_tasks SET status='closed' WHERE id=?").run(task.id);
  f.store.db.prepare('UPDATE agent_schedules SET task=? WHERE id=?').run(task.id, other);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-24T05:00Z')), 1);
  const back = f.store.agentRequest(`later:${other}:2026-10-24`)!;
  assert.equal(back.logical, 'main');
  assert.match(back.content, new RegExp(`这条原是任务 #${task.id} 领淘金币 排的，任务已关，转来主会话`));
  assert.doesNotMatch(run.content, /任务已关/);
  // Each run is told how to flag a problem, in a task or back in the main session.
  assert.ok(run.content.includes('第一行以「有问题：」开头'), run.content);
  assert.ok(back.content.includes('第一行以「有问题：」开头'), back.content);
});

test('schedule store: once, rows from before the task column get the task whose session asked for their card', t => {
  const f = fixture(t), task = f.session('task:235'), main = f.store.currentAgentSession('main')!;
  f.store.db.exec("UPDATE agent_schedules SET task=NULL; DELETE FROM metadata WHERE key='agent_schedules_task_backfill'");
  const insert = f.store.db.prepare('INSERT INTO agent_schedules(title,rule,prompt,ownerWords,destination,createdAt) VALUES (?,?,?,?,?,?)');
  const card = f.store.db.prepare("INSERT INTO approvals(id,callId,tool,argsDigest,preview,status,createdAt,expiresAt,decidedAt) VALUES (?,?,'Bash','d',?,?,0,0,?)");
  insert.run('盘后扫描', '{"weekdays":"15:50"}', 'P', '账号放好了', 'channel:home', NOW);
  card.run('a1', `agent:${task.id}:s:u1`, `heya schedule add --title "盘后扫描" --weekdays 15:50 'P'`, 'used', NOW - 300);
  insert.run('淘金币', '{"daily":"09:00"}', 'P', null, 'channel:home', NOW);
  card.run('a2', `agent:${main.id}:s:u2`, `heya schedule add --title '淘金币' --daily 09:00 'P'`, 'used', NOW - 300);
  insert.run('过期的卡', '{"daily":"09:00"}', 'P', null, 'channel:home', NOW);
  card.run('a3', `agent:${task.id}:s:u3`, `heya schedule add --title '过期的卡' --daily 09:00 'P'`, 'used', NOW - 121_000);
  f.reopen();
  assert.deepEqual(f.store.agentSchedules().map(row => [row.title, row.task]), [['盘后扫描', 235], ['淘金币', null], ['过期的卡', null]]);
  f.store.db.exec("UPDATE agent_schedules SET task=NULL WHERE title='盘后扫描'");
  f.reopen();
  assert.equal(f.store.agentSchedules()[0].task, null, 'only once');
});

test('schedule approval: non-owner source, rejection, expiration, and approval-time capacity recheck', async t => {
  const f = fixture(t, 'owner'); f.batch('task-report:x', '回报');
  let pending = f.bash(command);
  assert.match(f.asked().content, /这一轮不是用户发起的（来自 任务回报）/);
  f.decide('reject'); assert.match(String((await pending).reason), /用户没同意.*不要换写法或换工具去排/);
  pending = f.bash(command); f.advance(60_000);
  assert.match(String((await pending).reason), /审批过期.*不要换写法或换工具去排/);
  await f.approve();
  for (let n = 0; n < SCHEDULE_LIMIT; n++) f.store.createAgentSchedule({ title: 'T', prompt: 'P', rule: { daily: '08:00' } }, null, 'owner', NOW);
  assert.deepEqual(await f.op(payload), { ok: false, error: 'too-many' });
  assert.equal(f.store.agentSchedules().length, SCHEDULE_LIMIT);
});

test('schedule delivery: same-day catch-up, no past dates, weekdays, cancel, restart and existing run deduplication', t => {
  const f = fixture(t), add = (rule: ScheduleAdd['rule']) => f.store.createAgentSchedule({ title: '查航班', prompt: '查航班', rule }, '明早查一下', 'channel:home', NOW)!;
  const daily = add({ daily: '08:00' }), weekdays = add({ weekdays: '08:00' }), cancelled = add({ daily: '08:00' }), weekly = add({ weekly: 'Mon 08:00' });
  f.store.cancelAgentSchedule(cancelled, NOW);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW)), 0);
  const saturday = new Date('2026-10-24T05:00Z');
  assert.match(scheduleList(f.store.agentSchedules(), ZONE, saturday.getTime(), f.store.agentScheduleRuns()), /#1 查航班.*下一次 2026-10-24 08:00/);
  assert.equal(deliverAgentSchedules(f.store, ZONE, saturday), 1);
  assert.equal(deliverAgentSchedules(f.store, ZONE, saturday), 0);
  assert.match(scheduleList(f.store.agentSchedules(), ZONE, saturday.getTime(), f.store.agentScheduleRuns()), /#1 查航班.*下一次 2026-10-25 08:00/);
  f.reopen(); assert.equal(deliverAgentSchedules(f.store, ZONE, saturday), 0);
  const request = f.store.queuedAgentRequests('main')[0];
  assert.equal(request.requestId, `later:${daily}:2026-10-24`);
  assert.equal(request.destination, 'channel:home'); assert.equal(f.store.destination(request.requestId), 'channel:home');
  assert.match(request.content, /^\[heya 定时 #1\] 本条是 heya 替用户排的定时事项「查航班」，到点由系统发来，不是用户此刻的输入。\n排于 .*。用户当时的原话：「明早查一下」/);
  assert.deepEqual(JSON.parse(String(request.provenance)), { kind: 'later', id: daily });
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-27T05:00Z')), 2);
  const dates = f.store.db.prepare('SELECT scheduleId,date FROM agent_schedule_runs ORDER BY scheduleId,date').all();
  assert.deepEqual(dates.map(r => [r.scheduleId, r.date]), [[daily, '2026-10-24'], [daily, '2026-10-27'], [weekdays, '2026-10-27']]);
  // Monday 08:00 WIB is 01:00Z: the weekly one runs then, once, and not on Tuesday.
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-26T01:00Z')), 3);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-26T05:00Z')), 0);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM agent_schedule_runs WHERE scheduleId=?').get(weekly)?.n, 1);
  const count = f.store.queuedAgentRequests('main').length;
  f.store.db.prepare('INSERT INTO agent_schedule_runs VALUES (?,?)').run(daily, '2026-10-28');
  f.store.db.prepare('INSERT INTO agent_schedule_runs VALUES (?,?)').run(weekdays, '2026-10-28');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date('2026-10-28T05:00Z')), 0);
  assert.equal(f.store.queuedAgentRequests('main').length, count);
});

test('schedule delivery: one-shot 24-hour boundary, late notice, missed state, and atomic rollback', t => {
  const f = fixture(t), add = (at: string) => f.store.createAgentSchedule({ title: 'T', prompt: 'P', rule: { at } }, null, 'owner', NOW)!;
  const late = add('2026-10-24 08:00'), missed = add('2026-10-23 07:59'), boundary = add('2026-10-23 08:00');
  const now = new Date('2026-10-24T01:00Z');
  assert.equal(deliverAgentSchedules(f.store, ZONE, now), 2);
  assert.equal(f.store.agentSchedules().find(r => r.id === missed)!.missedAt, now.getTime());
  assert.equal(f.store.agentSchedules().find(r => r.id === missed)!.doneAt, now.getTime());
  assert.match(f.store.agentRequest(`later:${boundary}:2026-10-24`)!.content, /原定 2026-10-23 08:00，晚了 1440 分钟/);
  assert.equal(f.store.agentSchedules().find(r => r.id === late)!.missedAt, null);
  assert.equal(f.store.agentRequest(`later:${missed}:2026-10-24`), undefined);
  const delayed = add('2026-10-24 08:00');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(now.getTime() + 31 * 60_000)), 1);
  assert.match(f.store.agentRequest(`later:${delayed}:2026-10-24`)!.content, /原定 2026-10-24 08:00，晚了 31 分钟/);
  const rollback = add('2026-10-24 08:00');
  f.store.db.exec("CREATE TEMP TRIGGER refuse_later BEFORE INSERT ON agent_requests BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  assert.throws(() => deliverAgentSchedules(f.store, ZONE, now), /test failure/);
  assert.equal(f.store.agentSchedules().find(r => r.id === rollback)!.doneAt, null);
  assert.equal(f.store.db.prepare('SELECT 1 FROM agent_schedule_runs WHERE scheduleId=?').get(rollback), undefined);
  assert.equal(f.store.destination(`later:${rollback}:2026-10-24`), undefined);
  f.store.db.exec('DROP TRIGGER refuse_later');
  assert.equal(deliverAgentSchedules(f.store, ZONE, now), 1);
  f.reopen(); assert.equal(deliverAgentSchedules(f.store, ZONE, now), 0);
});

test('schedule owner views: list, /tasks, /status include active, delivered and missed schedules', async t => {
  const f = fixture(t);
  f.store.createAgentSchedule({ title: '日常', prompt: 'P', rule: { daily: '08:00' } }, null, 'owner', NOW);
  const id = f.store.createAgentSchedule({ title: '错过的', prompt: 'P', rule: { at: '2026-10-21 08:00' } }, null, 'owner', NOW)!;
  deliverAgentSchedules(f.store, ZONE, new Date(NOW));
  f.store.createAgentSchedule({ title: '已投的', prompt: 'P', rule: { at: '2026-10-24 05:59' } }, null, 'owner', NOW);
  deliverAgentSchedules(f.store, ZONE, new Date(NOW));
  const list = await f.op({ action: 'list' });
  assert.match(String(list.text), /#1 日常.*下一次 2026-10-24 08:00/);
  assert.match(String(list.text), /#2 错过的.*错过/);
  assert.match(String(list.text), /#3 已投的.*已投/);
  const router = new AgentRouter({ home: f.home, store: f.store, timezone: ZONE, ownerUserId: 'owner', now: f.now, log: () => {},
    herdr: { async prompt() {}, async getAgent() { return { agent_status: 'idle' }; } }, sessions: { async ensure() { throw new Error('unused'); } } });
  const send = (content: string) => router.answer({ id: content, requestId: `discord:${content}`, authorId: 'owner', dm: true, content });
  assert.equal(send('/tasks'), 'command');
  assert.match(f.store.list().at(-1)!.content, /定时事项[\s\S]*#2 错过的.*错过/);
  assert.equal(send('/status'), 'command');
  assert.match(f.store.list().at(-1)!.content, /定时事项 1 条（有错过的事项/);
  assert.deepEqual(await f.op({ action: 'cancel', id }), { ok: true, id });
  assert.doesNotMatch(scheduleList(f.store.agentSchedules(), ZONE, NOW), /错过的/);
});

test('schedule owner views: delivered or missed ones leave /tasks and /status after 24 hours; none shows no section', async t => {
  const f = fixture(t);
  f.store.createAgentSchedule({ title: '错过的', prompt: 'P', rule: { at: '2026-10-21 08:00' } }, null, 'owner', NOW);
  f.store.createAgentSchedule({ title: '已投的', prompt: 'P', rule: { at: '2026-10-24 05:59' } }, null, 'owner', NOW);
  deliverAgentSchedules(f.store, ZONE, new Date(NOW));
  const later = NOW + 2 * 86_400_000;
  const router = new AgentRouter({ home: f.home, store: f.store, timezone: ZONE, ownerUserId: 'owner', now: () => later, log: () => {},
    herdr: { async prompt() {}, async getAgent() { return { agent_status: 'idle' }; } }, sessions: { async ensure() { throw new Error('unused'); } } });
  const send = (content: string) => router.answer({ id: content, requestId: `discord:${content}`, authorId: 'owner', dm: true, content });
  assert.equal(send('/tasks'), 'command');
  assert.doesNotMatch(f.store.list().at(-1)!.content, /定时事项/);
  assert.equal(send('/status'), 'command');
  assert.doesNotMatch(f.store.list().at(-1)!.content, /定时事项/);
});

test('schedule privacy: fake secrets absent from database, approval card, logs and delivered body; owner words clipped after redaction', async t => {
  const f = fixture(t), secret = 'FAKE-schedule-private-token-123456789'; rememberSecret(secret);
  f.batch('app:secret', '明早查 ' + secret + '。' + '字'.repeat(350));
  const p = { action: 'add', title: '查 ' + secret, daily: '08:00', prompt: '全文：' + secret + '\n' + '做'.repeat(1400) + '末尾' };
  await f.allowed(`heya schedule add --title '${p.title}' --daily 08:00 '${p.prompt}'`);
  assert.deepEqual(await f.op(p), { ok: true, id: 1 });
  assert.equal(Array.from(f.store.agentSchedules()[0].ownerWords!).length, 300);
  deliverAgentSchedules(f.store, ZONE, new Date('2026-10-24T02:00Z'));
  const output = JSON.stringify([f.store.agentSchedules(), f.store.list(), f.store.queuedAgentRequests('main'), f.logs]);
  assert.ok(!output.includes(secret));
  for (const table of ['agent_schedules', 'agent_requests', 'approvals', 'outbox']) assert.ok(!JSON.stringify(f.store.db.prepare(`SELECT * FROM ${table}`).all()).includes(secret), table);
  assert.ok(!readFileSync(join(f.home, 'heya.db')).includes(Buffer.from(secret)));
});

test('schedule CLI and Codex hook: shared parser, socket op, approval dialect, creation, list and cancellation', async t => {
  const f = fixture(t), token = f.tokens.get('main')!;
  mkdirSync(join(f.home, 'agent'), { recursive: true }); writeGuard(f.home, f.guard);
  const listener = await listenHookSocket(f.home, () => {}, f.server.handle); t.after(() => listener.close());
  const run = (args: string[], input = '') => new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
    const child = spawn(process.execPath, args, { env: { ...process.env, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: token } });
    let stdout = '', stderr = ''; child.stdout.on('data', c => { stdout += c; }); child.stderr.on('data', c => { stderr += c; });
    child.on('close', code => resolve({ code, stdout, stderr })); child.stdin.end(input);
  });
  const cli = (args: string[]) => run([join(process.cwd(), 'src/cli.ts'), 'schedule', ...args]);
  assert.match((await cli(['add', '--title', 'x', '--daily', '08:00', '-'])).stderr, /用法/);
  assert.match((await cli(['add', '--title', 'x', '--daily', '08:00', 'P'])).stderr, /需要用户先批准/);
  const before = f.store.list().length;
  const hook = (id: string) => run([join(process.cwd(), 'src/agent/hook-cli.ts'), 'PreToolUse', f.home, '65000', 'codex'], JSON.stringify({
    session_id: f.store.currentAgentSession('main')!.sessionId, tool_name: 'Bash', tool_use_id: id, tool_input: { command } }));
  const first = await hook('codex-schedule');
  assert.match(first.stdout, /已交老板审批/);
  assert.equal(f.store.list().length, before + 1);
  f.decide('approve');
  const output = await hook('codex-schedule-retry'); assert.equal(output.code, 0, output.stderr);
  const specific = JSON.parse(output.stdout).hookSpecificOutput;
  assert.equal(specific.permissionDecision, undefined); assert.match(specific.additionalContext, /用户已.*批准/);
  const created = await cli(['add', '--daily', '08:00', '--title', payload.title, payload.prompt]);
  assert.equal(created.code, 0, created.stderr); assert.deepEqual(JSON.parse(created.stdout), { id: 1 });
  assert.match((await cli(['list'])).stdout, /定时事项[\s\S]*#1 查航班/);
  assert.deepEqual(JSON.parse((await cli(['cancel', '1'])).stdout), { id: 1 });
  assert.match((await cli(['list'])).stdout, /现在没有定时事项/);
});

test('schedule approval: long card keeps 1500 action characters within Discord chunks', async t => {
  const f = fixture(t), title = '题'.repeat(100), prompt = '做'.repeat(1500) + '隐藏的后文';
  f.batch('cron:long', '主'.repeat(300));
  // Force the private Discord destination to exercise the 2000-character limit.
  const server = new AgentHookServer({ store: f.store, guard: f.guard, ownerUserId: 'owner', timezone: ZONE,
    destination: () => 'owner', now: f.now, log: () => {}, pollMs: 1 });
  const pending = server.handle({ v: 1, op: 'pretool', token: f.tokens.get('main')!, payload: {
    session_id: f.store.currentAgentSession('main')!.sessionId, tool_name: 'Bash', tool_use_id: 'long',
    tool_input: { command: `heya schedule add --title '${title}' --daily 08:00 '${prompt}'` } } }, new AbortController().signal);
  const rows = f.store.list(), approvalId = rows.at(-1)!.approvalId!;
  assert.ok(rows.every(row => row.content.length <= 2000));
  assert.ok(rows.slice(0, -1).every(row => !row.approvalId));
  const whole = f.store.approvalMessage(approvalId)!;
  assert.ok(whole.includes('做'.repeat(1500))); assert.ok(!whole.includes('隐藏的后文'));
  assert.ok(f.store.decideApproval(approvalId, 'reject', 'owner', 'owner', f.now()));
  assert.equal((await pending).decision, 'deny');
});


test('schedule cause: only in-flight owner content; system source labels, no owner, and daemon restart loses permits', async t => {
  const f = fixture(t);
  assert.deepEqual(scheduleCause(f.store), { ownerWords: null, source: '系统消息' });
  for (const [id, source] of [['cron:x', '定时任务'], ['later:1:2026-10-24', '定时任务'], ['task-report:1', '任务回报'], ['handoff:1', '交接']]) {
    f.store.db.prepare("UPDATE agent_requests SET status='answered'").run();
    f.batch(id, '系统内容');
    assert.deepEqual(scheduleCause(f.store), { ownerWords: null, source });
  }
  f.store.enqueueAgentRequest({ requestId: 'discord:queued', logical: 'main', destination: 'owner', replyTo: 'queued', content: '未送入的用户消息' }, f.now());
  assert.equal(scheduleCause(f.store).ownerWords, null);
  await f.approve();
  const restarted = new AgentHookServer({ store: f.store, guard: f.guard, ownerUserId: 'owner', timezone: ZONE,
    destination: () => 'owner', now: f.now, log: () => {} });
  const execute = (token: string) => restarted.handle({ v: 1, op: 'schedule', token, payload }, new AbortController().signal);
  assert.deepEqual(await execute(f.tokens.get('main')!), { ok: false, error: 'needs-approval' });
  assert.equal((await execute(generateAgentToken())).decision, 'deny');
});

test('handoff : a command the owner clicked under a task report runs in that main turn without a card, once, exactly', async t => {
  // owner-led schedules no longer card, so a keychain read stands in for a guarded command.
  const f = fixture(t), guarded = 'security find-generic-password -s demo -w';
  f.batch('app:h1', '我在 Heya 点了任务 #7 回报下的「交给 heya」');
  f.store.addHandoff('app:h1', 7, guarded, f.now());
  f.store.addHandoff('app:other', 7, guarded, f.now());
  // Not the same command: the click approves nothing else.
  const pending = f.bash(guarded.replace('demo', 'other')), card = f.asked();
  f.decide('reject'); assert.equal((await pending).decision, 'deny');
  assert.ok(card);
  const cards = f.store.list().length;
  assert.deepEqual(await f.bash(guarded), { decision: 'allow', via: 'app' });
  assert.equal(f.store.list().length, cards, 'no card');
  // Used once; the other grant is for a message not in this turn.
  const again = f.bash(guarded);
  assert.equal(f.store.list().length, cards + 1);
  f.decide('reject'); assert.equal((await again).decision, 'deny');
});

test('schedule occurrences during a safeguard never queue task work', t => {
  const f = fixture(t), now = f.now();
  const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', now);
  const once = f.store.createAgentSchedule({ title: '一次', prompt: 'P', rule: { after: 42 } }, null, 'app', now, task.id)!;
  const daily = f.store.createAgentSchedule({ title: '每天', prompt: 'P', rule: { daily: '09:00' } }, null, 'app', now, task.id)!;
  assert.equal(stopForSafeguard(f.store, `task:${task.id}`, 'test:schedule-refusal', [], { explanation: '说明' }, now), true);
  assert.equal(f.store.deliverAgentSchedule(once, '2026-11-26', '一次', now), false);
  assert.equal(f.store.deliverAgentSchedule(daily, '2026-11-26', '周期', now), false);
  assert.equal(f.store.agentSchedules().find(row => row.id === once)?.missedAt, now);
  assert.equal(f.store.agentTask(task.id)?.status, 'idle');
  assert.equal(f.store.queuedAgentRequests(`task:${task.id}`).length, 0);
  clearTaskSafeguard(f.store, task.id);
  assert.equal(f.store.deliverAgentSchedule(daily, '2026-11-26', '周期', now), false);
  assert.equal(f.store.deliverAgentSchedule(daily, '2026-11-27', '周期', now), true);
});
