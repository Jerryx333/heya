import { taskRules } from '../src/agent/task-rules.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { backgroundItems, stopBackground } from '../src/agent/background.ts';
import { asksQuestion, reportAsksOwner } from '../src/agent/report-parts.ts';
import { taskPrompt, taskReportText } from '../src/agent/tasks.ts';
import { afterDone, deliverAgentSchedules, nextSchedule, parseScheduleAdd, scheduleArgs, scheduleList, scheduleMessage, scheduleRuleText } from '../src/agent/schedules.ts';
import { markTaskPlan, planArgs, setTaskPlan, taskPlan } from '../src/store/task-plans.ts';
import { taskDetail, taskPresentation } from '../src/channels/app/tasks.ts';
import { askHalfway, halfwayAsked, halfwayQuestion } from '../src/channels/app/task-halfway.ts';
import { LONG_COMMAND_MS, QUIET_STUCK_MS } from '../src/channels/app/task-columns.ts';
import { columnOf } from '../src/channels/app/task-family-view.ts';

// Heya step 2: what Running counts, 「问你：」, the plan, and schedules after a task.
const ZONE = 'Asia/Jakarta', NOW = Date.parse('2026-11-08T06:00:00Z');
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-step2-'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); });
  const task = (title = '任务') => store.createAgentTask({ title, cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, '说明'), NOW);
  let serial = 0;
  const report = (id: number, body: string, at: number, event: 'report' | 'error' = 'report') => {
    const open = (store.db.prepare("SELECT requestId FROM agent_requests WHERE logical=? AND status NOT IN ('answered','uncertain','interrupted')").all(`task:${id}`) as { requestId: string }[]).map(row => row.requestId);
    store.reportAgentTask(`r-${++serial}`, open, id, taskReportText(store.agentTask(id)!, event, body), 'answered', at, event);
    store.setAgentTaskStatus(id, 'idle', at);
  };
  return { home, store, task, report };
}

test('Running : the Artifact tool\'s live-update watcher is a service, not work under way', () => {
  const items = stopBackground([
    { id: 's1', type: 'local_bash', status: 'running', description: 'live updates for artifact https://claude.ai/x', command: 'curl -N https://example.com/x' },
    { id: 'b1', type: 'local_bash', status: 'running', description: '后台交替跑改前改后基准各两次', command: 'node bench.ts' }], [], NOW);
  assert.deepEqual(backgroundItems(JSON.stringify(items), NOW)!.map(item => [item.id, item.service === true]), [['s1', true], ['b1', false]]);
});

test('问你 : a line opening with 「问你：」 asks the owner, Markdown around it or not; a mention mid-sentence does not', t => {
  for (const words of ['问你：用哪个邮箱？', '**问你：** 用哪个邮箱？', '## 问你：用哪个？',
    '结论：做好了。\n问你：用哪个？', '- 问你：用哪个？',
    // lets a quote mark prefix the protocol words (as test/decide-colon.test.ts); #1088 had said otherwise.
    '\n> 问你:用哪个？']) assert.ok(asksQuestion(words), words);
  // A mention mid-sentence is not an ask, and an empty one asks nothing.
  for (const words of ['我想问你：用哪个？', '我猜是之前那条「问你」下面的按钮没消失。', '问你：'])
    assert.equal(asksQuestion(words), false, words);
  assert.match(taskRules('report', 'heya')!, /首行「问你：」，一次只问一件/);
  const f = fixture(t), task = f.task();
  f.report(task.id, '问你：登录用主邮箱还是备用邮箱？\n\n念：用哪个邮箱？', NOW + 1000);
  assert.ok(reportAsksOwner(task.id, f.store.agentRequest(f.store.latestAppTaskReport(task.id)!)!.content));
  const shown = taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 2000);
  assert.equal(shown.decide, true, 'Needs you keeps it');
  assert.equal(shown.asks, true, 'and says it is a question');
  assert.ok(!('review' in shown), 'no「looked over」layer any more ');
  // Once the owner says something to it, it leaves Needs you.
  f.store.sendAgentTask(task.id, '用主邮箱', NOW + 3000);
  f.store.setAgentTaskStatus(task.id, 'idle', NOW + 3000);
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 4000).decide, false);
});

