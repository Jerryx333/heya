import { parsePickKey } from '../agents/catalog.ts';
import type { DatabaseSync } from 'node:sqlite';
import { emptySeatRoles } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { pauseChanged } from '../computers/pause-sync.ts';
import { LANES, type Policy, type Roster, type Rule, type Lane } from './types.ts';
import { catalogConfigured, catalogRoles, saveCatalogRoles } from '../agents/catalog-roles.ts';

// team_policy keeps the owner's guards. Who does each kind of work lives in agent_choice
// (read as the catalog's lane plans); the pre-cutover columns are removed with the old tables.
export function ensureTeam(db: DatabaseSync, owner = false): void {
  db.exec(`CREATE TABLE IF NOT EXISTS team_policy (id INTEGER PRIMARY KEY CHECK(id=1),
    guards TEXT NOT NULL DEFAULT '{}', updatedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_rules (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1,
    kind TEXT NOT NULL, lane TEXT NOT NULL, seats TEXT NOT NULL, origin TEXT NOT NULL, uses INTEGER NOT NULL DEFAULT 0,
    lastUsedAt INTEGER, updatedAt INTEGER NOT NULL, UNIQUE(kind,lane));
    CREATE TABLE IF NOT EXISTS team_swaps (kind TEXT NOT NULL, lane TEXT NOT NULL, seat TEXT NOT NULL,
    count INTEGER NOT NULL, lastAt INTEGER NOT NULL, PRIMARY KEY(kind,lane,seat));
    CREATE TABLE IF NOT EXISTS team_offer_dismissed (kind TEXT NOT NULL, lane TEXT NOT NULL, seat TEXT NOT NULL,
    at INTEGER NOT NULL, PRIMARY KEY(kind,lane,seat));
    CREATE TABLE IF NOT EXISTS team_task_offers (taskId INTEGER PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, lane TEXT NOT NULL, seat TEXT NOT NULL, label TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pauses (target TEXT PRIMARY KEY, since INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS source_prefs (source TEXT PRIMARY KEY, trusted INTEGER NOT NULL DEFAULT 0);`);
  // 「只用免费 / 可以用积分」never changed a dispatch decision ( 之后连 aiw 的角色挑选也没有可用的
  // 顺序)：the column is dropped from databases that still have it; trusted stays readable.
  if (owner && db.prepare('PRAGMA table_info(source_prefs)').all().some(row => row.name === 'creditsMode')) db.exec('ALTER TABLE source_prefs DROP COLUMN creditsMode');
  if (!db.prepare('PRAGMA table_info(team_rules)').all().some(row => row.name === 'position')) db.exec('ALTER TABLE team_rules ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(agent_tasks)').all().some(row => row.name === 'pick')) db.exec('ALTER TABLE agent_tasks ADD COLUMN pick TEXT');
}
export const defaultPolicy = (): Policy => ({ guards: { 'cross-vendor-review': false, 'private-to-trusted': false },
  fallback: emptySeatRoles(), fallbackOwned: { write: false, review: false, draft: false }, rules: [] });
