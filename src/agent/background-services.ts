import { backgroundLiveness, type OutputMtime } from './background-liveness.ts';
import { execFile } from 'node:child_process';
import type { AgentSession, Store } from '../store/index.ts';
import { taskLogical } from '../store/agent-tasks.ts';
import { memoOpenTasks, memoSession } from '../store/task-memo.ts';
import { artifactWatch, backgroundItems, parseBackground, shellRuns, type BackgroundItem, type ProcessRow } from './background.ts';

// Which background command is a server left up, told by what its process does and not by its words (background.ts,
// 老板): it, or anything it started, keeps listening on a TCP port. Measured 2026-11-10: a
// `python3 -m http.server` under a task's shell is found; three seats dispatched through aiw (codex, deepseek-flash,
// codex-sol) listen on nothing; ps and lsof together take 0.08 s for 1,150 processes and 97 listeners.

export type Listeners = ReadonlyMap<number, readonly string[]>;

// What `lsof -nP -iTCP -sTCP:LISTEN -Fpn` names: each listening process and the addresses it listens on.
export function parseListeners(text: string): Map<number, string[]> {
  const found = new Map<number, string[]>();
  let names: string[] | undefined;
  for (const line of text.split('\n')) {
    if (/^p\d+$/.test(line)) found.set(Number(line.slice(1)), names = found.get(Number(line.slice(1))) ?? []);
    else if (line.startsWith('n') && names && !names.includes(line.slice(1))) names.push(line.slice(1));
  }
  return found;
}

// Every process listening on a TCP port; rejects when lsof cannot be run. lsof exits 1 with nothing found, and also
// with some found beside files it could not read: whatever it wrote counts.
export function listListeners(timeoutMs = 5000): Promise<Map<number, string[]>> {
  return new Promise((resolve, reject) => {
    execFile('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs, env: { PATH: '/usr/bin:/bin' } },
      (error, stdout) => { if (error && (error as { code?: unknown }).code !== 1) reject(new Error('lsof failed')); else resolve(parseListeners(stdout)); });
  });
}

// For each command whose shell is found right under its own agent's process (`pid`; another task running the same
// command is another agent's, codex-sol 评审): what listens under that shell, among what it started and what stayed
// in its process group, each as 「<pid> <address>」. No entry when the shell is not found: ended, or started some
// other way.
export function listening(items: readonly BackgroundItem[], rows: readonly ProcessRow[], listeners: Listeners, pid: number): Map<string, string[]> {
  const shells = rows.filter(row => row.ppid === pid && row.pid === row.pgid && row.command.includes('/shell-snapshots/'));
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row.pid); else children.set(row.ppid, [row.pid]);
  }
  const under = (shell: ProcessRow): string[] => {
    const seen = new Set<number>(), next = [shell.pid, ...rows.filter(row => row.pgid === shell.pid).map(row => row.pid)];
    for (let id = next.pop(); id !== undefined; id = next.pop()) {
      if (!seen.has(id)) { seen.add(id); next.push(...children.get(id) ?? []); }
    }
    return [...seen].flatMap(id => (listeners.get(id) ?? []).map(name => `${id} ${name}`));
  };
  const found = new Map<string, string[]>();
  for (const item of items) {
    const key = item.kind === 'command' && !artifactWatch(item) ? item.key : undefined;
    const own = key === undefined ? [] : shells.filter(shell => shellRuns(shell.command, key));
    if (own.length) found.set(item.id, own.flatMap(under));
  }
  return found;
}

// The list with each command marked as told (`serves`: true, false, or undefined when its shell was not found), or
// undefined when nothing changes. One not found keeps what it had — except a mark an older heya guessed from its words
// (no key), which goes: unsure is work under way. The Artifact watcher stays a service by name.
export function markServices(items: readonly BackgroundItem[], serves: (item: BackgroundItem) => boolean | undefined): BackgroundItem[] | undefined {
  let changed = false;
  const marked = items.map(item => {
    if (item.kind !== 'command' || artifactWatch(item)) return item;
    const service = serves(item) ?? (item.key === undefined ? false : item.service === true);
    if (service === (item.service === true)) return item;
    changed = true;
    const { service: _was, ...rest } = item;
    return service ? { ...rest, service: true as const } : rest;
  });
  return changed ? marked : undefined;
}

const LOOK_EVERY_MS = 5000;         // how often the open tasks are asked whether anything is due (a read the store keeps)
const FIRST_LOOK_MS = 3000;         // a server is up by the time its turn ends; this covers one started last
// A test run or a dispatched seat opens a port for a moment (codex-sol 评审): only the same process still listening on
// the same address this long after it was first seen makes its command a service, which also holds off 「某单做完后」
// (schedules.ts). One process opening a new port each time starts over; the same port closed and opened again between
// two looks cannot be told from one kept open.
export const STEADY_MS = 30_000;
const YOUNG_MS = 5 * 60_000;        // in its first minutes a command is looked at again each minute,
const SOON_MS = 60_000;             // and so is a service all along, so one that stops serving is work again soon;
const LATER_MS = 10 * 60_000;       // other commands every ten after that

