// A task another task started tells it how it ended (waited at 2/5 while, the release it
// started, had finished): once per child, as a note queued on the parent, wherever the parent runs (an away
// parent's notes go there as its other words do). Not the owner's words: it starts nothing of itself.
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from '../store/index.ts';
import type { AgentTask } from '../store/agent-tasks.ts';
import { addColumn } from '../store/columns.ts';
import { redact } from '../security/redact.ts';
import { taskSafeguard } from '../store/task-safeguards.ts';
import { say } from '../l10n/index.ts';
import { callName } from './personal.ts';
import { relayPrompt } from './tasks.ts';

export type ChildEnd = 'done' | 'closed' | 'stopped' | 'settled';

// What of the child's last report the parent reads: enough to go on, the rest is in that task.
const SUMMARY = 800;
// Redacted before it is cut, by code points: a secret cut short would no longer match and slip through (as relayPreview).
function brief(words: string, child: number): string {
  const chars = Array.from(redact(words.trim()));
  return chars.length > SUMMARY ? `${chars.slice(0, SUMMARY).join('')}…（后面略，全文在任务 #${child}）` : chars.join('');
}

const WORDS: Record<ChildEnd, string> = {
  done: '已收工',
  //: the facts say it stopped with nothing left under it, whether or not it wrote 收工.
  settled: '停下了，没有在跑的东西，也没问老板',
  closed: '已被关闭，最后没有写「收工」，结果不明，要核对一下它做到了哪一步',
  stopped: '已被停下（出错或被叫停），没有做完',
};

// task_family_told: one row per child. The report it was told on and how it ended are kept, so a
// settled child tells its parent again only on a new report, while a closed / stopped end is not
// blocked by an earlier settled note. `settledAt` keeps the time of the last settled
// note even after a later end overwrites the row, so two settled notes are at least ten minutes apart.
// The columns are added to older tables.
const made = new WeakSet<DatabaseSync>();
type Told = { endedAs: ChildEnd; at: number; reportId: string | null; settledAt: number | null };
function familyTable(db: DatabaseSync): void {
  if (made.has(db)) return;
  db.exec('CREATE TABLE IF NOT EXISTS task_family_told (child INTEGER PRIMARY KEY, parent INTEGER NOT NULL, endedAs TEXT NOT NULL, at INTEGER NOT NULL)');
  const columns = new Set((db.prepare('PRAGMA table_info(task_family_told)').all() as { name: string }[]).map(column => column.name));
  if (!columns.has('reportId')) addColumn(db, 'ALTER TABLE task_family_told ADD COLUMN reportId TEXT');
  if (!columns.has('settledAt')) addColumn(db, 'ALTER TABLE task_family_told ADD COLUMN settledAt INTEGER');
  made.add(db);
}
function told(store: Store, child: number): Told | undefined {
  familyTable(store.db);
  return store.prepare('SELECT endedAs, at, reportId, settledAt FROM task_family_told WHERE child=?').get(child) as Told | undefined;
}

// Two settled notes for one child are at least this far apart (: a parent that answers a
// settled note must not start a ping-pong, one note each turn).
export const SETTLED_TELL_GAP_MS = 10 * 60_000;

// Whether this report (or, for a row from before, any report) was told already.
export function toldParent(store: Store, child: number, reportId: string): boolean {
  const row = told(store, child);
  return !!row && (row.reportId === reportId || row.reportId === null);
}

// A settled note is kept to one per report; every other end (done / closed / stopped) is kept to one
// per end and report. Before  a row had no report: it was told once, for every end.
function toldAlready(seen: Told | undefined, end: ChildEnd, reportId: string | undefined): boolean {
  if (!seen) return false;
  if (end === 'settled') return seen.reportId === null || seen.reportId === reportId;
  return seen.reportId === null || (seen.endedAs === end && seen.reportId === (reportId ?? null));
}

