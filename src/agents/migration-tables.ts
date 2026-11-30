// Readers for the pre-cutover tables. Only the upgrade chain (prepare/cutover) uses them.
import type { Store } from '../store/index.ts';
import type { SeatRoles } from '../config/index.ts';

const hasTable = (store: Store, name: string) =>
  store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
const hasColumn = (store: Store, table: string, column: string) =>
  hasTable(store, table) && store.prepare(`PRAGMA table_info(${table})`).all().some(row => String(row.name) === column);
export function legacyTeamMigrated(store: Store): boolean {
  return hasColumn(store, 'team_policy', 'migrated') && store.prepare('SELECT migrated FROM team_policy WHERE id=1').get()?.migrated === 1;
}
export function legacySeatRoles(store: Store, defaults: SeatRoles): SeatRoles {
  const cloned = structuredClone(defaults);
  if (hasColumn(store, 'team_policy', 'fallback') && legacyTeamMigrated(store)) {
    const team = store.prepare('SELECT fallback FROM team_policy WHERE id=1').get();
    if (team) {
      const next = JSON.parse(String(team.fallback)) as SeatRoles;
      const owned = hasColumn(store, 'team_policy', 'fallbackOwned')
        ? JSON.parse(String(store.prepare('SELECT fallbackOwned FROM team_policy WHERE id=1').get()!.fallbackOwned))
        : { write: false, review: false, draft: false };
      for (const lane of ['write', 'review', 'draft'] as const) if (!owned[lane] && next[lane].length) next[lane] = cloned[lane];
      return next;
    }
  }
  if (!hasTable(store, 'seat_roles')) return cloned;
  const row = store.prepare('SELECT roles FROM seat_roles WHERE id=1').get();
  if (!row) return cloned;
  const stored = JSON.parse(String(row.roles)) as SeatRoles & { planned?: Partial<SeatRoles> };
  if (!stored.planned) return { write: [...stored.write], review: [...stored.review], draft: [...stored.draft] };
  return Object.fromEntries(['write', 'review', 'draft'].map(lane => [lane,
    Object.hasOwn(stored.planned!, lane) ? [...(stored as unknown as Record<string, string[]>)[lane]!] : [...(cloned as unknown as Record<string, string[]>)[lane]!]])) as unknown as SeatRoles;
}
export type LegacySeatModelRow = { name: string; model: string; effort: string | null; label: string | null };
export function legacySeatModels(store: Store): LegacySeatModelRow[] {
  if (!hasTable(store, 'seat_models')) return [];
  return store.prepare('SELECT name, model, effort, label FROM seat_models ORDER BY name').all()
    .map(row => ({ name: String(row.name), model: String(row.model), effort: row.effort === null ? null : String(row.effort), label: row.label === null ? null : String(row.label) }));
}
