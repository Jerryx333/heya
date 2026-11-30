import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store/index.ts';
import { reportTaskTier } from '../src/store/task-tiers.ts';
import { reportTaskEnd, taskPrompt } from '../src/agent/tasks.ts';
import { planLeftReason } from '../src/agent/stop-leftover.ts';
import { PLAN_MAX_ROUNDS, markTaskPlan, mirrorTaskPlan, planArgs, claudeTaskPlanLeft, planLeft, reportPlan, setTaskPlan, taskPlan, taskPlanEarlier } from '../src/store/task-plans.ts';
import { taskDetail, taskPresentation } from '../src/channels/app/tasks.ts';

// a plan reported anew keeps the one before as an earlier round; steps the owner called off are
// dropped, out of the total and not left.
const NOW = Date.parse('2026-11-14T06:00:00Z');
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-plan-rounds-'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); });
  const task = () => store.createAgentTask({ title: '任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, '说明'), NOW);
  return { store, task };
}

test('rounds : reporting a plan anew keeps the one before, oldest first; the page lists them, the list does not', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  setTaskPlan(db, task.id, ['调研', '写报告'], NOW);
  markTaskPlan(db, task.id, [1, 2], true, NOW + 10);
  setTaskPlan(db, task.id, ['做设计稿', '发布'], NOW + 20);
  markTaskPlan(db, task.id, [1], true, NOW + 30);
  setTaskPlan(db, task.id, ['查计划数据', '总结'], NOW + 40);
  assert.deepEqual(taskPlanEarlier(db, task.id).map(round => [round.at, round.steps.map(step => step.done)]),
    [[NOW + 10, [true, true]], [NOW + 30, [true, false]]]);
  assert.deepEqual(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW + 50).plan, { done: 0, total: 2, steps: taskPlan(db, task.id) }, 'the row counts this round only');
  const detail = taskDetail(f.store, task.id, undefined, NOW + 50) as { task: { plan: { earlier: { done: number; total: number; at: number; steps: unknown[] }[] } } };
  assert.deepEqual(detail.task.plan.earlier.map(round => [round.done, round.total, round.at, round.steps.length]), [[2, 2, NOW + 10, 2], [1, 2, NOW + 30, 2]]);
});

test('rounds : the same steps reported again untouched replace it; at most PLAN_MAX_ROUNDS are kept', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  setTaskPlan(db, task.id, ['一', '二'], NOW);
  setTaskPlan(db, task.id, ['一', '二'], NOW + 1);
  assert.deepEqual(taskPlanEarlier(db, task.id), [], 'nothing ticked, same words: not a round');
  setTaskPlan(db, task.id, ['一', '三'], NOW + 2);
  assert.equal(taskPlanEarlier(db, task.id).length, 1, 'different words: a round');
  for (let i = 0; i < PLAN_MAX_ROUNDS + 3; i++) setTaskPlan(db, task.id, [`第 ${i} 轮`], NOW + 10 + i);
  const rounds = taskPlanEarlier(db, task.id);
  assert.equal(rounds.length, PLAN_MAX_ROUNDS);
  assert.equal(rounds.at(-1)!.steps[0]!.text, `第 ${PLAN_MAX_ROUNDS + 1} 轮`, 'the newest kept, the oldest gone');
});

test('rounds : a table made before the column gets it; a broken earlier value reads as none', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-plan-old-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = new DatabaseSync(join(home, 'x.db'));
  db.exec('CREATE TABLE agent_task_plans (taskId INTEGER PRIMARY KEY, steps TEXT NOT NULL, updatedAt INTEGER NOT NULL)');
  db.prepare('INSERT INTO agent_task_plans VALUES (7, ?, 5)').run(JSON.stringify([{ text: '旧', done: true }]));
  assert.deepEqual(taskPlan(db, 7), [{ text: '旧', done: true }]);
  setTaskPlan(db, 7, ['新'], 9);
  assert.deepEqual(taskPlanEarlier(db, 7), [{ steps: [{ text: '旧', done: true }], at: 5 }]);
  db.prepare('UPDATE agent_task_plans SET earlier=? WHERE taskId=7').run('not json');
  assert.deepEqual(taskPlanEarlier(db, 7), []);
  db.close();
});

