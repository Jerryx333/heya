import { localProgram } from '../platform/index.ts';
import { say } from '../l10n/index.ts';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { atomicWritePrivate } from '../store/atomic.ts';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { readRegistry } from '../seats/remote.ts';
import { redact } from '../security/redact.ts';

// The owner's tool family: `use` (use-family) on this Mac and on each
// computer in computers.json, once a day. Only `use status --json` and `use upgrade
// --check --json`: nothing is upgraded, that waits for the owner. The result is kept in
// $HEYA_HOME/toolkit.json for the App's Toolkit page (GET /api/toolkit); a tool that has
// a newer version gets one Bark per new version.
export type ToolState = 'current' | 'behind' | 'pinned' | 'manual' | 'failed' | 'unknown';
// A fork repository use-family merges from upstream (~/.config/use-family/forks).
export type ForkCell = { state: ToolState; behind?: number; latest?: string; note?: string };
// version: what the machine has (null when the tool does not report it);
// latest: the version an upgrade would bring; pinned: the owner's note for a tool held
// at their own build, which never follows upstream.
export type ToolCell = { version: string | null; state: ToolState; latest?: string; pinned?: string; note?: string; fork?: ForkCell };
export type ToolkitError = 'unreachable' | 'no-use' | 'failed';
// checkedAt: when this machine last answered; triedAt and error: the last try did not.
export type ToolkitMachine = { name: string; checkedAt: number | null; manager?: string; triedAt?: number; error?: ToolkitError };
export type ToolkitRow = { name: string; cells: Record<string, ToolCell> };
// alerted: the upgrades the owner has had a Bark for, so each is told once.
export type Toolkit = { checkedAt: number; machines: ToolkitMachine[]; tools: ToolkitRow[]; alerted?: string[] };

export type UseRun = (machine: { name: string; host?: string }, args: readonly string[]) => Promise<{ code: number | null; stdout: string }>;
export type ToolkitMachines = { name: string; host?: string }[];

const file = (home: string) => join(home, 'toolkit.json');
export function readToolkit(home: string): Toolkit | undefined {
  try {
    const value = JSON.parse(readFileSync(file(home), 'utf8')) as Toolkit;
    return value && typeof value.checkedAt === 'number' && Array.isArray(value.machines) && Array.isArray(value.tools) ? value : undefined;
  } catch { return undefined; }
}
function writeToolkit(home: string, toolkit: Toolkit): void {
  const path = file(home);
  atomicWritePrivate(path, JSON.stringify(toolkit, null, 2) + '\n');
}

const HOST = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
// This Mac by the name the other Macs reach it by (`heya computer sessions` records it),
// else its host name; then every registered computer with a usable SSH host.
export function toolkitMachines(home: string): ToolkitMachines {
  const computers = readRegistry(home).computers.filter(c => HOST.test(c.host));
  const here = computers.find(c => c.sessions?.back)?.sessions?.back ?? hostname().replace(/\.local$/, '');
  return [{ name: here }, ...computers.filter(c => c.name !== here).map(c => ({ name: c.name, host: c.host }))];
}

// use lives in ~/.local/bin, which launchd's PATH and a non-login SSH shell leave out; and
// `use status` finds each CLI on PATH, so here the places they are installed come too
// (chrome-use is in /usr/local/bin, which launchd's PATH also lacks,  first run).
// The arguments are ours and fixed: nothing from a file or the network reaches the shell.
export function localPath(home: string | undefined, path: string | undefined): string {
  const parts = [`${home}/.local/bin`, '/usr/local/bin', '/opt/homebrew/bin', ...(path ?? '/usr/bin:/bin').split(':')].filter(Boolean);
  return [...new Set(parts)].join(':');
}
export const runUse: UseRun = (machine, args) => new Promise(resolve => {
  const [command, argv] = machine.host
    ? [localProgram('/usr/bin/ssh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', machine.host, `PATH="$HOME/.local/bin:$PATH" use ${args.join(' ')}`]]
    : ['use', [...args]];
  execFile(command, argv, { env: { ...process.env, PATH: localPath(process.env.HOME, process.env.PATH) },
    timeout: 300_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
    // A missing `use` here is ENOENT; a timeout or signal has no exit code.
    const raw = (error as { code?: unknown } | null)?.code;
    const code = !error ? 0 : typeof raw === 'number' ? raw : raw === 'ENOENT' ? 127 : 1;
    resolve({ code, stdout: stdout ?? '' });
  }).stdin?.end();
});

type Item = { name?: unknown; channel?: unknown; status?: unknown; before?: unknown; after?: unknown; target?: unknown; behind?: unknown; reason?: unknown };
const text = (value: unknown, max = 200) => typeof value === 'string' && value.trim() ? Array.from(value.trim()).slice(0, max).join('') : undefined;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function json(stdout: string): Record<string, unknown> | undefined {
  try { const value = JSON.parse(stdout) as unknown; return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined; } catch { return undefined; }
}
function state(status: unknown): ToolState {
  switch (status) {
    case 'current': case 'updated': return 'current';
    case 'available': return 'behind';
    case 'pinned': return 'pinned';
    case 'manual': case 'owner-managed': return 'manual';
    case 'failed': return 'failed';
    default: return 'unknown';
  }
}

