import type { HandoffDeps } from './handoff.ts';
import { staleSafeguardReopen } from './handoff-report.ts';

// Owner's actions on hosted tasks, in order, each until the router took it (a few tries).
export async function runHostedActions(deps: HandoffDeps, canQueue: Parameters<typeof staleSafeguardReopen>[1]): Promise<void> {
  const { store } = deps;
  for (const row of store.prepare('SELECT seq, task, action, tries, safeguardSource, requestId FROM computer_actions ORDER BY seq').all() as { seq: number; task: number; action: string; tries: number; safeguardSource: string | null; requestId: string | null }[]) {
    try {
      if ((row.action === 'queue-now' || row.action === 'auto-queue-now') && row.requestId)
        await deps.queueNow?.(row.requestId, row.action === 'auto-queue-now');
      else if (row.action !== 'reopen' || !staleSafeguardReopen(store, canQueue, row, deps.now()))
        await deps.taskAction(row.task, row.action as 'stop' | 'close' | 'reopen' | 'interrupt', !store.prepare('SELECT 1 FROM computer_retired WHERE task=?').get(row.task));
      store.prepare('DELETE FROM computer_actions WHERE seq=?').run(row.seq);
    }
    catch (error) {
      if (row.tries >= 20) { store.prepare('DELETE FROM computer_actions WHERE seq=?').run(row.seq); deps.log(`computers: gave up ${row.action} of task ${row.task}: ${(error as Error).message}`); }
      else store.prepare('UPDATE computer_actions SET tries=tries+1 WHERE seq=?').run(row.seq);
      return;
    }
  }
}