test('drop : `--drop` calls steps off, with no numbers every step not done; they leave the total and 收工 does not ask about them', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  assert.deepEqual(planArgs(['--drop']), { action: 'plan', drop: true, steps: [] });
  assert.deepEqual(planArgs(['--drop', '2,3']), { action: 'plan', drop: true, steps: [2, 3] });
  assert.equal(planArgs(['--drop', 'x']), undefined);
  assert.deepEqual(reportPlan(db, task.id, planArgs(['--drop'])!), { ok: false, error: 'no-plan' });
  setTaskPlan(db, task.id, ['摸清', '装服务', '配记录', '测收信'], NOW);
  markTaskPlan(db, task.id, [1], true, NOW);
  assert.deepEqual(reportPlan(db, task.id, planArgs(['--drop', '4'])!), { ok: true, id: task.id, done: 1, total: 3, dropped: 1 });
  assert.deepEqual(planLeft(db, task.id), [2, 3]);
  assert.deepEqual(reportPlan(db, task.id, planArgs(['--drop'])!), { ok: true, id: task.id, done: 1, total: 1, dropped: 3 }, 'the rest');
  assert.deepEqual(planLeft(db, task.id), []);
  assert.deepEqual(reportPlan(db, task.id, planArgs(['--drop', '9'])!), { ok: false, error: 'step' });
  const shown = taskPresentation(f.store, f.store.agentTask(task.id)!, NOW);
  assert.deepEqual(shown.plan, { done: 1, total: 1, dropped: 3, steps: taskPlan(db, task.id) });
  // --done or --undo takes a step back from dropped.
  markTaskPlan(db, task.id, [2], true, NOW);
  assert.deepEqual(taskPlan(db, task.id)[1], { text: '装服务', done: true });
  markTaskPlan(db, task.id, [3], false, NOW);
  assert.deepEqual(taskPlan(db, task.id)[2], { text: '配记录', done: false });
  assert.deepEqual(planLeft(db, task.id), [3]);
  assert.match(planLeftReason([3]) ?? '', /--drop/);
});

test('drop : an idle task whose steps left are all called off is not incomplete', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  setTaskPlan(db, task.id, ['一', '二'], NOW);
  markTaskPlan(db, task.id, [1], true, NOW);
  f.store.setAgentTaskStatus(task.id, 'idle', NOW);
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW).incomplete, true);
  markTaskPlan(db, task.id, [], true, NOW, 'drop');
  assert.equal(taskPresentation(f.store, f.store.agentTask(task.id)!, NOW).incomplete, undefined);
});

test('mirror : a plan from another computer keeps its dropped steps', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  assert.equal(mirrorTaskPlan(db, task.id, [{ text: '一', done: true }, { text: '二', done: false, dropped: true }, { text: '三', done: true, dropped: true }], NOW), true);
  assert.deepEqual(taskPlan(db, task.id), [{ text: '一', done: true }, { text: '二', done: false, dropped: true }, { text: '三', done: false, dropped: true }]);
  assert.deepEqual(taskPlanEarlier(db, task.id), [], 'mirroring is not reporting anew');
});

test('planleft : only Claude tasks are asked about steps left, without the called-off ones', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  setTaskPlan(db, task.id, ['一', '二', '三'], NOW);
  markTaskPlan(db, task.id, [3], true, NOW, 'drop');
  assert.deepEqual(claudeTaskPlanLeft(db, { logical: `task:${task.id}`, kind: 'claude' }), [1, 2]);
  for (const kind of ['codex', 'pi']) assert.deepEqual(claudeTaskPlanLeft(db, { logical: `task:${task.id}`, kind }), [], kind);
});

test('rounds : the new plan and its earlier rounds are written together or not at all', t => {
  const f = fixture(t), task = f.task(), db = f.store.db;
  setTaskPlan(db, task.id, ['旧轮'], NOW);
  db.exec("CREATE TRIGGER fail_archive BEFORE UPDATE OF earlier ON agent_task_plans BEGIN SELECT RAISE(ABORT, 'archive failed'); END");
  assert.throws(() => setTaskPlan(db, task.id, ['新轮'], NOW + 1), /archive failed/);
  assert.deepEqual(taskPlan(db, task.id), [{ text: '旧轮', done: false }], 'the old plan stays when its round cannot be kept');
  db.exec('DROP TRIGGER fail_archive');
  setTaskPlan(db, task.id, ['新轮'], NOW + 2);
  assert.deepEqual(taskPlanEarlier(db, task.id).map(round => round.steps[0]!.text), ['旧轮']);
});

test('small 无计划可以报 done，已有未完成计划仍拦截', t => {
  const f = fixture(t), task = f.task(), logical = `task:${task.id}`;
  reportTaskTier(f.store.db, task.id, { tier: 'small', reason: '改文案' }, NOW);
  assert.equal(reportTaskEnd(f.store, logical, { destination: 'done' }, NOW + 1).ok, true);
  setTaskPlan(f.store.db, task.id, ['改文案'], NOW + 2);
  assert.equal(reportTaskEnd(f.store, logical, { destination: 'done' }, NOW + 3).ok, false);
});
