import type { StartAgentOptions } from './herdr.ts';
import { isWindows, localProcesses, localProgram, macProgram } from '../platform/index.ts';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { IMAGE_LIMIT, mirroredImage, REPORT_IMAGE_PATH } from '../store/images.ts';
import { readRegistry } from '../seats/remote.ts';
import { HerdrError, type CreateWorkspaceOptions, type HerdrAgent, type HerdrWorkspace, type PromptReport, type StartClaudeOptions,
  type StartClaudeResult, type StartCodexOptions } from './herdr.ts';
import { posixCommands } from '../platform/posix.ts';
import { Hc, type HcCall } from './hc.ts';

// Task sessions on another Mac (docs/design.md「任务会话跨机」). The agent runs
// in herdr-core on that Mac under its own login, so it uses that Mac's CPU and its
// own Claude/codex login; heya stays here. hc is reached over SSH (one `nc -U` per
// call, like the local one-connection-per-call socket), and the agent's hooks and
// `heya` commands come back over SSH (`<back>` is this Mac as the remote sees it)
// to bin/heya-remote, which runs the local heya-hook / heya with the session's token.
// So the guard, approvals and the daemon stay exactly the local ones.

export type RemoteHost = { name: string; host: string; home: string; back: string };
export const REMOTE_HC_SESSION = 'heyar';
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15',
  '-o', 'ControlMaster=auto', '-o', 'ControlPath=~/.ssh/cm-heya-%C', '-o', 'ControlPersist=600'];
export const sshArgs = (host: string, command: string): string[] => [...SSH_OPTS, host, command];
export const remoteDir = (host: Pick<RemoteHost, 'home'>) => `${host.home}/.heya-remote`;
export const remoteHcSocket = (host: Pick<RemoteHost, 'home'>) => `${host.home}/.local/state/herdr-core/${REMOTE_HC_SESSION}/${REMOTE_HC_SESSION}.sock`;
// What a remote session runs instead of bin/heya-hook (written by `heya computer sessions`).
export const remoteHookBin = (host: Pick<RemoteHost, 'home'>) => `${remoteDir(host)}/bin/heya-hook`;
import { shellQuote as quote } from '../security/shell.ts';

const OUTPUT_LIMIT = 4 * 1024 * 1024;
// One SSH-carried connection per call: one JSON line each way, as socketCall does.
export function sshCall(host: string, socket: string, ssh = localProgram('/usr/bin/ssh')): HcCall {
  return (method, params, timeoutMs, signal) => new Promise((resolve, reject) => {
    const child = spawn(ssh, sshArgs(host, `exec /usr/bin/nc -U ${quote(socket)}`), { stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    let done = false;
    const finish = (error: HerdrError | undefined, value?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.kill('SIGKILL');
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(new HerdrError(method, 'aborted', 'call aborted'));
    const timer = setTimeout(() => finish(new HerdrError(method, 'timeout', 'call timed out')), timeoutMs + 5_000);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > OUTPUT_LIMIT) { finish(new HerdrError(method, 'output_limit', 'response too large')); return; }
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: unknown;
        try { message = JSON.parse(line); } catch { finish(new HerdrError(method, 'protocol', 'invalid JSON response')); return; }
        if (message !== null && typeof message === 'object' && (message as { id?: unknown }).id === 1) { finish(undefined, message); return; }
      }
    });
    child.stdin.on('error', () => {});
    // Not 'unavailable': that would take the local runtime for down, the main session included.
    child.on('error', () => finish(new HerdrError(method, 'machine_unavailable', 'core not reachable')));
    child.on('close', () => finish(new HerdrError(method, 'machine_unavailable', 'connection closed')));
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
  });
}

type Runtime = Pick<Hc, 'createWorkspace' | 'paneTerminal' | 'closeWorkspace' | 'startClaude' | 'startCodex' | 'startAgent' | 'getAgent' | 'readAgent' | 'prompt' | 'sendKeys' | 'sessionRunning'>;

