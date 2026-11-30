import { isWindows, macProgram, manualDaemon } from '../platform/index.ts';
// Puts the relay service in place and keeps it current (docs/design/relay-service.md),
// run by the daemon after it listens. Only when the daemon is launchd's ai.heya.daemon:
// a manual `heya daemon`, tests and the standby Mac's ai.heya.standby-daemon dial
// themselves instead. heya setup installs the same plist (setup/index.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { launchdSafe } from '../daemon/launchd-safe.ts';
import { spawnSync } from 'node:child_process';
import { isRelayProcess, readServiceState, relayCode } from './owner.ts';

export const RELAY_LABEL = 'ai.heya.relay';
export const relayPlistPath = (dir = join(homedir(), 'Library', 'LaunchAgents')) => join(dir, `${RELAY_LABEL}.plist`);

/** The relay service process is up (it writes relay-service.json first thing, before it waits for relay.lock). */
export function relayServiceRunning(home: string, isRelay = isRelayProcess): boolean {
  const state = readServiceState(home);
  return !!state && isRelay(state.pid);
}

/** Whether the relay service, not this daemon, dials: launchd runs this daemon and the service is installed and up.
 *  Installed but not up (crashed, held back by launchd, stepped aside): the daemon dials, and hands over once it is (codex-sol). */
export function relayServiceManaged(home: string, env: NodeJS.ProcessEnv = process.env, plist = relayPlistPath()): boolean {
  return !isWindows && env.XPC_SERVICE_NAME === 'ai.heya.daemon' && existsSync(plist) && relayServiceRunning(home);
}

// Each returns whether launchctl succeeded. bootout and bootstrap go through bin/launchd-safe:
// a bootstrap right after a bootout was refused with "5: Input/output error" and left the job unregistered.
export type Launchd = { loaded(label: string): boolean; bootstrap(plist: string): boolean; bootout(label: string): boolean; kickstart(label: string, kill: boolean): boolean };

export const launchctl = (uid = userInfo().uid): Launchd => {
  const run = (args: string[]) => spawnSync(macProgram('/bin/launchctl'), args, { stdio: 'ignore', timeout: 15_000 }).status === 0;
  return {
    loaded: label => run(['print', `gui/${uid}/${label}`]),
    bootstrap: plist => launchdSafe(['ensure', basename(plist, '.plist'), plist]).ok,
    bootout: label => launchdSafe(['unload', label]).ok,
    kickstart: (label, kill) => run(['kickstart', ...(kill ? ['-k'] : []), `gui/${uid}/${label}`]),
  };
};

export type EnsureOptions = {
  windows?: boolean;
  log?: (line: string) => void;
  home: string; plist: string; launchd: Launchd;
  // What the plist should say (renderRelayAgent) and the code a fresh service would run.
  render: () => string; code?: () => string;
  env?: NodeJS.ProcessEnv;
  // Tests: whether a pid is the relay service (isRelayProcess: alive and its command is `cli.ts relay`).
  isRelay?: (pid: number) => boolean;
};

/**
 * installed: written and loaded now. started: loaded but not running (stepped aside, then handed back), started.
 * restarted: its code changed (the phone's session drops once). ok: running, nothing to do.
 * failed: launchctl would not load or start it; the daemon keeps dialling. skipped: not launchd's daemon.
 * Whether the daemon lets go of its own links is not decided here: only once the service runs (relayServiceRunning).
 */
export function ensureRelayService(options: EnsureOptions): 'installed' | 'started' | 'restarted' | 'ok' | 'failed' | 'skipped' {
  if (options.windows ?? isWindows) { (options.log ?? console.error)(manualDaemon); return 'skipped'; }
  const env = options.env ?? process.env;
  if (env.XPC_SERVICE_NAME !== 'ai.heya.daemon') return 'skipped';
  const { launchd, plist, home } = options;
  const want = options.render();
  let have = '';
  try { have = readFileSync(plist, 'utf8'); } catch {}
  if (have !== want) {
    mkdirSync(dirname(plist), { recursive: true });
    writeFileSync(plist, want, { mode: 0o644 });
    if (launchd.loaded(RELAY_LABEL)) launchd.bootout(RELAY_LABEL);
    return launchd.bootstrap(plist) && launchd.loaded(RELAY_LABEL) ? 'installed' : 'failed';
  }
  if (!launchd.loaded(RELAY_LABEL)) return launchd.bootstrap(plist) && launchd.loaded(RELAY_LABEL) ? 'installed' : 'failed';
  const state = readServiceState(home);
  if (!state || !(options.isRelay ?? isRelayProcess)(state.pid)) return launchd.kickstart(RELAY_LABEL, false) ? 'started' : 'failed';
  if (state.code !== (options.code ?? relayCode)()) return launchd.kickstart(RELAY_LABEL, true) ? 'restarted' : 'failed';
  return 'ok';
}