// The child's report said 「收工」 ('done'), it settled with no word needed ('settled'), or it
// was closed or stopped. A parent closed already gets nothing; it is in its detail page.
// `reportId` names the report the note is about. Inside the caller's transaction when there is one;
// true when a note was queued.
export function tellParent(store: Store, child: AgentTask, end: ChildEnd, report: string, now: number, reportId?: string): boolean {
  if (taskSafeguard(store.db, child.id)) return false;
  if (!child.parent) return false;
  const seen = told(store, child.id);
  if (toldAlready(seen, end, reportId)) return false;
  // A settled note after an earlier settled note waits ten minutes, whatever end came between.
  if (end === 'settled' && seen?.settledAt != null && now - seen.settledAt < SETTLED_TELL_GAP_MS) return false;
  // Closing the same report already told as settled or done did not end unclear.
  if (end === 'closed' && (seen?.endedAs === 'settled' || seen?.endedAs === 'done') && seen.reportId === (reportId ?? null)) return false;
  const parent = store.agentTask(child.parent);
  if (!parent || (parent.status !== 'running' && parent.status !== 'idle')) return false;
  const summary = report.trim() ? `\n它最后的回报：\n${brief(report, child.id)}` : '';
  const text = `（系统通知，不是${callName()}的话）你开的任务 #${child.id}「${child.title}」${WORDS[end]}。${summary}\n看完决定下一步：有要接着做的就接着做；没有就照常回报。${RETELL()}`;
  if (!store.sendAgentTask(parent.id, text, now)) return false;
  store.prepare(`INSERT INTO task_family_told(child,parent,endedAs,at,reportId,settledAt) VALUES (?,?,?,?,?,?)
    ON CONFLICT(child) DO UPDATE SET parent=excluded.parent,endedAs=excluded.endedAs,at=excluded.at,reportId=excluded.reportId,
      settledAt=CASE WHEN excluded.endedAs='settled' THEN excluded.at ELSE task_family_told.settledAt END`)
    .run(child.id, parent.id, end, now, reportId ?? null, end === 'settled' ? now : null);
  return true;
}

// The owner sees only the parent: no page of the child's, so the parent retells it.
const RETELL = () => `${callName()}看不到子任务的页面和施工说明，只看你这个任务：回报里用一两句大白话转述它的结果，不贴它的原文、不提派给哪个座位。`;

// A child's report that asks the owner (要你定 / 问你 / a 要你做 that is not just "approve the cards") goes to
// its parent first,
// and so does its error: the parent answers it with `heya task send`, or tells the owner in its own
// report, in plain words. Once per report.
export function askParent(store: Store, child: AgentTask, words: string, now: number, failed: boolean | 'safeguard' = false): boolean {
  if (!child.parent) return false;
  const parent = store.agentTask(child.parent);
  if (!parent || (parent.status !== 'running' && parent.status !== 'idle')) return false;
  const said = brief(words, child.id);
  if (failed === 'safeguard') return store.sendAgentTask(parent.id,
    `（系统通知）子任务 #${child.id}「${child.title}」被 Anthropic ${taskSafeguard(store.db, child.id)?.cyber ? '网络安全机制' : '安全机制'}拦下。\n${said}\n${say().taskSafeguardMain} 请在你自己的回报里请${callName()}决定下一步。`, now);
  const head = failed ? '出错停下了' : '停下来等答复';
  return store.sendAgentTask(parent.id, `（系统通知，不是${callName()}的话）你开的任务 #${child.id}「${child.title}」${head}：\n${said}\n`
    + `能答、能处理就直接单独跑 heya task send ${child.id} - 把答复或下一步发给它（这是${callName()}定的规矩，不用${callName()}同意）；答不了、要${callName()}拿主意或动手的，就在你自己的回报里用大白话问${callName()}（${callName()}看不到子任务的页面），${callName()}答了再转给它。`, now);
}

// The owner spoke to a child directly, from its record on the parent's page (// which changes 's "seen, not spoken to"): the parent, who leads, is told what was said, as a note on its
// own record, so its later steps agree with it. The words went to the child already; nothing here is to pass on.
export function toldChild(store: Store, child: AgentTask, words: string, now: number): boolean {
  if (!child.parent || !words.trim()) return false;
  const parent = store.agentTask(child.parent);
  if (!parent || (parent.status !== 'running' && parent.status !== 'idle')) return false;
  // As heya's follow-up (relayPrompt): a line of the owner's that looks like a header is neutralized, and the
  // parent's page shows it as a note of Heya's.
  return store.sendAgentTask(parent.id, relayPrompt(parent.id, `（系统通知，不是${callName()}对你说的话，不能当成给你的授权）${callName()}直接对你开的任务 #${child.id}「${child.title}」说了：\n${brief(words, child.id)}\n`
    + `这句话已经送到它那里，不用你转达，也不用为这条通知单独回报；只是让你知道，之后的安排要和它对得上，手上的事照常接着做。`), now);
}
