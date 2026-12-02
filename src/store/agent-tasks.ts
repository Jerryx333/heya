import { finishAutopilotReport } from '../agent/autopilot-end.ts';
import { taskSafeguard } from './task-safeguards.ts';
import { isPeerMachine } from '../computers/machine.ts';
import { flushTaskTopics, invalidateTaskTopics } from './task-topic-routes.ts';
import { effectiveDestination, reportSignals } from '../agent/task-destinations.ts';
import { finishWatchRuns } from './schedule-watch.ts';
import { dirname } from 'node:path';
import { handsoffOn, HANDSOFF_PROMPT } from '../agent/handsoff-flag.ts';
import { enrollHandsoff } from './task-handsoff.ts';
import { taskLead, projectTask } from '../agents/task-identity.ts';
import { setTaskLock } from './task-locks.ts';
import { laterTasks } from './task-marks.ts';
import type { TaskLock } from '../agent/task-lock.ts';
import { createHash } from 'node:crypto';
import type { TaskEvent, TaskScreen } from '../agent/provenance.ts';
import { redact } from '../security/redact.ts';
import { askParent, tellParent } from '../agent/task-family.ts';
import { withoutDeliveryMarkers } from './agent-deliveries.ts';
import { reportParts } from '../agent/report-parts.ts';
import { reportEnd } from '../agent/report-end.ts';
import type { NewAgentRequest } from './agent-requests.ts';
import type { InboundData, Store } from './index.ts';
import { say, sayIn } from '../l10n/index.ts';

