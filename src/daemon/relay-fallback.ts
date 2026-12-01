import { cloudDisabled } from '../cloud/nodes.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readPrivateFile } from '../platform/private-read.ts';
import { isWindows, manualDaemon } from '../platform/index.ts';
import type { Config } from '../config/index.ts';
// When no relay service runs (docs/design/relay-service.md): a manual `heya daemon`,
// tests, the standby Mac, or before ai.heya.relay is installed, the daemon dials the
// Heya relay itself, as it always did, and first thing (: before the rest loads,
// so a restart leaves the host offline for less). Whoever holds relay.lock dials;
// under launchd with the service installed, the service does.
// Kept light: nothing here may pull in the core or the store.
import { RelayLinks } from '../relay/links.ts';
import { takeRelay } from '../relay/owner.ts';
import { readRelaySettings } from '../relay/settings.ts';
import { relayServiceManaged } from '../relay/install.ts';
import type { RelayConnectorOptions } from '../channels/app/relay.ts';

export type DaemonRelay = { links: RelayLinks; stop(): void };

export type DaemonRelayOptions = {
  log?: (line: string) => void; webSocket?: RelayConnectorOptions['webSocket'];
  // Tests: whether the relay service dials instead (relayServiceManaged by default).
  managed?: (home: string) => boolean;
};

/** Undefined when the relay service dials, another process holds relay.lock, or there is no App. */
export function startDaemonRelay(home: string, options: DaemonRelayOptions = {}): DaemonRelay | undefined {
  // Each line says how far into the start it came (: whether the early dial really is early).
  const log = options.log ?? (line => console.error(`${line} (${Math.round(performance.now())} ms after start)`));
  if ((options.managed ?? relayServiceManaged)(home)) return undefined;
  const owner = takeRelay(home);
  if (!owner) return undefined;
  let settings;
  try { settings = readRelaySettings(home); } catch { settings = undefined; }
  if (!settings) { owner.release(); return undefined; }
  // replaced: another Mac with this key took over; the standby check at the next start decides.
  const links: RelayLinks = new RelayLinks({ home, settings, log, onReplaced: () => links.holdOff(60_000),
    ...(options.webSocket ? { webSocket: options.webSocket } : {}) });
  links.start();
  log('relay: dialling early');
  let stopped = false;
  return { links, stop() { if (stopped) return; stopped = true; links.stop(); owner.release(); } };
}

export async function relayService(home: string, config: Config, relay: DaemonRelay | undefined): Promise<void> {
  if (isWindows) { console.error(manualDaemon); return; }
  try {
    const { ensureRelayService, launchctl, relayPlistPath, relayServiceRunning } = await import('../relay/install.ts');
    const { launchdNode, renderRelayAgent } = await import('./launchd.ts');
    const result = ensureRelayService({ home, plist: relayPlistPath(), launchd: launchctl(), render: () => renderRelayAgent(home, launchdNode('ai.heya.relay', { configured: config.launchd?.node }), undefined, config.launchd?.path) });
    if (result === 'skipped') return;
    if (result !== 'ok') console.error(`relay service: ${result}`);
    // Dialling ourselves: hand the links over only once the service really runs (codex-sol: a load
    // that failed must not leave nobody dialling). The service waits for relay.lock, then dials.
    if (!relay) return;
    for (let i = 0; i < 20 && !relayServiceRunning(home); i++) await new Promise(done => setTimeout(done, 500).unref());
    if (relayServiceRunning(home)) { relay.stop(); console.error('relay service: running; it dials from now on'); }
    else console.error('relay service: not running; this daemon keeps dialling');
  } catch (error) { console.error(`relay service: could not check (${(error as Error).message.slice(0, 80)})`); }
}

export function windowsTrial(home: string) {
  const candidate = process.env.HEYA_HEYA_TRIAL_VERSION;
  if (!isWindows || !process.env.HEYA_HEYA_TRIAL || !candidate) return undefined;
  return windowsTrialState(home, candidate);
}

export function windowsTrialState(home: string, candidate: string) {
  let committed = false;
  let checkedAt = -Infinity;
  return {
    starting() {
      const now = performance.now();
      if (!committed && now - checkedAt >= 250) {
        checkedAt = now;
        try {
          const state = JSON.parse(readPrivateFile(join(home, '..', 'active.json'), 16 * 1024));
          committed = state.active === candidate && state.pending === null;
        } catch { /* The Host replaces the activation record while we wait. */ }
      }
      return !committed;
    },
    relayReady(config: Config, relay: DaemonRelay | undefined) {
      if (!config.app) return true;
      const links = relay?.links.states() ?? [];
      return (!config.app.relay || links.some(link => link.node === 'v1' && link.state === 'ready')) &&
        (cloudDisabled() || !existsSync(join(home, 'cloud.json')) || links.some(link => link.node.startsWith('cloud') && link.state === 'ready'));
    },
  };
}
