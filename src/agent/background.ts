import { isWindows } from '../platform/index.ts';
import { execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { redact } from '../security/redact.ts';
import { basename } from 'node:path';
import { commandInvocations } from './guard.ts';
import type { AgentSession } from '../store/index.ts';
import type { HerdrAgent } from './herdr.ts';

// What a Claude task session left running after its turn ended: shell commands
// and agents. Read from the hooks
// (Claude Code 2.1.308, measured 2026-11-03): every main-thread Stop lists what
// still runs in `background_tasks` — `{ id, type, status, description }`, `command`
// for a shell, `agent_type` for an agent; types seen are shell and subagent, posse
// also counts teammate and workflow as agents. A SubagentStop (with `agent_id`)
// strikes an agent off until the next Stop lists it again; a command ends with a
// <task-notification> turn, whose Stop no longer lists it. Claude launch receipts
// and completion notices can also be read from the transcript (claude-background.ts).
// `key` tells a command's shell among the processes (commandKey); `service` is set from what that shell does.
export type BackgroundItem = { id: string; kind: 'command' | 'agent'; label: string; startedAt: number; service?: true; key?: string; activeAt?: number; fromTranscript?: true };
// An item no Stop has listed since (the process died without a word) stops counting after this.
export const BACKGROUND_MAX_AGE = 12 * 3_600_000;
// A server left up on purpose is no work under way (老板 「启动了个后台服务，就一直在 running，看起来就好像
// 没干完似的」). Which one is a server was guessed from its words three times and wrong three times: by how long it ran
// (a clone past an hour), then by what it was said to be for (:
// 's dispatch said 「在本机重派服务端第一段」, read 服务, and the task sat in Done while the seat still wrote). So it
// is no longer guessed: a command is a service when its shell or what it started
// listens on a TCP port (background-services.ts looks, some seconds after the Stop and again later), and work under way
// until that is seen — also when it cannot be told. The one thing known by name is the Artifact tool's
// 「live updates for artifact <url>」watcher, which has no process of its own: it only pushes later edits to a page
// already published, so it also holds nothing open — a 收工 task closes and an idle one sleeps with it (// 「每次都需要我去说」).
const ARTIFACT_WATCH = /^live updates for artifact https?:\/\//;
export const artifactWatch = (item: Pick<BackgroundItem, 'kind' | 'label'>): boolean => item.kind === 'command' && ARTIFACT_WATCH.test(item.label);
export const holdsSession = (item: BackgroundItem): boolean => !artifactWatch(item);
// What tells a command's shell among the processes without keeping the command, which may carry a secret: the keyed
// digest of the command as ps would write it. The key is this daemon's alone and dies with it, so a short secret in a
// command cannot be tried out against the stored value (codex-sol 评审), and a digest from before a restart
// tells nothing: such a command is not found and keeps what it had until its next Stop.
const SALT = randomBytes(32);
const keyOf = (text: string) => createHmac('sha256', SALT).update(text).digest('hex').slice(0, 24);
// ps (in a UTF-8 locale) writes a control character as \ooo and the rest as it is.
const asPs = (command: string) => command.replace(/[\x00-\x1f\x7f]/g, char => '\\' + char.charCodeAt(0).toString(8).padStart(3, '0'));
export function commandKey(command: string): string | undefined {
  return command.trim() ? keyOf(asPs(command)) : undefined;
}
// Whether a shell's command line, as ps gives it, runs exactly the command the key was made from: Claude Code's Bash
// tool starts `zsh -c "source …/shell-snapshots/… && … eval '<command>' < /dev/null && pwd -P >| …"`, each ' of the
// command written '"'"' (measured 2026-11-10, Claude Code 2.1.x). Every character counts: 「echo hello」 is not
// 「echo hello; sleep 60」, 「--name a_b」 not 「--name ab」 (codex-sol 评审). A shell started some other way is never
// one: its command then stays work under way.
export function shellRuns(psCommand: string, key: string): boolean {
  const at = psCommand.includes('/shell-snapshots/') ? psCommand.indexOf(" eval '") : -1, end = psCommand.lastIndexOf("' < /dev/null");
  return at >= 0 && end >= at + 7 && keyOf(psCommand.slice(at + 7, end).replaceAll(`'"'"'`, "'")) === key;
}
const AGENTS = new Set(['subagent', 'teammate', 'workflow']);
const MAX_ITEMS = 50;
// Shell plumbing around the command itself: never its label.
const PLUMBING = new Set(['cd', 'set', 'eval', 'export', 'source', '.', 'echo', 'printf', 'ln', 'ls', 'mkdir', 'rm', 'cp', 'mv', 'touch',
  'uptime', 'date', 'sleep', 'wait', 'for', 'done', 'fi', 'exit', 'break', 'continue', 'true', 'false', 'grep', 'head', 'tail', 'cat', 'tee', 'wc', 'sort', 'awk', 'sed', 'cut', 'tr', 'test', '[']);
const WRAPPERS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', 'taskpolicy', 'nice', 'nohup', 'time', 'timeout', 'env', 'sudo', 'caffeinate', 'exec', 'command']);

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};