const decode = (row: Record<string, unknown>): Rule => { const { position: _, ...rule } = row; return { ...rule, seats: JSON.parse(String(row.seats)) } as Rule; };
export function policy(store: Pick<Store, 'db'>): Policy {
  const row = store.db.prepare('SELECT * FROM team_policy WHERE id=1').get(), defaults = defaultPolicy();
  return { ...defaults, ...(row ? { guards: { ...defaults.guards, ...JSON.parse(String(row.guards)) } } : {}),
    fallback: catalogRoles(store.db), fallbackOwned: { write: true, review: true, draft: true },
    rules: store.db.prepare('SELECT * FROM team_rules ORDER BY position,id').all().map(decode) };
}
export function writePolicy(store: Store, next: Policy, now: number): void {
  store.transaction(() => {
    // Without an initialized catalog (an old config/DB in a CLI or test) there is nowhere to
    // put the fallback; the caller's in-memory policy remains the answer for that run.
    if (catalogConfigured(store.db)) saveCatalogRoles(store, next.fallback);
    // Early schemas require fallback without a default. Supply it on insertion only;
    // an existing legacy value belongs to the old daemon until owner cleanup.
    const legacy = store.db.prepare('PRAGMA table_info(team_policy)').all().some(row => row.name === 'fallback');
    store.prepare(`INSERT INTO team_policy(id,guards,updatedAt${legacy ? ',fallback' : ''}) VALUES(1,?,?${legacy ? ",'{\"write\":[],\"review\":[],\"draft\":[]}'" : ''})
      ON CONFLICT(id) DO UPDATE SET guards=excluded.guards,updatedAt=excluded.updatedAt`).run(JSON.stringify(next.guards), now);
    store.markSeatSwitched(now);
  });
}
export function policyUpdatedAt(store: Store): number { return Number(store.db.prepare('SELECT updatedAt FROM team_policy WHERE id=1').get()?.updatedAt ?? 0); }
export function ruleById(store: Store, id: number): Rule | undefined {
  const row = store.db.prepare('SELECT * FROM team_rules WHERE id=?').get(id); return row && decode(row);
}
type NewRule = Omit<Rule, 'id' | 'revision' | 'uses' | 'lastUsedAt' | 'updatedAt'>;
export function validateRule(rule: NewRule): void {
  if (typeof rule.kind !== 'string' || !rule.kind.trim() || rule.kind.trim().length > 100 || /[\p{Cc}]/u.test(rule.kind)
    || !LANES.includes(rule.lane) || !Array.isArray(rule.seats) || !rule.seats.length || rule.seats.length > 50
    || rule.seats.some(seat => typeof seat !== 'string' || (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(seat) && !parsePickKey(seat)))
    || new Set(rule.seats).size !== rule.seats.length || !['migrated', 'task', 'typed', 'recommended'].includes(rule.origin)) throw new Error('rule');
}
// A rule may only name AIs that can take handed-over work, and for 做这类活 only ones that can write:
// one that cannot was saved without complaint and then never received the work.
export function ruleSeatsBlocked(roster: Roster, lane: Lane, seats: string[]): string | undefined {
  return seats.find(name => { const model = roster.models.find(model => model.seat === name); return !model || model.dispatchable === false || lane === 'write' && !model.canWrite; });
}
export function upsertRule(store: Store, rule: NewRule, expectedRevision: number | null, now: number): Rule | { conflict: Rule } {
  validateRule(rule);
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw new Error('revision');
  return store.transaction(() => {
    const row = store.db.prepare('SELECT * FROM team_rules WHERE kind=? AND lane=?').get(rule.kind.trim(), rule.lane);
    if (row && row.revision !== expectedRevision) return { conflict: decode(row) };
    if (!row && expectedRevision !== null) throw new Error('not-found');
    const id = row ? Number(row.id) : Number(store.db.prepare('INSERT INTO team_rules(kind,lane,seats,origin,updatedAt) VALUES(?,?,?,?,?)')
      .run(rule.kind.trim(), rule.lane, JSON.stringify(rule.seats), rule.origin, now).lastInsertRowid);
    if (!row) store.db.prepare('UPDATE team_rules SET position=(SELECT coalesce(max(position),0)+1 FROM team_rules) WHERE id=?').run(id);
    if (row) store.db.prepare('UPDATE team_rules SET seats=?,origin=?,revision=revision+1,updatedAt=? WHERE id=?')
      .run(JSON.stringify(rule.seats), rule.origin, now, id);
    store.markSeatSwitched(now);
    return ruleById(store, id)!;
  });
}
export function saveRuleFromTask(store: Store, input: { taskId: number; lane: Lane; seats: string[]; kind: string; expectedRevision: number | null }, now: number): Rule | { conflict: Rule } {
  return store.transaction(() => {
    if (!store.agentTask(input.taskId)) throw new Error('not-found');
    return upsertRule(store, { kind: input.kind, lane: input.lane, seats: input.seats, origin: 'task' }, input.expectedRevision, now);
  });
}
export function moveRule(store: Store, id: number, before: number | null, expectedRevision: number, now: number): Rule | { conflict: Rule } {
  return store.transaction(() => {
    const current = ruleById(store, id); if (!current) throw new Error('not-found');
    if (current.revision !== expectedRevision) return { conflict: current };
    const rules = policy(store).rules.filter(rule => rule.id !== id), index = before === null ? rules.length : rules.findIndex(rule => rule.id === before);
    if (index < 0) throw new Error('not-found'); rules.splice(index, 0, current);
    rules.forEach((rule, position) => store.db.prepare('UPDATE team_rules SET position=? WHERE id=?').run(position, rule.id));
    store.db.prepare('UPDATE team_rules SET revision=revision+1,updatedAt=? WHERE id=?').run(now, id); store.markSeatSwitched(now);
    return ruleById(store, id)!;
  });
}
export function setPause(store: Store, target: string, paused: boolean, now: number): boolean {
  // The old seat/source keys are still written by the legacy-shaped /app/ais and /api/seats
  // routes; an active catalog only ever writes agent/account/model targets.
  if (!/^(agent|account|model|seat|source):.+$/.test(target)) throw new Error('pause');
  return store.transaction(() => {
    const result = paused ? store.db.prepare('INSERT OR IGNORE INTO pauses VALUES(?,?)').run(target, now)
      : store.db.prepare('DELETE FROM pauses WHERE target=?').run(target);
    if (result.changes) {
      if (paused) store.prepare("UPDATE task_topic_routes SET eligible=0 WHERE state='pending'").run();
      store.markSeatSwitched(now);
      pauseChanged(store, target, now); // a new version, for the account's other computers
    }
    return !!result.changes;
  });
}
