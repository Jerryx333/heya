import type { Store } from './index.ts';

// Starts whose Agent exited at once. Kept here as well as in the router's
// in-memory StartExits, so `heya doctor --heya` in another process can say how many
// happened in the last hour and with which exit code without reading the log.
// Its own table, made when first used (old databases have none).
export type StartExitRow = { at: number; code?: number };
const KEEP_MS = 7 * 86_400_000;

const exists = (store: Pick<Store, 'prepare'>): boolean =>
  store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_start_exits'").get() !== undefined;

export function recordStartExit(store: Pick<Store, 'db' | 'prepare'>, row: StartExitRow): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS agent_start_exits (at INTEGER NOT NULL, code INTEGER)`);
  store.prepare('INSERT INTO agent_start_exits(at,code) VALUES (?,?)').run(row.at, row.code ?? null);
  store.prepare('DELETE FROM agent_start_exits WHERE at < ?').run(row.at - KEEP_MS);
}

export function recentStartExits(store: Pick<Store, 'prepare'>, since: number): StartExitRow[] {
  if (!exists(store)) return [];
  return (store.prepare('SELECT at,code FROM agent_start_exits WHERE at>=? ORDER BY at').all(since) as { at: number; code: number | null }[])
    .map(row => ({ at: row.at, ...(row.code === null ? {} : { code: row.code }) }));
}
