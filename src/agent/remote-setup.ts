import { isWindows, localProgram } from '../platform/index.ts';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { join } from 'node:path';
import { renderCheckout } from '../daemon/checkout.ts';
import type { Computer } from '../seats/remote.ts';
import { REMOTE_HC_SESSION, remoteDir, remoteHcSocket, sshArgs, sshCall } from './remote-session.ts';

// `heya computer sessions <name> --back <host>`: what task sessions need on that Mac.
// herdr-core (this Mac's binary) runs there as a LaunchAgent in the owner's GUI
// session, so the agent reads that Mac's keychain login like a terminal tab would.
// ~/.heya-remote/bin holds the shims a session runs for bin/heya and bin/heya-hook,
// which hand each call back over `ssh <back>` to bin/heya-remote here.

const LABEL = 'ai.heya.hc-remote';

const installedRuntime = `i=1
while arg=$(/usr/bin/plutil -extract ProgramArguments.$i raw -o - "$plist" 2>/dev/null); do
  case "$arg" in /*/src/cli.ts) break ;; esac
  i=$((i + 1))
done
case "$arg" in /*/src/cli.ts) ;; *) exit 1 ;; esac
node=$(/usr/bin/plutil -extract ProgramArguments.$((i - 1)) raw -o - "$plist")
checkout=\${arg%/src/cli.ts}`;

// The peer daemon is installed separately. Render on that Mac with its own
// checkout, Node and HEYA_HOME, all taken from its installed daemon plist.
export const peerWatchdogSetup = `set -eu
agents="$HOME/Library/LaunchAgents"
plist="$agents/ai.heya.peer-daemon.plist"
[ -f "$plist" ] || exit 0
HEYA_HOME=$(/usr/bin/plutil -extract EnvironmentVariables.HEYA_HOME raw -o - "$plist")
export HEYA_HOME
${installedRuntime}
[ -x "$checkout/bin/heya-watchdog" ] || exit 1
umask 077
tmp=$(mktemp "$agents/.ai.heya.peer-watchdog.XXXXXX")
trap 'rm -f "$tmp"' EXIT
cd "$checkout"
"$node" "$arg" launchd render peer-watchdog > "$tmp"
/usr/bin/plutil -lint "$tmp" >/dev/null
mv -f "$tmp" "$agents/ai.heya.peer-watchdog.plist"
echo rendered
`;

// Coordinator jobs are generated only when the remote primary instance declares a peer.
export const coordinatorSetup = `set -eu
agents="$HOME/Library/LaunchAgents"
plist="$agents/ai.heya.daemon.plist"
[ -f "$plist" ] || exit 0
HEYA_HOME=$(/usr/bin/plutil -extract EnvironmentVariables.HEYA_HOME raw -o - "$plist")
export HEYA_HOME
[ -f "$HEYA_HOME/config.json" ] || exit 0
${installedRuntime}
configured=$("$node" -p 'Boolean(JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")).deploy?.peer)' "$HEYA_HOME/config.json")
[ "$configured" = true ] || exit 0
checkout="\${HEYA_LIVE:-$HOME/code/ai/heya-live}"
umask 077
mkdir -p "$HEYA_HOME/logs"
busy=0
for job in deploy merge; do
  mkdir -p "$HEYA_HOME/$job-queue"
  tmp=$(mktemp "$agents/.ai.heya.$job.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  "$node" "$checkout/src/cli.ts" launchd render "$job" --checkout "$checkout" > "$tmp"
  /usr/bin/plutil -lint "$tmp" >/dev/null
  target="$agents/ai.heya.$job.plist"
  if [ ! -f "$target" ]; then
    mv -f "$tmp" "$target"
  elif ! cmp -s "$target" "$tmp"; then
    "$checkout/bin/launchd-safe" reload "ai.heya.$job" "$target" "$tmp" --if-loaded || {
      rc=$?
      [ "$rc" -eq 75 ] || exit "$rc"
      rm -f "$tmp"
      echo "ai.heya.$job 正忙，稍后重试"
      busy=1
      continue
    }
  fi
  rm -f "$tmp"
  "$checkout/bin/launchd-safe" ensure "ai.heya.$job" "$target" || {
    rc=$?
    [ "$rc" -eq 75 ] || exit "$rc"
    echo "ai.heya.$job 正忙，稍后重试"
    busy=1
  }
done
if [ "$busy" -eq 0 ]; then echo coordinator-rendered; fi
`;