test('未完成计划不能显示完成，新收工可解除漏勾，旧收工不能覆盖新计划', t => {
  const f = fixture(t), task = f.task();
  setTaskPlan(f.store.db, task.id, ['检查', '修复'], NOW);
  markTaskPlan(f.store.db, task.id, [1], true, NOW + 100);
  f.report(task.id, '还需要继续修复。', NOW + 1000);
  let shown = taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 2000);
  assert.equal(shown.displayState, 'waiting'); assert.equal(shown.incomplete, true); assert.equal(shown.decide, false);
  f.report(task.id, '要你定：是否上线？', NOW + 3000);
  shown = taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 4000);
  assert.equal(shown.decide, true); assert.equal(shown.incomplete, undefined);
  f.report(task.id, '已完成。\n念：事情已完成，不用管。\n收工', NOW + 5000);
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 6000).displayState, 'done');
  setTaskPlan(f.store.db, task.id, ['新检查'], NOW + 7000);
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 8000).displayState, 'waiting');
  markTaskPlan(f.store.db, task.id, [1], true, NOW + 9000);
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 10000).displayState, 'done');
});

test('plan : the task reports its steps, marks them done; the list has done/total, the page every step', t => {
  assert.deepEqual(planArgs(['写测试', '改代码']), { action: 'plan', set: ['写测试', '改代码'] });
  assert.deepEqual(planArgs(['--done', '1,2', '3']), { action: 'plan', done: true, steps: [1, 2, 3] });
  assert.deepEqual(planArgs(['--undo', '2']), { action: 'plan', done: false, steps: [2] });
  for (const args of [[], ['--done'], ['--done', '0'], ['--done', 'x'], ['a', '--b']]) assert.equal(planArgs(args), undefined, JSON.stringify(args));
  const f = fixture(t), task = f.task(), other = f.task();
  assert.equal(markTaskPlan(f.store.db, task.id, [1]), 'no-plan');
  assert.equal(setTaskPlan(f.store.db, task.id, []), 'steps');
  assert.equal(setTaskPlan(f.store.db, task.id, ['ok', '  ']), 'steps');
  assert.equal(setTaskPlan(f.store.db, task.id, Array.from({ length: 13 }, (_, i) => `第 ${i} 步`)), 'steps');
  const set = setTaskPlan(f.store.db, task.id, ['1. 读规格', '- 改服务端', '跑相关测试', '截图'], NOW);
  assert.deepEqual(set, ['读规格', '改服务端', '跑相关测试', '截图'].map(text => ({ text, done: false })), 'list marks come off');
  assert.equal(markTaskPlan(f.store.db, task.id, [5]), 'step');
  markTaskPlan(f.store.db, task.id, [1, 2], true, NOW);
  assert.deepEqual(taskPresentation(f.store, task, NOW).plan, { done: 2, total: 4, steps: taskPlan(f.store.db, task.id) });
  assert.equal(taskPresentation(f.store, other, NOW).plan, undefined, 'none reported, none shown');
  const detail = taskDetail(f.store, task.id, undefined, NOW) as { task: { plan: { steps: unknown[] } } };
  assert.deepEqual(detail.task.plan.steps.map(step => (step as { done: boolean }).done), [true, true, false, false]);
  markTaskPlan(f.store.db, task.id, [2], false, NOW);
  assert.deepEqual(taskPlan(f.store.db, task.id).map(step => step.done), [true, false, false, false]);
});

