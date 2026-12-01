import { commands, hcRuntimeEndpoint, isWindows, privateStateIssues } from '../platform/index.ts';
import { probeWindowsCliVersion, WINDOWS_CLI_PATH_FIX } from '../agent/windows-cli-version.ts';
import { execFile, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readConfig, type AgentConfig, type Config } from '../config/index.ts';
import { AiOnceError, aiOnce, type OnceAgent } from '../agent/once.ts';
import { Hc, doctorStartCommand, type DoctorStartResult } from '../agent/hc.ts';
import { login, parseVersion, readCliVersions, type CliKind, type CliVersions } from '../agent/cli-watch.ts';
import { openTaskColumns, STUCK_COLUMN_REASONS, type OpenTaskColumn } from '../channels/app/task-columns.ts';
import { readActiveCloudIdentity } from '../cloud/identity.ts';
import { OFFLINE_LIMIT_MS } from '../cloud/lock.ts';
import { runsFromEngine } from '../daemon/engine.ts';
import { lockHeld } from '../daemon/lock.ts';
import { lang, say } from '../l10n/index.ts';
import { redact } from '../security/redact.ts';
import { loginShell } from '../security/shell.ts';
import { recentStartExits, type StartExitRow } from '../store/start-exits.ts';
import type { Store } from '../store/index.ts';
import { AGENT_INSTALL, machine, type Machine } from './index.ts';
import { MIN_CLI_VERSION, cliOlder, localCliDetector, type LocalCli } from './local-cli.ts';
import { doctorStartRoot, prepareDoctorStart, type DoctorStart } from './doctor-start.ts';
import { launchMode } from './launch-mode.ts';
import { PERMISSIONS, readPrivacy, type PrivacyRecord } from './privacy.ts';

// Heya's checkup (decisions /): the same ten checks behind Heya's
// Checkup area and `heya doctor --heya`, so a friend can find what is wrong on their
// Mac, and we can see the same list in a feedback report. Every check is a small
// function over injected facts; the App route and the CLI share this file.
//
// The checks run in order. One that depends on an earlier one that failed is
// `skip` with「先修上面那项」, never a guessed result.

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skip';
export type DoctorAction = 'login' | 'account' | 'settings' | 'reinstall' | 'terminal' | 'tasks' | 'privacy';
export type DoctorCheck = {
  id: string; status: DoctorStatus; title: string; detail: string;
  fix?: string; action?: DoctorAction;
  // Machine-readable small facts: versions, exit codes, counts, paths, permission states.
  data?: Record<string, unknown>;
};
export type DoctorReport = { at: string; version: string; checks: DoctorCheck[] };
export type DoctorAgent = 'claude' | 'codex' | 'agy' | 'native-api' | 'aiw' | undefined;
export type AccountState = { state: 'ok' | 'unjoined' | 'revoked' | 'offline' | 'invalid'; days?: number };
export type LaunchState = 'loaded' | 'installed' | 'missing' | 'unknown';
export type StuckData = { queued: number; stuck: number; errored: number; taskId?: number; invariants?: { taskId: number; rule: string }[] };
export type DoctorHc = {
  sessionRunning(): Promise<boolean>;
  startDoctor(kind: 'claude' | 'codex' | 'agy', options: { name: string; cwd: string; timeoutMs?: number; model?: string; effort?: AgentConfig['effort']; settings?: string }): Promise<DoctorStartResult>;
  // Sweeps terminals an earlier checkup left; absent in tests and old cores.
  sweepDoctorTerminals?(): Promise<string[]>;
};

export type DoctorDeps = {
  home: string; heyaHome: string; uid: number; user: string;
  // The machine's own names (hostname and Mac computer name), for the screen.
  hosts?: string[];
  // The daemon's own node (`process.execPath`), whose privacy record the Permissions check reads.
  execPath: string;
  now(): number;
  version: string;
  config(): Config | undefined;
  agentKind(): DoctorAgent;
  engine: boolean;
  run(argv: string[], options?: { cwd?: string; timeoutMs?: number }): { status: number | null; stdout: string };
  shell(script: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }>;
  login(command: string, args: string[], cwd: string, timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr?: string }>;
  hc: DoctorHc;
  launchAgent(): LaunchState;
  daemonRunning(): boolean;
  account(): AccountState;
  cliVersions(): CliVersions;
  recentExits(since: number): StartExitRow[];
  stuck(): StuckData;
  head(url: string): Promise<boolean>;
  updateUrls?: string[];
  relayUrl?: string;
  // The servers this Mac's Heya account actually dials (cloud.json's nodes):
  // the network check asks them, and leaves the relay out when none is set.
  cloudUrls?: string[];
  privacy(): PrivacyRecord[];
  localClis(): Promise<LocalCli[]>;
  answer?: (prompt: string, timeoutMs: number, signal: AbortSignal) => Promise<string>;
  // Makes the real start's new folder and settings file (doctor-start.ts); absent in tests,
  // which then start in doctorStartRoot without settings.
  prepareStart?: (kind: 'claude' | 'codex') => DoctorStart;
};

const DAY = 86_400_000;
const EXIT_WINDOW_MS = 3_600_000;
const START_TIMEOUT_MS = 15_000;

