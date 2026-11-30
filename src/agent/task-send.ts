// Shared by local task sessions and their origin ledger.
import type { Store } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import type { HookResponse } from './hook-socket.ts';
import { callName } from './personal.ts';
import { parentOf } from './task-lock.ts';

import { taskSafeguard } from '../store/task-safeguards.ts';
import { say } from '../l10n/index.ts';

export function safeguardReply(store: Store, id: unknown): HookResponse | undefined {
  if (typeof id === 'number' && Number.isSafeInteger(id) && taskSafeguard(store.db, id))
    return { ok: false, error: 'task-safeguarded', note: say().taskSafeguardMain };
}

export function taskSend(store: Store, task: number, payload: Record<string, unknown>, cause: string | undefined, now: number,
  relay: (cause: string | undefined, head: string) => HookResponse): HookResponse {
  const blocked = safeguardReply(store, payload.id);
  if (blocked) return blocked;
  if (payload.id === task) return { ok: false, error: 'self' };
  if (typeof payload.id === 'number' && taskLock(store.db, payload.id)) return { ok: false, error: 'locked' };
  if (cause) return relay(cause, `（任务 #${task} 转来，${callName()}在那边同意的）\n`);
  // The check, delivery and successful-send record commit together. No in-memory allowance to reset on restart.
  return store.transaction(() => {
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_self_sends (task INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS task_self_sends_task_at ON task_self_sends(task, at)`);
    store.prepare('DELETE FROM task_self_sends WHERE task=? AND at<=?').run(task, now - 3_600_000);
    const count = store.prepare('SELECT count(*) AS n FROM task_self_sends WHERE task=?').get(task) as { n: number };
    if (count.n >= 6) return { ok: false, error: 'too-many-sends' };
    const head = parentOf(store, payload.id, task) ? `（你的主任务 #${task} 回复你）\n`
      : `（任务 #${task} 自己发来的，不是${callName()}的话）\n`;
    const result = relay(undefined, head);
    if (result.ok) store.prepare('INSERT INTO task_self_sends(task,at) VALUES (?,?)').run(task, now);
    return result;
  });
}