// The remote Mac's hc. Its pid is a process over there, so it is left out:
// this Mac's process table says nothing about it.
export function remoteHc(host: RemoteHost, call?: HcCall): Runtime {
  if (isWindows) throw new Error('Windows 暂不支持跨机托管会话');
  const socketPath = remoteHcSocket(host);
  const hc = new Hc({ socketPath, windows: false, shell: '/bin/zsh', commands: posixCommands }, call ?? sshCall(host.host, socketPath));
  const local = (agent: HerdrAgent | undefined) => {
    if (!agent) return agent;
    const { pid: _, ...rest } = agent;
    return rest as HerdrAgent;
  };
  return {
    sessionRunning: () => hc.sessionRunning(),
    createWorkspace: options => hc.createWorkspace(options),
    paneTerminal: paneId => hc.paneTerminal(paneId),
    closeWorkspace: workspaceId => hc.closeWorkspace(workspaceId),
    startClaude: async options => { const result = await hc.startClaude(options); return result.status === 'ready' ? { ...result, agent: local(result.agent)! } : result; },
    startAgent: async options => { const result = await hc.startAgent(options); return result.status === 'ready' ? { ...result, agent: local(result.agent)! } : result; },
    startCodex: async options => { const result = await hc.startCodex(options); return result.status === 'ready' ? { ...result, agent: local(result.agent)! } : result; },
    getAgent: async (name, signal) => local(await hc.getAgent(name, signal)),
    readAgent: (name, lines, signal) => hc.readAgent(name, lines, signal),
    prompt: (name, text, beforeEnter, report, beforePaste) => hc.prompt(name, text, beforeEnter, report, beforePaste),
    sendKeys: (name, keys) => hc.sendKeys(name, keys),
  };
}

// The daemon's one runtime: an agent goes to the Mac its task names (machineOf,
// by agent name; hc names the workspace and pane after the agent), else the local one.
// A machine no longer registered for sessions is unavailable rather than local.
export class RoutedRuntime {
  private readonly remotes = new Map<string, Runtime>();
  private readonly local: Runtime;
  private readonly machineOf: (agentName: string) => string | null | undefined;
  private readonly hostOf: (machine: string) => RemoteHost | undefined;
  private readonly make: (host: RemoteHost) => Runtime;
  constructor(local: Runtime, machineOf: (agentName: string) => string | null | undefined, hostOf: (machine: string) => RemoteHost | undefined,
    make: (host: RemoteHost) => Runtime = host => remoteHc(host)) {
    this.local = local; this.machineOf = machineOf; this.hostOf = hostOf; this.make = make;
  }
  private pick(name: string, command: string): Runtime {
    const machine = this.machineOf(name);
    if (!machine) return this.local;
    const host = this.hostOf(machine);
    if (!host) throw new HerdrError(command, 'machine_unavailable', 'machine not set up for sessions');
    let runtime = this.remotes.get(machine);
    if (!runtime) { runtime = this.make(host); this.remotes.set(machine, runtime); }
    return runtime;
  }
  async sessionRunning(): Promise<boolean> { return this.local.sessionRunning(); }
  async createWorkspace(options: CreateWorkspaceOptions): Promise<HerdrWorkspace> { return this.pick(options.label, 'workspace create').createWorkspace(options); }
  async paneTerminal(paneId: string): Promise<string | undefined> { return this.pick(paneId, 'pane get').paneTerminal(paneId); }
  async closeWorkspace(workspaceId: string): Promise<void> { return this.pick(workspaceId, 'workspace close').closeWorkspace(workspaceId); }
  async startClaude(options: StartClaudeOptions): Promise<StartClaudeResult> { return this.pick(options.name, 'agent start').startClaude(options); }
  async startAgent(options: StartAgentOptions): Promise<StartClaudeResult> { return this.pick(options.name, 'agent start').startAgent(options); }
  async startCodex(options: StartCodexOptions): Promise<StartClaudeResult> { return this.pick(options.name, 'agent start').startCodex(options); }
  async getAgent(name: string, signal?: AbortSignal): Promise<HerdrAgent | undefined> { return this.pick(name, 'agent get').getAgent(name, signal); }
  async readAgent(name: string, lines: number, signal?: AbortSignal): Promise<string> { return this.pick(name, 'agent read').readAgent(name, lines, signal); }
  async prompt(name: string, text: string, beforeEnter?: () => boolean | Promise<boolean>, report?: PromptReport, beforePaste?: () => Promise<boolean>): Promise<void> {
    return this.pick(name, 'agent prompt').prompt(name, text, beforeEnter, report, beforePaste);
  }
  async sendKeys(name: string, keys: string[]): Promise<void> { return this.pick(name, 'agent send-keys').sendKeys(name, keys); }
}

