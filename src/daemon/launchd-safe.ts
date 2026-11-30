import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { macProgram } from '../platform/index.ts';

// bin/launchd-safe: the one place heya's LaunchAgents are booted out and bootstrapped.
// It waits until a job booted out is gone, retries a bootstrap launchd refuses while the old
// one winds down ("5: Input/output error"), checks the job took, and puts the old plist back
// when a new one will not load. Shell, not TS: launchd scripts and `ssh <host> sh -s` run it too.
export const LAUNCHD_SAFE = fileURLToPath(new URL('../../bin/launchd-safe', import.meta.url));

export type LaunchdSafeResult = { ok: boolean; out: string; err: string };

// Each wait in the script is 20 s at most; reload's worst case (unload, load, put back) stays well inside this.
export function launchdSafe(args: string[], timeout = 150_000): LaunchdSafeResult {
  const result = spawnSync(macProgram('/bin/sh'), [LAUNCHD_SAFE, ...args], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] });
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: (result.stderr ?? '').trim() };
}
