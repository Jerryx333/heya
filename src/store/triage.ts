import { ensureTriageDuty } from './triage-duty.ts';
import { redactValue } from '../security/redact.ts';
import { localDate } from '../review/parse.ts';
import type { Cursor } from '../triage/github.ts';
import type { Counts } from '../triage/policy.ts';
import type { EventState, RawEvent, TriageEvent } from '../triage/types.ts';
import { argsDigest } from './approval.ts';
import { insertApproval } from './approvals.ts';
import type { Store } from './index.ts';

export function ensureTriage(store: Store): void {
  store.db.exec(`
CREATE TABLE IF NOT EXISTS triage_events (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, source TEXT NOT NULL, kind TEXT NOT NULL,
  repo TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
  data TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retryAt INTEGER,
  scope TEXT, scopeReason TEXT, category TEXT, confidence REAL, jevMs INTEGER,
  outcome TEXT, taskId INTEGER, receivedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS triage_events_due ON triage_events(state, retryAt) WHERE state <> 'done';
CREATE INDEX IF NOT EXISTS triage_events_task ON triage_events(taskId);
CREATE TABLE IF NOT EXISTS triage_cursors (stream TEXT PRIMARY KEY, since INTEGER NOT NULL, etag TEXT);
CREATE TABLE IF NOT EXISTS triage_jev_calls (at INTEGER NOT NULL, ms INTEGER NOT NULL, ok INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS triage_proposals (
  id INTEGER PRIMARY KEY, eventId INTEGER NOT NULL REFERENCES triage_events(id), taskId INTEGER,
  kind TEXT NOT NULL, args TEXT NOT NULL, digest TEXT NOT NULL, approvalId TEXT NOT NULL UNIQUE,
  trial INTEGER NOT NULL, state TEXT NOT NULL, createdAt INTEGER NOT NULL, settledAt INTEGER
);
CREATE TABLE IF NOT EXISTS triage_publish_steps (
  proposalId INTEGER NOT NULL REFERENCES triage_proposals(id), step INTEGER NOT NULL,
  state TEXT NOT NULL, marker TEXT NOT NULL UNIQUE, remoteId TEXT, PRIMARY KEY (proposalId, step)
);`);
  ensureTriageDuty(store);
}
type Stream = 'search' | 'ci';
export function triageCursor(store: Store, stream: Stream, now: number): Cursor {
  const row = store.prepare('SELECT since,etag FROM triage_cursors WHERE stream=?').get(stream);
  return row ? { since: Number(row.since), ...(typeof row.etag === 'string' ? { etag: row.etag } : {}) } : { since: now };
}
export function triageReceive(store: Store, events: RawEvent[], stream: Stream | 'trial', cursor: Cursor, now: number): number {
  return store.transaction(() => {
    const insert = store.prepare(`INSERT OR IGNORE INTO triage_events
      (key,source,kind,repo,url,title,author,data,state,receivedAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,'received',?,?)`);
    let count = 0;
    for (const event of events) {
      const { key, source, kind, repo, url, title, author, ...data } = redactValue(event);
      count += Number(insert.run(key, source, kind, repo, url, title, author, JSON.stringify({ ...data, body: data.body.slice(0, 8192) }), now, now).changes);
    }
    if (stream !== 'trial') store.prepare(`INSERT INTO triage_cursors VALUES (?,?,?) ON CONFLICT(stream) DO UPDATE
      SET since=excluded.since,etag=excluded.etag WHERE excluded.since>=triage_cursors.since`).run(stream, cursor.since, cursor.etag ?? null);
    return count;
  });
}
function decode(row: Record<string, unknown>): TriageEvent {
  const { data, outcome, taskId: _task, ...rest } = row;
  const fields = Object.fromEntries(Object.entries(rest).filter(([key, value]) => value !== null || (key === 'category' && row.state !== 'received')));
  return { ...JSON.parse(String(data)), ...fields, ...(outcome ? { outcome: JSON.parse(String(outcome)) } : {}) };
}
export function triageEvent(store: Store, id: number): TriageEvent | undefined {
  const row = store.prepare('SELECT * FROM triage_events WHERE id=?').get(id);
  return row && decode(row);
}
export function triageTaskEvent(store: Store, taskId: number): TriageEvent | undefined {
  const row = store.prepare("SELECT * FROM triage_events WHERE taskId=? AND json_extract(outcome,'$.kind')='task' ORDER BY id LIMIT 1").get(taskId);
  return row && decode(row);
}
export function triageAdvance(store: Store, id: number, from: EventState, patch: Partial<TriageEvent> & { state: EventState }, now: number): boolean {
  const columns = ['state', 'attempts', 'retryAt', 'scope', 'scopeReason', 'category', 'confidence', 'jevMs'] as const;
  const entries = columns.filter(key => Object.hasOwn(patch, key)).map(key => [key, patch[key] ?? null] as const);
  const outcome = patch.outcome;
  return store.prepare(`UPDATE triage_events SET ${entries.map(([key]) => `${key}=?`).join(',')},outcome=COALESCE(?,outcome),
    taskId=COALESCE(?,taskId),data=json_patch(data,?),updatedAt=? WHERE id=? AND state=?`).run(...entries.map(([, value]) => value),
    outcome ? JSON.stringify(outcome) : null, outcome && 'taskId' in outcome ? outcome.taskId : null, JSON.stringify({ pausedAt: patch.pausedAt, taskAttempts: patch.taskAttempts }), now, id, from).changes === 1;
}
export function triageDue(store: Store, now: number, limit: number): TriageEvent[] {
  return store.prepare("SELECT * FROM triage_events WHERE state<>'done' AND (retryAt IS NULL OR retryAt<=?) ORDER BY id LIMIT ?").all(now, limit).map(decode);
}
export function triageRecent(store: Store, n: number): TriageEvent[] {
  return store.prepare('SELECT * FROM triage_events ORDER BY id DESC LIMIT ?').all(n).map(decode);
}
export const HOUR = 3_600_000;
export function triageCounts(store: Store, e: RawEvent, now: number, timezone = 'UTC', burstMinutes = 10): Counts {
  const hour = now - HOUR;
  const day = localDate(now, timezone);
  const tasks = store.prepare(`SELECT repo,updatedAt FROM triage_events WHERE updatedAt>? AND json_extract(outcome,'$.kind')='task'`).all(now - 26 * HOUR);
  const repo = e.repo.toLowerCase();
  const recent = tasks.filter(t => Number(t.updatedAt) > hour), today = tasks.filter(t => localDate(Number(t.updatedAt), timezone) === day);
  const workflow = e.ci && store.prepare(`SELECT e.taskId FROM triage_events e JOIN agent_tasks t ON t.id=e.taskId
    WHERE lower(e.repo)=? AND json_extract(e.data,'$.ci.workflowId')=? AND json_extract(e.outcome,'$.kind')='task'
    AND t.status IN ('idle','running') ORDER BY e.id DESC LIMIT 1`).get(repo, e.ci.workflowId);
  return { tasksLastHour: recent.length, tasksToday: today.length, repoTasksLastHour: recent.filter(t => String(t.repo).toLowerCase() === repo).length,
    repoTasksToday: today.filter(t => String(t.repo).toLowerCase() === repo).length,
    cardsLastHour: Number(store.prepare('SELECT count(*) AS n FROM triage_proposals WHERE createdAt>?').get(hour)?.n),
    jevLastHour: Number(store.prepare('SELECT count(*) AS n FROM triage_jev_calls WHERE at>?').get(hour)?.n),
    repoEventsRecent: Number(store.prepare("SELECT count(*) AS n FROM triage_events WHERE lower(repo)=? AND receivedAt>? AND key NOT LIKE 'trial:%'").get(repo, now - burstMinutes * 60_000)?.n),
    ...(workflow ? { openTaskForWorkflow: Number(workflow.taskId) } : {}) };
}
export function triageJevCall(store: Store, at: number, ms: number, ok: boolean): void {
  store.prepare('INSERT INTO triage_jev_calls VALUES (?,?,?)').run(at, ms, Number(ok));
  store.prepare('DELETE FROM triage_jev_calls WHERE at<?').run(at - 7 * 24 * HOUR);
}

