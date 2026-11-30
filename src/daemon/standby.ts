import { isWindows, manualDaemon, localProgram } from '../platform/index.ts';
import { launchdSafe } from './launchd-safe.ts';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

// Cold standby (an owner's standby script, `heya-standby`): while another Mac has taken over, this
// one must not come back up on its own after a power cut, or two daemons
// would answer the same Discord bot and the records would fork. Only the
// primary has $HEYA_HOME/standby.json; the sync leaves it out. It works both ways:
// the standby, while it runs heya, has one pointing back. `unless` is a file in
// this Mac's home that says this Mac took heya back while the other one was down,
// so the other's stale marker no longer counts.
// `start`: LaunchAgents to load from ~/.heya-standby/launchd while stepping aside
// (Heya's tunnel to the Mac that runs heya); `stop`: ones to unload.
export interface Standby { host: string; marker: string; stop?: string[]; start?: string[]; unless?: string }

export function readStandby(heyaHome: string): Standby | undefined {
  const file = join(heyaHome, 'standby.json');
  if (!existsSync(file)) return undefined;
  const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<Standby>;
  if (typeof value.host !== 'string' || !/^[\w.-]+$/.test(value.host)) throw new Error('standby.json: host 不对');
  if (typeof value.marker !== 'string' || !/^[\w./-]+$/.test(value.marker)) throw new Error('standby.json: marker 不对');
  const labels = (list: unknown) => Array.isArray(list) ? list.filter((label): label is string => typeof label === 'string' && /^[\w.-]+$/.test(label)) : [];
  const stop = labels(value.stop), start = labels(value.start);
  if (value.unless !== undefined && (typeof value.unless !== 'string' || !/^[\w./-]+$/.test(value.unless))) throw new Error('standby.json: unless 不对');
  return { host: value.host, marker: value.marker, stop, ...(start.length ? { start } : {}), ...(value.unless === undefined ? {} : { unless: value.unless }) };
}

/** True only when the standby answers and holds the marker; unreachable means start as usual. */
export function standbyHolds(standby: Standby, run = spawnSync): boolean {
  const probe = run(localProgram('/usr/bin/ssh'), probeArgs(standby), { stdio: 'ignore', timeout: 15_000 });
  return probe.status === 0;
}

// A restart: the daemon stopped cleanly a moment ago. Waiting for the ssh probe
// (about a second) held up every restart, the relay link and the App's port with it; so
// then the daemon starts at once and asks the standby in the background, and steps aside
// as before if the standby holds the marker (a takeover --force while this one ran). A
// crash, a cold boot or a stop longer ago asks first, as before. The stamp is read once.
const STOPPED = 'daemon-stopped-at';
export const RECENT_STOP_MS = 20_000;
export function markCleanStop(heyaHome: string, now = Date.now()): void {
  if (isWindows) return;
  try { writeFileSync(join(heyaHome, STOPPED), String(now), { mode: 0o600 }); } catch { /* Then the next start asks the standby first. */ }
}
function stoppedJustNow(heyaHome: string, now: number): boolean {
  const file = join(heyaHome, STOPPED);
  let at = NaN;
  try { at = Number(readFileSync(file, 'utf8')); unlinkSync(file); } catch { return false; }
  return Number.isFinite(at) && now >= at && now - at < RECENT_STOP_MS;
}

export type Spawn = (command: string, args: string[], options: { stdio: 'ignore'; timeout: number }) => { on(event: 'exit', listener: (code: number | null) => void): unknown; on(event: 'error', listener: () => void): unknown };

// Undefined when the start must ask first (yieldToStandby); else whether this one must step aside.
export function standbyAfterRestart(heyaHome: string, log = console.error, home = homedir(), now = Date.now(), run: Spawn = spawn, self?: string): Promise<boolean> | undefined {
  if (isWindows) return undefined;
  if (!stoppedJustNow(heyaHome, now)) return undefined;
  return standbyAsk(heyaHome, log, home, run, self);
}

// Asks the standby without blocking; holding the marker, steps aside as at the start.
// Undefined when standby.json cannot be read. The relay service asks this when the
// relay says another host took over (docs/design/relay-service.md).
// self: the caller's own LaunchAgent, left out of `stop` (booting yourself out blocks until launchd kills you).
export function standbyAsk(heyaHome: string, log: (line: string) => void = console.error, home = homedir(), run: Spawn = spawn, self?: string): Promise<boolean> | undefined {
  if (isWindows) { log(manualDaemon); return undefined; }
  let standby: Standby | undefined;
  try { standby = readStandby(heyaHome); } catch { return undefined; }
  if (!standby || (standby.unless && existsSync(join(home, standby.unless)))) return Promise.resolve(false);
  const holds = standby;
  return new Promise<boolean>(resolve => {
    const child = run(localProgram('/usr/bin/ssh'), probeArgs(holds), { stdio: 'ignore', timeout: 15_000 });
    child.on('error', () => resolve(false));
    child.on('exit', code => resolve(code === 0));
  }).then(yes => { if (yes) stepAside(holds, heyaHome, log, home, self); return yes; });
}

const probeArgs = (standby: Standby) => ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', standby.host, `test -e ${standby.marker}`];

export function yieldToStandby(heyaHome: string, log = console.error, home = homedir(), self?: string): boolean {
  if (isWindows) { log(manualDaemon); return false; }
  const standby = readStandby(heyaHome);
  if (!standby || (standby.unless && existsSync(join(home, standby.unless))) || !standbyHolds(standby)) return false;
  stepAside(standby, heyaHome, log, home, self);
  return true;
}

export function clearStandbyYield(heyaHome: string, log = console.error): void {
  if (isWindows) return;
  try { unlinkSync(join(heyaHome, 'standby.yielded')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log('[standby] 无法清除让位状态');
  }
}

function stepAside(standby: Standby, heyaHome: string, log: (line: string) => void, home: string, self?: string): void {
  log(`[standby] ${standby.host} 正在接管 heya（${standby.marker} 在），这台不启动；交还后再起`);
  try { writeFileSync(join(heyaHome, 'standby.yielded'), '', { mode: 0o600 }); }
  catch { log('[standby] 无法记录让位状态'); }
  // Through bin/launchd-safe: one booted out here is gone before a start below may need its port.
  for (const label of (standby.stop ?? []).filter(label => label !== self)) launchdSafe(['unload', label]);
  for (const label of standby.start ?? []) {
    const plist = join(home, '.heya-standby', 'launchd', `${label}.plist`);
    if (existsSync(plist) && !launchdSafe(['ensure', label, plist]).ok) log(`[standby] ${label} 装不上（${plist}）`);
  }
}
