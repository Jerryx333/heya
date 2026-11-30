import { closeSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { aiwProgram } from '../agent/aiw-config.ts';
import type { Config } from '../config/index.ts';
import { dispatchPaths } from '../seats/runtime.ts';

// 今天的 App / peer 读同一本派单账本；内置运行时即使没有 app 配置也有固定状态目录。
export function todayAiwState(config: Pick<Config, 'plannedSeats' | 'aiwConfig'> & { app?: { aiwState?: string } }, home: string): string | undefined {
  return config.plannedSeats ? dispatchPaths(home).state
    : seatHealthSource(config.app?.aiwState, { aiwBin: aiwProgram(), aiwConfig: config.aiwConfig }).stateDir;
}

// aiw's local state says which seats refused to work recently. Read the same
// bounded tail as the App and the guard, but look at every task on this Mac:
// one seat failing for one task says the seat is in trouble for the next pick.
// 30 minutes after the last failure it may be tried again; one ok resets it.
const FAIL_WINDOW = 30 * 60_000;
const HISTORY = 86_400_000;
const TAIL = 256 * 1024;
// Kinds that did no work and say nothing bad about the seat itself.
const NEUTRAL = new Set(['ok', 'interrupted', 'locked']);

export type SeatHealth = {
  source: { kind: 'configured' | 'AIW_STATE' | 'aiwBin' | 'aiwConfig' | 'installation' | 'unavailable'; stateDir?: string };
  // seat (ledger `actual ?? seat`) -> reason said to the picker.
  seats: Map<string, string>;
  // provider (aiw table row's `provider`) -> reason for every seat of it.
  providers: Map<string, string>;
};
export type SeatHealthOptions = { host?: string; providerOf?: (seat: string) => string | undefined;
  aiwBin?: string; aiwConfig?: string };

// Resolve symlinks just as aiw's launcher does. A runtime table under HEYA_HOME
// is not an aiw installation: require its bin/aiw and public seats.json.
function installationState(path: string, binary: boolean): string | undefined {
  try {
    const file = realpathSync(path), root = binary ? dirname(dirname(file)) : dirname(file);
    if (binary && basename(dirname(file)) !== 'bin') return;
    if (!statSync(join(root, 'bin', 'aiw')).isFile() || !statSync(join(root, 'seats.json')).isFile()) return;
    const state = join(root, 'state');
    return statSync(state).isDirectory() ? state : undefined;
  } catch { return undefined; }
}
export function seatHealthSource(stateDir: string | undefined, options: SeatHealthOptions = {}): SeatHealth['source'] {
  if (stateDir) return { kind: 'configured', stateDir };
  if (process.env.AIW_STATE !== undefined) return { kind: 'AIW_STATE', stateDir: process.env.AIW_STATE };
  if (options.aiwBin) {
    const state = installationState(options.aiwBin, true);
    if (state) return { kind: 'aiwBin', stateDir: state };
  }
  if (options.aiwConfig) {
    const state = installationState(options.aiwConfig, false);
    if (state) return { kind: 'aiwConfig', stateDir: state };
  }
  // An explicitly selected but unresolved program must not read another install.
  if (!options.aiwBin) {
    const program = aiwProgram(), state = program && installationState(program, true);
    if (state) return { kind: 'installation', stateDir: state };
  }
  return { kind: 'unavailable' };
}

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
// Local wall clock for the reason, e.g. 「跳过到 21:40」.
const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};
function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
}
function readTail(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size, length = Math.min(size, TAIL), buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString('utf8');
    // Drop a partial first line.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; } finally { if (fd !== undefined) closeSync(fd); }
}

