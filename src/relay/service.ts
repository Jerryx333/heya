// The relay service, `heya relay` under launchd's ai.heya.relay
// (docs/design/relay-service.md): it holds the links to the Heya relay, the
// phones' sessions and their end-to-end keys, and forwards each request to the
// daemon on 127.0.0.1:<app.port>. The daemon restarts; this does not, so a phone's
// session stays up and its requests wait the second or so heya is away.
// Kept small on purpose: no store, no core, no agent, no full config, and every
// module loaded at start (a friend's engine is replaced whole by an update; a module
// loaded later would be the new one). scripts/relay-boundary.ts checks it.
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { standbyAsk, yieldToStandby, type Spawn } from '../daemon/standby.ts';
import type { RelayConnectorOptions } from '../channels/app/relay.ts';
import { RelayLinks } from './links.ts';
import { relayCode, waitForRelay, writeServiceState, type RelayServiceState } from './owner.ts';
import { readRelaySettings, type RelaySettings } from './settings.ts';

export type RelayServiceDeps = {
  log?: (line: string) => void;
  webSocket?: RelayConnectorOptions['webSocket'];
  // Stops the service (SIGTERM in production).
  signal?: AbortSignal;
  // The standby probe (ssh) when a relay says this host was replaced.
  ssh?: Spawn;
  everyMs?: number;
  // Skips the start-time standby check (tests: it runs ssh synchronously).
  noStartCheck?: boolean;
};

const HOLD_MS = 60_000;

/** Returns when stopped or when it stepped aside for the standby; both mean exit 0. */
export async function runRelayService(home: string, deps: RelayServiceDeps = {}): Promise<'stopped' | 'yielded'> {
  const log = deps.log ?? ((line: string) => console.error(`${new Date().toISOString()} ${line}`));
  // Exit 0 is the step aside: launchd does not start it again; the daemon does once heya is back here.
  if (!deps.noStartCheck && yieldToStandby(home, log, undefined, 'ai.heya.relay')) return 'yielded';
  const local = new AbortController();
  const signal = deps.signal ? AbortSignal.any([deps.signal, local.signal]) : local.signal;
  const everyMs = deps.everyMs ?? 5000;
  const code = relayCode();
  const state: RelayServiceState = { pid: process.pid, startedAt: Date.now(), code, holding: false, links: [] };
  writeServiceState(home, state);
  // Something has to keep the process up while it waits: the links' timers are unref'd.
  const keep = setInterval(() => {}, 1 << 30);
  let links: RelayLinks | undefined;
  let outcome: 'stopped' | 'yielded' = 'stopped';
  try {
    const owner = await waitForRelay(home, signal);
    if (!owner) return outcome;
    try {
      state.holding = true;
      log(`relay service: dialling (code ${code})`);
      let settings: RelaySettings | undefined, settingsText = '', configSeen = '';
      let asking = false;
      const replaced = (node: string) => {
        log(`relay service: ${node} replaced by another host; every link holds off ${HOLD_MS / 1000} s`);
        links?.holdOff(HOLD_MS);
        if (asking) return;
        asking = true;
        void standbyAsk(home, log, undefined, deps.ssh, 'ai.heya.relay')?.then(yes => {
          asking = false;
          if (yes) { outcome = 'yielded'; local.abort(); }
        });
      };
      const reload = () => {
        let seen = '';
        try { const st = statSync(join(home, 'config.json')); seen = `${st.mtimeMs}:${st.size}`; } catch {}
        if (seen === configSeen) return;
        configSeen = seen;
        try { settings = readRelaySettings(home); } catch { log('relay service: config.json app section not readable; links stay as they are'); return; }
        const text = JSON.stringify(settings ?? null);
        if (text === settingsText) return;
        settingsText = text;
        links?.stop();
        links = settings ? new RelayLinks({ home, settings, log, onReplaced: replaced, everyMs, ...(deps.webSocket ? { webSocket: deps.webSocket } : {}) }) : undefined;
        links?.start();
        if (!settings) log('relay service: no app in config.json; nothing to dial');
      };
      reload();
      state.links = links?.states() ?? [];
      writeServiceState(home, state);
      const tick = setInterval(() => { reload(); state.links = links?.states() ?? []; writeServiceState(home, state); }, everyMs);
      tick.unref();
      await new Promise<void>(done => { if (signal.aborted) done(); else signal.addEventListener('abort', () => done(), { once: true }); });
      clearInterval(tick);
    } finally {
      links?.stop();
      owner.release();
      state.holding = false; state.links = [];
      writeServiceState(home, state);
    }
    return outcome;
  } finally { clearInterval(keep); }
}