// The checkup's own facts from this Mac. `db` is the daemon's open store in the App
// route, or a read-only heya.db opened by the CLI.
export type DoctorDepsOptions = {
  store?: Pick<Store, 'db' | 'prepare'>;
  db?: DatabaseSync;
  now?: () => number;
  version?: string;
  env?: NodeJS.ProcessEnv;
  recentExits?: (since: number) => StartExitRow[];
  head?: (url: string) => Promise<boolean>;
  shell?: DoctorDeps['shell'];
  login?: DoctorDeps['login'];
  hc?: DoctorHc;
  privacy?: () => PrivacyRecord[];
  localClis?: () => Promise<LocalCli[]>;
  answer?: DoctorDeps['answer'];
};

export function heyaVersion(): string {
  try { return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version; }
  catch { return '0.0.0'; }
}

const envList = (value: string | undefined): string[] =>
  (value ?? '').split(',').map(part => part.includes('=') ? part.slice(part.indexOf('=') + 1) : part).map(part => part.trim()).filter(Boolean);

// Where Heya for friends looks for updates (apps/desktop/scripts/build-dist.sh sets these
// in the App; tests and a checkout have neither). Product addresses, never owner data.
export function updateAddresses(env: NodeJS.ProcessEnv = process.env): string[] {
  const urls = [...envList(env.HEYA_UPDATE_URL), ...envList(env.HEYA_UPDATE_MIRRORS)];
  return [...new Set(urls.filter(url => /^https?:\/\//.test(url)))];
}

function httpUrl(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol === 'wss:') url.protocol = 'https:';
    else if (url.protocol === 'ws:') url.protocol = 'http:';
    return /^https?:$/.test(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

// The Mac's own names a screen may show: the host name and the computer name in
// System Settings. Neither is sent; both become <host>.
function hostNames(): string[] {
  const names = [hostname()];
  try {
    const found = spawnSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2_000 });
    if (found.status === 0 && found.stdout.trim()) names.push(found.stdout.trim());
  } catch { /* No scutil: the host name alone. */ }
  return [...new Set(names.flatMap(name => [name, name.replace(/\.local$/, '')]).filter(Boolean))];
}

export function doctorDeps(heyaHome: string, options: DoctorDepsOptions = {}): DoctorDeps {
  const now = options.now ?? Date.now;
  const env = options.env ?? process.env;
  const home = homedir();
  const user = userInfo().username;
  const uid = process.getuid?.() ?? 0;
  const db = options.db ?? options.store?.db;
  let config: Config | undefined;
  let configRead = false;
  const read = (): Config | undefined => {
    if (!configRead) { configRead = true; try { config = readConfig(heyaHome); } catch { config = undefined; } }
    return config;
  };
  const kind = (): DoctorAgent => {
    const value = read()?.agent?.kind as string | undefined;
    return value === 'claude' || value === 'codex' || value === 'agy' || value === 'native-api' || value === 'aiw' ? value : undefined;
  };
  const hc: DoctorHc = options.hc ?? (() => {
    const { session, address } = hcRuntimeEndpoint(read()?.agent?.herdrSession ?? 'heya', home, heyaHome);
    return new Hc({ socketPath: address, session, shell: loginShell(env) });
  })();
  const shell: DoctorDeps['shell'] = options.shell ?? ((script, timeoutMs) => new Promise(resolve => {
    const sh = loginShell(env);
    execFile(sh, ['-l', '-i', '-c', script, 'heya-heya-doctor'], {
      cwd: home, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
      env: { HOME: env.HOME ?? home, USER: env.USER ?? user, LANG: env.LANG ?? 'en_US.UTF-8', PATH: env.PATH ?? '', SHELL: sh, DISABLE_AUTO_UPDATE: 'true' },
    }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' }));
  }));
  const relayUrl = read()?.app?.relay?.url;
  // The nodes cloud.json dials: the network check asks the Heya account's own
  // servers, not only a relay a friend's build may never have configured.
  let cloudUrls: string[] = [];
  try { cloudUrls = readActiveCloudIdentity(join(heyaHome, 'cloud.json'))?.nodes.map(node => node.api) ?? []; } catch { /* The account check reports a broken file. */ }
  const loginFn: DoctorDeps['login'] = options.login ?? ((command, args, cwd, timeoutMs, extra) => login(command, args, cwd, timeoutMs, extra));
  return {
    home, heyaHome, uid, user, hosts: hostNames(), execPath: process.execPath, engine: runsFromEngine(),
    now, version: options.version ?? heyaVersion(), config: read, agentKind: kind,
    run: (argv, runOptions = {}) => {
      const result = spawnSync(argv[0]!, argv.slice(1), { cwd: runOptions.cwd ?? home, encoding: 'utf8', timeout: runOptions.timeoutMs ?? 15_000, killSignal: 'SIGKILL' });
      return { status: result.status, stdout: result.stdout ?? '' };
    },
    shell,
    login: loginFn,
    hc,
    launchAgent: () => launchAgentState(heyaHome),
    daemonRunning: () => lockHeld(join(heyaHome, 'daemon.lock')),
    account: () => accountState(heyaHome, now()),
    cliVersions: () => readCliVersions(heyaHome),
    recentExits: options.recentExits ?? (since => db === undefined ? [] : recentStartExits(db, since)),
    stuck: () => db === undefined ? { queued: 0, stuck: 0, errored: 0 } : stuckFromDb(db, now()),
    head: options.head ?? (async url => {
      try { const reply = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(3_000) }); return reply.status < 500; }
      catch { return false; }
    }),
    updateUrls: updateAddresses(env),
    ...(relayUrl === undefined ? {} : { relayUrl }),
    ...(cloudUrls.length === 0 ? {} : { cloudUrls }),
    privacy: options.privacy ?? (() => readPrivacy(heyaHome)),
    localClis: options.localClis ?? (() => localCliDetector(loginFn, now)(heyaHome)),
    prepareStart: agent => prepareDoctorStart(agent, heyaHome, join(home, '.claude')),
    answer: options.answer ?? (async (prompt, timeoutMs, signal) => {
      const agent = read()?.agent;
      if (!agent || (agent.kind !== 'claude' && agent.kind !== 'codex')) throw new AiOnceError('ai-unavailable');
      const once: OnceAgent = { kind: agent.kind, ...(agent.model === undefined ? {} : { model: agent.model }), ...(agent.api === undefined ? {} : { api: agent.api }) };
      return aiOnce({ agent: once, cwd: join(heyaHome, 'agent', 'probe'), prompt, timeoutMs, signal });
    }),
  };
}

// The startup item is installed when its plist is there, loaded when launchd knows it.
// Heya's App writes its own copy on a friend's Mac, so comparing against a freshly
// rendered plist would report a healthy startup item as broken.
// A peer or standby HEYA_HOME is run by its own job (launch-mode.ts).
export function launchAgentState(heyaHome: string, m: Machine = machine(heyaHome)): LaunchState {
  try {
    const { daemon: label, dir } = launchMode(heyaHome, m.launchAgents ?? join(m.home, 'Library', 'LaunchAgents'), m.home);
    if (!existsSync(join(dir, `${label}.plist`))) return 'missing';
    return m.run(['launchctl', 'print', `gui/${m.uid}/${label}`]).status === 0 ? 'loaded' : 'installed';
  } catch { return 'unknown'; }
}

export function accountState(heyaHome: string, now: number): AccountState {
  const path = join(heyaHome, 'cloud.json');
  let identity;
  try { identity = readActiveCloudIdentity(path); } catch { return { state: 'invalid' }; }
  if (!identity) return { state: 'unjoined' };
  if (identity.revoked) return { state: 'revoked' };
  let seen = 0;
  try { const at = (JSON.parse(readFileSync(join(heyaHome, 'cloud-seen.json'), 'utf8')) as { at?: unknown }).at; if (typeof at === 'number' && Number.isFinite(at)) seen = at; } catch {}
  let joined = 0;
  try { joined = statSync(path).mtimeMs; } catch {}
  const last = Math.max(seen, joined);
  const days = Math.floor((now - last) / DAY);
  // Three days without a node: the same line cloudLock draws (src/cloud/lock.ts).
  return now - last > OFFLINE_LIMIT_MS ? { state: 'offline', days } : { state: 'ok', days };
}

// The last hour of starts that exited at once, and open Tasks the Task page
// shows as stuck or failed, read from heya.db (store/start-exits.ts and the
// task tables), never from the log. Stuck and failed are the App's own column
// reasons (channels/app/task-columns.ts), so the checkup and the list agree.
export function stuckFromDb(db: DatabaseSync, now: number): StuckData {
  try {
    const columns = openTaskColumns(db, now);
    const errored = columns.filter(column => column.result.reason === 'error');
    const stuck = columns.filter(column => column.result.column === 'you' && STUCK_COLUMN_REASONS.has(column.result.reason));
    const open = new Set(columns.map(column => column.id));
    const waiting = db.prepare("SELECT logical FROM agent_requests WHERE status IN ('queued','sending') AND logical LIKE 'task:%' GROUP BY logical").all() as { logical: string }[];
    const queued = waiting.filter(row => open.has(Number(row.logical.slice(5))));
    // The Task the page should open: the one that errored last, else the stuck
    // one, else the first still queued.
    const latest = (list: OpenTaskColumn[]): number | undefined =>
      list.length === 0 ? undefined : list.reduce((last, row) => row.at >= last.at ? row : last).id;
    const invariants = columns.flatMap(column => column.invariants.map(rule => ({ taskId: column.id, rule })));
    const taskId = latest(errored) ?? latest(stuck) ?? invariants[0]?.taskId ?? (queued[0] ? Number(queued[0].logical.slice(5)) : undefined);
    return { queued: queued.length, stuck: stuck.length, errored: errored.length, ...(invariants.length ? { invariants } : {}), ...(taskId === undefined ? {} : { taskId }) };
  } catch { return { queued: 0, stuck: 0, errored: 0 }; }
}

const clip = (text: string, length: number): string => { const chars = Array.from(text.trim()); return chars.length > length ? `${chars.slice(0, length - 1).join('')}…` : chars.join(''); };
const displayPath = (path: string, deps: Pick<DoctorDeps, 'home'>): string => path.split(deps.home).join('~');
// A path a shell could actually run: absolute, a file, with an execute bit.
const executable = (path: string): boolean => {
  if (!path.startsWith('/')) return false;
  try { const info = statSync(path); return info.isFile() && (info.mode & 0o111) !== 0; }
  catch { return false; }
};
const cliName = (kind: CliKind): string => kind === 'claude' ? 'Claude Code' : kind === 'agy' ? 'Antigravity' : 'Codex';

// ── 1. Background service and its LaunchAgent ────────────────────────────────
export function checkBackend(deps: DoctorDeps): DoctorCheck {
  const title = say().doctorBackendTitle;
  if (!deps.daemonRunning()) return { id: 'daemon', status: 'fail', title, detail: say().doctorBackendStopped, fix: say().doctorBackendFixStart, action: 'terminal' };
  const launch = deps.launchAgent();
  if (launch === 'loaded') return { id: 'daemon', status: 'ok', title, detail: say().doctorBackendOk };
  if (launch === 'missing' || launch === 'installed')
    return { id: 'daemon', status: 'warn', title, detail: launch === 'missing' ? say().doctorBackendLaunchMissing : say().doctorBackendLaunchNotLoaded,
      fix: say().doctorBackendFixStart, action: 'terminal', data: { launchAgent: launch } };
  return { id: 'daemon', status: 'warn', title, detail: say().doctorBackendNoConfig, fix: say().doctorBackendFixStart, action: 'terminal' };
}

// ── 2. herdr-core, its server socket, and its version ────────────────────────
export async function checkHerdr(deps: DoctorDeps): Promise<DoctorCheck> {
  const title = say().doctorHerdrTitle;
  const config = deps.config();
  if (!config?.agent) return { id: 'herdr', status: 'fail', title, detail: say().doctorBackendNoConfig, fix: say().doctorHerdrFixInstall, action: 'reinstall' };
  const path = config.agent.hcBin, shown = displayPath(path, deps);
  if (!existsSync(path)) return { id: 'herdr', status: 'fail', title, detail: say().doctorHerdrMissing(shown), fix: say().doctorHerdrFixInstall, action: 'reinstall', data: { path: shown } };
  let server = false;
  try { server = await deps.hc.sessionRunning(); } catch { server = false; }
  if (!server) return { id: 'herdr', status: 'fail', title, detail: say().doctorHerdrNoServer, fix: say().doctorHerdrFixStart, action: 'terminal', data: { path: shown } };
  const version = parseVersion(deps.run([path, '--version'], { timeoutMs: 5_000 }).stdout);
  const data = { path: shown, ...(version === undefined ? {} : { version }) };
  return version === undefined
    ? { id: 'herdr', status: 'warn', title, detail: say().doctorHerdrNoVersion(shown), fix: say().doctorHerdrFixStart, action: 'terminal', data }
    : { id: 'herdr', status: 'ok', title, detail: say().doctorHerdrOk(version), data };
}

// ── 3. The Heya account: signed in, permitted, and heard from ────────────────
export function checkAccount(deps: DoctorDeps): DoctorCheck {
  const title = say().doctorAccountTitle;
  const state = deps.account();
  if (state.state === 'ok') return { id: 'account', status: 'ok', title, detail: say().doctorAccountOk(state.days ?? 0), ...(state.days === undefined ? {} : { data: { daysSinceContact: state.days } }) };
  if (state.state === 'unjoined' && !deps.engine) return { id: 'account', status: 'warn', title, detail: say().doctorAccountDev };
  const detail = state.state === 'revoked' ? say().doctorAccountRevoked : state.state === 'offline' ? say().doctorAccountOffline(state.days ?? 0)
    : state.state === 'invalid' ? say().doctorAccountInvalid : say().doctorAccountUnjoined;
  const fix = state.state === 'offline' ? say().doctorAccountFixNetwork : say().doctorAccountFixLogin;
  // Heya's account is not an Agent's sign-in: the button opens Settings → 设备,
  // where the Heya account is.
  return { id: 'account', status: 'fail', title, detail, fix, action: 'account', data: { state: state.state } };
}

// ── 4. The Agent program a Task would start, through the same login shell ────
export async function checkAgentCli(deps: DoctorDeps): Promise<DoctorCheck> {
  const title = say().doctorCliTitle;
  const kind = deps.agentKind();
  if (kind !== 'claude' && kind !== 'codex' && kind !== 'agy') return { id: 'agent-cli', status: 'skip', title, detail: say().doctorSkipDirect };
  const min = MIN_CLI_VERSION[kind], name = cliName(kind);
  if (isWindows) {
    const { path, version, problem } = await probeWindowsCliVersion(kind, commands.findExecutable(kind), deps.home);
    const data = { whence: path ? [path] : [], version, minVersion: min, agent: kind };
    return problem ? { id: 'agent-cli', status: 'fail', title, detail: problem, fix: WINDOWS_CLI_PATH_FIX, action: 'terminal', data }
      : { id: 'agent-cli', status: 'ok', title, detail: say().doctorCliOk(name, version!, path!), data };
  }
  // `whence -a` in the shell a Task goes through: aliases, functions and every PATH hit,
  // the first one being the program that would actually run. bash/sh have no whence.
  const script = `whence -a ${JSON.stringify(kind)} 2>/dev/null || command -v -a ${JSON.stringify(kind)} 2>/dev/null || which -a ${JSON.stringify(kind)} 2>/dev/null`;
  const found = await deps.shell(script, 30_000);
  // A login shell's own startup may print an OSC 7 cwd escape before the first path.
  const plain = found.stdout.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b[@-_]/g, '');
  // Only absolute paths that exist and can run: a startup file's `echo /etc/...`
  // is not the program a Task would start.
  const paths = [...new Set(plain.split(/\r?\n/).map(line => /(\/[^\s]+)/.exec(line)?.[1])
    .filter((path): path is string => path !== undefined && executable(path)))];
  if (paths.length === 0) return { id: 'agent-cli', status: 'fail', title, detail: say().doctorCliMissing(name), fix: kind === 'agy' ? 'Antigravity 官方安装方式未核实' : say().doctorCliFixInstall(name, AGENT_INSTALL[kind]), action: kind === 'agy' ? 'terminal' : 'reinstall', data: { whence: [], agent: kind } };
  const actual = paths[0]!;
  let version = parseVersion((await deps.login(actual, ['--version'], deps.home, 30_000)).stdout);
  if (version === undefined) version = parseVersion((await deps.login(kind, ['--version'], deps.home, 30_000)).stdout);
  const recorded = deps.cliVersions()[kind]?.version;
  const data = { whence: paths.map(path => displayPath(path, deps)), ...(version === undefined ? {} : { version }), ...(recorded === undefined ? {} : { recordedVersion: recorded }), minVersion: min, agent: kind };
  if (version === undefined) return { id: 'agent-cli', status: 'warn', title, detail: say().doctorCliNoVersion(name, displayPath(actual, deps)), fix: say().doctorCliFixUpgrade(name), action: 'terminal', data };
  if (cliOlder(version, min)) return { id: 'agent-cli', status: 'fail', title, detail: say().doctorCliTooOld(name, version, min), fix: say().doctorCliFixUpgrade(name), action: 'reinstall', data };
  if (recorded !== undefined && recorded !== version)
    return { id: 'agent-cli', status: 'warn', title, detail: say().doctorCliMismatch(name, version, recorded), fix: say().doctorCliFixMismatch, action: 'terminal', data };
  const more = paths.length > 1 ? `；${say().doctorCliFound(paths.map(path => displayPath(path, deps)).join('、'))}` : '';
  const said = say().doctorCliOk(name, version, displayPath(actual, deps));
  return { id: 'agent-cli', status: 'ok', title, detail: more ? `${said.replace(/[.。]$/, '')}${more}` : said, data };
}

