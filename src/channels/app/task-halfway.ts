// 停在半路 (;  老板决定): a round that ended without saying where it left — no
// `heya task end`, and nothing its report plainly says — is asked once, plan or no plan, before it is the
// owner's. Heya asks HALFWAY_GRACE_MS after the report (the owner may answer first), at most HALFWAY_AT_ONCE
// at a time (each wakes a session). While that ask is queued it waits as undelivered, while it runs the task
// is executing; a peer ask can use the forwarding clock when confirmation is missing. Asked, and a later
// report still unclear, it is the owner's (task-columns.ts 'halfway') until something is said to it again.
//  supersedes: the ask itself still happens at most once per stretch, which the open row
// below keeps.
import type { DatabaseSync } from 'node:sqlite';
import { effectiveStoredDestination, taskDestinationRow } from '../../store/task-destinations.ts';
import { callName } from '../../agent/personal.ts';
import { forwardedRow, forwardedTable } from '../../computers/forwarded.ts';
import { taskLogical, type AgentTask, type Store } from '../../store/index.ts';
import { factsOf } from './task-family-view.ts';
import { backgroundNeedsAsk, currentBackground, longWorkCheck, QUIET_STUCK_MS, needsDestinationAsk, taskColumn } from './task-columns.ts';
import { taskPresentation } from './tasks.ts';

export const HALFWAY_GRACE_MS = 60_000;
export const HALFWAY_AT_ONCE = 2;
// Each idle task is looked at once in this long, not on each pass of the router (one a second).
const RECHECK_MS = 30_000;

const made = new WeakSet<DatabaseSync>();
function table(db: DatabaseSync): void {
  if (made.has(db)) return;
  // A database opened read-only (the checkup's) that never had it: askRow then finds no ask.
  try { db.exec('CREATE TABLE IF NOT EXISTS agent_task_halfway_asked (taskId INTEGER PRIMARY KEY, requestId TEXT NOT NULL, askedAt INTEGER NOT NULL)'); made.add(db); } catch { /* read-only, or busy this once: tried again next time */ }
}