// The program a command line is about, '' when none stands out: the last one that is not plumbing or a
// wrapper, so `cd x && taskpolicy -b nice -n 19 npx tsc --noEmit | head` is tsc.
export function commandLabel(command: string): string {
  let label = '';
  // Quoted text is arguments (a grep pattern's `|`), never a program.
  for (const segment of command.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, ' ').split(/&&|\|\||[;|\n]/)) {
    const words = segment.trim().replace(/^[({]+/, '').split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < words.length && (/^\w+=/.test(words[i]!) || WRAPPERS.has(words[i]!) || /^-/.test(words[i]!) || /^\d+$/.test(words[i]!))) i++;
    let word = words[i]?.replace(/^["'(]+|["')]+$/g, '') ?? '';
    const program = word.split('/').pop() ?? '';
    if (['npx', 'pnpm', 'yarn', 'bunx'].includes(program) && words[i + 1]) word = words[i + 1]!;
    else if (program === 'npm' && words[i + 1] === 'run' && words[i + 2]) word = `npm run ${words[i + 2]}`;
    // aiw's first word is the seat it sends to.
    else if (['npm', 'go', 'cargo', 'swift', 'make', 'git', 'aiw', 'heya-aiw'].includes(program) && words[i + 1] && !words[i + 1]!.startsWith('-')) word = `${program} ${words[i + 1]}`;
    const name = word.includes(' ') ? word : word.split('/').pop() ?? '';
    if (name && !PLUMBING.has(name) && /^[\w.@+ -]+$/.test(name)) label = name;
  }
  return clip(label);
}

const clip = (text: string): string => {
  const chars = Array.from(redact(text.replace(/\s+/g, ' ').trim()));
  return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : chars.join('');
};

// What the agent said a background item is for, as Claude Code lists it (// 「在干活的时候我需要知道在干什么活」), never an agent's prompt; a command's program when it
// said nothing, though a program alone reads as「aiw 4 分 · ls 2 分」.
function itemLabel(task: Obj, kind: BackgroundItem['kind']): string {
  return (typeof task.description === 'string' ? clip(task.description) : '')
    || (kind === 'command' ? commandLabel(String(task.command ?? '')) || 'command' : 'agent');
}

// A command that dispatches to a seat: aiw or heya-aiw (as `AIW_NO_FORWARD=1 /x/bin/aiw <seat> …`, after `cd x &&`, …),
// not one that only mentions it. It holds no key, so no look of its shell can make it a service. Text that does not parse
// is not a known dispatch and keeps its key.
const AGENT_BIN = /^(?:heya-aiw|aiw)$/;
function dispatchCommand(command: string): boolean {
  let calls: string[][];
  try { calls = commandInvocations(command); } catch { return false; }
  return calls.some(argv => {
    const words = argv.filter(word => !/^\w+=/.test(word));
    // `aiw <seat> …`, or the shell that runs it: `zsh -lc '… aiw <seat> …'` (another Mac's dispatch).
    return AGENT_BIN.test(basename(words[0] ?? ''))
      || (basename(words[0] ?? '') === 'zsh' && words.slice(1).some(word => /(?:^|\/)(?:heya-aiw|aiw)(?=\s)/.test(word)));
  });
}

// A main-thread Stop's background_tasks as what still runs. An item already listed
// keeps the time it was first seen: a Stop does not say when it started, so an item
// counts from the end of the turn that started it.
export function stopBackground(tasks: unknown, previous: readonly BackgroundItem[], now: number): BackgroundItem[] {
  const before = new Map(previous.map(item => [item.id, item]));
  const items: BackgroundItem[] = [];
  for (const raw of Array.isArray(tasks) ? tasks : []) {
    const task = obj(raw);
    if (task.status !== 'running' || typeof task.id !== 'string' || !/^[\w-]{1,64}$/.test(task.id)) continue;
    const kind = AGENTS.has(String(task.type)) ? 'agent' : 'command';
    const prior = before.get(task.id), label = prior?.label ?? itemLabel(task, kind);
    // A dispatch (`aiw <seat> …`, shell/cmd) is work under way however long it runs: the seat it starts is a process of its own
    // that opens a port and so, once STEADY_MS seen, would make the dispatch a service and the task stop halfway
    //. Without a key serviceSweeper never looks at it.
    const key = kind === 'command' ? typeof task.command === 'string'
      ? dispatchCommand(task.command) ? undefined : commandKey(task.command)
      : prior?.key : undefined;
    // What was seen of its shell stays until it is looked at again; what an older heya guessed from its words (no key) does not.
    const service = artifactWatch({ kind, label }) || (prior?.service === true && prior.key !== undefined && prior.key === key);
    items.push({ id: task.id, kind, label, startedAt: prior?.startedAt ?? now, ...service ? { service: true } : {}, ...key ? { key } : {}, ...(!service && prior?.activeAt !== undefined ? { activeAt: prior.activeAt } : {}) });
    if (items.length >= MAX_ITEMS) break;
  }
  return items;
}

// The session's stored list; undefined when no Stop listed anything yet or it cannot be read.
export function parseBackground(value: string | null | undefined): BackgroundItem[] | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const list: unknown = JSON.parse(value);
    if (!Array.isArray(list)) return undefined;
    return list.map(obj).filter(item => typeof item.id === 'string' && (item.kind === 'command' || item.kind === 'agent')
      && typeof item.label === 'string' && typeof item.startedAt === 'number' && Number.isFinite(item.startedAt)) as BackgroundItem[];
  } catch { return undefined; }
}

