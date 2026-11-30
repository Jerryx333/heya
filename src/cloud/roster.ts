// The cloud's device roster into the App's device table (heya-relay
// docs/design/cloud-account.md §2.3):
// - only an explicit revoked:true revokes, never absence; a revoked cloud
//   device stays revoked here whatever a later or staler roster says;
// - a new client of the account is active at once (老板照 Ikaga 定: signing in
//   to the account is enough); Heya on the Mac tells the owner it joined, with
//   a way to remove it (`joinedCloudDevices`). Before  it was pending until
//   allowed with six digits;
// - a key already paired the old way is the same device: linked, status kept;
//   from then on the cloud can kick it, on every path. That device keeps
//   using its old device ID with this Mac (X-Heya-Device); only devices new
//   here use their cloud ID (codex-sol 评审 heya 侧, design §2.3).
import type { Store } from '../store/index.ts';
import type { RosterEntry } from '../channels/app/relay.ts';
import { fingerprint, parsePublicKey } from '../channels/app/auth.ts';
import { setAppDeviceStatus } from '../store/app.ts';

export type RosterResult = { added: string[]; revoked: string[]; selfRevoked: boolean };

function ensureSuspendedDevices(store: Store): void {
  store.db.exec('CREATE TABLE IF NOT EXISTS app_cloud_suspended_devices (deviceId TEXT PRIMARY KEY)');
}

const validKey = (key: string) => { try { parsePublicKey(key); return true; } catch { return false; } };

