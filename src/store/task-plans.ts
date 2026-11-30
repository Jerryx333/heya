import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { cleanAcceptance, planAcceptance, type PlanAcceptance, type PlanSession } from './plan-acceptance.ts';
import { redact } from '../security/redact.ts';

// A task's plan (, 计划清单): the acceptance steps the task
// reports when it starts (`heya task plan <步骤>…`), and which of them are done
// (`heya task plan --done <n>…`). Heya shows 2/5 on the task's row and the list
// on the task page; a task that reported none shows nothing. Its own table, made
// on first use, as app_task_pins.
//
//: a plan reported anew keeps the one before
// it as an earlier round (`earlier`, oldest first, at most PLAN_MAX_ROUNDS), so a
// long task no longer looks as if it went back from 5/5 to 0/4; and a step the
// owner called off is `dropped` (`heya task plan --drop`), neither done nor left.
export type PlanStep = { text: string; done: boolean; dropped?: true; acceptance?: PlanAcceptance };
export type PlanRound = { steps: PlanStep[]; at: number };
export const PLAN_MAX_STEPS = 12;
export const PLAN_STEP_MAX = 120;
export const PLAN_MAX_ROUNDS = 8;

type Statements = { report: StatementSync; get: StatementSync; set: StatementSync; earlier: StatementSync; setWithEarlier: StatementSync };
const made = new WeakMap<DatabaseSync, Statements>();
function statements(db: DatabaseSync): Statements {
  let found = made.get(db);
  if (!found) {
    db.exec('CREATE TABLE IF NOT EXISTS agent_task_plans (taskId INTEGER PRIMARY KEY, steps TEXT NOT NULL, updatedAt INTEGER NOT NULL)');
    // Earlier rounds: added to a table made before them.
    if (!(db.prepare('PRAGMA table_info(agent_task_plans)').all() as { name: string }[]).some(column => column.name === 'earlier')) {
      db.exec('ALTER TABLE agent_task_plans ADD COLUMN earlier TEXT');
    }
    if (!(db.prepare('PRAGMA table_info(agent_task_plans)').all() as { name: string }[]).some(column => column.name === 'reportedAt')) {
      db.exec('ALTER TABLE agent_task_plans ADD COLUMN reportedAt INTEGER');
    }
    found = {
      report: db.prepare('INSERT INTO agent_task_plans(taskId,steps,updatedAt,reportedAt) VALUES (?,?,?,?) ON CONFLICT(taskId) DO UPDATE SET steps=excluded.steps,updatedAt=excluded.updatedAt,reportedAt=excluded.reportedAt'),
      get: db.prepare('SELECT steps,updatedAt,reportedAt FROM agent_task_plans WHERE taskId=?'),
      set: db.prepare('INSERT INTO agent_task_plans(taskId,steps,updatedAt) VALUES (?,?,?) ON CONFLICT(taskId) DO UPDATE SET steps=excluded.steps,updatedAt=excluded.updatedAt'),
      earlier: db.prepare('SELECT earlier FROM agent_task_plans WHERE taskId=?'),
      // The new plan and the rounds before it in one statement, so neither is written without the other (codex-sol 评审).
      setWithEarlier: db.prepare('UPDATE agent_task_plans SET steps=?,updatedAt=?,earlier=?,reportedAt=? WHERE taskId=?'),
    };
    made.set(db, found);
  }
  return found;
}

const isStep = (s: unknown): s is PlanStep => !!s && typeof (s as PlanStep).text === 'string' && typeof (s as PlanStep).done === 'boolean';
const cleanStep = (s: PlanStep): PlanStep => {
  const acceptance = s.done && !s.dropped ? cleanAcceptance(s.acceptance) : undefined;
  return { text: s.text, done: s.done && s.dropped !== true, ...(s.dropped === true ? { dropped: true as const } : {}), ...(acceptance ? { acceptance } : {}) };
};
const parse = (value: unknown): PlanStep[] => {
  try {
    const list: unknown = JSON.parse(String(value));
    return Array.isArray(list) ? list.filter(isStep).map(cleanStep) : [];
  } catch { return []; }
};
const parseRounds = (value: unknown): PlanRound[] => {
  if (value === null || value === undefined) return [];
  try {
    const list: unknown = JSON.parse(String(value));
    if (!Array.isArray(list)) return [];
    return list.flatMap(round => round && Array.isArray(round.steps) && Number.isSafeInteger(round.at)
      ? [{ steps: (round.steps as unknown[]).filter(isStep).map(cleanStep), at: round.at as number }] : [])
      .filter(round => round.steps.length);
  } catch { return []; }
};