type Run = { at: number; kind: string; failed: boolean; seq: number };
export function seatHealth(stateDir: string | undefined, now: number, options: SeatHealthOptions = {}): SeatHealth {
  const seats = new Map<string, string>(), providers = new Map<string, string>();
  const source = seatHealthSource(stateDir, options);
  stateDir = source.stateDir;
  if (!stateDir) return { seats, providers, source };
  const host = options.host ?? hostname(), providerOf = options.providerOf ?? (() => undefined);
  let seq = 0;
  // breaker.json: name -> { reason, until (seconds) }. Invalid/missing until is
  // treated as still open, like the App does; an expired one is gone.
  for (const [name, entry] of Object.entries(object(readJson(join(stateDir, 'breaker.json'))) ?? {})) {
    const row = object(entry);
    const until = typeof row?.until === 'number' && Number.isFinite(row.until) && row.until > 0 ? row.until * 1000 : null;
    if (until !== null && until <= now) continue;
    const reason = typeof row?.reason === 'string' && row.reason.trim() ? `（${row.reason.trim().slice(0, 40)}）` : '';
    seats.set(name, `aiw 熔断中${reason}${until === null ? '' : `，跳过到 ${clock(until)}`}`);
  }
  const runs = new Map<string, Run[]>();
  for (const line of readTail(join(stateDir, 'seat-ledger.jsonl')).split('\n')) {
    let row: Record<string, unknown> | undefined;
    try { row = object(JSON.parse(line)); } catch { continue; }
    if (!row || row.host !== undefined && row.host !== host) continue;
    const seat = typeof row.actual === 'string' ? row.actual : row.seat, kind = row.kind;
    const at = typeof row.ts === 'string' ? Date.parse(row.ts) : NaN;
    if (typeof seat !== 'string' || typeof kind !== 'string' || !Number.isFinite(at) || at > now || at < now - HISTORY) continue;
    // A non-neutral kind means it did not do the work; a non-zero rc says so even when the kind looks neutral.
    const failed = !NEUTRAL.has(kind) || typeof row.rc === 'number' && row.rc !== 0;
    const list = runs.get(seat) ?? [];
    list.push({ at, kind, failed, seq: seq++ });
    runs.set(seat, list);
  }
  for (const [seat, list] of runs) {
    list.sort((a, b) => a.at - b.at || a.seq - b.seq);
    let count = 0, at = 0, kind = '';
    for (let i = list.length - 1; i >= 0; i--) {
      if (!list[i]!.failed) break;
      count++;
      if (!at) { at = list[i]!.at; kind = list[i]!.kind; }
    }
    if (!count || count < 2 || now - at > FAIL_WINDOW || seats.has(seat)) continue;
    seats.set(seat, `最近连续 ${count} 次没开工（${kind}），跳过到 ${clock(at + FAIL_WINDOW)}`);
  }
  // Several seats of one provider failing together is the provider, not the
  // seats. Merge every seat's runs into one source-wide timeline: a successful
  // run after the last failure means the source worked, and only failures after
  // the latest ok count. Still require two distinct seats and three failures.
  const byProvider = new Map<string, { seat: string; run: Run }[]>();
  for (const [seat, list] of runs) {
    const provider = providerOf(seat);
    if (!provider) continue;
    const series = byProvider.get(provider) ?? [];
    for (const run of list) series.push({ seat, run });
    byProvider.set(provider, series);
  }
  for (const [provider, series] of byProvider) {
    series.sort((a, b) => a.run.at - b.run.at || a.run.seq - b.run.seq);
    let lastOk = -1;
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i]!.run.kind === 'ok' && !series[i]!.run.failed) { lastOk = i; break; }
    }
    const failures = series.slice(lastOk + 1).filter(item => item.run.failed);
    if (failures.length < 3 || new Set(failures.map(item => item.seat)).size < 2) continue;
    const last = failures[failures.length - 1]!.run;
    if (now - last.at > FAIL_WINDOW) continue;
    providers.set(provider, `来源 ${provider} 最近连续 ${failures.length} 次没开工（${last.kind}），跳过到 ${clock(last.at + FAIL_WINDOW)}`);
  }
  return { seats, providers, source };
}
