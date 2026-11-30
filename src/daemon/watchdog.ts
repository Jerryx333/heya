// The daemon's liveness watchdog: a worker thread watches a heartbeat the
// main thread stores in shared memory. A main thread stuck in native code runs no
// timers, so only another thread can notice. After `timeoutMs` without a beat the
// worker writes a marker and SIGKILLs the process; launchd's KeepAlive
// (SuccessfulExit=false) starts it again. The next start turns that marker into
// one local alert for the owner.
//
// It counts only once the daemon has opened its store (`armed`): opening may migrate
// a large database in one synchronous call, and killing that would roll it back and
// meet it again on every restart.
import { Worker } from 'node:worker_threads';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enqueueLocalAlert, type LocalAlertResult } from '../store/local-alerts.ts';
import type { Store } from '../store/index.ts';

// The LaunchAgent reads the running process's mode, so a config change does not
// require reinstalling the watchdog plist.
export function publishWatchdogMode(home: string, hook: boolean): void {
  try {
    writeFileSync(join(home, 'watchdog.mode'), `${process.pid} ${hook ? 'hook' : 'process'}\n`, { mode: 0o600 });
  } catch { console.error('daemon: 无法更新 watchdog 状态'); }
}

export const WATCHDOG_MARKER = 'daemon-watchdog.json';
// Long normal synchronous work in the daemon (the comments in request-archive.ts
// measured a 21 MB VACUUM at about 0.1 s and 1773 archived rows at 0.4 s on
// 2026-11-08; the daily VACUUM INTO copies are the same order) stays far under
// this. 120 s leaves about three hundred times the measured worst case and still
// notices the 2026-11-17 kind of stall within two minutes.
export const DEFAULT_WATCHDOG_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;

export type WatchdogMarker = { at: number; stalledMs: number; pid: number };

// `HEYA_WATCHDOG=off` (also 0/false/no) turns the watchdog off;
// `HEYA_WATCHDOG_TIMEOUT_MS` changes the limit. A value below 1 s is a typo and
// keeps the default rather than making every normal pause kill the daemon.
export function watchdogSettings(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; timeoutMs: number } {
  const off = (env.HEYA_WATCHDOG ?? '').trim().toLowerCase();
  const raw = Number(env.HEYA_WATCHDOG_TIMEOUT_MS);
  const timeoutMs = Number.isInteger(raw) && raw >= MIN_TIMEOUT_MS ? raw : DEFAULT_WATCHDOG_TIMEOUT_MS;
  return { enabled: !['off', '0', 'false', 'no'].includes(off), timeoutMs };
}

export type Watchdog = { beat(): void; arm(): void; stop(): void };
const NO_WATCHDOG: Watchdog = { beat: () => {}, arm: () => {}, stop: () => {} };
// The one this process started, so the daemon can arm it without it being passed down.
let current: Watchdog = NO_WATCHDOG;

// The worker is a string, not another.ts file: the engine build bundles only what
// esbuild can follow from the entry points and then removes src/ (scripts/engine-bytecode.ts),
// so `new Worker(new URL('./watchdog-worker.ts', import.meta.url))` would be a dead
// path there. `eval: true` runs the worker as CommonJS, where require is available.
const WORKER_SOURCE = String.raw`
'use strict';
const { workerData } = require('node:worker_threads');
const { mkdirSync, renameSync, rmSync, writeSync, writeFileSync } = require('node:fs');
const { dirname } = require('node:path');
const settings = workerData;
const beats = new BigInt64Array(settings.signal);
let lastTick = Date.now();
// Time the worker itself did not run (a sleeping Mac), not time the main thread
// went without a heartbeat. Subtracting it keeps wake-from-sleep from killing.
let suspendedMs = 0;
// The heartbeat the worker saw last. A fresh one ends the current suspended
// interval: its duration must not be carried into later stalls.
let lastSeen = Number(Atomics.load(beats, 0));
let stopped = false;
let timer;
function say(line) {
  // A write to fd 2 is synchronous: the line reaches the log before SIGKILL.
  try { writeSync(2, line + '\n'); } catch {}
}
function writeMarker(stalledMs) {
  const temporary = settings.markerPath + '.' + process.pid + '.tmp';
  try {
    mkdirSync(dirname(settings.markerPath), { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify({ at: Date.now(), stalledMs: Math.round(stalledMs), pid: process.pid }), { mode: 0o600 });
    renameSync(temporary, settings.markerPath);
  } catch {
    try { rmSync(temporary, { force: true }); } catch {}
    say('daemon: watchdog: could not write its restart marker');
  }
}
function check() {
  if (stopped) return;
  const now = Date.now();
  const gap = now - lastTick;
  lastTick = now;
  if (Atomics.load(beats, 1) === 0n) return; // not armed yet: startup may migrate for long
  if (gap > settings.suspendGapMs) suspendedMs += gap;
  const heartbeat = Number(Atomics.load(beats, 0));
  if (heartbeat !== lastSeen) { lastSeen = heartbeat; suspendedMs = 0; }
  const stalledMs = now - heartbeat - suspendedMs;
  if (stalledMs < settings.timeoutMs) return;
  stopped = true;
  clearInterval(timer);
  writeMarker(stalledMs);
  say('daemon: watchdog: main thread stuck for ' + (stalledMs / 1000).toFixed(1) + ' s without a heartbeat; killing the process so it is restarted');
  // SIGKILL, not SIGTERM: the main thread is stuck in native code, so its signal
  // handler and graceful shutdown cannot run. launchd restarts an unsuccessful exit.
  process.kill(process.pid, 'SIGKILL');
}
timer = setInterval(check, settings.checkMs);
`;