export type Copy = (args: string[], timeoutMs: number) => Promise<number | null>;
const rsync: Copy = (args, timeoutMs) => new Promise(resolve => {
  const child = spawn(macProgram('/usr/bin/rsync'), args, { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  child.on('error', () => { clearTimeout(timer); resolve(null); });
  child.on('close', code => { clearTimeout(timer); resolve(code); });
});
const rsh = `/usr/bin/ssh ${SSH_OPTS.join(' ')}`;
// The plugin a session there loads: the skills a session here gets (by name), as that
// Mac has them installed itself (~/.heya/skills, its skills page's, first; then ~/.claude/skills
// or ~/.agents/skills), linked like the local plugin links ours. Ours are not copied: some
// are whole repositories, and a personal document plug-in can hold the user's documents.
export async function remotePlugin(host: RemoteHost, skills: readonly string[], run: (command: string) => Promise<number | null> = command => new Promise(resolve => {
  const child = spawn(localProgram('/usr/bin/ssh'), sshArgs(host.host, command), { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  child.on('error', () => { clearTimeout(timer); resolve(null); });
  child.on('close', code => { clearTimeout(timer); resolve(code); });
})): Promise<string> {
  const plugin = `${remoteDir(host)}/agent/plugin`;
  const names = skills.filter(name => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name));
  const manifest = JSON.stringify({ name: 'heya', version: '1.0.0', description: 'Skills heya gives its agent sessions' });
  const command = [
    `p=${quote(plugin)}`, 'mkdir -p "$p/.claude-plugin" "$p/skills"', `printf '%s' ${quote(manifest)} > "$p/.claude-plugin/plugin.json"`,
    // heya's own directory: rebuilt whole, so nothing but these links is ever left in it.
    'rm -rf "$p/skills"', 'mkdir "$p/skills"',
    `for n in ${names.map(quote).join(' ')}; do for d in "$HOME/.heya/skills" "$HOME/.claude/skills" "$HOME/.agents/skills"; do if [ -f "$d/$n/SKILL.md" ]; then ln -s "$(cd "$d/$n" && pwd -P)" "$p/skills/$n"; break; fi; done; done`,
    'true',
  ].join(' && ');
  if (await run(command) !== 0) throw new HerdrError('agent start', 'machine_unavailable', 'plugin on machine failed');
  return plugin;
}
export async function pushToRemote(host: RemoteHost, source: string, target: string, copy: Copy = rsync): Promise<void> {
  const code = await copy(['-a', '-e', rsh, source, `${host.host}:${target}`], 60_000);
  if (code !== 0) throw new HerdrError('agent start', 'machine_unavailable', 'copy to machine failed');
}
// Where the owner's attachments go on that Mac: by the same name as in the local inbox.
export const remoteInbox = (host: Pick<RemoteHost, 'home'>) => `${remoteDir(host)}/inbox`;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A file keeps its own extension in the inbox (saveAppUpload); an image has none.
const inboxFile = (dir: string) => new RegExp(`${escapeRegExp(dir)}/([0-9a-f]{32}(?:\\.[A-Za-z0-9]{1,10})?)(?![0-9A-Za-z_-])`, 'g');
// Words to a task on another Mac name the owner's images and files by their local inbox path
// ([老板发来的图片] / [老板发来的文件]): the files go to that Mac's inbox first, and the
// words name them there. `local` gives an attachment's file by ID while it is still kept; a
// path it does not give stays as it is. A failed copy throws, as a failed prompt would.
export async function remoteAttachments(host: RemoteHost, inboxDir: string, text: string, local: (id: string) => string | undefined,
  copy: Copy = rsync): Promise<string> {
  const pattern = inboxFile(inboxDir);
  const files = new Map<string, string>();
  for (const match of text.matchAll(pattern)) {
    const name = match[1]!;
    if (local(name.slice(0, 32)) === join(inboxDir, name)) files.set(match[0], name);
  }
  if (!files.size) return text;
  const inbox = remoteInbox(host);
  // That Mac's rsync makes the inbox first, and drops copies not sent for a month: without -t
  // each copy takes the time it was last sent; a task that reads one for a month without it being sent again can lose it.
  // One connection for all of them.
  const code = await copy(['-rlp', '--rsync-path', `mkdir -p -m 700 ${quote(inbox)} && { find ${quote(inbox)} -type f -mtime +30 -delete; true; } && rsync`, '-e', rsh, ...files.keys(), `${host.host}:${inbox}/`], 60_000);
  if (code !== 0) throw new HerdrError('machine copy', 'machine_unavailable', 'attachments copy to machine failed');
  return text.replace(pattern, (path, name: string) => files.has(path) ? `${inbox}/${name}` : path);
}
const pullArgs = (host: Pick<RemoteHost, 'host'>, source: string, target: string) => ['-a', '-e', rsh, `${host.host}:${source}`, target];
export async function pullFromRemote(host: Pick<RemoteHost, 'host'>, source: string, target: string, copy: Copy = rsync): Promise<boolean> {
  return await copy(pullArgs(host, source, target), 60_000) === 0;
}
// Not waited for: the hook answers at once and the copy finishes on its own.
export function pullInBackground(host: Pick<RemoteHost, 'host'>, source: string, target: string): void {
  if (isWindows) { console.error('Windows 暂不支持 rsync 后台同步'); return; }
  try { localProcesses.spawnDetached(macProgram('/usr/bin/rsync'), pullArgs(host, source, target), { stdio: 'ignore' }).unref(); }
  catch { /* The next pull catches up. */ }
}
// A report from a task on that Mac names its images by their path there, which this Mac cannot
// read: at the turn's end they are fetched, one connection for
// all, to where attachReportImages looks (mirroredImage). Files only, up to the image limit; one
// that is missing or unsafe to name to that Mac's shell is skipped and stays words. Copies a day old go.
const SHELL_SAFE = /^[^\s'"`$\\;&|<>(){}*?!#~[\]]+$/;
export async function pullReportImages(home: string, host: RemoteHost, text: string, copy: Copy = rsync, now = Date.now()): Promise<void> {
  const agentDir = join(home, 'agent'), dir = join(agentDir, 'remote', host.name, 'images');
  const sources = new Map<string, string>();
  for (const match of text.matchAll(REPORT_IMAGE_PATH)) {
    const named = match[1] ?? match[2]!, there = named.startsWith('~/') ? `${host.home}/${named.slice(2)}` : named;
    if (SHELL_SAFE.test(there) && mirroredImage(agentDir, host.name, there) !== undefined) sources.set(named, there);
    if (sources.size >= 20) break;
  }
  if (!sources.size) return;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
      const path = join(entry.parentPath, entry.name);
      if (entry.isFile() && statSync(path).mtimeMs < now - 86_400_000) unlinkSync(path);
    }
  } catch { /* Not there yet. */ }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const there = [...new Set(sources.values())];
  // An earlier copy of the same path is not this turn's image: a fetch that fails shows none.
  for (const path of [...there, ...sources.keys()]) { try { unlinkSync(mirroredImage(agentDir, host.name, path)!); } catch { /* None. */ } }
  // -R keeps each file's whole path under the directory; without -t a copy's time is when it was fetched.
  // Short: the Stop hook that waits for this has 30 seconds in all (session.ts), and the report matters more than its pictures.
  await copy(['-R', `--max-size=${IMAGE_LIMIT}`, '-e', rsh, ...there.map((path, i) => `${i ? '' : host.host}:${path}`), `${dir}/`], 8_000);
  for (const [named, path] of sources) {
    if (named === path) continue;
    const target = mirroredImage(agentDir, host.name, named)!;
    try { mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(join(dir, path), target); } catch { /* Not fetched. */ }
  }
}

export function sessionHost(home: string, name: string): RemoteHost | undefined {
  const computer = readRegistry(home).computers.find(c => c.name === name);
  return computer?.sessions ? { name, host: computer.host, ...computer.sessions } : undefined;
}

// The local copy of a transcript under the remote home's Claude or codex directory; undefined otherwise.
export function mirrorPath(home: string, host: RemoteHost, path: unknown): string | undefined {
  if (typeof path !== 'string' || !path.endsWith('.jsonl') || /[\0\r\n]/.test(path) || normalize(path) !== path) return;
  for (const root of ['.claude/projects/', '.codex/sessions/']) {
    const prefix = `${host.home}/${root}`;
    if (path.startsWith(prefix) && !path.slice(prefix.length).split('/').includes('..'))
      return join(home, 'agent', 'remote', host.name, root, path.slice(prefix.length));
  }
}