type Exec = (file: string, args: string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;
const exec: Exec = (file, args, input) => new Promise(resolve => {
  const child = execFile(file, args, { timeout: 120_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) =>
    resolve({ code: error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 255) : 0, stdout, stderr }));
  if (input !== undefined) child.stdin?.end(input);
});

// One file serves as both shims: run as heya-hook it relays a hook, else a heya command.
export function shimText(machine: string, back: string, relay: string): string {
  return `#!/usr/bin/python3 -I
# heya 任务会话跨机转发（heya computer sessions 生成，别手改）：把 hook 和 heya 命令交回 ${back} 上的 heya。
import json, os, shlex, subprocess, sys
MACHINE, BACK, RELAY = ${JSON.stringify(machine)}, ${JSON.stringify(back)}, ${JSON.stringify(relay)}
here = os.path.dirname(os.path.abspath(__file__))
mode = 'hook' if os.path.basename(sys.argv[0]) == 'heya-hook' else 'heya'
argv = sys.argv[1:]
if mode == 'hook' and argv[:1] == ['SessionStart'] and os.environ.get('CLAUDE_ENV_FILE'):
    line = "export PATH=%s:%s:\\"$PATH\\"\\n" % (shlex.quote(os.path.join(here, 'agent')), shlex.quote(here))
    try:
        path = os.environ['CLAUDE_ENV_FILE']
        current = open(path).read() if os.path.exists(path) else ''
        if line not in current:
            open(path, 'a').write(line)
    except OSError:
        pass
header = json.dumps({'v': 1, 'mode': mode, 'token': os.environ.get('HEYA_AGENT_TOKEN', ''), 'argv': argv}) + '\\n'
proc = subprocess.Popen(['/usr/bin/ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', BACK,
                         shlex.join([RELAY, MACHINE])], stdin=subprocess.PIPE)
try:
    proc.stdin.write(header.encode())
    # heya reads stdin only for a '-' argument; a hook always gets its payload.
    if mode == 'hook' or '-' in argv:
        for chunk in iter(lambda: sys.stdin.buffer.read(65536), b''):
            proc.stdin.write(chunk)
    proc.stdin.close()
except BrokenPipeError:
    pass
sys.exit(proc.wait())
`;
}

