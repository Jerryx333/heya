// The catalog's team choices in the old three-role shape: read from and written to agent_choice.
// Historical tasks and dispatch still project their picks onto these role names.
import { transportName } from './aiw-table.ts';
import { modeOf } from './mode.ts';
import { dirname } from 'node:path';
import { readConfig } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { writeActiveTeam } from './active-page.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { SeatRoles } from '../config/index.ts';
import type { LanePlan } from './types.ts';
import { parsePickKey } from './catalog.ts';

// An initialized catalog always has a main row; a config/DB still before the cutover does not.
export function catalogConfigured(db: DatabaseSync): boolean {
  return db.prepare("SELECT 1 FROM agent_choice WHERE key='main' LIMIT 1").get() !== undefined;
}
export function catalogRoles(db: DatabaseSync): SeatRoles {
  const result: SeatRoles = { write: [], review: [], draft: [] };
  for (const [role, lane] of [['write', 'change'], ['review', 'check'], ['draft', 'research']] as const) {
    const row = db.prepare('SELECT value FROM agent_choice WHERE key=?').get(`lane:${lane}`);
    if (!row) continue;
    const plan: LanePlan = JSON.parse(String(row.value));
    // 「主 Agent 自己做」 is a choice, not an empty primary: its backups are not used.
    result[role] = plan.primary.kind === 'pick'
      ? [transportName(plan.primary.pick, modeOf(lane)), ...plan.backups.map(p => transportName(p, modeOf(lane)))] : [];
  }
  return result;
}
export function saveCatalogRoles(store: Store, roles: SeatRoles): void {
  const current = catalogRoles(store.db), lanes: Record<string, LanePlan> = {};
  for (const [role, lane] of [['write', 'change'], ['review', 'check'], ['draft', 'research']] as const) {
    if (JSON.stringify(roles[role]) === JSON.stringify(current[role])) continue;
    const picks = roles[role].map(name => {
      const direct = parsePickKey(name); if (direct) return direct;
      const existing = store.prepare('SELECT value FROM agent_choice WHERE key=?').get(`lane:${lane}`);
      if (existing) {
        const plan: LanePlan = JSON.parse(String(existing.value));
        const found = [...(plan.primary.kind === 'pick' ? [plan.primary.pick] : []), ...plan.backups].find(p => transportName(p, modeOf(lane)) === name);
        if (found) return found;
      }
      const row = store.prepare("SELECT pick,ceiling FROM seat_alias WHERE name=? AND use IN (?, '*') ORDER BY (use=?) DESC LIMIT 1").get(name, lane, lane);
      if (lane === 'change' && row?.ceiling && row.ceiling !== 'rw') throw new Error('readonly-agent-alias');
      const p = row && parsePickKey(String(row.pick)); if (!p) throw new Error('unknown-agent-alias'); return p;
    });
    lanes[lane] = { primary: picks.length ? { kind: 'pick', pick: picks[0] } : { kind: 'self' }, backups: picks.slice(1) };
  }
  if (!Object.keys(lanes).length) return;
  const rev = String(store.prepare("SELECT value FROM agent_choice WHERE key='rev'").get()?.value ?? 0);
  writeActiveTeam(store, readConfig(dirname(store.attachmentsDir)), { rev, lanes });
}