// One machine's cells from what the two commands printed. Tools are the manager, the
// CLIs and apps; skills and plugins are left out. A fork joins the tool of its name.
export function toolCells(status: Record<string, unknown>, check: Record<string, unknown> | undefined): { manager?: string; cells: Record<string, ToolCell> } {
  const cells: Record<string, ToolCell> = {};
  const pinned = status.pinned && typeof status.pinned === 'object' ? status.pinned as Record<string, unknown> : {};
  const manager = text(status.version, 40);
  cells.use = { version: manager ?? null, state: 'unknown' };
  for (const cli of Array.isArray(status.clis) ? status.clis as { name?: unknown; version?: unknown }[] : []) {
    if (typeof cli?.name !== 'string' || !NAME.test(cli.name)) continue;
    cells[cli.name] = { version: text(cli.version, 40) ?? null, state: 'unknown' };
  }
  const items = check && Array.isArray(check.items) ? check.items as Item[] : [];
  for (const item of items) {
    if (typeof item?.name !== 'string' || !NAME.test(item.name)) continue;
    const name = item.channel === 'manager' ? 'use' : item.name, note = text(item.reason);
    if (item.channel === 'fork') {
      const fork: ForkCell = { state: state(item.status), ...(typeof item.behind === 'number' ? { behind: item.behind } : {}),
        ...(text(item.after, 40) && item.status === 'available' ? { latest: text(item.after, 40)! } : {}), ...(note ? { note } : {}) };
      cells[name] = { ...(cells[name] ?? { version: text(item.before, 40) ?? null, state: fork.state }), fork };
    } else if (item.channel === 'manager' || item.channel === 'cli' || item.channel === 'app') {
      const cell = cells[name] ?? { version: text(item.before, 40) ?? null, state: 'unknown' as ToolState };
      const latest = text(item.target, 40);
      cells[name] = { ...cell, state: state(item.status), ...(latest ? { latest } : {}), ...(note ? { note } : {}) };
    }
  }
  for (const [name, reason] of Object.entries(pinned))
    if (cells[name]) cells[name] = { ...cells[name]!, state: 'pinned', pinned: text(reason) ?? 'pinned' };
  return { ...(manager ? { manager } : {}), cells };
}

// Each machine at once; one that fails keeps the cells it had last time, with the error.
export async function checkToolkit(machines: ToolkitMachines, run: UseRun, previous: Toolkit | undefined, now: () => number): Promise<Toolkit> {
  const results = await Promise.all(machines.map(async machine => {
    const status = await run(machine, ['status', '--json']);
    const parsed = status.code === 0 ? json(status.stdout) : undefined;
    if (!parsed) return { machine, error: (machine.host && status.code === 255 ? 'unreachable' : status.code === 127 ? 'no-use' : 'failed') as ToolkitError };
    // --check exits non-zero when any item is not fine; what it printed still counts.
    const check = json((await run(machine, ['upgrade', '--check', '--json'])).stdout);
    return { machine, ...toolCells(parsed, check), checked: check !== undefined };
  }));
  const at = now(), byName = new Map<string, Record<string, ToolCell>>();
  const put = (machine: string, cells: Record<string, ToolCell>) => {
    for (const [tool, cell] of Object.entries(cells)) byName.set(tool, { ...byName.get(tool), [machine]: cell });
  };
  const list: ToolkitMachine[] = [];
  for (const result of results) {
    const name = result.machine.name, before = previous?.machines.find(m => m.name === name);
    // Status answered but the check did not: what it had last time stays, so a known upgrade is not lost (and told again).
    const kept = !('error' in result) && !result.checked && before?.checkedAt != null;
    if ('error' in result || kept) {
      list.push({ name, checkedAt: before?.checkedAt ?? null, ...(before?.manager ? { manager: before.manager } : {}), triedAt: at, error: 'error' in result ? result.error : 'failed' });
      for (const row of previous?.tools ?? []) if (row.cells[name]) put(name, { [row.name]: row.cells[name]! });
      continue;
    }
    list.push({ name, checkedAt: at, ...(result.manager ? { manager: result.manager } : {}), ...(result.checked ? {} : { triedAt: at, error: 'failed' as const }) });
    put(name, result.cells);
  }
  // use first, then by name.
  const tools = [...byName].sort(([a], [b]) => a === 'use' ? -1 : b === 'use' ? 1 : a.localeCompare(b)).map(([name, cells]) => ({ name, cells }));
  return { checkedAt: at, machines: list, tools, ...(previous?.alerted ? { alerted: previous.alerted } : {}) };
}