export function applyRoster(store: Store, roster: RosterEntry[], self: { device: string; trusted?: string; quietFirstRoster?: boolean }, now = Date.now(), isCurrent?: () => boolean): RosterResult {
  const result: RosterResult = { added: [], revoked: [], selfRevoked: false };
  const db = store.db;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (isCurrent && !isCurrent()) throw new Error('cloud identity changed');
    let baseline = false;
    if (self.quietFirstRoster) {
      ensureSuspendedDevices(store);
      db.exec('CREATE TABLE IF NOT EXISTS app_cloud_roster_baselines (host TEXT PRIMARY KEY)');
      baseline = db.prepare('INSERT OR IGNORE INTO app_cloud_roster_baselines VALUES (?)').run(self.device).changes === 1;
    }
    for (const entry of roster) {
      if (entry.kind === 'host') {
        if (entry.id === self.device && entry.revoked) result.selfRevoked = true;
        continue;
      }
      if (!/^d_[A-Za-z0-9_-]{22}$/.test(entry.id) || !validKey(entry.key)) continue;
      const link = db.prepare('SELECT deviceId,revokedAt FROM app_cloud_devices WHERE cloudId=?').get(entry.id) as { deviceId: string | null; revokedAt: number | null } | undefined;
      const byKey = db.prepare('SELECT id,status FROM app_devices WHERE publicKey=?').get(entry.key) as { id: string; status: string } | undefined;
      if (entry.revoked) {
        const target = link?.deviceId ?? byKey?.id ?? null;
        if (target && setAppDeviceStatus(store, target, 'revoked', now)) result.revoked.push(target);
        if (link) { if (link.revokedAt === null) db.prepare('UPDATE app_cloud_devices SET revokedAt=?,deviceId=COALESCE(deviceId,?) WHERE cloudId=?').run(now, target, entry.id); }
        else db.prepare('INSERT INTO app_cloud_devices(cloudId,deviceId,publicKey,revokedAt,linkedAt) VALUES (?,?,?,?,?)').run(entry.id, target, entry.key, now, now);
        continue;
      }
      if (link) {
        // A former account can authorize its original device again through
        // its current roster. An explicit revoke still wins permanently.
        if (self.quietFirstRoster && link.revokedAt === null && link.deviceId === entry.id && byKey?.id === entry.id &&
          !db.prepare('SELECT 1 FROM app_cloud_devices WHERE publicKey=? AND revokedAt IS NOT NULL').get(entry.key) &&
          db.prepare('DELETE FROM app_cloud_suspended_devices WHERE deviceId=?').run(entry.id).changes === 1) {
          db.prepare("UPDATE app_devices SET status='active', revokedAt=NULL WHERE id=? AND pairingId IS NULL AND status='revoked'").run(entry.id);
        }
        continue;
      }
      // A key revoked under any cloud ID stays revoked under every other one
      // (codex-sol 评审 heya 侧): the cloud cannot bring it back by renaming it.
      if (!byKey && db.prepare('SELECT 1 FROM app_cloud_devices WHERE publicKey=? AND revokedAt IS NOT NULL').get(entry.key)) {
        db.prepare('INSERT INTO app_cloud_devices(cloudId,deviceId,publicKey,revokedAt,linkedAt) VALUES (?,NULL,?,?,?)').run(entry.id, entry.key, now, now);
        continue;
      }
      if (byKey) {
        const noticed = baseline || entry.key === self.trusted ? now : null;
        db.prepare('INSERT INTO app_cloud_devices(cloudId,deviceId,publicKey,revokedAt,linkedAt,noticedAt) VALUES (?,?,?,NULL,?,?)').run(entry.id, byKey.id, entry.key, now, noticed);
        continue;
      }
      const name = [...entry.name].slice(0, 40).join('') || 'Heya';
      // The Heya Mac that brought this heya in is the owner at this Mac: nothing to tell.
      const noticed = baseline || entry.key === self.trusted ? now : null;
      db.prepare(`INSERT INTO app_devices(id,name,publicKey,fingerprint,status,pairingId,createdAt) VALUES (?,?,?,?,'active',NULL,?)`)
        .run(entry.id, name, entry.key, fingerprint(entry.key), now);
      db.prepare('INSERT INTO app_cloud_devices(cloudId,deviceId,publicKey,revokedAt,linkedAt,noticedAt) VALUES (?,?,?,NULL,?,?)').run(entry.id, entry.id, entry.key, now, noticed);
      result.added.push(entry.id);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return result;
}

// Devices that joined the account and the owner has not been told of yet:
// new ones (active at once), and ones still pending from before  (they
// become active when the owner keeps them). Heya on the Mac shows each once.
// `id` is the device here (an old-paired phone keeps its own ID), `cloud` its ID in the account (to remove it there).
export function joinedCloudDevices(store: Store): { id: string; cloud: string; name: string; publicKey: string; since: number; status: string }[] {
  return store.db.prepare(`SELECT d.id,c.cloudId AS cloud,d.name,d.publicKey,c.linkedAt AS since,d.status FROM app_devices d JOIN app_cloud_devices c ON c.deviceId=d.id
    WHERE c.revokedAt IS NULL AND d.status IN ('active','pending') AND c.noticedAt IS NULL ORDER BY c.linkedAt`).all() as { id: string; cloud: string; name: string; publicKey: string; since: number; status: string }[];
}

export function markCloudDeviceNoticed(store: Store, device: string, now: number): void {
  store.db.prepare('UPDATE app_cloud_devices SET noticedAt=? WHERE deviceId=? AND noticedAt IS NULL').run(now, device);
}

// Leave independently paired devices active. Their old cloud links no longer
// supply join notices. Keep explicit cloud tombstones across account switches.
export function switchRosterAuthorization(store: Store, device: string, isCurrent: () => boolean, publish?: () => void): void {
  const db = store.db;
  db.exec('CREATE TABLE IF NOT EXISTS app_cloud_roster_switches (host TEXT PRIMARY KEY)');
  if (!publish && db.prepare('SELECT 1 FROM app_cloud_roster_switches WHERE host=?').get(device)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!isCurrent()) throw new Error('cloud identity changed');
    if (db.prepare('INSERT OR IGNORE INTO app_cloud_roster_switches VALUES (?)').run(device).changes === 1) {
      const now = Date.now();
      ensureSuspendedDevices(store);
      db.exec(`INSERT OR IGNORE INTO app_cloud_suspended_devices
        SELECT id FROM app_devices WHERE pairingId IS NULL AND status='active'
        AND id IN (SELECT cloudId FROM app_cloud_devices WHERE revokedAt IS NULL)`);
      db.prepare(`UPDATE app_devices SET status='revoked', revokedAt=?
      WHERE pairingId IS NULL AND status!='revoked' AND id IN (SELECT deviceId FROM app_cloud_devices)`).run(now);
      db.prepare('UPDATE app_cloud_devices SET noticedAt=? WHERE noticedAt IS NULL').run(now);
    }
    publish?.();
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

// An explicit local revoke keeps the device blocked if the former account returns.
export function forgetSuspendedRosterDevice(store: Store, device: string): void {
  const db = store.db;
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_cloud_suspended_devices'").get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    store.prepare('DELETE FROM app_cloud_suspended_devices WHERE deviceId=?').run(device);
    setAppDeviceStatus(store, device, 'revoked');
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
