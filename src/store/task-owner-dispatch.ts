import type { Store } from './index.ts';

// Peer transport preserves dispatch authority independently of message provenance:
// historical owner involvement must not become a new owner turn for other tools.
export function taskOwnerDispatch(store: Store, id: number): boolean {
  if (store.agentTaskOwnerSpoke(id)) return true;
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_owner_dispatch'").get()) return false;
  return !!store.prepare('SELECT 1 FROM task_owner_dispatch WHERE taskId=?').get(id);
}

export function markTaskOwnerDispatch(store: Store, id: number): void {
  // Do not cache table existence: the containing inbox transaction can roll back.
  store.db.exec('CREATE TABLE IF NOT EXISTS task_owner_dispatch (taskId INTEGER PRIMARY KEY REFERENCES agent_tasks(id))');
  store.prepare('INSERT OR IGNORE INTO task_owner_dispatch(taskId) VALUES (?)').run(id);
}
