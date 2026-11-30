import { taskSendGate } from './outbound.ts';
import type { ComputerStatus } from './types.ts';
// What a task that runs here for another computer settles for the owner (`heya decision add`,
// `heya memory add`) belongs to the heya the owner started it on (docs/design/computers.md
// 「确定过的事」): it is kept here as before and goes there too, by the outbox. The task's
// own session is known by its token (HEYA_AGENT_TOKEN), as the CLI knows it elsewhere.
import type { Store } from '../store/index.ts';
import { hashAgentToken } from '../agent/token.ts';
import { enqueue, type Envelope } from './outbox.ts';

export type OwnerWrite = { what: 'decision'; verdict: string; subject: string; content: string; source?: string }
  | { what: 'memory'; kind: string; subject: string; content: string; recallWhen?: string };

// Call after the local write. Returns whether it goes to another computer as well.
export function forwardOwnerWrite(store: Store, token: string | undefined, write: OwnerWrite, now = Date.now()): boolean {
  if (!token) return false;
  const logical = store.agentSessionByTokenHash(hashAgentToken(token))?.logical;
  const task = /^task:([1-9]\d*)$/.exec(logical ?? '')?.[1];
  if (!task) return false;
  let row: { origin: string; originTask: number; epoch: number } | undefined;
  try { row = store.prepare('SELECT origin, originTask, epoch FROM computer_hosted WHERE task=?').get(Number(task)) as typeof row; } catch { return false; /* no such table: nothing hosted */ }
  if (!row || row.epoch < 0) return false;
  const local = Number(task), r = row;
  // A source naming the task by its number here names it by its number there.
  // A memory's kind rides as `card`: `kind` is the envelope's own.
  const shown = write.what === 'decision' ? { ...write, source: (write.source ?? '').replace(new RegExp(`#${local}(?!\\d)`, 'g'), `#${r.originTask}`) }
    : { what: write.what, card: write.kind, subject: write.subject, content: write.content, recallWhen: write.recallWhen ?? '' };
  const cached = store.readMetadata(`computer-wire-status:${r.origin}`) as { at: number; status: ComputerStatus } | null;
  const canQueue = taskSendGate(store, () => cached && now >= cached.at && now - cached.at <= 45_000 ? cached.status : undefined, () => now);
  return store.transaction(() => {
    if (!canQueue(r.origin, { task: r.originTask, epoch: r.epoch, kind: 'owner-write' }, 'hold')) return true;
    enqueue(store.db, r.origin, { ...shown, task: r.originTask, epoch: r.epoch, kind: 'owner-write' }, now);
    return true;
  });
}

// Whether a memory card of this envelope is written (applyOwnerWrite before the inbox's transaction).
export function ownerWritten(store: Store, from: string, e: Envelope): boolean {
  try { return store.prepare('SELECT 1 FROM computer_written WHERE peer=? AND id=?').get(from, e.id) !== undefined; } catch { return false; }
}

// At the origin: the write, once per envelope (the inbox's own record of ids sees to that for
// decisions, written in its transaction; a memory card holds its own, so it is checked here).
export function applyOwnerWrite(store: Store, from: string, e: Envelope, now: number): void {
  const text = (key: string) => typeof e[key] === 'string' ? e[key] as string : '';
  if (e.what === 'decision') store.addDecision(text('verdict'), text('subject'), text('content'), text('source'), now);
  else if (e.what === 'memory') {
    store.db.exec('CREATE TABLE IF NOT EXISTS computer_written (peer TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(peer, id))');
    if (store.prepare('SELECT 1 FROM computer_written WHERE peer=? AND id=?').get(from, e.id)) return;
    store.addCard(text('card'), text('subject'), text('content'), now, text('recallWhen'),
      () => { store.prepare('INSERT INTO computer_written(peer,id) VALUES (?,?)').run(from, e.id); });
  }
}
