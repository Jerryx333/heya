import { dirname } from 'node:path';
import { readConfig } from '../config/index.ts';
import { writeActiveTeam } from '../agents/active-page.ts';
import { resolveName } from '../agents/aliases.ts';
import { bumpSettings } from './settings-rev.ts';
import type { SeatRoles } from '../config/index.ts';
import type { Store } from './index.ts';
import { catalogConfigured, catalogRoles, saveCatalogRoles } from '../agents/catalog-roles.ts';

// Seats: the owner's catalog roles, the switch notice (seat_switch) and the dispatch notice,
// as Store's methods of the same names.

export function seatRoles(store: Store, defaults?: SeatRoles): SeatRoles {
  // A config still before the cutover has no lane rows; its caller's roles are the answer.
  // An active catalog always has lanes (initialize/cutover writes them), so this never shadows it.
  const configured = store.prepare("SELECT 1 FROM agent_choice WHERE key LIKE 'lane:%' LIMIT 1").get() !== undefined;
  return configured || !defaults ? catalogRoles(store.db) : structuredClone(defaults);
}
export function replaceSeatRoles(store: Store, roles: SeatRoles, now = Date.now()): void {
  // Without an initialized catalog nothing is saved: keep the generic switch notice, but do not
  // announce a new order that has no rows behind it.
  const configured = catalogConfigured(store.db);
  store.transaction(() => { if (configured) saveCatalogRoles(store, roles); });
  if (configured) {
    // The order changed: the main chat is told the new orders, not just that a switch happened.
    store.prepare(`INSERT INTO seat_switch(id,updatedAt,rolesAt,notifiedSession) VALUES(1,?,?,NULL)
      ON CONFLICT(id) DO UPDATE SET updatedAt=excluded.updatedAt,rolesAt=excluded.rolesAt,notifiedSession=NULL`).run(now, now);
  } else {
    store.prepare(`INSERT INTO seat_switch(id,updatedAt,notifiedSession) VALUES(1,?,NULL)
      ON CONFLICT(id) DO UPDATE SET updatedAt=excluded.updatedAt,notifiedSession=NULL`).run(now);
  }
  bumpSettings(store.db, now);
}
export function pendingSeatRolesNotice(store: Store, session: { id: number; createdAt: number }): SeatRoles | undefined {
  const row = store.prepare('SELECT 1 FROM seat_switch WHERE id=1 AND rolesAt>? AND notifiedSession IS NOT ?').get(session.createdAt, session.id);
  return row ? store.seatRoles() : undefined;
}
export function markSeatRolesNotified(store: Store, sessionId: number): void {
  store.prepare('UPDATE seat_switch SET notifiedSession=? WHERE id=1').run(sessionId);
}
export function setSeatModel(store: Store, name: string, model: string, effort: string | null, label: string | null, now = Date.now()): void {
  const resolved = resolveName(store, name, 'main') ?? resolveName(store, name, 'change');
  if (!resolved) throw new Error('unknown-agent-alias');
  const rev = String(store.prepare("SELECT value FROM agent_choice WHERE key='rev'").get()?.value ?? 0);
  writeActiveTeam(store, readConfig(dirname(store.attachmentsDir)), { rev, defaults: [{ ...resolved.pick, model, effort: effort ?? undefined }] });
  bumpSettings(store.db, now);
}
export function markSeatSwitched(store: Store, now = Date.now()): void {
  store.prepare('INSERT INTO seat_switch(id,updatedAt,notifiedSession) VALUES(1,?,NULL) ON CONFLICT(id) DO UPDATE SET updatedAt=excluded.updatedAt,notifiedSession=NULL').run(now);
  // Every team, pause and source change comes through here: Heya refreshes.
  bumpSettings(store.db, now);
}
export function pendingSeatSwitchNotice(store: Store, session: { id: number; createdAt: number }): boolean {
  return store.prepare('SELECT 1 FROM seat_switch WHERE id=1 AND updatedAt>? AND notifiedSession IS NOT ?').get(session.createdAt, session.id) !== undefined;
}
export function attachSeatRolesNotice(store: Store, requestId: string, session: { id: number; createdAt: number }, text: string): boolean {
  return store.transaction(() => {
    if (!store.pendingSeatRolesNotice(session) && !store.pendingSeatSwitchNotice(session)) return false;
    const attached = store.prepare("UPDATE agent_requests SET content=? || char(10) || char(10) || content WHERE requestId=? AND status='queued'")
      .run(text, requestId).changes === 1;
    if (attached) store.markSeatRolesNotified(session.id);
    return attached;
  });
}
// A main session starts out taking dispatch as on.
export function dispatchNoticeState(store: Store, sessionId: number): string {
  const row = store.prepare('SELECT state FROM dispatch_notice WHERE id=1 AND session=?').get(sessionId);
  return row ? String(row.state) : 'on';
}
export function attachDispatchNotice(store: Store, requestId: string, sessionId: number, state: string, text: string): boolean {
  return store.transaction(() => {
    const attached = store.prepare("UPDATE agent_requests SET content=? || char(10) || char(10) || content WHERE requestId=? AND status='queued'")
      .run(text, requestId).changes === 1;
    if (attached) store.prepare('INSERT INTO dispatch_notice(id,session,state) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET session=excluded.session,state=excluded.state').run(sessionId, state);
    return attached;
  });
}
