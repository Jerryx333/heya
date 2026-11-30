import { readAgyQuota, type AgyBucket } from '../agent/runners/agy-quota.ts';
import { commands, isWindows, heyaStateHome } from '../platform/index.ts';
// Local sign-ins: ask the CLI, never inspect credentials.
import { CLI_KINDS, login, parseVersion, type CliKind } from '../agent/cli-watch.ts';
import { windowsBoundTool } from '../platform/windows-tool-bindings.ts';
import { readConfig } from '../config/index.ts';
import { codexHome, isLocalCodex } from '../config/accounts.ts';
import { spawnSync } from 'node:child_process';
import { loginShell, shellQuote } from '../security/shell.ts';

// OSC 7501 support: docs/design/agent.md, “分身模式”, runtime status requirement.
export const MIN_CLI_VERSION = { claude: '2.1.295', codex: '0.165.0', agy: '1.5.1' } as const;
export type LocalCli = {
  kind: 'claude' | 'chatgpt' | 'agy'; cli: 'Claude Code' | 'Codex' | 'Antigravity'; found: boolean;
  quota?: AgyBucket[]; version?: string; signedIn: boolean | null; tooOld: boolean; added: boolean; minVersion: string;
};
type Run = (command: string, args: string[], cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv) => Promise<{ code: number | null; stdout: string; stderr?: string }>;
export const cliOlder = (version: string, min: string): boolean => {
  const parts = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version), b = min.split('.').map(Number);
  if (!parts) return true; // Unreadable is not proven new enough.
  const a = parts.slice(1, 4).map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return /^[-a-z]/i.test(parts[4]!); // A prerelease of the minimum (0.165.0-beta, 0.165.0beta) is not the supported release.
};

// A factory keeps fake execution and time isolated in offline tests. Concurrent reads
// share the in-flight probe; only CLI facts are cached, never the configured accounts.
// `only`: just that CLI (adding one need not wait for the other); each CLI is cached on its own.
export function localCliDetector(run: Run = login, now: () => number = Date.now): (heyaHome: string, only?: LocalCli['kind']) => Promise<LocalCli[]> {
  const cache = new Map<string, { until: number; pending: Promise<LocalCli> }>();
  async function probe(kind: CliKind, cwd: string): Promise<LocalCli> {
    const result: LocalCli = { kind: kind === 'codex' ? 'chatgpt' : kind, cli: kind === 'claude' ? 'Claude Code' : kind === 'agy' ? 'Antigravity' : 'Codex',
      found: false, signedIn: null, tooOld: false, added: false, minVersion: MIN_CLI_VERSION[kind] };
    const env = kind === 'codex' ? { CODEX_HOME: codexHome(undefined) } : {};
    const call = (command: string, args: string[]) => run(command, args, cwd, 10_000, env);
    try {
      if (isWindows) {
        if (!((kind === 'agy' ? undefined : windowsBoundTool(cwd, kind)) ?? commands.findExecutable(kind))) return result;
      } else {
        const where = await call('/usr/bin/which', [kind]);
        if (where.code !== 0 || !where.stdout.trim()) return result;
      }
      result.found = true;
      const version = await call(kind, ['--version']);
      const parsed = version.code === 0 ? parseVersion(version.stdout) : undefined;
      if (parsed) { result.version = parsed; result.tooOld = cliOlder(parsed, result.minVersion); }
      if (kind === 'agy') {
        const quota = await readAgyQuota((bin, args, opts) => run(bin, args, cwd, opts.timeout, opts.env));
        result.signedIn = Array.isArray(quota) ? true : quota === 'signed-out' ? false : null;
        if (Array.isArray(quota)) result.quota = quota;
        return result;
      }
      const auth = await call(kind, kind === 'claude' ? ['auth', 'status'] : ['login', 'status']);
      if (kind === 'claude') result.signedIn = claudeAuthStatus(auth.stdout);
      else {
        const text = `${auth.stdout}\n${auth.stderr ?? ''}`;
        if (/\bNot logged in\b/i.test(text)) result.signedIn = false;
        else if (auth.code === 0 && /\bLogged in\b/i.test(text)) result.signedIn = true;
      }
    } catch { /* A CLI that cannot answer is unknown, never assumed signed in. */ }
    return result;
  }
  const one = (heyaHome: string, kind: CliKind) => {
    const key = JSON.stringify([heyaHome, codexHome(undefined), kind]);
    let entry = cache.get(key);
    if (!entry || now() >= entry.until) {
      entry = { until: now() + 60_000, pending: probe(kind, heyaHome) };
      cache.set(key, entry);
    }
    return entry.pending;
  };
  return async (heyaHome, only) => {
    const kinds = only ? CLI_KINDS.filter(kind => (kind === 'codex' ? 'chatgpt' : kind) === only) : CLI_KINDS;
    const rows = await Promise.all(kinds.map(kind => one(heyaHome, kind)));
    const config = readConfig(heyaHome), accounts = Object.values(config.accounts ?? {});
    return rows.map(row => ({ ...row, added: row.kind === 'agy' ? Object.values(config.agents ?? {}).some(def => def.runner === 'agy') : accounts.some(account => row.kind === 'claude' ? account.kind === 'claude' : isLocalCodex(account)) }));
  };
}
export const detectLocalClis = localCliDetector();

// `claude auth status`'s loggedIn; null when it does not say. An interactive shell may print terminal escapes (OSC 7
// from.zshrc) before the JSON.
function claudeAuthStatus(stdout: string): boolean | null {
  try {
    const value: unknown = JSON.parse(stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1));
    return value && typeof value === 'object' && 'loggedIn' in value && typeof value.loggedIn === 'boolean' ? value.loggedIn : null;
  } catch { return null; }
}

// Whether Claude Code says it is signed in, asked once and waited for (the terminal commands that write a Claude
// account: `heya account add … claude`, `heya init --agent claude`). The same command and shell as the detector
// above; null when Claude Code is not there or does not say.
export function claudeSignedInNow(cwd: string): boolean | null {
  if (isWindows) {
    const executable = windowsBoundTool(heyaStateHome(), 'claude') ?? commands.findExecutable('claude');
    if (!executable) return null;
    const result = spawnSync(executable, ['auth', 'status'], { cwd, encoding: 'utf8', timeout: 10_000, windowsHide: true });
    return claudeAuthStatus(result.stdout ?? '');
  }
  const shell = loginShell();
  const done = spawnSync(shell, ['-l', '-i', '-c', `exec ${['claude', 'auth', 'status'].map(shellQuote).join(' ')}`, 'heya-cli-watch'], { cwd, encoding: 'utf8', timeout: 10_000,
    killSignal: 'SIGKILL', input: '', env: { HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG ?? 'en_US.UTF-8', PATH: process.env.PATH, SHELL: shell, DISABLE_AUTO_UPDATE: 'true' } });
  return done.status === null && done.error ? null : claudeAuthStatus(done.stdout ?? '');
}

export async function detectAgy(heyaHome: string): Promise<{ installed: boolean; version?: string; signedIn: 'yes' | 'no' | 'unknown'; quota?: AgyBucket[] }> {
  const [row] = await detectLocalClis(heyaHome, 'agy');
  return { installed: row?.found ?? false, version: row?.version,
    signedIn: row?.signedIn === true ? 'yes' : row?.signedIn === false ? 'no' : 'unknown', quota: row?.quota };
}