// What still runs, oldest first; undefined when nothing was recorded for the session.
export function backgroundItems(value: string | null | undefined, now = Date.now()): BackgroundItem[] | undefined {
  const items = parseBackground(value);
  return items?.filter(item => now - item.startedAt < BACKGROUND_MAX_AGE).sort((a, b) => a.startedAt - b.startedAt);
}

export type ProcessRow = { pid: number; ppid: number; pgid: number; command: string; cpuSeconds?: number };

export function parseProcesses(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s(.*))?$/.exec(line);
    if (match) {
      const time = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s+(.*)$/.exec((match[4] ?? '').trimStart());
      rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: time ? time[5]! : match[4] ?? '',
        ...(time ? { cpuSeconds: Number(time[1] ?? 0) * 86400 + Number(time[2] ?? 0) * 3600 + Number(time[3]) * 60 + Number(time[4]) } : {}) });
    }
  }
  return rows;
}

// Every process with its parent, process group and command line; rejects when ps fails. With `env` the command line
// runs on into the environment (ps -E), as hc reads it: not a system program's (/bin/zsh's, say). About 0.3 s and
// 3 MB for 1,300 processes (2026-11-06).
// In a UTF-8 locale: in the C one ps writes each byte outside ASCII as M-x or M^x, letters that would stand in a
// command's key (shellRuns; measured 2026-11-10 with a command naming 服务端).
export function listProcesses(timeoutMs = 5000, env = false): Promise<ProcessRow[]> {
  // CIM cannot establish POSIX process groups or HC_SCOPE ownership.
  if (isWindows) return Promise.reject(new Error('Windows 进程组与环境归属未知'));
  return new Promise((resolve, reject) => {
    execFile('/bin/ps', [env ? '-axEww' : '-axww', '-o', 'pid=,ppid=,pgid=,time=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, env: { PATH: '/usr/bin:/bin', LC_ALL: 'en_US.UTF-8' } },
      (error, stdout) => { if (error) reject(new Error('ps failed')); else resolve(parseProcesses(stdout)); });
  });
}

// heya's hook and the rtk hook as they run; the Bash tool's shells source a snapshot first.
const HOOK = /\/bin\/heya-hook\b|\/src\/agent\/hook-cli\.ts\b|\brtk hook claude\b/;
const hook = (command: string) => HOOK.test(command) && !command.includes('/shell-snapshots/');

// What an agent's process still runs (measured 2026-11-01, Claude Code 2.1.308):
// each shell command, the Bash tool's in the foreground or the background and its
// agents' too, runs in a process group of its own under the process, while its MCP
// servers and caffeinate stay in its group. Hooks get groups of their own as well:
// heya's are left out, others last a moment. undefined when the process is not listed.
export function shellsUnder(rows: readonly ProcessRow[], pid: number): ProcessRow[] | undefined {
  const agent = rows.find(row => row.pid === pid);
  if (!agent) return undefined;
  return rows.filter(row => row.ppid === pid && row.pgid === row.pid && row.pgid !== agent.pgid && !hook(row.command));
}

// The hc scopes a line of ps -E names: each HC_SCOPE=<value> standing as a word. ps joins arguments and environment
// with spaces, so one may stand inside another variable's value or the arguments: every one counts, which can only
// keep a terminal ( codex-sol 评审).
const scopesIn = (line: string) => new Set(Array.from(line.matchAll(/(?<=\s)HC_SCOPE=(\S+)(?=\s|$)/g), match => match[1]!));

// What would end with an agent's terminal without being its own (rows from listProcesses with `env`): hc ends every
// process carrying the terminal's HC_SCOPE, and an App the task opened (`open` passes the environment on) or a server
// it left running is outside the agent's process tree, where neither its Stop nor the shells under it show it. Heya
// ended so with  and  on 2026-10-30 (apps/desktop/AGENTS.md); on 2026-11-06 2 of 28 task terminals had one (a
// helper App, a 1Password agent). undefined when nothing does; a reason when something does or the agent's own scope
// cannot be read.
export function outsideScope(rows: readonly ProcessRow[], pid: number): string | undefined {
  const agent = rows.find(row => row.pid === pid);
  if (!agent) return 'no-process';
  const scopes = scopesIn(agent.command);
  if (!scopes.size) return 'no-scope';
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid);
    if (list) list.push(row.pid); else children.set(row.ppid, [row.pid]);
  }
  const tree = new Set<number>(), next = [pid];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (!tree.has(id)) { tree.add(id); next.push(...children.get(id) ?? []); }
  }
  return rows.some(row => !tree.has(row.pid) && row.command.includes('HC_SCOPE=') && [...scopesIn(row.command)].some(scope => scopes.has(scope)))
    ? 'outside' : undefined;
}

// What an idle session still runs, or why it cannot be told; undefined when clear (router.ts). Claude's Stop lists
// background work; hc's process tree also catches commands before the first Stop or after Esc. herdr has no
// PID. Codex reports neither and its process tree is unmeasured, so it stays awake.
export async function sessionStillRunning(session: AgentSession, agent: HerdrAgent, now: number,
  processes?: (env?: boolean) => Promise<ProcessRow[]>): Promise<string | undefined> {
  if (session.kind !== 'claude') return 'unmeasured';
  const work = backgroundItems(session.background, now)?.filter(holdsSession);
  if (work?.length) return work.some(item => item.kind === 'command') ? 'commands' : 'agents';
  if (isWindows) return 'unmeasured';
  const pid = agent.pid;
  if (!processes || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return work ? undefined : 'no-record';
  let rows, scoped;
  try { [rows, scoped] = await Promise.all([processes(), processes(true)]); } catch { return 'ps-failed'; }
  const shells = shellsUnder(rows, pid);
  // What carries its terminal's scope out of its tree (ps -E, never read for what a process is) ends with it too.
  return !shells ? 'no-process' : shells.length ? 'shells' : outsideScope(scoped, pid);
}