export function plistText(home: string): string {
  const env = [`HOME=${home}`, `USER=${home.split('/').at(-1)}`, `LOGNAME=${home.split('/').at(-1)}`, 'SHELL=/bin/zsh', 'LANG=en_US.UTF-8', 'TERM=xterm-256color',
    `PATH=${home}/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, `HC_SESSION=${REMOTE_HC_SESSION}`];
  const xml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>/usr/bin/env</string><string>-i</string>${env.map(v => `<string>${xml(v)}</string>`).join('')}<string>${xml(home)}/.local/bin/herdr-core</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>WorkingDirectory</key><string>${xml(home)}</string>
  <key>StandardOutPath</key><string>${xml(home)}/Library/Logs/heya-remote/hc.out.log</string>
  <key>StandardErrorPath</key><string>${xml(home)}/Library/Logs/heya-remote/hc.err.log</string>
</dict></plist>
`;
}

export async function setupSessions(computer: Computer, back: string, run: Exec = exec): Promise<{ home: string; log: string[] }> {
  if (isWindows) throw new Error('Windows 暂不支持跨机托管会话');
  const ssh = (command: string, input?: string) => run(localProgram('/usr/bin/ssh'), sshArgs(computer.host, command), input);
  const log: string[] = [], repo = renderCheckout();
  const probe = await ssh('printf "%s\\n" "$HOME"; command -v python3 >/dev/null && echo py; command -v claude >/dev/null || zsh -lc "command -v claude" >/dev/null 2>&1 && echo claude');
  if (probe.code !== 0) throw new Error(`computer: ${computer.name} 连不上（${probe.stderr.trim() || 'ssh 失败'}）`);
  const [home, ...flags] = probe.stdout.trim().split('\n');
  if (!home || !/^\/[^\0\n'"]*$/.test(home)) throw new Error('computer: 取不到那边的 HOME');
  if (!flags.includes('py')) throw new Error(`computer: ${computer.name} 没有 python3（转发脚本要用）`);
  if (!flags.includes('claude')) log.push(`注意：${computer.name} 的登录 shell 里找不到 claude`);
  // The way back must land on this Mac, or hooks would ask some other heya.
  const backName = await ssh(`/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=10 ${back} hostname`);
  const here = hostname().replace(/\.local$/, '');
  if (backName.code !== 0 || backName.stdout.trim().replace(/\.local$/, '') !== here)
    throw new Error(`computer: 从 ${computer.name} 用 ssh ${back} 回不到这台（${here}），先在那边配好免密 SSH`);
  const dir = remoteDir({ home });
  const core = join(homedir(), '.local', 'bin', 'herdr-core');
  const mkdirs = await ssh(`mkdir -p ~/.local/bin ${dir}/bin/agent ${dir}/agent ${dir}/tasks ~/Library/Logs/heya-remote && chmod 700 ${dir} ${dir}/agent`);
  if (mkdirs.code !== 0) throw new Error('computer: 建目录失败');
  const copy = async (source: string, target: string) => {
    const result = await run(localProgram('/usr/bin/scp'), ['-q', '-o', 'BatchMode=yes', source, `${computer.host}:${target}`]);
    if (result.code !== 0) throw new Error(`computer: 复制 ${source} 失败`);
  };
  await copy(core, '.local/bin/herdr-core.new');
  for (const name of readdirSync(join(repo, 'bin', 'agent'))) await copy(join(repo, 'bin', 'agent', name), `${dir}/bin/agent/${name}`);
  // Tasks there check a repository against its remote and this Mac's copy first; its copies are pulled every 15 minutes.
  // Heya for friends ships without it (scripts/engine.ts OWNER_ONLY).
  const repoSync = existsSync(join(repo, 'bin', 'repo-sync'));
  if (repoSync) await copy(join(repo, 'bin', 'repo-sync'), `${dir}/bin/repo-sync`);
  const shim = shimText(computer.name, back, join(repo, 'bin', 'heya-remote'));
  const write = async (path: string, text: string, mode: string) => {
    const result = await ssh(`umask 077 && cat > ${path}.tmp && chmod ${mode} ${path}.tmp && mv ${path}.tmp ${path}`, text);
    if (result.code !== 0) throw new Error(`computer: 写 ${path} 失败`);
  };
  await write(`${dir}/bin/heya`, shim, '755');
  await write(`${dir}/bin/heya-hook`, shim, '755');
  await write(`~/Library/LaunchAgents/${LABEL}.plist`, plistText(home), '644');
  // Sessions running there end with the core, so a running one is never restarted:
  // a new binary takes over at its next start.
  const start = await ssh([
    'cd ~/.local/bin && if cmp -s herdr-core.new herdr-core; then rm herdr-core.new; else mv herdr-core.new herdr-core; fi',
    `if launchctl print gui/$(id -u)/${LABEL} >/dev/null 2>&1; then echo running; else launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${LABEL}.plist && echo started; fi`,
  ].join(' && '));
  if (start.code !== 0) throw new Error('computer: 启动 herdr-core 失败');
  log.push(start.stdout.includes('running') ? 'herdr-core 已在运行' : '已启动 herdr-core');
  if (repoSync) {
    const pull = await ssh(`chmod 755 ${dir}/bin/repo-sync && ${dir}/bin/repo-sync install-launchd`);
    log.push(pull.code === 0 ? '仓库每 15 分钟自动拉取已装好' : `注意：仓库自动拉取没装上（${pull.stderr.trim() || '失败'}）`);
  }
  const call = sshCall(computer.host, remoteHcSocket({ home }));
  for (let i = 0; ; i++) {
    try { const reply = await call('server.status', {}, 5_000) as { result?: unknown }; if (reply?.result) break; }
    catch { /* Still starting. */ }
    if (i >= 10) throw new Error('computer: herdr-core 起不来，看那边 ~/Library/Logs/heya-remote/hc.err.log');
    await new Promise(resolve => setTimeout(resolve, 1_000));
  }
  const coordinator = await ssh('/bin/sh -s', coordinatorSetup);
  for (const line of coordinator.stdout.split('\n')) {
    if (/^ai\.heya\.(deploy|merge) 正忙，稍后重试$/.test(line)) log.push(line);
  }
  if (coordinator.code !== 0) log.push('注意：远端合入和部署模板设置失败');
  else if (coordinator.stdout.trim().endsWith('coordinator-rendered')) log.push('已生成远端合入和部署模板');
  const watchdog = await ssh('/bin/sh -s', peerWatchdogSetup);
  if (watchdog.code !== 0) log.push('注意：peer watchdog 模板未生成，检查 peer daemon 的 plist 和上线目录');
  else if (watchdog.stdout.trim() === 'rendered') log.push('已生成 ai.heya.peer-watchdog.plist');
  log.push(`hook 和 heya 命令经 ssh ${back} 回到这台`);
  return { home, log };
}