// The upgrades waiting, as `machine tool from → to` lines with a key per version.
export function upgrades(toolkit: Toolkit): { key: string; line: string }[] {
  const out: { key: string; line: string }[] = [];
  for (const row of toolkit.tools) for (const machine of toolkit.machines) {
    const cell = row.cells[machine.name];
    if (!cell) continue;
    if (cell.state === 'behind') out.push({ key: `${machine.name}/${row.name}@${cell.latest ?? ''}`, line: `${machine.name} ${row.name} ${cell.version ?? '?'} → ${cell.latest ?? say().pushToolkitNewVersion}` });
    if (cell.fork?.state === 'behind') out.push({ key: `${machine.name}/${row.name}#fork@${cell.fork.latest ?? ''}`,
      line: say().pushToolkitFork(machine.name, row.name, cell.fork.behind ?? '?') });
  }
  return out;
}

export function toolkitAlert(lines: string[]): { title: string; body: string } {
  return { title: say().pushToolkitTitle(lines.length),
    body: say().pushToolkitBody(lines) };
}
// As NotifyHub's admin message-send takes it (agent.cliAlert, cli-watch.ts).
export function toolkitAlertMessage(lines: string[], recipients: readonly string[]): string {
  const { title, body } = toolkitAlert(lines);
  return JSON.stringify({ title, body: redact(body), target_type: 'recipients', recipient_keys: recipients, channels: ['bark'] });
}

// The record's upgrades the owner has not been told about (only those: one already told
// is not told again beside a new one). Upgraded tools drop out of `alerted`, so a later version tells again.
export function pendingAlert(home: string): string[] {
  const toolkit = readToolkit(home);
  if (!toolkit) return [];
  const waiting = upgrades(toolkit), told = new Set(toolkit.alerted ?? []);
  const keys = waiting.map(u => u.key);
  if (keys.length === (toolkit.alerted ?? []).length && keys.every(key => told.has(key))) return [];
  writeToolkit(home, { ...toolkit, alerted: keys });
  return waiting.filter(u => !told.has(u.key)).map(u => u.line);
}

export async function runToolkitCheck(home: string, run: UseRun = runUse, now: () => number = Date.now): Promise<Toolkit> {
  const toolkit = await checkToolkit(toolkitMachines(home), run, readToolkit(home), now);
  writeToolkit(home, toolkit);
  return toolkit;
}

// The local date and hour in the owner's time zone.
function local(at: number, timezone: string): { date: string; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
export const TOOLKIT_HOUR = 9;
// Due once a day from TOOLKIT_HOUR on, and right away when there has never been a check.
export function toolkitDue(last: number | undefined, at: number, timezone: string): boolean {
  if (last === undefined) return true;
  const today = local(at, timezone);
  return today.hour >= TOOLKIT_HOUR && local(last, timezone).date < today.date;
}

export type ToolkitWatchDeps = { home: string; timezone: string; log(line: string): void; run?: UseRun; now(): number; alert(lines: string[]): void };
// The daemon's: one check at a time, the first two minutes after start; a check made
// with `heya toolkit check` counts, and its upgrades are told on the next look.
export function toolkitWatcher(deps: ToolkitWatchDeps, startedAt: number): { tick(at: number): void } {
  let running = false, looked = 0;
  const tell = () => {
    const lines = pendingAlert(deps.home);
    if (lines.length) { deps.log(`toolkit: ${lines.length} upgrades waiting, telling the owner`); deps.alert(lines); }
  };
  return {
    tick(at) {
      if (running || at < startedAt + 120_000 || at - looked < 60_000) return;
      looked = at;
      if (!toolkitDue(readToolkit(deps.home)?.checkedAt, at, deps.timezone)) { tell(); return; }
      running = true;
      void runToolkitCheck(deps.home, deps.run, deps.now)
        .then(toolkit => { deps.log(`toolkit: checked ${toolkit.machines.map(m => `${m.name}${m.error ? ` (${m.error})` : ''}`).join(', ')}`); tell(); })
        .catch(() => deps.log('toolkit: check failed')).finally(() => { running = false; });
    },
  };
}

// `heya toolkit`: one line per tool, the machines side by side.
export function toolkitText(toolkit: Toolkit | undefined): string {
  if (!toolkit) return '还没有检查过；daemon 每天检查一次，或运行 heya toolkit check';
  const cell = (c: ToolCell | undefined) => !c ? '—' : `${c.version ?? '?'}${c.state === 'behind' ? ` → ${c.latest ?? '新版'}` : c.state === 'pinned' ? '（固定）'
    : c.state === 'current' ? '' : `（${c.state}）`}${c.fork?.state === 'behind' ? `（fork 落后 ${c.fork.behind ?? '?'}）` : ''}`;
  const head = toolkit.machines.map(m => `${m.name}：${m.checkedAt === null ? '没查成' : new Date(m.checkedAt).toISOString()}${m.error ? `（上次 ${m.error}）` : ''}`);
  return [...head, ...toolkit.tools.map(row => `${row.name}  ${toolkit.machines.map(m => `${m.name} ${cell(row.cells[m.name])}`).join('  ')}`)].join('\n');
}
