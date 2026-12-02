// Dials every node of the cloud account at once (heya-relay
// docs/design/cloud-account.md §1.4): one v2 relay connection per node, each
// reconnecting on its own, so a phone reaches this Mac through whichever
// node it can. Each node's roster goes to onRoster (the relay service writes it
// to cloud-roster.json and the daemon puts it into the device table,
// docs/design/relay-service.md); any node saying a device is revoked is enough.
// No store here: the relay service must not load it.
import { relaySocketPath } from '../channels/app/origin.ts';
import { RelayConnector, type RelayConnectorOptions, type RosterEntry } from '../channels/app/relay.ts';
import { markRevokedIfSame, readActiveCloudIdentity, signWith, type CloudIdentity } from './identity.ts';
import { noteCloudContact } from './lock.ts';
import { dirname } from 'node:path';

type Link = Pick<RelayConnector, 'start' | 'stop' | 'state'> & Partial<Pick<RelayConnector, 'holdOff'>>;
export type CloudConnectorOptions = {
  path: string; port: number; name?: string; log: (line: string) => void;
  onRoster?: (node: string, device: string, devices: RosterEntry[]) => void;
  onReplaced?: (node: string) => void;
  connector?: (options: RelayConnectorOptions) => Link;
};

export class CloudConnector {
  private readonly links: Link[] = [];
  private readonly options: CloudConnectorOptions;
  private identity: CloudIdentity;
  private stopped = false;

  constructor(options: CloudConnectorOptions, identity: CloudIdentity) {
    this.options = options;
    this.identity = identity;
  }

  get device(): string { return this.identity.device; }

  // Undefined when there is no cloud.json, it is broken, or this Mac was kicked.
  static open(options: CloudConnectorOptions): CloudConnector | undefined {
    let identity: CloudIdentity | undefined;
    try { identity = readActiveCloudIdentity(options.path); } catch { options.log('cloud: cloud.json not in shape; run heya app cloud join again'); return undefined; }
    if (!identity) return undefined;
    if (identity.revoked) { options.log('cloud: this Mac was removed from the account; run heya app cloud join to come back'); return undefined; }
    return new CloudConnector(options, identity);
  }

  start(): void {
    if (this.stopped) return;
    const sign = signWith(this.identity.deviceKey);
    const make = this.options.connector ?? (o => new RelayConnector(o));
    for (const node of this.identity.nodes) {
      const link = make({
        url: node.ws, socketPath: relaySocketPath(dirname(this.options.path)), port: this.options.port, name: this.options.name,
        identity: { account: '', hostToken: '', clientToken: '', hostKey: this.identity.hostKey },
        log: line => this.options.log(line.replace(/^relay:/, `cloud ${node.id}:`)),
        v2: { device: this.identity.device, sign, onRoster: devices => this.roster(node.id, devices), onRevoked: () => this.revoked() },
        onReplaced: () => this.options.onReplaced?.(node.id),
      });
      this.links.push(link);
      link.start();
    }
  }

  stop(): void {
    this.stopped = true;
    for (const link of this.links) link.stop();
  }

  states(): string[] { return this.links.map(link => link.state); }

  holdOff(ms: number): void { for (const link of this.links) link.holdOff?.(ms); }

  // A ready link answers pings (relay.ts reconnects one silent for two), so it counts as
  // contact for cloud/lock.ts: rosters come only on connect and on changes (codex-sol).
  heard(now: number): void {
    if (!this.stopped && this.links.some(link => link.state === 'ready')) noteCloudContact(dirname(this.options.path), now);
  }

  private roster(node: string, devices: RosterEntry[]): void {
    if (this.stopped) return;
    noteCloudContact(dirname(this.options.path), Date.now());
    this.options.onRoster?.(node, this.identity.device, devices);
    // The same test as applyRoster's selfRevoked: this Mac's own entry says revoked.
    if (devices.some(entry => entry.kind === 'host' && entry.id === this.identity.device && entry.revoked)) this.revoked();
  }

  // A revoked roster entry, relay error or relay close code 4003 stops all links.
  private revoked(): void {
    if (this.stopped) return;
    this.options.log('cloud: this Mac was removed from the account; stopping');
    this.stop();
    try { markRevokedIfSame(this.options.path, this.identity.device); } catch { this.options.log('cloud: could not mark cloud.json'); }
  }
}
