import { readAgyQuota } from './runners/agy-quota.ts';
import { isWindows, localProgram } from '../platform/index.ts';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { atomicWritePrivate } from '../store/atomic.ts';
import { join } from 'node:path';
import { loginShell, shellQuote } from '../security/shell.ts';
import type { Probe } from './claude-auth.ts';

// Claude Code / codex upgrades: the version each CLI had when last seen is
// kept in $HEYA_HOME/cli-versions.json. When it changes, one short headless turn
// shows whether the new CLI still starts and answers; when it does not, the owner
// gets a Bark. The daemon checks every CLI_CHECK_MS; `heya doctor` shows the record.
export const CLI_KINDS = ['claude', 'codex', 'agy'] as const;
export type CliKind = typeof CLI_KINDS[number];
export const CLI_CHECK_MS = 6 * 3_600_000;
export type CliProbe = 'ok' | 'failed';
export type CliRecord = { version: string; seenAt: number; probe?: CliProbe; probedAt?: number; from?: string };
export type CliVersions = Partial<Record<CliKind, CliRecord>>;
export type CliWatchDeps = {
  home: string; now(): number; log(line: string): void;
  // The version the CLI reports now; none when it is not installed or does not answer.
  version(kind: CliKind): Promise<string | undefined>;
  probe(kind: CliKind): Promise<CliProbe>;
  // The new version failed its probe.
  alert(kind: CliKind, from: string, to: string): void;
};

const file = (home: string) => join(home, 'cli-versions.json');
export function readCliVersions(home: string): CliVersions {
  try {
    const value = JSON.parse(readFileSync(file(home), 'utf8')) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as CliVersions : {};
  } catch { return {}; }
}
function writeCliVersions(home: string, versions: CliVersions): void {
  const path = file(home);
  atomicWritePrivate(path, JSON.stringify(versions, null, 2) + '\n');
}

// The first sighting only records the version: there is nothing it changed from.
export async function checkCliVersions(deps: CliWatchDeps): Promise<void> {
  for (const kind of CLI_KINDS) {
    const version = await deps.version(kind);
    if (version === undefined) continue;
    const known = readCliVersions(deps.home)[kind];
    if (known?.version === version) continue;
    if (!known) { writeCliVersions(deps.home, { ...readCliVersions(deps.home), [kind]: { version, seenAt: deps.now() } }); continue; }
    deps.log(`cli watch: ${kind} ${known.version} -> ${version}, probing`);
    const probe = await deps.probe(kind);
    writeCliVersions(deps.home, { ...readCliVersions(deps.home), [kind]: { version, seenAt: deps.now(), probe, probedAt: deps.now(), from: known.version } });
    deps.log(`cli watch: ${kind} ${version} probe ${probe}`);
    if (probe !== 'ok') deps.alert(kind, known.version, version);
  }
}

// The daemon's: at most one check at a time, the first a minute after start.
export function cliWatcher(deps: CliWatchDeps, startedAt: number): { tick(at: number): void } {
  let due = startedAt + 60_000, running = false;
  return {
    tick(at) {
      if (running || at < due) return;
      running = true;
      due = at + CLI_CHECK_MS;
      void checkCliVersions(deps).catch(() => deps.log('cli watch: check failed')).finally(() => { running = false; });
    },
  };
}

// In an interactive login shell, as hc runs the sessions (hc.ts), so the CLI found
// is the one the sessions get:.zshrc may put another install first. The program and
// its arguments are quoted into the -c line: a startup file that clears the positional
// parameters (`set --`) must not leave exec with nothing.
export function login(command: string, args: string[], cwd: string, timeoutMs: number, extra: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const shell = isWindows ? localProgram(command) : loginShell();
  const env: NodeJS.ProcessEnv = isWindows ? { ...process.env, DISABLE_AUTO_UPDATE: 'true', ...extra } : { HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG ?? 'en_US.UTF-8', PATH: process.env.PATH,
    SHELL: shell, DISABLE_AUTO_UPDATE: 'true', ...extra };
  const path = command === 'agy' && extra.BROWSER ? `export PATH=${shellQuote(extra.PATH ?? '')}; ` : '';
  const script = `${path}exec ${[command, ...args].map(shellQuote).join(' ')}`;
  return new Promise(resolve => {
    const child = execFile(shell, isWindows ? args : ['-l', '-i', '-c', script, 'heya-cli-watch'],
      { cwd, env, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' }));
    // `codex exec` waits for more of the prompt on an open stdin.
    child.stdin?.end();
  });
}
export function parseVersion(text: string): string | undefined {
  return /\bv?(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(text)?.[1];
}
export async function cliVersion(kind: CliKind, cwd: string): Promise<string | undefined> {
  const { code, stdout } = await login(kind, ['--version'], cwd, 30_000);
  return code === 0 ? parseVersion(stdout) : undefined;
}
// One headless turn. Claude's is the login probe (claude-auth.ts); codex answers in a
// read-only sandbox, nothing kept: with agent.api, on its provider (codexApi:
// the `-c` overrides and model; codex runs the key command itself).
export type CodexApi = { args: string[] };
export function cliProbe(cwd: string, claude: Probe, token: () => Promise<string | undefined>, codexApi?: CodexApi): (kind: CliKind) => Promise<CliProbe> {
  return async kind => {
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    if (kind === 'claude') return await claude(await token()) === 'ok' ? 'ok' : 'failed';
    if (kind === 'agy') return Array.isArray(await readAgyQuota()) ? 'ok' : 'failed';
    const { code, stdout } = await login('codex', ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--color', 'never',
      ...codexApi?.args ?? [], 'Reply with the single word OK.'], cwd, 180_000);
    return code === 0 && /\bOK\b/.test(stdout) ? 'ok' : 'failed';
  };
}

// The alert as one manual NotifyHub message (its admin message-send): only to
// the configured recipients, by Bark, whatever their subscriptions; never retried.
export function cliAlertMessage(kind: CliKind, from: string, to: string, recipients: readonly string[]): string {
  const name = kind === 'claude' ? 'Claude Code' : kind === 'agy' ? 'Antigravity' : 'Codex';
  return JSON.stringify({ title: `${name} 升级后试跑没通过`,
    body: `${name} 从 ${from} 升到 ${to}，heya 试着起一轮没成功，用它的会话可能会出问题。在终端跑 heya doctor 看看，或先退回旧版本。`,
    target_type: 'recipients', recipient_keys: recipients, channels: ['bark'] });
}
export function sendCliAlert(command: readonly string[], message: string, log: (line: string) => void): void {
  // Its output is not logged: it may name recipients.
  const child = execFile(command[0]!, [...command.slice(1), message], { env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG ?? 'en_US.UTF-8' },
    timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 }, error => log(error ? 'cli watch: alert not sent (or its result is unknown)' : 'cli watch: alert sent'));
  child.stdin?.end();
}

