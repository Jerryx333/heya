import { localProgram, privateFiles } from '../platform/index.ts';
import { callName } from '../agent/personal.ts';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
// The prompt file, as aiw and dispatch-scan read it: a regular UTF-8 file of at
// most 1 MiB. The main session writes it, heya's dispatch scan reads the same path
// for secrets before it leaves this Mac, and we send its contents to the remote.
const PROMPT_LIMIT = 1024 * 1024;

// Cross-machine control (docs/design.md「跨机派活」): another Mac running heya is a
// "computer". We reach it over SSH — the same trust boundary review/collect.ts and
// owner-sessions.ts already use — and run its own hardened `heya-aiw <seat> <workdir>
// <prompt>` there. SSH is the authentication; we add no token of our own and never
// touch the remote daemon's socket. The registry lives in heya home, not the daemon.

// sessions: set by `heya computer sessions` once task sessions can run there —
// its home, and the SSH host that reaches this Mac from it (agent/remote-session.ts).
// peer: the same Mac as another of the owner's computers (its name or device id on the Computers page):
// a task named by this SSH name goes there whole (computers/handoff.ts) while it takes tasks, not over SSH.
export type Computer = { name: string; host: string; root: string; sessions?: { home: string; back: string }; peer?: string };
type Registry = { computers: Computer[] };

// Seats heya-aiw accepts come from the owner's config, as the HEYA_AIW_SEATS=… its tool
// commands set (bin/heya-aiw); the same list goes to the remote heya-aiw with the
// dispatch. We validate here too so a bad seat never reaches the remote shell;
// dispatch still defers to heya-aiw for the final word.
const AIW_SEATS = /^[a-z0-9][a-z0-9-]{0,39}:[1-9][0-9]{0,4}(:rw)?(,[a-z0-9][a-z0-9-]{0,39}:[1-9][0-9]{0,4}(:rw)?)*$/;
export function configuredAiwSeats(tools: Record<string, { argv: string[] }> | undefined): string | undefined {
  for (const tool of Object.values(tools ?? {})) {
    if (!tool.argv.some(arg => arg.endsWith('/heya-aiw'))) continue;
    const value = tool.argv.find(arg => arg.startsWith('HEYA_AIW_SEATS='))?.slice('HEYA_AIW_SEATS='.length);
    if (value !== undefined && AIW_SEATS.test(value)) return value;
  }
  return undefined;
}
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
// A project is a path segment under the remote ~/code (nesting like `ai/heya` is fine).
const PROJECT = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,127}$/;
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'];
// An SSH host alias or address as ~/.ssh/config takes it; never an option or shell text.
export const HOST = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

export type RemoteExec = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number | null; stdout: string; stderr: string }>;
// dispatchOff: the owner's local dispatch switch (aiw off). A cross-machine dispatch
// reads it on the sending side the way aiw's own hook reads it locally — the remote
// aiw only ever sees the target Mac's switch, so without this the owner's "off" here
// would not hold. Left out (CLI without config), dispatch is treated as on.
// aiwSeats: the HEYA_AIW_SEATS list from the owner's config (configuredAiwSeats).
export type RemoteDeps = { home: string; exec?: RemoteExec; now?: () => number; dispatchOff?: () => boolean; aiwSeats?: string;
  // `heya computer sessions`: installs what task sessions need over there (agent/remote-setup.ts).
  setupSessions?: (computer: Computer, back: string) => Promise<{ home: string; log: string[] }> };

const run: RemoteExec = (file, args, timeoutMs) => new Promise(resolve => {
  execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
    const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? 255 : 0;
    resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '' });
  });
});

// POSIX single-quote escaping: everything between the quotes is literal; a quote ends
// the run, so `'` becomes `'\''`. The remote prompt is user text — this is what keeps
// it a single argument and not shell to run.
import { shellQuote as shq } from '../security/shell.ts';

function registryPath(home: string): string { return join(home, 'computers.json'); }

