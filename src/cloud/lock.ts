// Heya for friends stops working without its account: heya in
// the engine inside Heya.app refuses the App's requests, starts no agent work and fires no
// schedules while
//   removed: this Mac was removed from its account (the owner switched the account off, or
//            it was kicked; cloud.json says revoked), or it had joined and cloud.json is gone
//            (signed out);
//   offline: it has not heard from any cloud node for three days;
//   unjoined: it never joined an account. Heya pairs with it and has it join (the heya CLI
//            and pairing work while locked), and that lifts it; without an account (an
//            invite code makes one) the engine does nothing.
// heya run from a checkout (the owner's Macs) is never locked.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_FILE } from '../daemon/engine.ts';
import { readCloudIdentity } from './identity.ts';
import { cloudDisabled } from './nodes.ts';

export type CloudLock = 'removed' | 'offline' | 'unjoined';
export const OFFLINE_LIMIT_MS = 3 * 24 * 3_600_000;
// cloud-seen.json: when a node last answered; written at most this often.
const NOTE_EVERY_MS = 10 * 60_000;

export const cloudSeenPath = (home: string) => join(home, 'cloud-seen.json');

function seenAt(home: string): number | undefined {
  try {
    const at = (JSON.parse(readFileSync(cloudSeenPath(home), 'utf8')) as { at?: unknown }).at;
    return typeof at === 'number' && Number.isFinite(at) ? at : 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : 0;
  }
}

let noted = 0;
// A node answered (a roster came): remember when.
export function noteCloudContact(home: string, now: number): void {
  if (now - noted < NOTE_EVERY_MS && now >= noted) return;
  try { writeFileSync(cloudSeenPath(home), `${JSON.stringify({ at: now })}\n`, { mode: 0o600 }); noted = now; } catch {}
}

// Why this heya is locked now, or undefined. engine says whether it runs inside Heya.app.
export function cloudLock(home: string, now: number, engine = existsSync(ENGINE_FILE)): CloudLock | undefined {
  if (!engine || cloudDisabled()) return undefined;
  const path = join(home, 'cloud.json'), seen = seenAt(home);
  let identity;
  try { identity = readCloudIdentity(path); } catch { return 'removed'; }
  if (!identity) return seen === undefined ? 'unjoined' : 'removed';
  if (identity.revoked) return 'removed';
  // Just joined, before the first roster: the join itself counts as contact.
  let joined = 0;
  try { joined = statSync(path).mtimeMs; } catch {}
  return now - Math.max(seen ?? 0, joined) > OFFLINE_LIMIT_MS ? 'offline' : undefined;
}

// cloudLock read at most once a second: it is asked on every request and dispatch.
export function cachedCloudLock(home: string, now: () => number, engine?: boolean): () => CloudLock | undefined {
  let at = -Infinity, value: CloudLock | undefined;
  return () => {
    const t = now();
    if (t - at >= 1000 || t < at) { at = t; value = cloudLock(home, t, engine); }
    return value;
  };
}
