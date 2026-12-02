import type { DatabaseSync } from 'node:sqlite';
import { remotePermissionInDb } from '../computers/task-wait-state.ts';
import { isPeerMachine } from '../computers/machine.ts';

// Closed intermediaries still link open descendants to their parent.
function approvalFamily(db: DatabaseSync, taskId: number) {
  return db.prepare(`WITH RECURSIVE family(id) AS (
      SELECT ? UNION SELECT t.id FROM agent_tasks t JOIN family f ON t.parent=f.id
    ) SELECT t.id,t.kind,t.machine FROM family f JOIN agent_tasks t ON t.id=f.id
      WHERE t.status NOT IN ('closed','stopped')`).all(taskId) as { id: number; kind: string; machine: string | null }[];
}

function cardScope(task: ReturnType<typeof approvalFamily>[number]) {
  const logical = `task:${task.id}`;
  const peer = isPeerMachine(task.machine) ? `${task.machine}:${task.id}:` : null;
  return { logical, peer, approvalArgs: [peer, `triage:${task.id}:%`, logical, peer, peer, peer] as const };
}

const approvalCards = `FROM approvals a JOIN conversation_events e ON e.key='out:approval:'||a.id AND e.kind='out'
  WHERE ((? IS NULL AND (a.callId LIKE ? OR EXISTS (SELECT 1 FROM agent_sessions s WHERE s.logical=? AND a.callId LIKE 'agent:'||s.id||':%')))
      OR (? IS NOT NULL AND substr(a.callId,1,length(?))=?))`;
const planCards = `FROM agent_questions q JOIN json_each(q.answers) a
  JOIN conversation_events e ON e.key='out:question:'||q.id||':'||a.key AND e.kind='out'
  WHERE q.logical=? AND q.kind='plan'`;

// The same pending approval/plan events that supply App cards.
export function pendingFamilyApproval(db: DatabaseSync, taskId: number, now: number): boolean {
  const approval = db.prepare(`SELECT 1 ${approvalCards} AND a.status='pending' AND a.expiresAt>? LIMIT 1`);
  const plan = db.prepare(`SELECT 1 ${planCards} AND q.status='pending' AND q.expiresAt>?
      AND json_extract(a.value,'$.done') IS NOT 1 LIMIT 1`);
  return approvalFamily(db, taskId).some(task => {
    const { logical, peer, approvalArgs } = cardScope(task);
    return !!approval.get(...approvalArgs, now) || !!plan.get(logical, now)
      || !!peer && task.kind === 'claude' && remotePermissionInDb(db, task, now);
  });
}

export function lastFamilyApprovalHandledAt(db: DatabaseSync, taskId: number, since: number): number {
  const approval = db.prepare(`SELECT MAX(a.decidedAt) AS at ${approvalCards} AND a.decidedAt>?`);
  const plan = db.prepare(`SELECT MAX(q.answeredAt) AS at ${planCards} AND q.status='answered' AND q.answeredAt>?`);
  let last = since;
  for (const task of approvalFamily(db, taskId)) {
    const { logical, approvalArgs } = cardScope(task);
    last = Math.max(last, Number(approval.get(...approvalArgs, last)?.at ?? 0), Number(plan.get(logical, last)?.at ?? 0));
  }
  return last;
}
