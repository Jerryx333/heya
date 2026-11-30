// The links to the Heya relay (docs/design/relay-service.md): the v1 relay
// (relay.json) and each node of the cloud account (cloud.json), redialled when
// either file changes. Run by whoever holds relay.lock: the relay service, or
// the daemon when none runs. Rosters go to cloud-roster.json for the daemon.
import { relaySocketPath } from '../channels/app/origin.ts';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { readRelayIdentity, RelayConnector, type RelayConnectorOptions } from '../channels/app/relay.ts';
import { CloudConnector } from '../cloud/connector.ts';
import type { RelayLinkState } from './owner.ts';
import { writeRoster } from './roster-file.ts';
import type { RelaySettings } from './settings.ts';

export type RelayLinksOptions = {
  home: string; settings: RelaySettings; log: (line: string) => void;
  // A relay said another host with this key took over: every link holds off (replaced).
  onReplaced?: (node: string) => void;
  webSocket?: RelayConnectorOptions['webSocket'];
  // cloud.json, relay.json looked at this often (and the cloud contact noted).
  everyMs?: number;
  now?: () => number;
};

const seenOf = (path: string) => { try { const st = statSync(path); return `${st.mtimeMs}:${st.size}`; } catch { return ''; } };

export class RelayLinks {
  private relay: RelayConnector | undefined;
  private cloud: CloudConnector | undefined;
  private relaySeen = '';
  private cloudSeen = '';
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;
  private readonly options: RelayLinksOptions;

  constructor(options: RelayLinksOptions) { this.options = options; }

  start(): void {
    this.check();
    this.timer = setInterval(() => { this.check(); this.cloud?.heard(this.now()); }, this.options.everyMs ?? 5000);
    this.timer.unref();
  }

  private now(): number { return this.options.now?.() ?? Date.now(); }

  /** relay.json (heya app relay init) or cloud.json (heya app cloud join/leave) changed: redial that link. */
  check(): void {
    if (this.stopped) return;
    const { home, settings, log, webSocket } = this.options;
    const relayPath = join(home, 'relay.json'), cloudPath = join(home, 'cloud.json');
    const relaySeen = settings.relay ? seenOf(relayPath) : '';
    if (relaySeen !== this.relaySeen) {
      this.relaySeen = relaySeen;
      this.relay?.stop();
      this.relay = undefined;
      let identity;
      try { identity = relaySeen ? readRelayIdentity(relayPath) : undefined; } catch { identity = undefined; }
      if (settings.relay && !identity) log('relay: relay.json missing or not in shape; run heya app relay init');
      if (settings.relay && identity) {
        this.relay = new RelayConnector({ url: settings.relay.url, identity, socketPath: relaySocketPath(home), port: settings.port, name: settings.relay.name, log,
          onReplaced: () => this.replaced('v1'), ...(webSocket ? { webSocket } : {}) });
        this.relay.start();
      }
    }
    const cloudSeen = seenOf(cloudPath);
    if (cloudSeen !== this.cloudSeen) {
      this.cloudSeen = cloudSeen;
      this.cloud?.stop();
      this.cloud = undefined;
      try {
        this.cloud = cloudSeen ? CloudConnector.open({ path: cloudPath, port: settings.port, name: settings.relay?.name, log,
          onRoster: (node, device, devices) => {
            try { writeRoster(home, device, node, devices, this.now()); } catch { log(`cloud ${node}: roster not saved`); }
          },
          onReplaced: node => this.replaced(node),
          ...(webSocket ? { connector: o => new RelayConnector({ ...o, webSocket }) } : {}) }) : undefined;
        this.cloud?.start();
      } catch {
        this.cloud?.stop();
        this.cloud = undefined;
        log('cloud: could not start; cloud account off until cloud.json changes');
      }
    }
  }

  private replaced(node: string): void { this.options.onReplaced?.(node); }

  /** Every link closes and dials again no sooner than ms from now. */
  holdOff(ms: number): void { this.relay?.holdOff(ms); this.cloud?.holdOff(ms); }

  states(): RelayLinkState[] {
    return [...(this.relay ? [{ node: 'v1', state: this.relay.state }] : []),
      ...(this.cloud?.states() ?? []).map((state, i) => ({ node: `cloud${i}`, state }))];
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.relay?.stop();
    this.cloud?.stop();
  }
}