// ── 5. The Agent's own sign-in, asked as al-local-cli does ───────────────────
export async function checkAgentLogin(deps: DoctorDeps): Promise<DoctorCheck> {
  const title = say().doctorLoginTitle;
  const kind = deps.agentKind();
  if (kind !== 'claude' && kind !== 'codex' && kind !== 'agy') return { id: 'agent-login', status: 'skip', title, detail: say().doctorSkipDirect };
  const name = cliName(kind);
  let row;
  try { row = (await deps.localClis()).find(item => item.kind === (kind === 'codex' ? 'chatgpt' : kind)); }
  catch { row = undefined; }
  if (!row?.found) return { id: 'agent-login', status: 'warn', title, detail: say().doctorLoginUnknown(name), fix: say().doctorLoginFixCheck(name), action: 'login', data: { agent: kind } };
  if (row.signedIn === true) return { id: 'agent-login', status: 'ok', title, detail: say().doctorLoginOk(name), data: { signedIn: true, agent: kind, ...(row.version === undefined ? {} : { version: row.version }) } };
  if (row.signedIn === false) return { id: 'agent-login', status: 'fail', title, detail: say().doctorLoginFailed(name), fix: say().doctorLoginFix(name), action: 'login', data: { signedIn: false, agent: kind } };
  return { id: 'agent-login', status: 'warn', title, detail: say().doctorLoginUnknown(name), fix: say().doctorLoginFixCheck(name), action: 'login', data: { signedIn: null, agent: kind } };
}

