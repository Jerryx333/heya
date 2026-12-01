// The daemon's side of the roster hand-over (docs/design/relay-service.md): reads
// cloud-roster.json, written by whoever holds relay.lock, and puts each node's new
// roster into the device table with applyRoster. Read once before the App listens,
// then every second, so a revoke takes at most about a second; while the daemon is
// down no request passes the signature check anyway.
import { join } from 'node:path';
import type { Store } from '../store/index.ts';
import { readRosterFile } from '../relay/roster-file.ts';
import { readActiveCloudIdentity } from './identity.ts';
import { applyRoster, switchRosterAuthorization } from './roster.ts';

export type RosterInboxOptions = { home: string; store: Store; log: (line: string) => void; everyMs?: number };

export class RosterInbox {
  private readonly options: RosterInboxOptions;
  // node → `seq:at` last applied, for the device it was applied for.
  private applied = new Map<string, string>();
  private device = '';
  private switched = '';
  private timer: NodeJS.Timeout | undefined;

  constructor(options: RosterInboxOptions) { this.options = options; }

  start(): void {
    this.check();
    this.timer = setInterval(() => this.check(), this.options.everyMs ?? 1000);
    this.timer.unref();
  }

  // Read every time (a small file, once a second): mtime and size can stay the same across
  // two writes, and a roster skipped then would be a revoke missed (codex-sol).
  check(): void {
    const { home, store, log } = this.options;
    const path = join(home, 'cloud.json');
    const file = readRosterFile(home);
    let identity;
    try { identity = readActiveCloudIdentity(path); } catch { identity = undefined; }
    if (!identity) return;
    const device = identity.device;
    const isCurrent = () => readActiveCloudIdentity(path)?.device === device;
    if (identity.replaceRosterAccess && this.switched !== device) {
      try {
        switchRosterAuthorization(store, device, isCurrent);
        this.switched = device;
      }
      catch { log('cloud: previous account access cleanup not applied; trying again'); return; }
    }
    // A roster of a cloud.json since left or joined again is not this Mac's; looked at again next time.
    if (!file || file.device !== device) return;
    if (file.device !== this.device) { this.device = file.device; this.applied.clear(); }
    for (const [node, roster] of Object.entries(file.nodes)) {
      const key = `${roster.seq}:${roster.at}`;
      if (this.applied.get(node) === key || !Array.isArray(roster.devices)) continue;
      try {
        const result = applyRoster(store, roster.devices, identity, Date.now(), isCurrent);
        this.applied.set(node, key);
        for (const id of result.added) log(`cloud ${node}: new device ${id.slice(0, 8)} joined`);
        for (const id of result.revoked) log(`cloud ${node}: device ${id.slice(0, 8)} removed from the account; revoked here`);
      } catch { log(`cloud ${node}: roster not applied; trying again`); }
    }
  }

  stop(): void { clearInterval(this.timer); }
}