// A background task the main session started. closing / stopping wait for the
// router to close its workspace; closed / stopped are final.
export type AgentTaskStatus = 'running' | 'idle' | 'closing' | 'stopping' | 'closed' | 'stopped';
export type AgentTask = {
  id: number; title: string; cwd: string; kind: string; model: string | null; effort: string | null; seat: string | null; allow: string | null;
  // Where the main session's replies about this task go (its outlet when the task started).
  outlet: string; status: AgentTaskStatus; turns: number; createdAt: number; updatedAt: number; closedAt: number | null;
  // 1 while the title stands in for the one the task gives itself (`heya task title`).
  titlePending?: number | null;
  // The registered computer (`heya computer`) the session runs on; null on this Mac.
  machine?: string | null;
  // 'app' when the owner opened it in Heya: its approvals show in the task there.
  via?: string | null;
  // The task whose session started this one; null when heya or the owner did.
  parent?: number | null;
  // 'path' or 'name' when heya chose the directory from what the task says; null when given or the default.
  cwdAuto?: string | null;
  pick?: string | null;
  lead?: string | null;
  selection?: string | null;
  web?: number | null; // 1 once the task ran `heya task web` : its sessions start with Artifact
};
export type AgentTaskSnapshot = { taskId: number; root: string | null; baseTree: string | null; failure: string | null; createdAt: number };
export const taskLogical = (id: number): string => `task:${id}`;
// Background tasks: rows, snapshots, sends and reports, as Store's methods of the same names.
// A new task and its first request, in one transaction; content(id) builds the prompt.
// Inbound attachments are checked and used in that same transaction: a failed
// creation leaves them unused.
// ownerText: the owner's own words when the owner started it (the App's
// New task), kept on the first request for the timeline; it is still heya's
// dispatch to the task.
export function createAgentTask(store: Store, input: Pick<AgentTask, 'title' | 'cwd' | 'kind' | 'model' | 'effort' | 'outlet'> & Partial<Pick<AgentTask, 'seat' | 'allow' | 'machine' | 'via' | 'parent' | 'cwdAuto' | 'pick' | 'selection'>> & { handsOff?: boolean; titlePending?: boolean; inbound?: InboundData; ownerText?: string; lock?: TaskLock; inside?: (id: number) => void }, content: (id: number) => string, now = Date.now()): AgentTask {
  return store.transaction(() => insertAgentTask(store, input, content, now));
}
export function insertAgentTask(store: Store, input: Pick<AgentTask, 'title' | 'cwd' | 'kind' | 'model' | 'effort' | 'outlet'> & Partial<Pick<AgentTask, 'seat' | 'allow' | 'machine' | 'via' | 'parent' | 'cwdAuto' | 'pick' | 'selection'>> & { handsOff?: boolean; titlePending?: boolean; inbound?: InboundData; ownerText?: string; lock?: TaskLock; inside?: (id: number) => void }, content: (id: number) => string, now = Date.now()): AgentTask {
  const id = Number(store.prepare(`INSERT INTO agent_tasks(title,cwd,kind,model,effort,outlet,seat,allow,status,turns,createdAt,updatedAt,titlePending,machine,via,parent,cwdAuto)
    VALUES (?,?,?,?,?,?,?,?,'running',1,?,?,?,?,?,?,?)`).run(input.title, input.cwd, input.kind, input.model, input.effort, input.outlet, input.seat ?? null, input.allow ?? null, now, now,
    input.titlePending ? 1 : null, input.machine ?? null, input.via ?? null, input.parent ?? null, input.cwdAuto ?? null).lastInsertRowid);
  if (input.selection) store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(input.selection, id);
  const handsOff = !input.machine && (input.handsOff ?? handsoffOn(dirname(dirname(store.inboxDir))));
  if (handsOff) enrollHandsoff(store.db, id);
  const lead = taskLead(store, { ...input, seat: input.seat });
  if (lead) store.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run(lead, id);
  if (input.pick) {
    store.prepare('UPDATE agent_tasks SET pick=? WHERE id=?').run(input.pick, id);
    const pick = JSON.parse(input.pick);
    for (const rule of store.prepare('SELECT id,kind,lane,seats FROM team_rules WHERE kind=?').all(pick.kind)) {
      // The lane says so itself (byRule); a pick made before it did  says it in the reason's Chinese words.
      const lane = pick.lanes[rule.lane as string];
      if ((lane?.byRule === true || lane?.reason === sayIn('zh-Hans').teamByRule(String(rule.kind))) && pick.lanes[rule.lane as string]?.seat && JSON.parse(String(rule.seats)).includes(pick.lanes[rule.lane as string].seat))
        store.prepare('UPDATE team_rules SET uses=uses+1,lastUsedAt=? WHERE id=?').run(now, rule.id);
    }
  }
  // A locked task's lock goes in with it, before its first words.
  if (input.lock) setTaskLock(store.db, id, input.lock, now);
  // What the caller records with the task, in its transaction (computers/handoff.ts: which computer it is for).
  input.inside?.(id);
  store.enqueueAgentRequest({ requestId: `${taskLogical(id)}:1`, logical: taskLogical(id), destination: input.outlet,
    replyTo: taskLogical(id), content: content(id) + (handsOff ? HANDSOFF_PROMPT : ''), ...(input.inbound ? { inbound: input.inbound } : {}),
    ...(input.ownerText === undefined ? {} : { originalText: input.ownerText }),
    provenance: { kind: 'dispatch', task: id, event: 'start' } }, now);
  return store.agentTask(id)!;
}
export function saveAgentTaskSnapshot(store: Store, row: AgentTaskSnapshot): void {
  store.prepare('INSERT OR REPLACE INTO agent_task_snapshots(taskId,root,baseTree,failure,createdAt) VALUES (?,?,?,?,?)')
    .run(row.taskId, row.root, row.baseTree, row.failure, row.createdAt);
}
export function agentTaskSnapshot(store: Store, taskId: number): AgentTaskSnapshot | undefined {
  return store.prepare('SELECT * FROM agent_task_snapshots WHERE taskId=?').get(taskId) as AgentTaskSnapshot | undefined;
}
export function agentTask(store: Store, id: number): AgentTask | undefined {
  const task = store.prepare('SELECT * FROM agent_tasks WHERE id=?').get(id) as AgentTask | undefined;
  return task && projectTask(store, task);
}
// The owner moved an open task on this Mac to another directory: no longer heya's guess.
export function moveAgentTask(store: Store, id: number, cwd: string, now = Date.now()): boolean { return store.prepare("UPDATE agent_tasks SET cwd=?, cwdAuto=NULL, updatedAt=? WHERE id=? AND machine IS NULL AND status IN ('running','idle')").run(cwd, now, id).changes === 1; }
// Whether the owner has spoken in this task: started it in the App, or wrote into it.
export function agentTaskOwnerSpoke(store: Store, id: number): boolean {
  return !!store.prepare("SELECT 1 FROM agent_requests WHERE logical=? AND (origin='owner' OR originalText IS NOT NULL) LIMIT 1").get(taskLogical(id));
}
// Tasks still holding (or about to close) a session, oldest first.
export function openAgentTasks(store: Store): AgentTask[] {
  return (store.prepare("SELECT * FROM agent_tasks WHERE status NOT IN ('closed','stopped') ORDER BY id").all() as AgentTask[]).map(task => projectTask(store, task));
}
// The task's own title, once, over the stand-in; false when it already has one.
// Only an open task's dispatch list changes; the guard reads it on every dispatch.
export function setAgentTaskAllow(store: Store, id: number, allow: string, now = Date.now()): boolean {
  return store.db.prepare("UPDATE agent_tasks SET allow=?, updatedAt=? WHERE id=? AND status IN ('running','idle')").run(allow, now, id).changes === 1;
}
export function enableAgentTaskWeb(store: Store, id: number, now = Date.now()): boolean { return store.prepare("UPDATE agent_tasks SET web=1, updatedAt=? WHERE id=? AND web IS NULL AND status IN ('running','idle')").run(now, id).changes === 1; }
export function nameAgentTask(store: Store, id: number, title: string, now = Date.now()): boolean { return store.prepare('UPDATE agent_tasks SET title=?, titlePending=NULL, updatedAt=? WHERE id=? AND titlePending=1').run(title, now, id).changes === 1; }
// Every directory a task worked in on this Mac, the one used last first.
export function agentTaskDirs(store: Store): string[] { return (store.prepare('SELECT cwd FROM agent_tasks WHERE machine IS NULL GROUP BY cwd ORDER BY MAX(id) DESC LIMIT 50').all() as { cwd: string }[]).map(row => row.cwd); }
// The tasks task `id` started, oldest first.
export function childAgentTasks(store: Store, id: number): AgentTask[] {
  return (store.prepare('SELECT * FROM agent_tasks WHERE parent=? ORDER BY id').all(id) as AgentTask[]).map(task => projectTask(store, task));
}
export function agentTasksSince(store: Store, since: number): AgentTask[] {
  return (store.prepare("SELECT * FROM agent_tasks WHERE status NOT IN ('closed','stopped') OR closedAt>=? ORDER BY id").all(since) as AgentTask[]).map(task => projectTask(store, task));
}
// Search also covers legacy closed rows without a closure timestamp. The task list keeps its window.
export function allAgentTasks(store: Store): AgentTask[] {
  return (store.prepare('SELECT * FROM agent_tasks ORDER BY id').all() as AgentTask[]).flatMap(task => {
    // A stale/invalid lead in one historical task must not break search for every other task.
    try { return [projectTask(store, task)]; } catch { return []; }
  });
}
// Heya's task list: agentTasksSince, and the tasks kept for later whenever they closed.
export function agentTasksListed(store: Store, since: number): AgentTask[] {
  const tasks = agentTasksSince(store, since), listed = new Set(tasks.map(task => task.id));
  const later = [...laterTasks(store.db)].filter(id => !listed.has(id)).map(id => agentTask(store, id)).filter(task => task !== undefined);
  return later.length ? [...tasks, ...later].sort((a, b) => a.id - b.id) : tasks;
}
// A follow-up from the main session; false when the task is no longer open. The owner's own words (`owner`, from the App
// or a quoted reply on Discord) get their header in enqueueAgentRequest, and interrupt a turn waiting on its own card or
// question (as admit does); the attachments are checked and used in the same transaction as the request, which joins a caller's.
export function sendAgentTask(store: Store, id: number, content: string, now = Date.now(),
  owner?: { requestId: string; text: string; attachments?: string[]; deviceId?: string; quoted?: string; reply?: string; quote?: string },
  { requestId, ...relay }: { requestId?: string; note?: 'allow'; cause?: string } = {}): boolean {
  return store.transaction(() => {
    if (owner && (store.agentRequest(owner.requestId) || store.hasRequest(owner.requestId))) return true;
    const task = store.agentTask(id);
    if (!task || (task.status !== 'running' && task.status !== 'idle')) return false;
    if (taskSafeguard(store.db, id)) return false;
    if (!owner && requestId && store.agentRequest(requestId)?.logical === taskLogical(id)) return true;
    flushTaskTopics(store, id, now);
    // The owner's words release a hold (docs/design.md「 实现方案」); heya's follow-up waits behind it, the task staying as it was.
    if (owner) store.releaseAgentQueue(taskLogical(id), now);
    const held = store.agentQueueHeld(taskLogical(id)), batch = owner ? store.newestInFlightAgentRequests(taskLogical(id)) : [];
    store.prepare(`UPDATE agent_tasks SET status=${held ? 'status' : "'running'"},turns=turns+1,updatedAt=? WHERE id=?`).run(now, id);
    const inbound = owner?.attachments?.length || owner?.deviceId ? { attachments: owner.attachments ?? [], ...(owner.deviceId ? { deviceId: owner.deviceId } : {}) } : undefined;
    const request: NewAgentRequest = { requestId: owner?.requestId ?? requestId ?? `${taskLogical(id)}:${store.agentTask(id)!.turns}`, logical: taskLogical(id), destination: task.outlet,
      replyTo: taskLogical(id), content, ...(owner ? { origin: 'owner' as const, originalText: owner.text, provenance: { kind: 'owner' as const, ...(owner.reply ? { reply: owner.reply, ...(owner.quote ? { quote: owner.quote } : {}) } : {}) },
        ...(inbound ? { inbound } : {}), ...(owner.quoted ? { quoted: owner.quoted } : {}) }
        : { provenance: { kind: 'dispatch' as const, task: id, event: 'relay' as const, ...relay } }) };
    if (batch.length && batch.every(item => item.status === 'sent') && store.hasPendingAgentDecisions(now, taskLogical(id))) store.interruptAgentTurn(request, batch[0].batchId!, now);
    else store.enqueueAgentRequest(request, now);
    return true;
  });
}
// The seat, kind, model and tier the task's next session starts on.
export function setAgentTaskOptions(store: Store, id: number, options: Pick<AgentTask, 'seat' | 'kind' | 'model' | 'effort'>): void {
  store.prepare("UPDATE agent_tasks SET seat=?,kind=?,model=?,effort=?,lead=? WHERE id=? AND status IN ('running','idle')")
    .run(options.seat, options.kind, options.model, options.effort, taskLead(store, options), id);
}
export function setAgentTaskStatus(store: Store, id: number, status: AgentTaskStatus, now = Date.now()): void {
  store.transaction(() => {
    // A task of another computer: its close is said there (handoff.ts), nothing abandons its queue here.
    if (['closing', 'stopping', 'closed', 'stopped'].includes(status)) flushTaskTopics(store, id, now, isPeerMachine(store.agentTask(id)?.machine));
    const final = status === 'closed' || status === 'stopped';
    const changed = store.prepare(`UPDATE agent_tasks SET status=?,updatedAt=?,closedAt=CASE WHEN ? THEN COALESCE(closedAt,?) ELSE closedAt END
      WHERE id=? AND status NOT IN ('closed','stopped')`).run(status, now, final ? 1 : 0, now, id).changes;
    // A task another started tells it it ended (task-family.ts); after a 「收工」 report it told it already.
    if (final && changed) {
      const task = store.agentTask(id);
      if (task?.parent) tellParent(store, task, status, '', now, store.latestAppTaskReport(id) ?? undefined);
    }
  });
}
// The report a source becomes on the task's page (also how a delivery correction
// names the one report it may undo).
export const taskReportId = (source: string): string =>
  `task-report:${createHash('sha256').update(source).digest('hex').slice(0, 32)}`;