// What a plan counts: dropped steps are neither done nor part of the total.
export function planCounts(steps: readonly PlanStep[]): { done: number; total: number; dropped: number } {
  const dropped = steps.filter(step => step.dropped).length;
  return { done: steps.filter(step => step.done).length, total: steps.length - dropped, dropped };
}

// The rounds reported before the current plan, oldest first.
export function taskPlanEarlier(db: DatabaseSync, taskId: number): PlanRound[] {
  const row = statements(db).earlier.get(taskId);
  return row ? parseRounds(row.earlier) : [];
}

export function taskPlan(db: DatabaseSync, taskId: number): PlanStep[] {
  const row = statements(db).get.get(taskId);
  return row ? parse(row.steps) : [];
}
export function taskPlanState(db: DatabaseSync, taskId: number): { steps: PlanStep[]; updatedAt: number; reportedAt: number } | undefined {
  const row = statements(db).get.get(taskId);
  return row ? { steps: parse(row.steps), updatedAt: Number(row.updatedAt), reportedAt: Number(row.reportedAt ?? row.updatedAt) } : undefined;
}

// One step's words: a line, redacted, at most PLAN_STEP_MAX code points; undefined when empty.
export function planStepText(text: unknown): string | undefined {
  if (typeof text !== 'string' || text.includes('\0')) return;
  const line = redact(text.replace(/\s+/g, ' ').trim()).replace(/^(?:\d+[.、)）]\s*|[-*•]\s*)/, '');
  if (!line) return;
  const chars = Array.from(line);
  return chars.length > PLAN_STEP_MAX ? `${chars.slice(0, PLAN_STEP_MAX - 1).join('')}…` : line;
}

// Reports the plan anew: every step not done yet. An error code for a bad list.
export function setTaskPlan(db: DatabaseSync, taskId: number, steps: unknown, now = Date.now()): PlanStep[] | 'steps' {
  if (!Array.isArray(steps) || !steps.length || steps.length > PLAN_MAX_STEPS) return 'steps';
  const texts = steps.map(planStepText);
  if (texts.some(text => text === undefined)) return 'steps';
  const plan = texts.map(text => ({ text: text!, done: false }));
  const before = taskPlanState(db, taskId);
  // The plan before becomes an earlier round, unless it is the same steps reported again with nothing ticked.
  const same = before && before.steps.length === plan.length && before.steps.every((step, i) => step.text === plan[i]!.text && !step.done && !step.dropped);
  if (before?.steps.length && !same) {
    const rounds = [...taskPlanEarlier(db, taskId), { steps: before.steps, at: before.updatedAt }].slice(-PLAN_MAX_ROUNDS);
    statements(db).setWithEarlier.run(JSON.stringify(plan), now, JSON.stringify(rounds), now, taskId);
  } else statements(db).report.run(taskId, JSON.stringify(plan), now, now);
  return plan;
}

// Marks steps (1-based) done, or not done again with `done` false; with `mark` 'drop', called off: with no
// numbers, every step not done yet. An error code when there is no plan or a step is not in it.
export function markTaskPlan(db: DatabaseSync, taskId: number, numbers: unknown, done = true, now = Date.now(), mark: 'done' | 'drop' = 'done', acceptance?: PlanAcceptance): PlanStep[] | 'no-plan' | 'step' {
  const plan = taskPlan(db, taskId);
  if (!plan.length) return 'no-plan';
  if (mark === 'drop' && Array.isArray(numbers) && !numbers.length) numbers = plan.flatMap((step, i) => step.done || step.dropped ? [] : [i + 1]);
  if (!Array.isArray(numbers) || !numbers.length || numbers.some(n => !Number.isSafeInteger(n) || n < 1 || n > plan.length)) return 'step';
  for (const n of numbers as number[]) {
    const step = plan[n - 1]!;
    delete step.acceptance;
    if (mark === 'drop') { step.done = false; step.dropped = true; }
    else { step.done = done; delete step.dropped; if (done && acceptance) step.acceptance = acceptance; }
  }
  statements(db).set.run(taskId, JSON.stringify(plan), now);
  return plan;
}