// ── 6. A real start in hc, with the argv a Task uses, then kill and remove ────
// A Task's model and effort come from its seat when it has one, else from the Agent.
function agentSelection(deps: DoctorDeps): { model?: string; effort?: AgentConfig['effort'] } {
  const config = deps.config(), agent = config?.agent;
  const seat = agent?.seat === undefined ? undefined : config?.seats?.[agent.seat];
  const model = seat?.model ?? agent?.model, effort = seat?.effort ?? agent?.effort;
  return { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
}

export async function checkAgentStart(deps: DoctorDeps): Promise<DoctorCheck> {
  const title = say().doctorStartTitle;
  const kind = deps.agentKind();
  if (kind !== 'claude' && kind !== 'codex' && kind !== 'agy') return { id: 'agent-start', status: 'skip', title, detail: say().doctorSkipDirect };
  const name = `heya-doctor-${randomBytes(4).toString('hex')}`;
  const startedAt = Date.now();
  // A new folder under agent/doctor-start, on a Task's path: its settings keys and its popup answers.
  // The command shown for 「打开终端看」 runs in the parent, which stays.
  const root = doctorStartRoot(deps.heyaHome);
  let prep: DoctorStart | undefined;
  let prepFailed = false;
  // Started in root below, without settings: whatever it meets is reported, and data says why (DeepSeek review).
  try { prep = kind === 'agy' ? undefined : deps.prepareStart?.(kind); } catch { prepFailed = true; }
  const cwd = prep?.cwd ?? root;
  const selection = { ...agentSelection(deps), ...(prep?.settings === undefined ? {} : { settings: prep.settings }) };
  const launch = doctorStartCommand(kind, { ...selection, cwd: root });
  let result: DoctorStartResult;
  try { result = await deps.hc.startDoctor(kind, { name, cwd, timeoutMs: START_TIMEOUT_MS, ...selection }); }
  catch {
    prep?.cleanup();
    // The start may have thrown before its own sweep: look for what it left.
    let left: string[] = [];
    try { left = await deps.hc.sweepDoctorTerminals?.() ?? []; } catch { /* Nothing to sweep. */ }
    if (left.length > 0)
      return { id: 'agent-start', status: 'fail', title, detail: say().doctorStartLeftover(left.length), fix: say().doctorStartFixTimeout, action: 'terminal', data: { leftover: left.length } };
    return { id: 'agent-start', status: 'fail', title, detail: say().doctorStartFailed, fix: say().doctorStartFixTimeout, action: 'terminal', data: { launch, launchCwd: root } };
  }
  prep?.cleanup();
  // Anything the checkup left behind, this run's or an earlier one's.
  let leftovers: string[] = result.leftover === undefined ? [] : [result.leftover];
  try { leftovers = [...new Set([...leftovers, ...(await deps.hc.sweepDoctorTerminals?.() ?? [])])]; } catch { /* The record above still counts. */ }
  if (leftovers.length > 0)
    return { id: 'agent-start', status: 'fail', title, detail: say().doctorStartLeftover(leftovers.length), fix: say().doctorStartFixTimeout, action: 'terminal', data: { leftover: leftovers.length } };
  const screen = cleanScreen(result.screen, deps.home, deps.user, deps.hosts ?? []);
  const shown = screen.length ? `\n${say().doctorStartScreen(screen.join('\n'))}` : '';
  const data = { launch, launchCwd: root, ...(result.answered ? { answered: result.answered } : {}), ...(prepFailed ? { prepare: 'failed' } : {}), ...(result.exit?.code === undefined ? {} : { exit_code: result.exit.code }), ...(result.exit?.signal === undefined ? {} : { signal: result.exit.signal }),
    ...(result.exit?.reason === undefined ? {} : { reason: result.exit.reason }), ...(screen.length ? { screen } : {}) };
  if (result.status === 'ready') return { id: 'agent-start', status: 'ok', title, detail: say().doctorStartOk(Math.max(1, Math.round((Date.now() - startedAt) / 1000))), data };
  // A trust or permission dialog is not a timeout: the friend is told to look at it.
  if (result.status === 'blocked') return { id: 'agent-start', status: 'fail', title, detail: `${say().doctorStartBlocked}${shown}`, fix: say().doctorStartFixTimeout, action: 'terminal', data };
  if (result.status === 'exited') {
    const empty = result.exit?.code === 0 && screen.length === 0;
    return { id: 'agent-start', status: 'fail', title, detail: `${say().doctorStartExited(result.exit?.code)}${shown}`,
      fix: empty ? say().doctorStartFixEmpty : say().doctorStartFixExit(kind), action: 'terminal', data };
  }
  return { id: 'agent-start', status: 'fail', title, detail: `${say().doctorStartTimeout}${shown}`, fix: say().doctorStartFixTimeout, action: 'terminal', data };
}

// A terminal wraps at its width: a line that filled one is joined with the next
// before masking, so a secret split across them is seen whole.
const SCREEN_WIDTH = 80;
function unwrapScreen(text: string): string {
  const lines = text.split(/\r?\n/), joined: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    // A row that filled the width has its rest on the next row; a shorter row
    // already is the rest.
    while (i + 1 < lines.length && Array.from(lines[i]!).length >= SCREEN_WIDTH) { i++; line += lines[i]!; }
    joined.push(line);
  }
  return joined.join('\n');
}