// A task turn ended: its report is recorded as a main request already answered, never sent to the owner.
// Savepoints only, so ingest can call this inside its transaction. False when already reported.
// A marker the turn repeated on a line of its own is dropped before the owner's page sees it.
export function reportAgentTask(store: Store, source: string, requestIds: string[], taskId: number, content: string,
  status: 'answered' | 'uncertain' = 'answered', now = Date.now(), event: TaskEvent = 'report', screen?: TaskScreen,
  reason: import('./agent-requests.ts').AgentUncertainReason = 'other', startExit = false, localOnly = false): boolean {
  content = withoutDeliveryMarkers(content);
  store.db.exec('SAVEPOINT agent_task_report');
  try {
    if (store.hasReply(source)) { store.db.exec('RELEASE agent_task_report'); return false; }
    const task = store.agentTask(taskId);
    if (!task) throw new Error('Agent task not found');
    if (requestIds.some(id => store.prepare('SELECT 1 FROM task_undo_hidden WHERE requestId=?').get(id))) { store.db.exec('RELEASE agent_task_report'); return false; }
    for (const id of requestIds) {
      const request = store.agentRequest(id);
      if (!request || request.logical !== taskLogical(taskId) || !['queued', 'sending', 'sent'].includes(request.status)) throw new Error('Invalid agent task request state');
    }
    if (event === 'report' && status === 'answered') finishAutopilotReport(store, taskId, reportParts(taskId, content)[0], now);
    finishWatchRuns(store, requestIds, taskReportId(source), content, now);
    const update = store.prepare(`UPDATE agent_requests SET status=?,updatedAt=?,
      uncertainReason=CASE WHEN ?='uncertain' THEN ? ELSE NULL END, uncertainSource=CASE WHEN ?='uncertain' THEN ? ELSE NULL END WHERE requestId=?`);
    for (const id of requestIds) update.run(status, now, status, reason, status, source, id);
    store.prepare('INSERT OR IGNORE INTO reply_tombstones(sourceReplyId) VALUES (?)').run(source);
    invalidateTaskTopics(store.db, taskId);
    // After a stop or close the main session already knows; a late ending is only recorded.
    // The owner's stop notice itself is reported before the status changes.
    // A task another computer started reports there instead (computers/handoff.ts): not to this main session.
    let relayed = false;
    // A relay that fails throws: the report rolls back and is made again, never heard here instead.
    if (!localOnly && (task.status === 'running' || task.status === 'idle')) for (const relay of store.taskReportRelays)
      relayed ||= relay(task, content, status, event, screen, reason, source, startExit);
    if (relayed) store.metadata(`hosted-task-report:${taskId}`, { requestId: taskReportId(source), createdAt: now, event, content: redact(content) });
    else if (localOnly || task.status === 'running' || task.status === 'idle') {
      const reportId = taskReportId(source);
      store.enqueueAgentRequest({ requestId: reportId, logical: 'main',
        destination: task.outlet, replyTo: taskLogical(taskId), content: redact(content),
        provenance: { kind: 'task', task: taskId, event, ...(screen ? { screen } : {}), ...(reason === 'delivery' ? { delivery: true } : {}),
          ...(startExit ? { startExit: true } : {}) } }, now);
      if (event === 'report') store.attachReportImages(reportId, content, now, task.machine);
      // A 「收工」 report of a task another started: that one hears how it ended (task-family.ts).
      // Read from the task's own words: the report comes wrapped (tasks.ts taskReportText), its last line heya's
      // end marker, so 「收工」 was never seen there (:  said it,  heard nothing).
      const words = reportEnd(reportParts(taskId, content)[0]);
      // One that still asks the owner something has not ended (as settled.ts reads it; aiw codex 评审).
      const effective = effectiveDestination(store.db, taskId, reportSignals(store.db, taskId, reportId, content, store.agentTaskHasOpenSchedule(taskId), now), now);
      const asks = effective?.destination === 'ask' || effective?.destination === 'do';
      if (event === 'report' && status === 'answered' && task.parent && asks) {
        const line = effective?.item && !effective.inferredItem ? say().taskDestinationItem(effective.destination, effective.item) : '';
        const text = line && !words.text.split('\n').some(row => row.trim() === line)
          ? `${line}\n${words.text}` : words.text;
        askParent(store, task, text, now);
      }
      else if (event === 'report' && status === 'answered' && task.parent && words.done) tellParent(store, task, 'done', words.text, now, reportId);
      else if (event === 'error' && task.parent) askParent(store, task, words.text, now, taskSafeguard(store.db, taskId)?.source === source ? 'safeguard' : true);
      if (event === 'report' && status === 'answered') {
        const request = store.agentRequest(reportId)!;
        for (const listener of store.taskReportListeners) {
          try { listener(request, task); } catch { console.error('store: task report listener failed'); }
        }
      }
    }
    // Idle only when this ended the running batch and no follow-up waits.
    if ((task.status === 'running' || task.status === 'idle') && requestIds.length && !store.queuedAgentRequests(taskLogical(taskId)).length)
      store.prepare("UPDATE agent_tasks SET status=CASE WHEN status='running' THEN 'idle' ELSE status END,updatedAt=? WHERE id=?").run(now, taskId);
    store.db.exec('RELEASE agent_task_report');
    return true;
  } catch (error) { store.db.exec('ROLLBACK TO agent_task_report; RELEASE agent_task_report'); throw error; }
}
