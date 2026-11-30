import { isWindows, localProcesses } from '../platform/index.ts';
// Who dials the Heya relay (docs/design/relay-service.md): whoever holds
// $HEYA_HOME/relay.lock. The relay service (ai.heya.relay) normally; the daemon
// when no relay service runs (tests, a manual `heya daemon`, the standby Mac).
// One holder per HEYA_HOME, so one host link per Mac.
import { windowsProcess } from '../platform/processes.ts';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { acquireLock, lockHeld } from '../daemon/lock.ts';
import { atomicWritePrivate } from '../store/atomic.ts';

export type RelayOwner = { release(): void };

/** Without waiting: acquireLock retries a held guard for a second, which would hold up the daemon's start. */
export function takeRelay(home: string): RelayOwner | undefined {
  const path = join(home, 'relay.lock');
  try {
    if (lockHeld(path)) return undefined;
    const release = acquireLock(path);
    return { release };
  } catch { return undefined; }
}

/** The relay service: the daemon may hold it (it dialled before the service was installed); it lets go at its next restart. */
export async function waitForRelay(home: string, signal: AbortSignal, everyMs = 500): Promise<RelayOwner | undefined> {
  for (;;) {
    if (signal.aborted) return undefined;
    const owner = takeRelay(home);
    if (owner) return owner;
    await new Promise<void>(done => { const timer = setTimeout(done, everyMs); signal.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true }); });
  }
}

// $HEYA_HOME/relay-service.json: written by the relay service, read by the daemon (to
// restart it when its code changed) and by people looking. Not a lock.
export type RelayLinkState = { node: string; state: string };
export type RelayServiceState = { pid: number; startedAt: number; code: string; holding: boolean; links: RelayLinkState[] };

export const statePath = (home: string) => join(home, 'relay-service.json');

export function writeServiceState(home: string, state: RelayServiceState): void {
  try { atomicWritePrivate(statePath(home), `${JSON.stringify(state)}\n`); } catch { /* status only */ }
}

export function readServiceState(home: string): RelayServiceState | undefined {
  try {
    const value = JSON.parse(readFileSync(statePath(home), 'utf8')) as Partial<RelayServiceState>;
    if (typeof value.pid !== 'number' || typeof value.code !== 'string') return undefined;
    return value as RelayServiceState;
  } catch { return undefined; }
}

export function alive(pid: number): boolean {
  return localProcesses.alive(pid);
}

/** That pid is `heya relay`, not another process that got a dead service's pid (codex-sol). */
export function isRelayProcess(pid: number): boolean {
  if (isWindows) return /\bcli\.ts["']? relay\s*$/.test(windowsProcess(pid)?.command ?? '');
  if (!Number.isInteger(pid) || pid <= 0 || !alive(pid)) return false;
  const ps = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  return ps.status === 0 && /\bcli\.ts relay\s*$/.test(ps.stdout.trim());
}

// The code the relay service runs: every file its entry loads, not counting `import type`.
// The daemon restarts the service only when this changes, so a change to the rest of heya
// leaves the phone's session alone. The same closure is checked by scripts/relay-boundary.ts.
// The friend engine ships bytecode and no source (scripts/engine-bytecode.ts): it carries
// relay-code.json, worked out from the source when it was built.
export const ROOT = resolve(import.meta.dirname, '..', '..');
export const RELAY_ENTRY = 'src/relay/service.ts';

export function relayCode(root = ROOT): string {
  const built = join(root, 'relay-code.json');
  if (existsSync(built)) {
    try { const code = (JSON.parse(readFileSync(built, 'utf8')) as { code?: unknown }).code; if (typeof code === 'string') return code; } catch {}
  }
  return relayClosure(root).code;
}

const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'(\.{1,2}\/[^']+\.ts)'/gm;

export function relayClosure(root = ROOT, entry = RELAY_ENTRY): { code: string; files: string[] } {
  const seen = new Set<string>(), queue = [resolve(root, entry)];
  const hash = createHash('sha256');
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    // `import { type A, b }` still loads the file; only `import type` does not.
    for (const match of text.matchAll(IMPORT)) queue.push(resolve(dirname(file), match[1]!));
  }
  const files = [...seen].map(file => relative(root, file)).sort();
  for (const file of files) hash.update(`${file}\0${readFileSync(join(root, file))}\0`);
  return { code: hash.digest('hex').slice(0, 16), files };
}