export function readRegistry(home: string): Registry {
  const path = registryPath(home);
  if (!existsSync(path)) return { computers: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Registry;
    const computers = Array.isArray(parsed?.computers) ? parsed.computers.filter(c => c && typeof c.name === 'string' && typeof c.host === 'string') : [];
    return { computers: computers.map(c => ({ name: c.name, host: c.host, root: typeof c.root === 'string' && c.root ? c.root : '~/code',
      ...(c.sessions && typeof c.sessions.home === 'string' && /^\/[^\0\n'"]*$/.test(c.sessions.home) && typeof c.sessions.back === 'string' && HOST.test(c.sessions.back)
        ? { sessions: { home: c.sessions.home, back: c.sessions.back } } : {}),
      ...(typeof c.peer === 'string' && c.peer.trim() ? { peer: c.peer.trim() } : {}) })) };
  } catch { return { computers: [] }; }
}

function writeRegistry(home: string, registry: Registry): void {
  if (!existsSync(home)) mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = registryPath(home);
  writeFileSync(path, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
  privateFiles.protect(path, 0o600);
}

function find(registry: Registry, name: string): Computer {
  const computer = registry.computers.find(c => c.name === name);
  if (!computer) throw new Error(`computer: 没有这台机器「${name}」，先 heya computer add ${name} <ssh-host>`);
  return computer;
}

// Read the remote LaunchAgent like Heya does to find the installed checkout.
const findRemoteWrapper = `wrapper=
for label in ai.heya.daemon ai.heya.peer-daemon; do
  plist="$HOME/Library/LaunchAgents/$label.plist"
  i=1
  while entry=$(/usr/bin/plutil -extract ProgramArguments.$i raw -o - "$plist" 2>/dev/null); do
    case "$entry" in
      /*/src/cli.ts)
        candidate="\${entry%/src/cli.ts}/bin/heya-aiw"
        if [ -f "$candidate" ] && [ -x "$candidate" ]; then
          wrapper="$candidate"
          break 2
        fi
        ;;
    esac
    i=$((i + 1))
  done
done
if [ -z "$wrapper" ]; then
  wrapper=$(whence -p heya-aiw) || wrapper=/Applications/Heya.app/Contents/Resources/engine/heya/bin/heya-aiw
fi
if [ ! -f "$wrapper" ] || [ ! -x "$wrapper" ]; then
  echo 'computer: 远程电脑找不到可执行的 heya-aiw' >&2
  exit 64
fi`;

function dispatchCommand(seat: string, project: string, prompt: string, seats: string): string {
  // The remote shell expands HOME, and the validated project and seat list are shell-safe.
  // AIW_NO_FORWARD keeps the dispatch on the selected Mac.
  const inner = `${findRemoteWrapper}
[ "$("$wrapper" --capabilities)" = named-receiver-v1 ] || exit 64
exec env AIW_NO_FORWARD=1 HEYA_AIW_SEATS=${seats} "$wrapper" ${seat} "$HOME/code/${project}" ${shq(prompt)}`;
  return `zsh -lc ${shq(inner)}`;
}

export async function runComputer(args: string[], deps: RemoteDeps): Promise<string> {
  const exec = deps.exec ?? run;
  const sub = args[1];
  const usage = 'computer: 用法 heya computer list | heya computer add <名> <ssh-host> [--root <目录>] | heya computer rm <名> | heya computer projects <名> | heya computer dispatch <名> <座位> <项目> (<说明文件>|-) [--dry-run] | heya computer sessions <名> --back <它连回本机的 ssh-host>';

  if (sub === 'add') {
    const [, , name, host] = args;
    const rootFlag = args.indexOf('--root');
    const root = rootFlag >= 0 ? args[rootFlag + 1] : undefined;
    if (!name || !NAME.test(name) || !host || (rootFlag >= 0 && !root)) throw new Error(usage);
    const registry = readRegistry(deps.home);
    const computers = registry.computers.filter(c => c.name !== name);
    // Re-adding the same host keeps its session setup and its link to the computer it is.
    const same = registry.computers.find(c => c.name === name && c.host === host);
    computers.push({ name, host, root: root ?? '~/code', ...(same?.sessions ? { sessions: same.sessions } : {}), ...(same?.peer ? { peer: same.peer } : {}) });
    computers.sort((a, b) => a.name.localeCompare(b.name));
    writeRegistry(deps.home, { computers });
    return `已登记 ${name} → ${host}（根目录 ${root ?? '~/code'}）`;
  }

  if (sub === 'sessions') {
    const [, , name, flag, back] = args;
    if (!name || flag !== '--back' || !back || !HOST.test(back) || args.length !== 5 || !deps.setupSessions) throw new Error(usage);
    const registry = readRegistry(deps.home);
    const computer = find(registry, name);
    const { home, log } = await deps.setupSessions(computer, back);
    writeRegistry(deps.home, { computers: registry.computers.map(c => c.name === name ? { ...c, sessions: { home, back } } : c) });
    return [...log, `${name} 可以跑任务会话了：heya task start --machine ${name} --cwd <那边的绝对目录> …`].join('\n');
  }

  if (sub === 'rm') {
    const name = args[2];
    if (!name) throw new Error(usage);
    const registry = readRegistry(deps.home);
    const computers = registry.computers.filter(c => c.name !== name);
    if (computers.length === registry.computers.length) throw new Error(`computer: 没有这台机器「${name}」`);
    writeRegistry(deps.home, { computers });
    return `已移除 ${name}`;
  }

  if (sub === 'list') {
    const registry = readRegistry(deps.home);
    if (!registry.computers.length) return '没有登记任何机器，用 heya computer add <名> <ssh-host> 添加';
    const rows = await Promise.all(registry.computers.map(async c => {
      const result = await exec(localProgram('/usr/bin/ssh'), [...SSH_OPTS, c.host, 'echo ok'], 10_000);
      const reach = result.code === 0 && result.stdout.trim() === 'ok' ? '可达' : result.code === 255 ? '不可达' : '异常';
      return `- ${c.name}（${c.host}，${c.root}）：${reach}${c.sessions ? '，能跑任务' : ''}`;
    }));
    return rows.join('\n');
  }

  if (sub === 'projects') {
    const registry = readRegistry(deps.home);
    const computer = find(registry, args[2] ?? '');
    // Git repos directly under the remote root — the dirs heya-aiw will accept as a workdir.
    const remote = `zsh -lc ${shq(`for d in ${computer.root}/*/ ${computer.root}/*/*/; do [ -d "$d.git" ] && printf '%s\\n' "\${d#${computer.root}/}"; done 2>/dev/null`)}`;
    const result = await exec(localProgram('/usr/bin/ssh'), [...SSH_OPTS, computer.host, remote], 20_000);
    if (result.code === 255) throw new Error(`computer: ${computer.name} 不可达（${result.stderr.trim() || 'ssh 失败'}）`);
    const projects = result.stdout.split('\n').map(line => line.replace(/\/$/, '').trim()).filter(Boolean);
    return projects.length ? projects.map(p => `- ${p}`).join('\n') : `${computer.name} 的 ${computer.root} 下没有 git 项目`;
  }

  if (sub === 'dispatch') {
    // The owner's local dispatch switch holds here too, so "aiw off" stops cross-machine
    // dispatch; checked before --dry-run so even a preview is refused while it is off.
    if (deps.dispatchOff?.()) throw new Error(`computer: ${callName()}关着派单（aiw off），这一单没有派出`);
    const dryIndex = args.indexOf('--dry-run');
    const dry = dryIndex >= 0;
    const rest = dry ? args.filter((_, i) => i !== dryIndex) : args;
    const [, , name, seat, project, promptArg] = rest;
    if (!name || !seat || !project || promptArg === undefined) throw new Error(usage);
    const seats = deps.aiwSeats !== undefined && AIW_SEATS.test(deps.aiwSeats) ? deps.aiwSeats : undefined;
    if (seats === undefined) throw new Error('computer: 配置里没有 heya-aiw 的座位名单（工具命令里的 HEYA_AIW_SEATS=…），不派');
    const names = seats.split(',').map(entry => entry.split(':')[0]!);
    if (!names.includes(seat)) throw new Error(`computer: 未知座位「${seat}」，可用：${names.join(' ')}`);
    if (!PROJECT.test(project) || project.includes('..')) throw new Error(`computer: 项目名不合法「${project}」`);
    // A prompt file (what heya's dispatch scan reads before this leaves the Mac) or
    // stdin; never inline text, so the agent path always has a file to scan.
    let prompt: string;
    if (promptArg === '-') prompt = readFileSync(0, 'utf8');
    else {
      try {
        if (statSync(promptArg).size > PROMPT_LIMIT) throw new Error('too big');
        prompt = readFileSync(promptArg, 'utf8');
      } catch { throw new Error(`computer: 读不了说明文件「${promptArg}」（要是 1 MiB 以内的 UTF-8 文本文件）`); }
    }
    if (!prompt.trim()) throw new Error('computer: 说明为空');
    if (Buffer.byteLength(prompt, 'utf8') > PROMPT_LIMIT) throw new Error('computer: 说明过长（上限 1 MiB）');

    const registry = readRegistry(deps.home);
    const computer = find(registry, name);
    const remote = dispatchCommand(seat, project, prompt, seats);
    if (dry) return `# 将在 ${computer.name}（${computer.host}）上执行：\n/usr/bin/ssh ${SSH_OPTS.join(' ')} ${computer.host} ${shq(remote)}`;

    // Foreground: heya-aiw blocks until the remote agent finishes (its own timeout caps it).
    const result = await exec(localProgram('/usr/bin/ssh'), [...SSH_OPTS, computer.host, remote], 1_300_000);
    const out = [result.stdout.trimEnd(), result.stderr.trim() ? `[stderr]\n${result.stderr.trim()}` : ''].filter(Boolean).join('\n');
    if (result.code === 255) throw new Error(`computer: ${computer.name} 不可达或 ssh 失败\n${out}`);
    return out || `（${computer.name} 上 heya-aiw 退出码 ${result.code}，无输出）`;
  }

  throw new Error(usage);
}