// The ask this task was sent, if any, and whether nothing newer was said to it since.
function askRow(store: Pick<Store, 'db'>, id: number): { requestId: string; askedAt: number; rowid: number; status: string } | undefined {
  table(store.db);
  let row: { requestId: string; askedAt: number } | undefined;
  try { row = store.db.prepare('SELECT requestId, askedAt FROM agent_task_halfway_asked WHERE taskId=?').get(id) as typeof row; } catch { return; }
  if (!row) return;
  const ask = store.db.prepare('SELECT rowid, status FROM agent_requests WHERE requestId=?').get(row.requestId) as
    { rowid: number; status: string } | undefined;
  if (!ask) return;
  if (store.db.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND status!='withdrawn' AND rowid>? LIMIT 1").get(taskLogical(id), ask.rowid) !== undefined) return;
  return { requestId: row.requestId, askedAt: Number(row.askedAt), rowid: Number(ask.rowid), status: ask.status };
}
// An ask is on its way or was asked and nothing newer came: do not send a second one.
export const halfwayRequestOpen = (store: Store, id: number): boolean => askRow(store, id) !== undefined;

// Local asks use their send clock. Peer asks use the confirmed start when present.
// A missing peer confirmation can hold the clock for at most QUIET_STUCK_MS.
export function halfwayAskedAt(store: Pick<Store, 'db'>, id: number, now = Date.now()): number {
  const row = askRow(store, id);
  if (!row) return 0;
  if (row.status === 'queued') return 0;
  // A withdrawal consumes this stretch's ask without sending it again.
  if (row.status === 'withdrawn') return row.askedAt;
  const sent = forwardedRow(store.db, id, row.requestId);
  // Here, it went into a turn. There: a state snapshot said it started, or its report answered it.
  if (!sent) return row.askedAt;
  if (sent.unsupportedAt !== null) return 0;
  if (sent.startedAt !== null) return sent.startedAt;
  const fallback = sent.deliveredAt ?? sent.forwardedAt;
  return sent.answeredAt !== null || now - fallback >= QUIET_STUCK_MS ? fallback : 0;
}
export const halfwayAsked = (store: Store, id: number): boolean => halfwayAskedAt(store, id) > 0;

export const halfwayQuestion = (invalidExternal?: string): string => `（Heya 自动追问，不是${callName()}的话）` + (invalidExternal === undefined
  ? '你这一轮结束了，回报里没说这一轮的活停在哪、还是做完了。'
  : `你报了 external${invalidExternal.trim() ? `「${invalidExternal}」，` : '，'}但没有待批卡、定时或后台活，这条不算数。在等别的任务或别人：先 heya schedule add 排一个复查定时；自己这部分已交出去：改报 done 并写明交给了谁。`)
  + `以后每轮结束、写最终回复前，单独跑一次 \`heya task end done|ask|do|external "<一句说明>"\` 报这一轮的去向：done 这轮做完了、没有要${callName()}做的；ask 有要${callName()}拿主意或回一句的（回报里仍用「要你定：」「问你：」写清）；`
  + `do 要${callName()}本人动手（登录、点按钮、授权、给验证码）；报 ask/do 必须带 --item "<事项>" 写${callName()}要做或要定的那件事本身；回报里仍用「要你定：」「问你：」「要你做：」写清；external 在等外面的结果：本任务或后代有待处理的审批卡或 plan 提问卡，或派了执行方或后台命令在跑，就直接报；没有这些依据时先 heya schedule add 排好再看的定时。等别的任务接手或等人回话这类没有待批卡和后台活的，排复查定时，或自己这部分做完就报 done。Codex 任务须有待批卡或未完成定时。报的是本轮，${callName()}发话或开始新一轮后要重新报。`
  + `须${callName()}本人处理的阻塞事项按上面的方式回报；建议另开用「要你定：」。可选复查和普通建议写正文，做完报 done。能自己接着做就接着做。停下有原因的，用一两句话说清停在哪一步、在等什么。审批卡会自己出现在需要你里，批卡不写「要你做」；`
  + `回报只写本任务的事：别的任务还在等${callName()}做什么、有什么没挑没定的，一律不写，「等你」栏会统一列出（本任务开的子任务不算别的任务，照常转告）；本任务里顺带冒出的别的事，当轮说清，不把它的待办带进后面的回报。其实已经做完了就照任务说明写「收工」。`;

// The same one ask, when what it left running has gone on past LONG_COMMAND_MS while it sits quiet: only
// the task can tell whether that work still moves, so it is asked before the owner is.
export const longWorkQuestion = (label: string, hours: number): string => `（Heya 自动追问，不是${callName()}的话）你后台的「${label}」已经跑了约 ${hours} 小时，这一单也半小时没动了。`
  + `看一眼它还在不在动：还在正常跑（比如在等苹果、在等别家），就用一两句话说清在等什么、大概还要多久，不用${callName()}做什么；`
  + `卡死了就停掉重来或换个做法，接着做；要${callName()}拍板才能继续或建议另开，用「要你定：」；须${callName()}本人动手才能继续，用「要你做：」。报 ask/do 必须带 --item。普通建议写正文，做完报 done。`
  + `审批卡会自己出现在需要你里，批卡不写「要你做」；回报只写本任务的事：别的任务还在等${callName()}做什么、有什么没挑没定的，一律不写，「等你」栏会统一列出（本任务开的子任务不算别的任务，照常转告）；本任务里顺带冒出的别的事，当轮说清，不把它的待办带进后面的回报。`;

export const quietWorkQuestion = (label: string, minutes: number): string => `（Heya 自动追问，不是${callName()}的话）你后台的「${label}」已经 ${minutes} 分钟没有动静（进程没变化、没占 CPU、输出没更新），这一单也半小时没动了。`
  + `请自己核实是在等远端、等人，还是真卡住了，用一两句话说清在等什么、大概还要多久。能自己接着做就接着做；`
  + `要${callName()}拍板才能继续或建议另开，用「要你定：」；须${callName()}本人动手才能继续，用「要你做：」。报 ask/do 必须带 --item。普通建议写正文，做完报 done。审批卡会自己出现在需要你里，批卡不写「要你做」。`;

// The asks holding a HALFWAY_AT_ONCE slot: queued or in a turn here, or sent to another computer and
// not answered yet (its report, an explicit refusal, or the turn's end frees it). One sent there and never
// heard of again, or one that cannot get into its session (a seat signed out, out of quota), stops holding its
// slot after SLOT_HOLD_MS, so two asks that go nowhere cannot stop all asking ().
export const SLOT_HOLD_MS = 60 * 60_000;
export function halfwaySlotsUsed(store: Pick<Store, 'db'>, now = Date.now()): number {
  table(store.db); forwardedTable(store.db);
  return Number(store.db.prepare(`SELECT COUNT(*) AS n FROM agent_task_halfway_asked h JOIN agent_requests r ON r.requestId=h.requestId
    WHERE h.askedAt>? AND r.status!='withdrawn' AND (r.status IN ('queued','sending','sent')
      OR EXISTS (SELECT 1 FROM computer_forwarded f WHERE f.task=h.taskId AND f.requestId=h.requestId AND f.answeredAt IS NULL))`)
    .get(now - SLOT_HOLD_MS)!.n);
}

const looked = new WeakMap<DatabaseSync, Map<number, number>>();

// The router's pass over an idle task (router.ts dispatchTask): asks it when it is due. True when it asked.
export function askHalfway(store: Store, task: AgentTask, now: number): boolean {
  if (task.status !== 'idle') return false;
  // Run here for another Mac (via 'peer'): its reports are kept on that Mac only, so here it never looks reported
  // and would be asked the moment its turn ends; the origin has the report and asks its stand-in itself, in the
  // router's peer branch before the forward (it was skipped there, so nothing asked at all before).
  if (task.via === 'peer') return false;
  let seen = looked.get(store.db);
  if (!seen) looked.set(store.db, seen = new Map());
  if (now - (seen.get(task.id) ?? -Infinity) < RECHECK_MS) return false;
  seen.set(task.id, now);
  // One ask per stretch: a queued or already-started ask stays the only one; the
  // owner's words make the stretch over, and a later round may ask once again.
  if (halfwayRequestOpen(store, task.id)) return false;
  try {
    const logical = taskLogical(task.id);
    const card = store.hasPendingAgentDecisions(now, logical, true) || store.agentQueueHeld(logical);
    const shown = taskPresentation(store, task, now, card);
    if (shown.reportedAt !== null && now - shown.reportedAt < HALFWAY_GRACE_MS) return false;
    const scheduled = new Set(store.agentSchedules().filter(row => row.task === task.id && row.doneAt === null && row.cancelledAt === null).map(() => task.id));
    const facts = factsOf(store, task, shown, card, scheduled, now);
    const reason = taskColumn(facts).reason;
    const long = (reason === 'asking' || reason === 'background') && longWorkCheck(facts) === 'ask'
      ? currentBackground(facts).filter(item => backgroundNeedsAsk(item, now)).sort((a, b) => a.startedAt - b.startedAt)[0] : undefined;
    if (!needsDestinationAsk(facts) && !long) return false;
    table(store.db);
    if (halfwaySlotsUsed(store, now) >= HALFWAY_AT_ONCE) { seen.delete(task.id); return false; }
    const stored = taskDestinationRow(store.db, task.id);
    // With external's prerequisites supplied, this checks only whether its round is still current.
    const invalidExternal = stored?.destination === 'external'
      && !effectiveStoredDestination(store.db, task.id, facts.scheduled, facts.work.length > 0, now)
      && effectiveStoredDestination(store.db, task.id, true, false, now) ? stored.note : undefined;
    const question = long?.activeAt !== undefined ? quietWorkQuestion(long.label ?? '后台的活', Math.floor((now - long.activeAt) / 60_000)) : long ? longWorkQuestion(long.label ?? '后台的活', Math.max(2, Math.round((now - long.startedAt) / 3_600_000))) : halfwayQuestion(invalidExternal);
    if (!store.sendAgentTask(task.id, question, now)) return false;
    const requestId = `${logical}:${store.agentTask(task.id)!.turns}`;
    store.db.prepare('INSERT OR REPLACE INTO agent_task_halfway_asked(taskId,requestId,askedAt) VALUES (?,?,?)').run(task.id, requestId, now);
    return true;
  } catch { return false; }
}