export type ProposalKind = 'merge' | 'review' | 'reply' | 'close' | 'open-task';
export type ProposalArgs = { repo: string; number: number; body?: string; close?: boolean; role?: 'fix' | 'review'; headSha?: string };
export type Proposal = { id: number; eventId: number; taskId?: number; kind: ProposalKind; args: ProposalArgs;
  digest: string; approvalId: string; trial: boolean;
  state: 'open' | 'approved' | 'rejected' | 'expired' | 'executing' | 'uncertain' | 'executed' | 'failed'; createdAt: number };
export type NewProposal = Omit<Proposal, 'id' | 'state' | 'createdAt' | 'approvalId' | 'digest'>;
export function proposalCreate(store: Store, p: NewProposal, card: { title: string; body: string }, ttlMs: number, now: number, outlet = 'app'): Proposal {
  return store.transaction(() => {
    for (const old of store.prepare("SELECT id,approvalId FROM triage_proposals WHERE eventId=? AND kind=? AND trial=? AND state='open'").all(p.eventId, p.kind, Number(p.trial))) {
      store.voidApproval(String(old.approvalId), now);
      proposalSettle(store, Number(old.id), 'open', 'expired', now);
    }
    const args = redactValue(p.args), digest = argsDigest(args);
    const id = Number(store.prepare(`INSERT INTO triage_proposals (eventId,taskId,kind,args,digest,approvalId,trial,state,createdAt)
      VALUES (?,?,?,?,?,'',?,'open',?)`).run(p.eventId, p.taskId ?? null, p.kind, JSON.stringify(args), digest, Number(p.trial), now).lastInsertRowid);
    const approval = insertApproval(store, `triage:${p.taskId ?? 0}:${id}`, `triage-${p.kind}`, args, outlet, ttlMs, now,
      () => `${card.title}\n${card.body}`, { summary: card.title, preview: card.title, detail: card.body, completeDetail: true, splitMessage: true });
    store.prepare('UPDATE triage_proposals SET approvalId=? WHERE id=?').run(approval.id, id);
    return { ...p, args, id, digest, approvalId: approval.id, state: 'open', createdAt: now };
  });
}
export function proposals(store: Store, ...states: Proposal['state'][]): Proposal[] {
  return store.prepare(`SELECT * FROM triage_proposals WHERE state IN (${states.map(() => '?').join(',')}) ORDER BY id`).all(...states).map(decodeProposal);
}
function decodeProposal(row: Record<string, unknown>): Proposal {
  return { ...row, args: JSON.parse(String(row.args)), trial: Boolean(row.trial), taskId: row.taskId == null ? undefined : Number(row.taskId) } as Proposal;
}
export function proposal(store: Store, id: number): Proposal | undefined {
  const row = store.prepare('SELECT * FROM triage_proposals WHERE id=?').get(id);
  return row && decodeProposal(row);
}
export function proposalSettle(store: Store, id: number, from: Proposal['state'], to: Proposal['state'], now: number): boolean {
  return store.prepare('UPDATE triage_proposals SET state=?,settledAt=? WHERE id=? AND state=?').run(to, now, id, from).changes === 1;
}
export const marker = (id: number, step: number) => `<!-- heya-triage:${id}:${step} -->`;
export function publishStep(store: Store, proposalId: number, step: number, state: 'started' | 'done' | 'failed', remoteId?: string): void {
  store.prepare(`INSERT INTO triage_publish_steps VALUES (?,?,?,?,?) ON CONFLICT(proposalId,step)
    DO UPDATE SET state=excluded.state,remoteId=excluded.remoteId`).run(proposalId, step, state, marker(proposalId, step), remoteId ?? null);
}
