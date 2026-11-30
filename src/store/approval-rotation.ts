import { NO_APPROVAL_DEADLINE } from './approval.ts';
import type { AgentSession, NewAgentSession } from './agent-sessions.ts';
import type { Store } from './index.ts';

export const rotatedPrefix = (row: number) => `agent:${row}:rotated:`;

export function transferDeferredCards(store: Store, previous: AgentSession | undefined, next: NewAgentSession, row: number): void {
  if (!previous || previous.status !== 'ended' || previous.logical !== next.logical || previous.cwd !== next.cwd
    || !store.prepare('SELECT 1 FROM app_rotations WHERE sessionId=?').get(previous.id)) return;
  const move = (table: 'approvals' | 'agent_questions', category: 'retry' | 'permission', eligible: string) => {
    const rotated = rotatedPrefix(previous.id);
    const original = previous.sessionId === null ? rotated : `agent:${previous.id}:${previous.sessionId}:${category}:`;
    const target = rotatedPrefix(row);
    store.prepare(`UPDATE ${table} SET callId=? || CASE WHEN instr(callId,?)=1 THEN substr(callId,?) ELSE substr(callId,?) END
      WHERE expiresAt=? AND (${eligible}) AND (instr(callId,?)=1 OR instr(callId,?)=1)`)
      .run(target, rotated, rotated.length + 1, original.length + 1, NO_APPROVAL_DEADLINE, original, rotated);
  };
  move('approvals', 'retry', "status IN ('pending','approved')");
  move('agent_questions', 'permission', "status='pending' OR status='answered' AND NOT EXISTS (SELECT 1 FROM metadata WHERE key='permission-used:' || agent_questions.id)");
}
