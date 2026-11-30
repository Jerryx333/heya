// The cloud account's rosters, from whoever holds relay.lock to the daemon
// (docs/design/relay-service.md): $HEYA_HOME/cloud-roster.json, each node's whole
// last roster with a sequence number. Only the holder of relay.lock writes it, so
// there is one writer; a rename makes each write whole. The daemon reads it
// (cloud/roster-inbox.ts) and puts it into the device table.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RosterEntry } from '../channels/app/relay.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

export type RosterNode = { seq: number; at: number; devices: RosterEntry[] };
export type RosterFile = { v: 1; device: string; nodes: Record<string, RosterNode> };

export const rosterPath = (home: string) => join(home, 'cloud-roster.json');

export function readRosterFile(home: string): RosterFile | undefined {
  try {
    const value = JSON.parse(readFileSync(rosterPath(home), 'utf8')) as Partial<RosterFile>;
    if (value.v !== 1 || typeof value.device !== 'string' || !value.nodes || typeof value.nodes !== 'object') return undefined;
    return value as RosterFile;
  } catch { return undefined; }
}

/** A new device (cloud.json joined again) starts the file over. */
export function writeRoster(home: string, device: string, node: string, devices: RosterEntry[], now: number): void {
  const before = readRosterFile(home);
  const nodes = before?.device === device ? before.nodes : {};
  const seq = (nodes[node]?.seq ?? 0) + 1;
  const file: RosterFile = { v: 1, device, nodes: { ...nodes, [node]: { seq, at: now, devices } } };
  atomicWritePrivate(rosterPath(home), `${JSON.stringify(file)}\n`);
}
