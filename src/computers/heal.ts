import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localProgram } from '../platform/index.ts';
import { LAUNCHD_SAFE } from '../daemon/launchd-safe.ts';
import { namedPeer } from './machine.ts';
import { HOST } from '../seats/remote.ts';

// Another of the owner's Macs gone quiet: its heya may simply not be registered with launchd any more.
// On 11-26  example-mac-b's ai.heya.peer-daemon was booted out, its bootstrap refused, and it stayed
// off: KeepAlive restarts a process, never a job that is not loaded, and nothing on that Mac looks.
// This Mac notices the silence anyway (the computers list), so it asks over SSH, the way the registry
// already reaches that Mac (seats/remote.ts): bin/launchd-safe ensure-all, sent on stdin so nothing
// needs to be installed there. A job that is loaded, stopped on purpose (launchctl disable) or held
// off by a standby is left alone; only a daemon whose plist is there but not loaded is loaded again.
export const HEAL_AFTER_MS = 2 * 60_000;
export const HEAL_AGAIN_MS = 10 * 60_000;

type Row = { id: string; name: string; mode: string; lastOk?: number; lastHeard?: number };
type Ssh = { name: string; host: string; peer?: string };
export type Ensure = (host: string) => Promise<{ code: number | null; out: string }>;
export type HealDeps = { now: () => number; log: (line: string) => void; rows: () => readonly Row[]; ssh: () => readonly Ssh[]; ensure?: Ensure };

/** The SSH host of the registry entry that names this computer (machine.ts namedPeer), if any. */
export function healHost(rows: readonly Row[], ssh: readonly Ssh[], id: string): string | undefined {
  // Checked like `heya computer add` checks it: it lands on the ssh command line.
  const host = ssh.find(c => namedPeer(rows, ssh, c.name) === id)?.host;
  return host && HOST.test(host) ? host : undefined;
}

// <HEYA_HOME>/heal.json: Macs this one may reach over SSH only to load their heya again, not to send tasks
// (computers.json entries do both). The other Mac of a pair, whose own registry has no entry back:
// {"computers":[{"computer":"<its device id or name>","host":"<ssh host>"}]}. Unreadable: none.
export function healHosts(home: string): Ssh[] {
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(join(home, 'heal.json'), 'utf8')); } catch { return []; }
  const list = (parsed as { computers?: unknown })?.computers;
  return Array.isArray(list) ? list.flatMap(entry => {
    const { computer, host } = (entry ?? {}) as { computer?: unknown; host?: unknown };
    return typeof computer === 'string' && computer && typeof host === 'string' && HOST.test(host) ? [{ name: `heal:${computer}`, host, peer: computer }] : [];
  }) : [];
}

export const ensureOverSsh: Ensure = host => new Promise(resolve => {
  let script: string;
  try { script = readFileSync(LAUNCHD_SAFE, 'utf8'); } catch { resolve({ code: null, out: 'no-script' }); return; }
  const child = spawn(localProgram('/usr/bin/ssh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host, 'sh -s ensure-all'],
    { stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { out += chunk; });
  child.on('error', () => resolve({ code: null, out }));
  child.on('close', code => resolve({ code, out: out.trim().slice(0, 500) }));
  child.stdin.end(script);
});

export class RemoteHeal {
  private readonly deps: HealDeps;
  private readonly startedAt: number;
  private readonly tried = new Map<string, number>();
  private readonly running = new Set<string>();
  constructor(deps: HealDeps) { this.deps = deps; this.startedAt = deps.now(); }

  // Called on the computers tick (5 s); at most one SSH per quiet computer per HEAL_AGAIN_MS.
  check(): void {
    const now = this.deps.now();
    const rows = this.deps.rows();
    for (const row of rows) {
      if (row.mode !== 'peer') continue;
      // Quiet: neither a status pull nor a request signed by it for HEAL_AFTER_MS. Our own start counts as
      // hearing from it, so a Mac already off when we started is tried two minutes on, not never.
      const quiet = now - Math.max(row.lastOk ?? 0, row.lastHeard ?? 0, this.startedAt) >= HEAL_AFTER_MS;
      if (!quiet) { this.tried.delete(row.id); continue; }
      const last = this.tried.get(row.id);
      if (this.running.has(row.id) || (last !== undefined && now - last < HEAL_AGAIN_MS)) continue;
      const host = healHost(rows, this.deps.ssh(), row.id);
      if (!host) continue;
      this.tried.set(row.id, now);
      this.running.add(row.id);
      void (this.deps.ensure ?? ensureOverSsh)(host).then(({ code, out }) => {
        // ensure-all prints "<label> running|started|skipped:…|failed" per daemon; ssh itself exits 255.
        const result = code === 255 || code === null ? 'ssh-failed' : /\bfailed\b/.test(out) ? 'failed' : /\bstarted\b/.test(out) ? 'started'
          : /\bskipped:/.test(out) && !/\brunning\b/.test(out) ? 'skipped' : 'running';
        this.deps.log(JSON.stringify({ event: 'computer-heal', computer: row.id.slice(0, 8), host, result, ...(result === 'running' ? {} : { out }) }));
      }, () => {}).finally(() => this.running.delete(row.id));
    }
  }
}
