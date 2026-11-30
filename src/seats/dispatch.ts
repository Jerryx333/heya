// The owner's dispatch switch (docs/design.md「Heya Mac 座位页」): the same as
// `aiw off` / `aiw on` in a terminal. aiw keeps it in `<state>/dispatch.json`,
// which its hook reads before every message of the sessions on this Mac; heya
// writes the file the way aiw's dispatch.py does, and removes it to turn
// dispatch back on.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync, constants } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';

// midnight: the next local midnight (aiw off's default); forever: until turned on.
export const DISPATCH_SPANS = ['midnight', '2h', 'forever'] as const;
export type DispatchSpan = typeof DISPATCH_SPANS[number];
export type DispatchSwitchDeps = { stateDir: string; home: string; now: number; by: 'app' };

// When dispatch comes back on by itself, in ms; null for never.
export function dispatchUntil(span: DispatchSpan, now: number): number | null {
  if (span === 'forever') return null;
  if (span === '2h') return now + 2 * 3600_000;
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime();
}

// Whether dispatch is off now, read the way aiw's dispatch.py is_off does: a file
// that cannot be read, is not a small regular file, or has run out counts as on.
// until: ms, or null until turned back on.
export function readDispatch(stateDir: string | undefined, now: number): { off: boolean; until: number | null } {
  const on = { off: false, until: null };
  if (!stateDir) return on;
  let fd: number | undefined;
  try {
    fd = openSync(join(stateDir, 'dispatch.json'), constants.O_RDONLY | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 4096) return on;
    const buffer = Buffer.alloc(4097);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    if (size > 4096) return on;
    const data: unknown = JSON.parse(buffer.subarray(0, size).toString('utf8'));
    if (!data || typeof data !== 'object' || (data as { off?: unknown }).off !== true) return on;
    const until = (data as { until?: unknown }).until;
    if (until === null) return { off: true, until: null };
    if (typeof until !== 'number' || !Number.isFinite(until) || until * 1000 <= now) return on;
    return { off: true, until: until * 1000 };
  } catch { return on; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function switchDispatch(off: boolean, span: DispatchSpan | undefined, deps: DispatchSwitchDeps): { off: boolean; until: number | null } {
  const path = join(deps.stateDir, 'dispatch.json');
  let until: number | null = null;
  if (off) {
    until = dispatchUntil(span ?? 'midnight', deps.now);
    // dispatch.py:93 writes seconds since the epoch.
    const record = { off: true, until: until === null ? null : until / 1000, since: deps.now / 1000, host: hostname() };
    atomicWritePrivate(path, `${JSON.stringify(record)}\n`);
  } else rmSync(path, { force: true });
  const dir = join(deps.home, 'logs');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, 'seats.log'), `${JSON.stringify({ at: new Date(deps.now).toISOString(), dispatch: off ? 'off' : 'on', until: until === null ? null : new Date(until).toISOString(), by: deps.by })}\n`, { mode: 0o600 });
  } catch { /* The switch itself is done; the daemon log has the App's line too. */ }
  return { off, until };
}