// Shapes redact does not cover: JWTs, long hex strings, Bearer tokens,
// and values under a key named for a secret, prefixed or quoted as JSON has it.
function maskScreenSecrets(text: string): string {
  const MASKED: [RegExp, string][] = [
    // A value under a key named for a secret, prefixed or not, quoted or JSON's.
    [/(?<![\w-])[A-Za-z0-9_-]*(?:token|secret|password|passwd|api[_-]?key|apikey|authorization|auth)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?(?:bearer\s+)?([^\s"',;}]{3,})/gi, '***'],
    [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '***'],
  ];
  // The key rule's own group 1 is the value; the rest replace their whole match.
  return unwrapScreen(text).split(/\r?\n/).map(line => {
    line = line.replace(MASKED[0]![0], (match, value: string) => match.slice(0, match.length - value.length) + '***');
    for (const [pattern, replacement] of MASKED.slice(1)) line = line.replace(pattern, replacement);
    // A run of only letters is a word or a repeated line, not a hash.
    return line.replace(/\b[0-9a-fA-F]{32,}\b/g, match => /[0-9]/.test(match) ? '***' : match);
  }).join('\n');
}

// ANSI escapes out, secrets masked (after the screen's wrapped lines are joined
// for masking), the owner's home to ~, the user name to <user> on word
// boundaries, the Mac's own names to <host>, each line at most 160 characters,
// the last 20 non-empty ones (the report's whitelist).
export function cleanScreen(text: string, home: string, user: string, hosts: string[] = []): string[] {
  const plain = text
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '');
  const userPattern = user ? new RegExp(`\\b${user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g') : undefined;
  return maskScreenSecrets(plain).split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-20).map(line => {
    let masked = redact(line).split(home).join('~');
    if (userPattern) masked = masked.replace(userPattern, '<user>');
    for (const name of [...hosts].sort((a, b) => b.length - a.length)) masked = masked.split(name).join('<host>');
    return Array.from(masked.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')).slice(0, 160).join('');
  });
}

// ── 7. One short turn, only when the owner asks for it ──────────────────────
export async function checkAgentAnswer(deps: DoctorDeps, requested: boolean, signal: AbortSignal): Promise<DoctorCheck> {
  const title = say().doctorAnswerTitle;
  if (!requested) return { id: 'agent-answer', status: 'skip', title, detail: say().doctorSkipAnswerNotRequested };
  const kind = deps.agentKind();
  if ((kind !== 'claude' && kind !== 'codex') || deps.answer === undefined) return { id: 'agent-answer', status: 'skip', title, detail: say().doctorSkipDirect };
  try {
    const answer = clip(await deps.answer('Reply with the single word OK.', 60_000, signal), 80);
    return /\bok\b/i.test(answer) ? { id: 'agent-answer', status: 'ok', title, detail: say().doctorAnswerOk(answer), data: { answer } }
      : { id: 'agent-answer', status: 'warn', title, detail: say().doctorAnswerWrong(answer), fix: say().doctorAnswerFixFailed, action: 'terminal', data: { answer } };
  } catch (error) {
    const timeout = error instanceof AiOnceError && error.message === 'timeout';
    return { id: 'agent-answer', status: 'fail', title, detail: timeout ? say().doctorAnswerTimeout : say().doctorAnswerFailed,
      fix: timeout ? say().doctorAnswerFixTimeout : say().doctorAnswerFixFailed, action: 'terminal' };
  }
}

// ── 8. Queued, stuck and failed Tasks; starts that exited at once ────────────
export function checkStuckTasks(deps: DoctorDeps): DoctorCheck {
  const title = say().doctorStuckTitle;
  const now = deps.now();
  const stuck = deps.stuck(), exits = deps.recentExits(now - EXIT_WINDOW_MS);
  const last = exits.at(-1)?.code;
  const data = { queued: stuck.queued, stuck: stuck.stuck, errored: stuck.errored, exitsLastHour: exits.length, ...(stuck.invariants ? { invariants: stuck.invariants } : {}),
    ...(last === undefined ? {} : { lastExitCode: last }), ...(stuck.taskId === undefined ? {} : { taskId: stuck.taskId }) };
  if (stuck.queued === 0 && stuck.stuck === 0 && stuck.errored === 0 && exits.length === 0 && !stuck.invariants?.length) return { id: 'tasks-stuck', status: 'ok', title, detail: say().doctorStuckOk(0), data };
  const invariants = stuck.invariants?.map(({ taskId, rule }) => `#${taskId} ${rule}`).join('，');
  const detail = say().doctorStuckSome(stuck.queued, stuck.stuck, stuck.errored, exits.length, last);
  return { id: 'tasks-stuck', status: 'warn', title, detail: invariants ? `${detail} · ${invariants}` : detail,
    fix: say().doctorStuckFix, action: 'tasks', data };
}

// ── 9. The Heya account's servers, the relay, updates: HEAD, 3 seconds ──────
// A friend's build has no relay configured; what it does dial is the Heya
// account's own server nodes (cloud.json). The relay is mentioned only when it
// is set, and update addresses only when the engine handed some over.
export async function checkNetwork(deps: DoctorDeps): Promise<DoctorCheck> {
  const title = say().doctorNetworkTitle;
  const relay = deps.relayUrl === undefined ? undefined : httpUrl(deps.relayUrl);
  const cloud = (deps.cloudUrls ?? []).map(httpUrl).filter((url): url is string => url !== undefined);
  const updates = (deps.updateUrls ?? []).map(httpUrl).filter((url): url is string => url !== undefined);
  const failed: string[] = [];
  // Every node is dialled at once; one that answers keeps the account reachable.
  const cloudUp = cloud.length === 0 ? undefined : (await Promise.all(cloud.map(url => deps.head(url)))).some(Boolean);
  if (cloudUp === false) failed.push(...cloud);
  const relayUp = relay === undefined ? undefined : await deps.head(relay);
  if (relayUp === false && relay !== undefined) failed.push(relay);
  let updateUp = updates.length > 0;
  for (const url of updates) if (!await deps.head(url)) { updateUp = false; failed.push(url); }
  // No button: Heya's Settings cannot fix a network.
  if (failed.length) return { id: 'network', status: 'fail', title, detail: say().doctorNetworkFail(failed.join('、')), fix: say().doctorNetworkFix };
  if (cloudUp === undefined && relayUp === undefined && updates.length === 0)
    return { id: 'network', status: 'ok', title, detail: say().doctorNetworkNothing };
  return { id: 'network', status: 'ok', title, detail: say().doctorNetworkOk(cloudUp === true, relayUp === true, updateUp) };
}

// ── 10. Permissions: information, never a failure ──────────────────────────
// Only the two programs Heya's Permissions settings shows: herdr-core for task
// sessions (matched by the configured hcBin) and the daemon's own node. Records of
// the probe's Python, sshd-session and the like are not Heya's to ask for.
const permissionName = (key: typeof PERMISSIONS[number][0]): string =>
  key === 'fullDiskAccess' ? say().setupPrivacyDisk : key === 'screenRecording' ? say().setupPrivacyScreen : say().setupPrivacyAccessibility;

export function checkPermissions(deps: DoctorDeps): DoctorCheck {
  const title = say().doctorPermissionsTitle;
  const records = deps.privacy();
  const groups: { name: string; responsible: string | undefined }[] = [
    { name: say().doctorPermissionsSession, responsible: deps.config()?.agent?.hcBin },
    { name: say().doctorPermissionsDaemon, responsible: deps.execPath },
  ];
  const denied: string[] = [];
  let read = 0;
  const parts: string[] = [];
  for (const group of groups) {
    const record = group.responsible === undefined ? undefined : records.find(item => item.responsible === group.responsible);
    if (record === undefined) { parts.push(say().doctorPermissionsEntry(group.name, say().doctorPermissionsNoRecord)); continue; }
    read++;
    const missing = PERMISSIONS.filter(([key]) => record.permissions[key] === 'denied').map(([key]) => permissionName(key));
    if (missing.length === 0) { parts.push(say().doctorPermissionsEntry(group.name, say().doctorPermissionsGranted)); continue; }
    for (const name of missing) denied.push(`${group.name}：${name}`);
    parts.push(say().doctorPermissionsEntry(group.name, say().doctorPermissionsNotGranted(missing.join('、'))));
  }
  const data = { read, denied: denied.length };
  const detail = `${parts.join('；')}。`;
  if (denied.length === 0) return { id: 'permissions', status: 'ok', title, detail, data };
  return { id: 'permissions', status: 'warn', title, detail, fix: say().doctorPermissionsFix, action: 'privacy', data };
}

// ── The ten checks in the spec's order, with dependencies skipped ──────────
// One checkup at a time per heya home: the App has three ways in (the
// page, the feedback dialog, Help) and a phone may ask too, and each used to
// start its own real Agent. A request that arrives while one runs shares its
// result instead of starting another. A 「试答一句」 request never takes a result
// without the answer: it waits for the running one to end, then runs its own.
const running = new Map<string, { work: Promise<DoctorReport>; answer: boolean }>();
export function runHeyaDoctor(deps: DoctorDeps, options: { answer?: boolean; signal?: AbortSignal } = {}): Promise<DoctorReport> {
  const key = deps.heyaHome;
  const answer = options.answer === true;
  const going = running.get(key);
  if (going !== undefined) {
    if (going.answer || !answer) return going.work;
    return going.work.catch(() => undefined).then(() => runHeyaDoctor(deps, options));
  }
  const work = runChecks(deps, options).finally(() => { running.delete(key); });
  running.set(key, { work, answer });
  return work;
}

async function runChecks(deps: DoctorDeps, options: { answer?: boolean; signal?: AbortSignal } = {}): Promise<DoctorReport> {
  const signal = options.signal ?? new AbortController().signal;
  const checks: DoctorCheck[] = [];
  const skip = (id: string, title: string) => { checks.push({ id, status: 'skip', title, detail: say().doctorSkipDependency }); return undefined; };
  const usable = (check: DoctorCheck | undefined): boolean => check !== undefined && (check.status === 'ok' || check.status === 'warn');

  const backend = checkBackend(deps);
  checks.push(backend);
  const herdr = await checkHerdr(deps);
  checks.push(herdr);
  checks.push(checkAccount(deps));
  const agentCli = await checkAgentCli(deps);
  checks.push(agentCli);
  const login = usable(agentCli) ? await checkAgentLogin(deps) : skip('agent-login', say().doctorLoginTitle);
  if (login !== undefined) checks.push(login);
  const start = usable(herdr) && usable(agentCli) ? await checkAgentStart(deps) : skip('agent-start', say().doctorStartTitle);
  if (start !== undefined) checks.push(start);
  const answer = agentCli.status === 'skip' ? await checkAgentAnswer(deps, false, signal)
    : !usable(agentCli) || !usable(login) ? skip('agent-answer', say().doctorAnswerTitle) : await checkAgentAnswer(deps, options.answer === true, signal);
  if (answer !== undefined) checks.push(answer);
  if (backend.status === 'fail') skip('tasks-stuck', say().doctorStuckTitle); else checks.push(checkStuckTasks(deps));
  checks.push(await checkNetwork(deps));
  checks.push(checkPermissions(deps));
  return { at: new Date(deps.now()).toISOString(), version: deps.version, checks };
}

export function formatDoctor(report: DoctorReport): string {
  const icon: Record<DoctorStatus, string> = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
  const label: Record<DoctorAction, string> = { login: say().doctorActionLogin, account: say().doctorActionAccount, settings: say().doctorActionSettings,
    reinstall: say().doctorActionReinstall, terminal: say().doctorActionTerminal, tasks: say().doctorActionTasks, privacy: say().doctorActionPrivacy };
  const at = new Date(report.at).toLocaleString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false });
  const lines = [say().doctorTitle(report.version, at)];
  for (const check of report.checks) {
    lines.push(`${icon[check.status]} ${check.title}：${check.detail}`);
    if (check.fix !== undefined) lines.push(`  ${check.fix}`);
    if (check.action !== undefined) lines.push(`  → ${label[check.action]}`);
  }
  const count = (status: DoctorStatus) => report.checks.filter(check => check.status === status).length;
  lines.push(say().doctorSummary(count('ok'), count('warn'), count('fail'), count('skip')));
  return lines.join('\n');
}

export function failedPrivateStateReport(heyaHome: string): DoctorReport | undefined {
  const failures = privateStateIssues(heyaHome);
  if (!failures.length) return undefined;
  return { at: new Date().toISOString(), version: heyaVersion(), checks: failures.map((path, index) => ({
    id: `windows-private-state-${index}`, status: 'fail', title: 'Windows 私有权限',
    detail: JSON.stringify(path), fix: '请修复此路径的私有权限',
  })) };
}

// `heya doctor --heya [--json]`: the same checks, for asking a friend to run one line.
export async function heyaDoctorCli(heyaHome: string, args: string[], out = console.log, err = console.error): Promise<number> {
  const json = args.includes('--json');
  const answer = args.includes('--answer') || args.includes('--try-answer');
  if (args.some(arg => arg !== '--heya' && arg !== '--json' && arg !== '--answer' && arg !== '--try-answer')) {
    err(say().doctorUsage);
    return 1;
  }
  let db: DatabaseSync | undefined;
  try {
    const failed = failedPrivateStateReport(heyaHome);
    if (failed) { out(json ? JSON.stringify(failed) : formatDoctor(failed)); return 1; }
    const path = join(heyaHome, 'heya.db');
    if (existsSync(path)) db = new DatabaseSync(path, { readOnly: true });
    const report = await runHeyaDoctor(doctorDeps(heyaHome, { ...(db === undefined ? {} : { db }), now: Date.now }), { answer });
    out(json ? JSON.stringify(report) : formatDoctor(report));
    return report.checks.some(check => check.status === 'fail') ? 1 : 0;
  } catch (error) {
    err(say().doctorCliFailed(redact(error instanceof Error ? error.message : String(error))));
    return 1;
  } finally { db?.close(); }
}