export type WatchdogOptions = {
  timeoutMs?: number;
  checkMs?: number;
  enabled?: boolean;
  markerPath?: string;
  // false: watch only after arm() (the daemon arms once its store is open).
  armed?: boolean;
};

export function watchdogPath(home: string): string { return join(home, WATCHDOG_MARKER); }

export function startWatchdog(home: string, options: WatchdogOptions = {}): Watchdog {
  const settings = watchdogSettings();
  const timeoutMs = options.timeoutMs ?? settings.timeoutMs;
  if (!(options.enabled ?? settings.enabled)) return NO_WATCHDOG;
  const checkMs = options.checkMs ?? Math.max(25, Math.min(5_000, Math.floor(timeoutMs / 4)));
  const heartbeatMs = Math.max(100, Math.min(1_000, Math.floor(timeoutMs / 4)));
  // The worker's own timer not running (a sleeping Mac) is not the main thread
  // stalling: a gap in its ticks this long is subtracted from the staleness.
  const suspendGapMs = Math.max(1_000, checkMs * 3);
  const signal = new SharedArrayBuffer(16); // [0] the last heartbeat (ms), [1] armed
  const beats = new BigInt64Array(signal);
  const beat = () => { Atomics.store(beats, 0, BigInt(Date.now())); };
  beat();
  const arm = () => { beat(); Atomics.store(beats, 1, 1n); };
  if (options.armed ?? true) arm();
  let worker: Worker;
  try {
    worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { signal, markerPath: options.markerPath ?? watchdogPath(home), timeoutMs, checkMs, suspendGapMs },
    });
  } catch (error) {
    console.error(`daemon: watchdog: could not start (${error instanceof Error ? error.message : 'error'}); running without it`);
    return NO_WATCHDOG;
  }
  // Neither the worker nor the heartbeat holds the process open on its own: the
  // daemon's other work does, and shutdown ends without waiting for them.
  worker.unref();
  worker.on('error', error => console.error(`daemon: watchdog stopped (${error instanceof Error ? error.message : 'error'}); running without it`));
  const timer = setInterval(beat, heartbeatMs);
  timer.unref();
  current = { beat, arm, stop: () => { clearInterval(timer); void worker.terminate(); current = NO_WATCHDOG; } };
  return current;
}

// A marker a killed daemon left. A half-written or foreign file is removed and
// ignored: it must never keep the daemon from starting.
export function readWatchdogMarker(home: string): WatchdogMarker | undefined {
  let text: string;
  try { text = readFileSync(watchdogPath(home), 'utf8'); } catch { return undefined; }
  try {
    const value = JSON.parse(text) as Partial<WatchdogMarker>;
    if (typeof value.at === 'number' && Number.isFinite(value.at)
      && typeof value.stalledMs === 'number' && Number.isFinite(value.stalledMs) && value.stalledMs > 0
      && typeof value.pid === 'number') return { at: value.at, stalledMs: value.stalledMs, pid: value.pid };
  } catch { /* Removed below. */ }
  clearWatchdogMarker(home);
  return undefined;
}

export function clearWatchdogMarker(home: string): void {
  try { rmSync(watchdogPath(home), { force: true }); } catch { /* Next start tries again. */ }
}

// Called by daemon() once its store is open: arms the watchdog (see the top), and
// reads the marker a killed daemon left: one alert in
// the owner's usual place, then the marker goes. The key is per kill, so a second
// stall later that day still tells the owner (a fixed key would stand deduped for
// a day); retrying the same marker stays deduped on that key.
export function armWatchdogAfterStart(store: Store, home: string, outlet: string, now = Date.now()): LocalAlertResult | undefined {
  current.arm(); // the store is open: from here a silent main thread is a stuck one
  const marker = readWatchdogMarker(home);
  if (!marker) return undefined;
  const seconds = Math.max(1, Math.ceil(marker.stalledMs / 1_000));
  const result = enqueueLocalAlert(store, {
    key: `heya-watchdog-${Math.floor(marker.at / 1_000)}`,
    title: 'Heya 后台卡住，已自动重启',
    body: `Heya 后台卡住了 ${seconds} 秒，已自动重启。`,
    outlet,
  }, now);
  // Told, or already told: the marker goes. Held back by the hourly limit: it stays for the next start.
  if (result.status !== 'rate-limited') clearWatchdogMarker(home);
  return result;
}