test('after : 「--after <N>」 takes an open task only, reads 「任务 #N 做完后」, and runs once when it is done', t => {
  const f = fixture(t), first = f.task('先做的'), next = f.task('接着做的');
  const open = (id: number) => ['running', 'idle'].includes(f.store.agentTask(id)?.status ?? '');
  assert.deepEqual(scheduleArgs(['add', '--title', '接力', '--after', String(first.id), '上线']), { action: 'add', title: '接力', after: String(first.id), prompt: '上线' });
  assert.deepEqual(parseScheduleAdd({ title: 'x', after: '999', prompt: 'y' }, ZONE, NOW, open), { error: 'after' });
  assert.deepEqual(parseScheduleAdd({ title: 'x', after: String(first.id), prompt: 'y' }, ZONE, NOW), { error: 'after' }, 'no task lookup, no such rule');
  const add = parseScheduleAdd({ title: '接力上线', after: `#${first.id}`, prompt: '接着上线' }, ZONE, NOW, open);
  assert.ok(!('error' in add));
  assert.deepEqual(add.rule, { after: first.id });
  assert.equal(scheduleRuleText(add.rule), `任务 #${first.id} 做完后`);
  assert.equal(nextSchedule(add.rule, ZONE, NOW), `任务 #${first.id} 做完后`);
  assert.match(scheduleMessage(add, { ownerWords: null, source: 'x' }, ZONE, NOW, 10), new RegExp(`时间：任务 #${first.id} 做完后，只跑一次\\n`));
  const id = f.store.createAgentSchedule(add, '做完接着上线', 'app', NOW, next.id)!;
  assert.match(scheduleList(f.store.agentSchedules(), ZONE, NOW), new RegExp(`#${id} 接力上线（任务 #${next.id} 排的） — 任务 #${first.id} 做完后；下一次 任务 #${first.id} 做完后`));
  assert.deepEqual((taskDetail(f.store, first.id, undefined, NOW) as { task: { then: unknown } }).task.then, [{ id, title: '接力上线' }]);
  // Still running, a report from before, an error, a question, something left running: not yet.
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 1000)), 0);
  f.report(first.id, '中途的话', NOW - 1000);
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 2000), undefined, 'a report from before the schedule');
  f.report(first.id, '出错了', NOW + 3000, 'error');
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 4000), undefined);
  f.report(first.id, '要你定：用哪个？', NOW + 5000);
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 6000), undefined);
  f.store.sendAgentTask(first.id, '用 A', NOW + 6500);
  f.report(first.id, '做好了。', NOW + 7000);
  const session = f.store.createAgentSession({ logical: `task:${first.id}`, kind: 'claude', agentName: 'heya-task-first', cwd: f.home, tokenHash: 'c'.repeat(64) }, NOW);
  f.store.setAgentBackground(session.id, JSON.stringify([{ id: 'b1', kind: 'command', label: '跑基准', startedAt: NOW + 6000 }]));
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 8000), undefined, 'left something running');
  f.store.setAgentBackground(session.id, '[]');
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 8000), 'reported');
  f.store.setAgentTaskStatus(next.id, 'idle', NOW);
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 9000)), 1);
  const run = f.store.agentRequest(`later:${id}:2026-11-08`)!;
  assert.equal(run.logical, `task:${next.id}`, 'into the task that set it');
  assert.match(run.content, new RegExp(`任务 #${first.id}「先做的」已做完回报。\\n到点要做的事：接着上线`));
  assert.notEqual(f.store.agentSchedules().find(row => row.id === id)!.doneAt, null, 'once');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 10_000)), 0);
  assert.equal((taskDetail(f.store, first.id, undefined, NOW) as { task: { then?: unknown } }).task.then, undefined);
});

test('after : a task closed counts as done; the schedule goes to the main session when the one that set it is closed too', t => {
  const f = fixture(t), first = f.task('先做的');
  const add = parseScheduleAdd({ title: '收尾', after: String(first.id), prompt: '收尾' }, ZONE, NOW, () => true);
  assert.ok(!('error' in add));
  const id = f.store.createAgentSchedule(add, null, 'app', NOW)!;
  f.store.setAgentTaskStatus(first.id, 'closed', NOW + 1000);
  assert.equal(afterDone(f.store, first.id, NOW, NOW + 2000), 'closed');
  assert.equal(deliverAgentSchedules(f.store, ZONE, new Date(NOW + 2000)), 1);
  const run = f.store.agentRequest(`later:${id}:2026-11-08`)!;
  assert.equal(run.logical, 'main');
  assert.match(run.content, /「先做的」已关闭。/);
});