// The steps (1-based) neither done nor called off: what a 收工 report left unticked (stop-leftover.ts).
export function planLeft(db: DatabaseSync, taskId: number): number[] {
  return taskPlan(db, taskId).flatMap((step, i) => step.done || step.dropped ? [] : [i + 1]);
}
// Asked by a session's own Stop hook (hook-server.ts planleft): a Claude task's steps left; none for anything else.
// Not for Codex:  (: unticked steps after 收工 only make the count look short).
export function claudeTaskPlanLeft(db: DatabaseSync, session: { logical: string; kind: string }): number[] {
  const task = /^task:([1-9]\d*)$/.exec(session.logical);
  return task && session.kind === 'claude' ? planLeft(db, Number(task[1])) : [];
}

// `heya task plan <步骤>…` | `heya task plan --done <n>[,<n>…]` | `heya task plan --undo <n>…` |
// `heya task plan --drop [<n>…]` (no numbers: every step not done): the payload, or undefined.
export function planArgs(args: readonly string[]): Record<string, unknown> | undefined {
  if (args[0] === '--drop') {
    const numbers = args.slice(1).flatMap(arg => arg.split(/[,，\s]+/)).filter(Boolean);
    if (numbers.some(n => !/^[1-9]\d?$/.test(n))) return;
    return { action: 'plan', drop: true, steps: numbers.map(Number) };
  }
  if (args[0] === '--done' || args[0] === '--undo') {
    const option = args.findIndex((arg, i) => i > 0 && arg.startsWith('--'));
    const tail = option < 0 ? [] : args.slice(option);
    if (tail.length && (args[0] !== '--done' || tail.length !== 2 || !['--check', '--evidence', '--unverified'].includes(tail[0]!) || !tail[1]?.trim())) return;
    const acceptance = tail.length ? { [tail[0]!.slice(2)]: tail[1] } : {};
    const numbers = args.slice(1, option < 0 ? undefined : option).flatMap(arg => arg.split(/[,，\s]+/)).filter(Boolean);
    if (!numbers.length || numbers.some(n => !/^[1-9]\d?$/.test(n))) return;
    return { action: 'plan', done: args[0] === '--done', steps: numbers.map(Number), ...acceptance };
  }
  if (!args.length || args.some(arg => arg.startsWith('--'))) return;
  return { action: 'plan', set: [...args] };
}

// `heya task plan` from task #id (hook-server.ts): reports the plan anew or marks steps; what the command is told.
export function reportPlan(db: DatabaseSync, id: number, payload: Record<string, unknown>, now = Date.now(), session?: PlanSession):
  { ok: true; id: number; done: number; total: number; dropped?: number } | { ok: false; error: string; note?: string } {
  let acceptance: PlanAcceptance | undefined;
  if (payload.set === undefined && payload.drop !== true && payload.done !== false) {
    const state = taskPlanState(db, id);
    if (!state?.steps.length) return { ok: false, error: 'no-plan' };
    if (!Array.isArray(payload.steps) || !payload.steps.length || payload.steps.some(n => !Number.isSafeInteger(n) || n < 1 || n > state.steps.length)) return { ok: false, error: 'step' };
    const checked = planAcceptance(payload, state.reportedAt, session);
    if ('error' in checked) return { ok: false, ...checked };
    acceptance = checked;
  }
  const plan = payload.set !== undefined ? setTaskPlan(db, id, payload.set, now)
    : markTaskPlan(db, id, payload.steps, payload.done !== false, now, payload.drop === true ? 'drop' : 'done', acceptance);
  if (typeof plan === 'string') return { ok: false, error: plan };
  const { done, total, dropped } = planCounts(plan);
  return { ok: true, id, done, total, ...(dropped ? { dropped } : {}) };
}
// A plan as another computer reports it for a task that runs there (computers/handoff.ts):
// its steps and their done marks as they are, checked as setTaskPlan checks them.
export function mirrorTaskPlan(db: DatabaseSync, taskId: number, steps: unknown, now = Date.now()): boolean {
  if (!Array.isArray(steps) || steps.length > PLAN_MAX_STEPS) return false;
  const plan: PlanStep[] = [];
  for (const step of steps) {
    const text = planStepText((step as PlanStep)?.text);
    if (text === undefined || typeof (step as PlanStep).done !== 'boolean') return false;
    plan.push(cleanStep({ ...step, text, done: (step as PlanStep).done, ...((step as PlanStep).dropped === true ? { dropped: true as const } : {}) }));
  }
  statements(db).set.run(taskId, JSON.stringify(plan), now);
  return true;
}
