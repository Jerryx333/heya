import { callName } from './personal.ts';
import { lockedTaskIds } from '../store/task-locks.ts';
import { currentDestination, type TaskDestinationRow } from '../store/task-destinations.ts';
import { safeguardReply } from './task-send.ts';
import type { Store } from '../store/index.ts';

const expired = /审批卡(?:已|已經|已经)?(?:过期|過期)|超[时時]未批/;

export function requeueExpired(store: Store, send = false, cause?: string, relay?: (id: number, text: string, cause: string) => boolean, now = Date.now()) {
  if (send && !cause) return { ok: false, error: 'not-asked' };
  const tasks: number[] = [], sent: number[] = [];
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_task_destinations'").get())
    return { ok: true, tasks, sent };
  const locks = lockedTaskIds(store.db);
  const rows = store.db.prepare("SELECT d.* FROM agent_task_destinations d JOIN agent_tasks t ON t.id=d.taskId WHERE t.status='idle' AND t.via IS NOT 'peer' AND d.destination IN ('ask','do') ORDER BY d.taskId")
    .all() as TaskDestinationRow[];
  const hosted = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_hosted'").get()
    ? store.prepare('SELECT 1 FROM computer_hosted WHERE task=? AND epoch>=0') : undefined;
  for (const row of rows) {
    const id = row.taskId;
    if (locks.has(id) || hosted?.get(id) || safeguardReply(store, id) || ![row.note, row.item ?? ''].some(text => expired.test(text))
      || !currentDestination(store.db, row, true, false, now)) continue;
    tasks.push(id);
    if (send && cause && relay?.(id, `审批卡已改为不过期。请重新发起之前因审批卡过期而未执行的操作的审批申请，卡会留在「需要你」等${callName()}批准。请等批准后再执行。`, cause)) sent.push(id);
  }
  return { ok: true, tasks, sent };
}