test('plan : `heya task plan` reaches the daemon from the task\'s own session only, and says how far it is', async t => {
  const f = fixture(t), task = f.task();
  const { AgentHookServer } = await import('../src/agent/hook-server.ts');
  const { buildGuard } = await import('../src/agent/guard.ts');
  const { generateAgentToken, hashAgentToken } = await import('../src/agent/token.ts');
  const token = (logical: string) => {
    const value = generateAgentToken();
    const row = f.store.createAgentSession({ logical, kind: 'claude', agentName: `heya-${logical.replace(':', '-')}`, cwd: f.home, tokenHash: hashAgentToken(value) }, NOW);
    f.store.setAgentSessionStatus(row.id, 'active', NOW);
    return value;
  };
  const own = token(`task:${task.id}`), main = token('main');
  const server = new AgentHookServer({ store: f.store, timezone: ZONE, guard: buildGuard({}, [], 60_000), ownerUserId: 'owner', homeChannelId: 'home',
    destination: () => 'app', now: () => NOW, log: () => {}, pollMs: 1, tasks: { defaultCwd: f.home, kinds: ['claude'], poke: () => {} } });
  const op = (value: string, payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token: value, payload }, new AbortController().signal);
  assert.deepEqual(await op(main, planArgs(['a'])!), { ok: false, error: 'not-task' });
  assert.deepEqual(await op(own, planArgs(['--done', '1'])!), { ok: false, error: 'no-plan' });
  assert.deepEqual(await op(own, planArgs(['读规格', '改代码', '跑测试'])!), { ok: true, id: task.id, done: 0, total: 3 });
  assert.deepEqual(await op(own, planArgs(['--done', '1,2', '--unverified', '人工核对尚未进行'])!), { ok: true, id: task.id, done: 2, total: 3 });
  assert.deepEqual(await op(own, planArgs(['--done', '4'])!), { ok: false, error: 'step' });
  assert.deepEqual(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW).plan, { done: 2, total: 3, steps: taskPlan(f.store.db, task.id) });
  const ownSession = f.store.agentSessionByTokenHash(hashAgentToken(own))!;
  const path = join(f.home, 'acceptance.jsonl'), timestamp = new Date(NOW + 1).toISOString();
  writeFileSync(path, [
    { timestamp, type: 'assistant', message: { content: [{ type: 'tool_use', id: 'accept', name: 'Bash', input: { command: 'npm test' } }] } },
    { timestamp, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'accept', content: 'passed', is_error: false }] } },
  ].map(row => JSON.stringify(row)).join('\n'));
  f.store.setAgentTranscript(ownSession.id, path);
  assert.deepEqual(await op(own, planArgs(['--done', '3', '--check', 'npm test'])!), { ok: true, id: task.id, done: 3, total: 3 });
  assert.equal(taskPlan(f.store.db, task.id)[2]!.acceptance?.kind, 'check');
});

test('after : a report opening with 有问题, or an earlier one asking the owner with no word back, is not done', t => {
  const f = fixture(t), failed = f.task(), asked = f.task();
  f.report(failed.id, '有问题：接口 500 了，没跑完。', NOW + 1000);
  assert.equal(afterDone(f.store, failed.id, NOW, NOW + 2000), undefined);
  f.report(asked.id, '问你：用哪个邮箱？', NOW + 1000);
  f.report(asked.id, '另一部分做好了。', NOW + 2000);
  assert.equal(afterDone(f.store, asked.id, NOW, NOW + 3000), undefined, 'the question still waits');
  f.store.sendAgentTask(asked.id, '用主邮箱', NOW + 4000);
  f.report(asked.id, '做好了。', NOW + 5000);
  assert.equal(afterDone(f.store, asked.id, NOW, NOW + 6000), 'reported');
});

test('停在半路 : asked once a minute on, two at a time; still unclear after, the owner\'s and not asked again', t => {
  const f = fixture(t), tasks = [f.task('甲'), f.task('乙'), f.task('丙')];
  const ask = (id: number, at: number) => askHalfway(f.store, f.store.agentTask(id)!, at);
  const column = (id: number, at: number) => { const task = f.store.agentTask(id)!, shown = taskPresentation(f.store, task, at); return columnOf(f.store, task, shown, false, new Set(), at).reason; };
  for (const task of tasks) { setTaskPlan(f.store.db, task.id, ['查', '改'], NOW); f.report(task.id, '查完了。', NOW + 1000); }
  assert.deepEqual(tasks.map(task => column(task.id, NOW + 2000)), ['asking', 'asking', 'asking'], '进行中 while Heya is to ask');
  assert.deepEqual(tasks.map(task => ask(task.id, NOW + 30_000)), [false, false, false], 'the owner may answer first');
  assert.deepEqual(tasks.map(task => ask(task.id, NOW + 62_000)), [true, true, false], 'each wakes a session: two at a time');
  assert.equal(f.store.queuedAgentRequests(`task:${tasks[0]!.id}`).at(-1)!.content.includes(halfwayQuestion()), true);
  // an ask that was never delivered is not 「asked」. These two went into their turns.
  for (const task of tasks.slice(0, 2)) f.store.prepare("UPDATE agent_requests SET status='sent' WHERE logical=? AND status='queued'").run(`task:${task.id}`);
  // The first answers, still with no word of where it stopped: it is the owner's now, and not asked again.
  f.report(tasks[0]!.id, '还在弄。', NOW + 120_000);
  assert.equal(halfwayAsked(f.store, tasks[0]!.id), true);
  assert.equal(column(tasks[0]!.id, NOW + 300_000), 'halfway');
  assert.equal(ask(tasks[0]!.id, NOW + 300_000), false, 'asked once only: not again every 30 seconds');
  assert.equal(ask(tasks[2]!.id, NOW + 300_000), true, 'one ask done, the third goes');
  // The owner speaks to it: a new stretch.
  f.store.sendAgentTask(tasks[0]!.id, '继续', NOW + 400_000, { requestId: 'app:owner-1', text: '继续' });
  assert.equal(halfwayAsked(f.store, tasks[0]!.id), false);
});

