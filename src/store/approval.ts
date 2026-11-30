import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Store } from './index.ts';

// SQLite and older App clients expect an integer deadline. This value is reserved
// for approvals whose lifetime is independent of the hook connection.
export const NO_APPROVAL_DEADLINE = Number.MAX_SAFE_INTEGER;

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'used';
export type Approval = {
  id: string; callId: string; tool: string; argsDigest: string; preview: string;
  status: ApprovalStatus; createdAt: number; expiresAt: number;
  decidedAt: number | null; decidedBy: string | null;
};

// An agent approval's callId starts with `agent:<session row>:`; this binds it to a logical session (one ? parameter).
export const OWN_APPROVAL = "CAST(substr(callId,7,instr(substr(callId,7),':')-1) AS INTEGER) IN (SELECT id FROM agent_sessions WHERE logical=?)";

// A typed answer to an approval: a whole-message approve word, or a reject
// word optionally followed by the owner's reason (passed to the agent).
const APPROVE = /^(?:批准|同意|可以|确认|执行|ok|okay|yes)[。.!！~～]*$/i;
const REJECT = /^(?:拒绝|不行|不要|不可以|不同意|别|取消|no)(?:$|[。.!！~～]+$|[，,：:；;。.!！\s]+([\s\S]+)$)/i;
export function parseApprovalText(text: string): { decision: 'approve' | 'reject'; reason?: string } | undefined {
  const trimmed = text.trim();
  if (APPROVE.test(trimmed)) return { decision: 'approve' };
  const reject = REJECT.exec(trimmed);
  if (!reject) return;
  const reason = reject[1]?.trim();
  return reason ? { decision: 'reject', reason: reason.slice(0, 500) } : { decision: 'reject' };
}

// Canonical JSON: sort object keys recursively, preserving array order and JSON values.
export function argsDigest(args: Record<string, unknown>): string {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort()
      .map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid approval arguments');
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error('Invalid approval arguments');
    return json;
  };
  return createHash('sha256').update(canonical(args)).digest('hex');
}

export async function waitForApproval(store: Store, id: string, signal?: AbortSignal): Promise<Approval> {
  for (;;) {
    signal?.throwIfAborted();
    const row = store.approval(id);
    if (!row) throw new Error('Approval not found');
    if (row.status !== 'pending') return row;
    if (row.expiresAt <= Date.now()) {
      store.expireApproval(id);
      continue;
    }
    // No SQLite or durable commit remains open across this await.
    await delay(Math.max(1, Math.min(250, row.expiresAt - Date.now())), undefined, { signal });
  }
}