export type ServiceSweepDeps = {
  store: Store; outputMtime?: OutputMtime; log?: (line: string) => void;
  processes: () => Promise<ProcessRow[]>; listeners: () => Promise<Listeners>;
  // The process of the session's agent on this Mac, undefined when there is none to be had.
  agentPid: (session: AgentSession) => Promise<number | undefined>;
};

// Looks at the commands open tasks on this Mac left running and stores which are services; the task frame follows the
// store. tick() is called every second and does nothing while a look runs or none is due. A task on another Mac has
// no process here, so its commands stay work under way.
export function serviceSweeper(deps: ServiceSweepDeps): { tick(at: number): void; idle(): Promise<void> } {
  // Per item: when it is next due, and since when each 「<pid> <address>」 under it has been seen listening.
  const activity = backgroundLiveness(deps.store, deps.outputMtime);
  const next = new Map<string, number>(), heard = new Map<string, Map<string, number>>();
  let asked = -Infinity, running: Promise<void> | undefined;
  const wanted = (item: BackgroundItem) => item.kind === 'command' && !artifactWatch(item) && (item.key !== undefined || item.service === true);
  const open = (at: number) => memoOpenTasks(deps.store).filter(task => !task.machine).map(task => taskLogical(task.id))
    .map(logical => ({ logical, items: (backgroundItems(memoSession(deps.store, logical)?.background, at) ?? []).filter(wanted) }))
    .filter(entry => entry.items.length);
  const due = (item: BackgroundItem, at: number) => at >= (next.get(item.id) ?? (item.key === undefined ? at : item.startedAt + FIRST_LOOK_MS));
  const look = async (at: number, serviceDue: boolean, active: AgentSession[]): Promise<void> => {
    const [processes, ports] = await Promise.allSettled([deps.processes(), serviceDue ? deps.listeners() : Promise.resolve(new Map())]);
    if (processes.status === 'rejected') throw processes.reason;
    const rows = processes.value;
    const activityPids = new Map<number, number | undefined>();
    for (const session of active) activityPids.set(session.id, await deps.agentPid(session).catch(() => undefined));
    await Promise.all(active.map(session => activity.sample(session, rows, activityPids.get(session.id), at)));
    if (!serviceDue) return;
    if (ports.status === 'rejected') throw ports.reason;
    const listeners = ports.value;
    const pids = new Map<string, number | undefined>();
    for (const { logical } of open(at)) {
      const session = deps.store.currentAgentSession(logical);
      if (session) pids.set(logical, activityPids.has(session.id) ? activityPids.get(session.id) : await deps.agentPid(session).catch(() => undefined));
    }
    // Read again: a Stop may have rewritten a list meanwhile, and nothing awaits from here on.
    for (const [logical, pid] of pids) {
      const session = deps.store.currentAgentSession(logical), items = parseBackground(session?.background);
      if (!session || !items) continue;
      const found = pid === undefined ? new Map<string, string[]>() : listening(items, rows, listeners, pid);
      const marked = markServices(items, item => {
        const now = found.get(item.id);
        if (!now) { heard.delete(item.id); return undefined; }
        const before = heard.get(item.id), since = new Map(now.map(name => [name, before?.get(name) ?? at]));
        heard.set(item.id, since);
        const steady = [...since.values()].some(first => at - first >= STEADY_MS);
        // Listening but not yet for long: back twice before it can count, so it is seen three times running. A service, or a young command: each minute.
        next.set(item.id, at + (since.size && !steady ? STEADY_MS / 2 : steady || at - item.startedAt < YOUNG_MS ? SOON_MS : LATER_MS));
        return steady;
      });
      if (!marked) continue;
      deps.store.setAgentBackground(session.id, JSON.stringify(marked));
      deps.log?.(JSON.stringify({ at: new Date(at).toISOString(), event: 'background-services', logical, services: marked.filter(item => item.service).length, of: marked.length }));
    }
  };
  return {
    tick(at) {
      if (running || at - asked < LOOK_EVERY_MS) return;
      asked = at;
      const items = open(at).flatMap(entry => entry.items), ids = new Set(items.map(item => item.id));
      for (const id of next.keys()) if (!ids.has(id)) { next.delete(id); heard.delete(id); }
      const now = items.filter(item => due(item, at));
      const active = activity.due(at);
      if (!now.length && !active.length) return;
      activity.reserve(active, at);
      // Whether or not the look works out, and whether or not its shell is found: not again for a while, so a ps
      // that keeps failing is not run every five seconds.
      for (const item of now) next.set(item.id, at + (item.key !== undefined && at - item.startedAt < YOUNG_MS ? SOON_MS : LATER_MS));
      running = look(at, now.length > 0, active).catch(() => { deps.log?.(JSON.stringify({ at: new Date(at).toISOString(), event: 'background-services', error: 'look-failed' })); })
        .finally(() => { running = undefined; });
    },
    idle: () => running ?? Promise.resolve(),
  };
}