test('long background work on a quiet task: Heya asks the task what it waits on before the owner', t => {
  const f = fixture(t), answers = f.task('签名'), silent = f.task('不回');
  const column = (id: number, at: number) => { const task = f.store.agentTask(id)!, shown = taskPresentation(f.store, task, at); return columnOf(f.store, task, shown, false, new Set(), at).reason; };
  for (const task of [answers, silent]) {
    f.store.db.prepare('INSERT INTO agent_sessions(logical,kind,agentName,cwd,tokenHash,status,createdAt,background) VALUES (?,?,?,?,?,?,?,?)')
      .run(`task:${task.id}`, 'claude', `task${task.id}`, f.home, String(task.id).padStart(64, 'b'), 'active', NOW,
        JSON.stringify([{ id: 'sign', kind: 'agent', label: 'Mac 朋友版改 Developer ID 签名公证', startedAt: NOW - LONG_COMMAND_MS - 1 }]));
    f.report(task.id, '其余的做好了，签名还在后台做。', NOW + 1000);
  }
  const due = NOW + 1000 + QUIET_STUCK_MS;
  assert.deepEqual([column(answers.id, due), column(silent.id, due)], ['asking', 'asking'], 'waiting for Heya to ask');
  assert.equal(askHalfway(f.store, f.store.agentTask(answers.id)!, NOW + 62_000), false, 'not while its report is fresh');
  assert.equal(askHalfway(f.store, f.store.agentTask(answers.id)!, due), true);
  assert.equal(askHalfway(f.store, f.store.agentTask(silent.id)!, due), true);
  const asked = f.store.queuedAgentRequests(`task:${answers.id}`).at(-1)!.content;
  assert.ok(asked.includes('Mac 朋友版改 Developer ID 签名公证') && asked.includes('Heya 自动追问'));
  // Its reply prevents escalation. The old background item still has no recent activity.
  f.report(answers.id, '还在等苹果公证，大约再半小时。', due + 120_000);
  assert.equal(column(answers.id, NOW + 3 * 3_600_000), 'asking');
  assert.equal(askHalfway(f.store, f.store.agentTask(answers.id)!, NOW + 3 * 3_600_000), false, 'asked once a stretch');
  // No answer half an hour after the ask: the owner's.
  // (the ask went into a turn that ended with no report: delivered, so it counts as asked, #1088)
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=? AND status='queued'").run(`task:${silent.id}`);
  f.store.setAgentTaskStatus(silent.id, 'idle', due + 1000);
  assert.equal(column(silent.id, due + QUIET_STUCK_MS - 1), 'asking', 'the ask has not timed out');
  assert.equal(column(silent.id, due + QUIET_STUCK_MS), 'long-command');
});


test('quiet background activity asks about the selected label once per stretch', t => {
  const f = fixture(t), task = f.task('后台安静了');
  const due = NOW + 31 * 60_000;
  f.store.db.prepare('INSERT INTO agent_sessions(logical,kind,agentName,cwd,tokenHash,status,createdAt,background) VALUES (?,?,?,?,?,?,?,?)')
    .run(`task:${task.id}`, 'claude', `task${task.id}`, f.home, String(task.id).padStart(64, 'b'), 'active', NOW,
      JSON.stringify([{ id: 'old', kind: 'command', label: '仍在编译', startedAt: due - 3 * 3_600_000, activeAt: due - 5 * 60_000 },
        { id: 'quiet', kind: 'command', label: '等待远端构建', startedAt: due - 25 * 60_000, activeAt: due - 21 * 60_000 }]));
  f.report(task.id, '后台继续。', NOW);
  assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, due), true);
  const asked = f.store.queuedAgentRequests(`task:${task.id}`).at(-1)!.content;
  assert.ok(asked.includes('等待远端构建') && asked.includes('21 分钟没有动静'));
  assert.ok(!asked.includes('仍在编译'));
  f.store.setAgentTaskStatus(task.id, 'idle', due + 60_000);
  assert.equal(askHalfway(f.store, f.store.agentTask(task.id)!, due + 60_000), false);
});
