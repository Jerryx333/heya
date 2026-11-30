import { realpathSync } from 'node:fs';
import type { AgentTask, Store } from '../store/index.ts';
import { taskDirFree } from '../store/task-dir-lock.ts';

const real = (path: string) => { try { return realpathSync(path); } catch { return path; } };
const inside = (a: string, b: string) => a === b || a.startsWith(`${b}/`);
// Shared by pick's warning and the dispatch guard; only the guard denies writes.
export function dispatchDirectoryHolder(store: Store, dirs: readonly string[], ownId?: number, shared?: string): AgentTask | undefined {
  const paths = dirs.map(real);
  return store.openAgentTasks().find(task => {
    if (task.id === ownId || task.status === 'closing' || task.status === 'stopping' || taskDirFree(store.db, task.id)) return false;
    const dir = real(task.cwd);
    return !(shared !== undefined && dir === real(shared)) && paths.some(path => inside(path, dir) || inside(dir, path));
  });
}
