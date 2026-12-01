import { appLocalChecks } from './app-local.ts';
import { launchMode } from './launch-mode.ts';
import { windowsCliVersion, WINDOWS_CLI_PATH_FIX } from '../agent/windows-cli-version.ts';
import { isWindows, manualDaemon, privateFiles, privateStateIssues } from '../platform/index.ts';
import { keychainLine } from '../providers/keychain-command.ts';
export { keychainLine } from '../providers/keychain-command.ts';
import { personalDirectory, readPersonal, type PersonalOptions } from '../agent/personal.ts';
import { personalIssues } from '../agent/paragraphs.ts';
import { say } from '../l10n/index.ts';
// Moving heya to another Mac (docs/deploy.md「换电脑」): the owner's private repo
// (config.json `private`, or HEYA_PRIVATE) holds machine.json, which lists the
// sibling repos, keychain entries and commands that owner's heya leans on; `doctor`
// checks them and everything config.json points at, `setup` installs what is
// missing, `exportBundle` / `importBundle` carry ~/.heya over. Without one, only
// config.json is checked.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_LAUNCHD_PATH, readConfig } from '../config/index.ts';
import { launchdJobPid, launchdNode, renderDeployAgent, renderMergeAgent, renderHcLaunchAgent, renderLaunchAgent, renderRelayAgent, renderWatchdogAgent } from '../daemon/launchd.ts';
import { readDeployConfig } from '../deploy/config.ts';
import { installedLang } from './hc-lang.ts';
import { LAUNCHD_SAFE } from '../daemon/launchd-safe.ts';
import { readTokenRecord, tokenDaysLeft, TOKEN_WARN_DAYS } from '../agent/claude-auth.ts';
import { CLI_KINDS, readCliVersions } from '../agent/cli-watch.ts';
export type Repo = { name: string; url: string; path: string; install?: string[]; provides?: string[]; note?: string };
// A tool outside any listed repo: installed in the home directory when `install` is
// given, otherwise doctor shows the hint.
export type Tool = { path: string; install?: string[]; hint?: string };
// A keychain entry's `command` prints its secret on stdout (a password manager's CLI);
// `hint` says what to do first when it gives nothing (unlock that manager).
export type KeychainSource = { service: string; command: string[]; hint?: string };
export type Manifest = {
  repos: Repo[]; commands: string[]; manual: string[];
  keychain: KeychainSource[];
  skillSources?: string[]; tools?: Tool[]; services?: { label: string; hint: string }[];
};
export type Check = { name: string; ok: boolean; fix?: string };
export type Run = (argv: string[], options?: { cwd?: string; input?: string }) => { status: number | null; stdout: string };
export type Machine = {
  home: string; heyaHome: string; manifest: Manifest; run: Run; uid: number; user: string;
  launchAgents?: string; nodeVersion?: string; env?: NodeJS.ProcessEnv; now?: number;
};
export const run: Run = (argv, options = {}) => {
  const result = spawnSync(argv[0]!, argv.slice(1), { cwd: options.cwd, input: options.input, encoding: 'utf8',
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  return { status: result.status, stdout: result.stdout ?? '' };
};
export const EMPTY_MANIFEST: Manifest = { repos: [], commands: [], manual: [], keychain: [] };
// The official installers of what agent mode runs on (Heya's first-run guide uses them too).
export const AGENT_INSTALL = {
  claude: 'https://claude.ai/install.sh', codex: 'https://chatgpt.com/codex/install.sh', herdr: 'https://releases.herdr.dev/core/install.sh',
} as const;

// Where the owner's private repo is: HEYA_PRIVATE, else config.json `private`.
export function privateHome(heyaHome: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  if (env.HEYA_PRIVATE) return expand(env.HEYA_PRIVATE, home);
  const value = (readRaw(heyaHome) as { private?: unknown } | undefined)?.private;
  return typeof value === 'string' && value ? expand(value, home) : undefined;
}

export function manifestPath(heyaHome: string): string | undefined {
  const own = privateHome(heyaHome);
  return own === undefined ? undefined : join(own, 'machine.json');
}

// The private repo's machine.json; none (or no private repo) is an empty list.
export function readManifest(path: string | undefined): Manifest {
  if (path === undefined || !existsSync(path)) return EMPTY_MANIFEST;
  return { ...EMPTY_MANIFEST, ...JSON.parse(readFileSync(path, 'utf8')) as Partial<Manifest> };
}

export function machine(heyaHome: string, manifest = readManifest(manifestPath(heyaHome))): Machine {
  return { home: homedir(), heyaHome, manifest, run, uid: process.getuid?.() ?? 0, user: userInfo().username };
}

export const expand = (path: string, home: string) => path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;

// gh clones over whichever protocol `gh auth login` set up, so a new Mac needs no SSH key.
export function cloneArgv(url: string, dir: string): string[] {
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
  return repo ? ['gh', 'repo', 'clone', repo, dir] : ['git', 'clone', url, dir];
}

// Where a whitelisted skill can be linked from: the first source holding <name>/SKILL.md.
export function skillSource(m: Pick<Machine, 'home' | 'manifest'>, name: string): string | undefined {
  return (m.manifest.skillSources ?? []).map(dir => join(expand(dir, m.home), name)).find(dir => existsSync(join(dir, 'SKILL.md')));
}

type Refs = { paths: string[]; keychain: { service: string; account?: string }[]; skills: string[] };

// What config.json needs from this machine: files its commands name, keychain
// entries its key commands read, skills the agent whitelists. Paths that only
// heya or a tool creates at run time (state, caches) are left out.
export function configRefs(raw: unknown, m: Pick<Machine, 'home' | 'heyaHome'>): Refs {
  const paths = new Set<string>(), keychain = new Map<string, { service: string; account?: string }>();
  const skip = [m.heyaHome + '/', join(m.home, '.cache') + '/'];
  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      const path = expand(value, m.home);
      if (/^\/[^\s<>:（，、]+$/.test(path) && path.startsWith(m.home + '/') && !skip.some(prefix => path.startsWith(prefix))) paths.add(path);
    } else if (Array.isArray(value)) {
      const s = value.indexOf('-s'), a = value.indexOf('-a');
      if (value.includes('find-generic-password') && typeof value[s + 1] === 'string' && s >= 0) {
        const entry = { service: value[s + 1] as string, ...(a >= 0 && typeof value[a + 1] === 'string' ? { account: value[a + 1] as string } : {}) };
        keychain.set(`${entry.service}\0${entry.account ?? ''}`, entry);
      }
      value.forEach(walk);
    } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  walk(raw);
  const agent = (raw as { agent?: { skills?: unknown; runtime?: unknown; hcBin?: unknown } } | undefined)?.agent;
  // hcBin has a default, so a config using hc need not name it.
  if (agent?.runtime === 'hc' && agent.hcBin === undefined) paths.add(join(m.home, '.local', 'bin', 'herdr-core'));
  const skills = Array.isArray(agent?.skills) ? agent.skills.filter((name): name is string => typeof name === 'string') : [];
  return { paths: [...paths].sort(), keychain: [...keychain.values()], skills };
}

function readRaw(heyaHome: string): unknown {
  try { return JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8')); } catch { return undefined; }
}

// Render LaunchAgents for this installation, independent of the working directory.
export function launchAgents(m: Machine): { label: string; plist: string }[] {
  let config;
  try { config = readConfig(m.heyaHome); } catch { return []; }
  const path = config.launchd?.path;
  const node = (label: string) => launchdNode(label, {
    configured: config.launchd?.node, agents: dirname(plistPath(m, label)),
  });
  const agents = [{ label: 'ai.heya.daemon', plist: renderLaunchAgent(m.heyaHome, node('ai.heya.daemon'), undefined, path) }];
  // The relay service holds the phones' sessions while the daemon restarts (docs/design/relay-service.md).
  if (config.app) agents.push({ label: 'ai.heya.relay', plist: renderRelayAgent(m.heyaHome, node('ai.heya.relay'), undefined, path) });
  const lang = config.agent && installedLang(plistPath(m, 'ai.heya.hc'));
  if (config.agent) agents.push({ label: 'ai.heya.hc', plist: renderHcLaunchAgent(m.heyaHome, {
    hcBin: config.agent.hcBin ?? join(m.home, '.local', 'bin', 'herdr-core'), session: config.agent.herdrSession ?? 'heya',
    ...(path ? { path } : {}), ...(lang ? { lang } : {}) }) });
  let coordinator = false;
  if ((readRaw(m.heyaHome) as { deploy?: { peer?: unknown } } | undefined)?.deploy?.peer !== undefined)
    coordinator = Boolean(readDeployConfig(m.heyaHome).peer);
  if (coordinator) {
    const cli = join(m.home, 'code/ai/heya-live/src/cli.ts');
    agents.push({ label: 'ai.heya.deploy', plist: renderDeployAgent(m.heyaHome, node('ai.heya.deploy'), cli, path) },
      { label: 'ai.heya.merge', plist: renderMergeAgent(m.heyaHome, node('ai.heya.merge'), cli, path) });
  }
  return agents;
}

const plistPath = (m: Machine, label: string) => join(m.launchAgents ?? join(m.home, 'Library', 'LaunchAgents'), `${label}.plist`);
const job = (m: Machine, label: string) => m.run(['launchctl', 'print', `gui/${m.uid}/${label}`]);
const loaded = (m: Machine, label: string) => job(m, label).status === 0;
const queueAgent = (label: string) => label === 'ai.heya.deploy' || label === 'ai.heya.merge';

function onPath(command: string, path: string): boolean {
  return path.split(delimiter).some(dir => existsSync(join(dir, command)));
}

const OPTIONAL_TOOLS = new Set(['aiw', 'xhz-pool', 'repo-sync', '1pass-use', 'agent-use']);

export function doctor(m: Machine): Check[] {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, fix?: string) => checks.push({ name, ok, ...(ok || !fix ? {} : { fix }) });
  const [major = 0, minor = 0] = (m.nodeVersion ?? process.versions.node).split('.').map(Number);
  add('Node ≥ 22.19', major > 22 || (major === 22 && minor >= 19), 'brew install node');

  const aclIssues = privateStateIssues(m.heyaHome);
  for (const path of aclIssues) add(`Windows 私有权限：${JSON.stringify(path)}`, false, '请修复此路径的私有权限');
  if (aclIssues.length) return checks;
  const raw = readRaw(m.heyaHome);
  const personal = (raw as { agent?: PersonalOptions } | undefined)?.agent;
  for (const layer of ['main', 'task', 'task-owner'] as const) for (const issue of personalIssues(layer, readPersonal(layer, personalDirectory(personal ?? {}, m.heyaHome)))) add(`persona: ${issue}`, false, '请修改本机私人说明中的段落');
  let valid = false, agentKind: 'claude' | 'codex' | 'agy' | 'native-api' | undefined;
  if (raw !== undefined) { try { const config = readConfig(m.heyaHome); agentKind = config.agent?.kind; valid = true; if (config.app) checks.push(...appLocalChecks(m.heyaHome, config.app, m.now ?? Date.now())); } catch { /* reported below */ } }
  add('config.json', valid, raw === undefined ? say().setupConfigMissing(m.heyaHome)
    : say().setupConfigInvalid);
  const own = privateHome(m.heyaHome, m.env, m.home);
  if (own !== undefined) add(say().setupPrivateConfig(own.replace(m.home, '~')), existsSync(join(own, 'machine.json')),
    say().setupPrivateClone(own.replace(m.home, '~')));
  add(say().setupDatabase, existsSync(join(m.heyaHome, 'heya.db')), say().setupDatabaseCreate);

  const path = (raw as { launchd?: { path?: string } } | undefined)?.launchd?.path ?? DEFAULT_LAUNCHD_PATH;
  for (const command of m.manifest.commands.filter(name => !OPTIONAL_TOOLS.has(name))) add(say().setupCommand(command), onPath(command, path), say().setupPath(path));
  // herdr-core starts the agent by name, from launchd's PATH (: a new Mac has neither).
  if (isWindows && agentKind && agentKind !== 'native-api') {
    const checked = windowsCliVersion(agentKind, m.home);
    add(checked.problem ?? `${agentKind} ${checked.version}（${checked.path}）`, !checked.problem, WINDOWS_CLI_PATH_FIX);
  } else if (agentKind && agentKind !== 'native-api') add(agentKind === 'claude' ? 'Claude Code（claude）' : agentKind === 'agy' ? 'Antigravity（agy）' : 'Codex（codex）', onPath(agentKind, path), agentKind === 'claude'
    ? say().setupInstallClaude(AGENT_INSTALL.claude, path)
    : agentKind === 'agy' ? 'Antigravity 官方安装方式未核实' : say().setupInstallCodex(AGENT_INSTALL.codex, path));

  for (const repo of m.manifest.repos) {
    const dir = expand(repo.path, m.home);
    const missing = (repo.provides ?? []).map(p => expand(p, m.home)).filter(p => !existsSync(p));
    add(say().setupRepository(repo.name), existsSync(dir) && missing.length === 0, !existsSync(dir) ? say().setupWillClone(repo.path)
      : say().setupMissingFiles(missing.join('、'), (repo.install ?? []).join(' ')));
  }
  for (const tool of OPTIONAL_TOOLS) {
    const found = onPath(tool, path);
    add(say().setupCommand(found ? tool : `${tool} (${say().setupOptionalSkipped})`), true);
  }
  const refs = configRefs(raw, m);
  const owners = m.manifest.repos.map(repo => ({ repo, dir: expand(repo.path, m.home), provides: (repo.provides ?? []).map(p => expand(p, m.home)) }));
  for (const file of refs.paths) {
    if (OPTIONAL_TOOLS.has(basename(file))) continue;
    const owner = owners.find(o => file === o.dir || file.startsWith(o.dir + '/') || o.provides.includes(file));
    // A repo not cloned yet is reported once above, not once per file in it.
    if (owner && !existsSync(owner.dir)) continue;
    const tool = m.manifest.tools?.find(t => expand(t.path, m.home) === file);
    const herdr = file === join(m.home, '.local', 'bin', 'herdr-core') ? say().setupInstallHerdr(AGENT_INSTALL.herdr) : undefined;
    add(say().setupConfigUses(file.replace(m.home, '~')), existsSync(file), owner ? say().setupFromRepo(owner.repo.name)
      : tool?.install ? say().setupWillRun(tool.install.join(' ')) : tool?.hint ?? herdr ?? say().setupUnlistedTool);
  }
  for (const name of refs.skills) {
    const source = skillSource(m, name);
    if (!source && !existsSync(join(m.home, '.claude', 'skills', name))) {
      add(say().setupSkill(`${name} (${say().setupOptionalSkipped})`), true);
      continue;
    }
    add(say().setupSkill(name), existsSync(join(m.home, '.claude', 'skills', name)), source ? say().setupWillLink(source.replace(m.home, '~'))
      : say().setupSkillMissing);
  }

  for (const entry of refs.keychain) {
    // No -w: prints the item's attributes only, never the secret.
    const found = m.run(['security', 'find-generic-password', '-s', entry.service, ...(entry.account ? ['-a', entry.account] : [])]).status === 0;
    const source = m.manifest.keychain.find(k => k.service === entry.service);
    add(say().setupKeychain(entry.service), found, source ? say().setupWillFillKeychain(source.hint) : say().setupKeychainManual);
  }
  // Claude Code's long-lived token: good for a year, renewed 14 days before.
  if ((raw as { agent?: { claudeTokenCommand?: unknown } } | undefined)?.agent?.claudeTokenCommand !== undefined) {
    const record = readTokenRecord(m.heyaHome);
    const left = record ? tokenDaysLeft(record, m.now ?? Date.now()) : undefined;
    add(record ? say().setupTokenDays(left, record.expires) : say().setupTokenExpiry, left !== undefined && left > TOKEN_WARN_DAYS,
      say().setupTokenRenew(!!record));
  }
  // What the daemon last saw of Claude Code and codex, and how the turn after an upgrade went.
  const versions = readCliVersions(m.heyaHome);
  for (const kind of CLI_KINDS) {
    const record = versions[kind];
    if (!record) continue;
    const name = kind === 'claude' ? 'Claude Code' : kind === 'agy' ? 'Antigravity' : 'Codex';
    add(say().setupCliVersion(name, record.version, record.probe, record.from), record.probe !== 'failed',
      say().setupCliProbeFailed);
  }
  for (const service of m.manifest.services ?? []) add(say().setupService(service.label), loaded(m, service.label), service.hint);
  const mode = isWindows ? undefined : launchMode(m.heyaHome, m.launchAgents ?? join(m.home, 'Library', 'LaunchAgents'), m.home);
  if (mode && mode.mode !== 'main') {
    // A peer's or standby's jobs come from the private repo's scripts, not `heya setup`: there is
    // no rendering to compare with, and no relay (relay/install.ts installs it under ai.heya.daemon only).
    const agent = (raw as { agent?: unknown } | undefined)?.agent !== undefined;
    for (const label of [mode.daemon, ...(agent ? [mode.hc] : [])]) {
      const present = existsSync(join(mode.dir, `${label}.plist`));
      add(`LaunchAgent ${label}`, present && loaded(m, label), say().setupLaunchPeer(mode.mode, present));
    }
  } else for (const agent of isWindows ? [] : launchAgents(m)) {
    const file = plistPath(m, agent.label);
    const current = existsSync(file) && readFileSync(file, 'utf8') === agent.plist;
    add(`LaunchAgent ${agent.label}`, current && loaded(m, agent.label),
      !current ? say().setupLaunchWrite : say().setupLaunchStart);
  }
  return checks;
}

export function formatChecks(checks: Check[]): string {
  const bad = checks.filter(check => !check.ok);
  return [...checks.map(check => check.ok ? `✓ ${check.name}` : `✗ ${check.name}${check.fix ? `：${check.fix}` : ''}`),
    bad.length === 0 ? say().setupChecksPassed(checks.length) : say().setupChecksFailed(bad.length, checks.length)].join('\n');
}

// `security -i` reads one command line; the secret goes in through stdin, so it
// never shows up in any process's arguments.

export function setup(m: Machine, options: { dryRun?: boolean; start?: boolean; from?: string; restoreWatchdog?: boolean }, out: (line: string) => void): number {
  let failed = 0;
  const step = (text: string, act: () => boolean) => {
    if (options.dryRun) { out(say().setupPlanned(text)); return; }
    out(`→ ${text}`);
    if (!act()) { failed++; out(say().setupFailed(text)); }
  };
  for (const repo of m.manifest.repos) {
    const dir = expand(repo.path, m.home);
    if (!existsSync(dir)) step(say().setupClone(repo.name, repo.path), () => {
      mkdirSync(dirname(dir), { recursive: true });
      return m.run(cloneArgv(repo.url, dir)).status === 0;
    });
    const missing = (repo.provides ?? []).some(p => !existsSync(expand(p, m.home)));
    if (repo.install && missing) step(say().setupRunIn(repo.name, repo.install.join(' ')), () => m.run(repo.install!, { cwd: dir }).status === 0);
  }
  for (const tool of m.manifest.tools ?? []) {
    if (tool.install && !existsSync(expand(tool.path, m.home))) {
      const argv = tool.install.map(arg => expand(arg, m.home));
      step(say().setupRun(tool.install.join(' ')), () => m.run(argv, { cwd: m.home }).status === 0);
    }
  }
  if (options.from) step(say().setupImport(options.from), () => {
    try { importBundle(m, options.from!); return true; } catch (error) { out(`  ${(error as Error).message}`); return false; }
  });

  const refs = configRefs(readRaw(m.heyaHome), m);
  for (const entry of refs.keychain) {
    if (m.run(['security', 'find-generic-password', '-s', entry.service, ...(entry.account ? ['-a', entry.account] : [])]).status === 0) continue;
    const source = m.manifest.keychain.find(k => k.service === entry.service);
    if (!source) { out(say().setupSkipKeychain(entry.service)); continue; }
    step(say().setupFillKeychain(source.command[0], entry.service), () => {
      const got = m.run(source.command);
      const line = got.status === 0 ? keychainLine(entry.service, entry.account ?? m.user, got.stdout.replace(/\n$/, '')) : undefined;
      if (!line) { out(say().setupKeychainMissing(source.hint)); return false; }
      return m.run(['security', '-i'], { input: line }).status === 0;
    });
  }

  const skills = join(m.home, '.claude', 'skills');
  for (const name of refs.skills) {
    const source = skillSource(m, name);
    if (source && !existsSync(join(skills, name))) step(say().setupSkillLink(name, source.replace(m.home, '~')), () => {
      mkdirSync(skills, { recursive: true });
      // A dangling link of the same name would make symlinkSync throw.
      rmSync(join(skills, name), { force: true });
      symlinkSync(source, join(skills, name));
      return true;
    });
  }
  let agents: ReturnType<typeof launchAgents>;
  try { agents = isWindows ? [] : launchAgents(m); }
  catch (error) { out((error as Error).message); return 1; }
  if (options.restoreWatchdog && agents.length) agents.push({
    label: 'ai.heya.watchdog', plist: renderWatchdogAgent(m.heyaHome),
  });
  if (isWindows) out(manualDaemon);
  else if (agents.length === 0) out(say().setupSkipLaunchAgent);
  for (const agent of agents) {
    const file = plistPath(m, agent.label);
    let queueBusy = false;
    if (!(existsSync(file) && readFileSync(file, 'utf8') === agent.plist)) step(say().setupWrite(file.replace(m.home, '~')), () => {
      const queue = queueAgent(agent.label);
      if (queue) {
        const state = job(m, agent.label);
        if (state.status === 0 && launchdJobPid(state.stdout)) {
          queueBusy = true;
          out(`  ${agent.label} 正忙，稍后重试`);
          return false;
        }
      }
      mkdirSync(dirname(file), { recursive: true });
      if (queue)
        mkdirSync(join(m.heyaHome, agent.label === 'ai.heya.merge' ? 'merge-queue' : 'deploy-queue'), { recursive: true, mode: 0o700 });
      mkdirSync(join(m.heyaHome, 'logs'), { recursive: true, mode: 0o700 });
      // For an existing plist, launchd-safe checks registration while holding the watchdog
      // lock. Otherwise an automatic ensure could load the old plist just before setup replaces it.
      const next = join(dirname(file), `.${agent.label}.plist.new.${process.pid}`);
      writeFileSync(next, agent.plist);
      if (m.run(['plutil', '-lint', next]).status !== 0) { rmSync(next, { force: true }); return false; }
      if (queue || existsSync(file)) {
        try {
          const result = m.run(['/bin/sh', LAUNCHD_SAFE, 'reload', agent.label, file, next, '--if-loaded']);
          if (queue && result.status === 75) {
            queueBusy = true;
            out(`  ${agent.label} 正忙或无法确认空闲，稍后重试`);
          }
          return result.status === 0;
        } finally { rmSync(next, { force: true }); }
      }
      renameSync(next, file);
      return true;
    });
    if (options.start && !queueBusy && (options.dryRun || !loaded(m, agent.label))) {
      step(say().setupStart(agent.label), () => {
        const result = m.run(['/bin/sh', LAUNCHD_SAFE, 'ensure', agent.label, file]);
        const status = result.stdout.trim();
        if (status.startsWith('skipped:')) out(`  ${status}`);
        return result.status === 0 && (status === 'running' || status === 'started');
      });
    }
  }
  if (!options.dryRun) {
    const checks = doctor(m);
    out(formatChecks(checks));
    if (checks.some(check => !check.ok)) failed++;
  }
  out(say().setupManual + m.manifest.manual.map(line => `- ${line}`).join('\n'));
  return failed === 0 ? 0 : 1;
}

// Left behind: copies heya can do without and things tied to this Mac. The agent
// Chrome scripts go along, its profiles (gigabytes, logins that would not survive
// the move anyway) do not.
// relay.lock, relay-service.json, daemon-stopped-at: this Mac's relay service and restart stamp.
const LEAVE = [/^provider-keys$/, /^backups$/, /^trash$/, /^logs$/, /^daemon\.lock/, /^relay\.lock/, /^relay-service\.json$/, /^daemon-stopped-at$/, /^(heya|state)\.db(-wal|-shm|-journal)?$/,
  /^watchdog\.(mode|pause|pause\.lock)$/, /^standby\.yielded$/, /^config\.(json\.)?(bak|before)/, /^migrate\.json$/, /^\./];

export function exportBundle(m: Machine, out: string): { items: string[] } {
  if (existsSync(join(m.heyaHome, 'agent-api.db'))) throw new Error('迁移暂不支持 Claude 接口执行历史；请保留完整备份，在另一台电脑新建任务');
  if (existsSync(out)) throw new Error(`migrate: ${out} 已存在，换个文件名`);
  if (!existsSync(join(m.heyaHome, 'heya.db'))) throw new Error(`migrate: ${m.heyaHome} 里没有 heya.db`);
  const stage = mkdtempSync(join(tmpdir(), 'heya-migrate-'));
  try {
    // VACUUM INTO gives a consistent copy while the daemon keeps running.
    const snapshot = ['heya.db', 'state.db'].filter(name => existsSync(join(m.heyaHome, name)));
    for (const name of snapshot) {
      const db = new DatabaseSync(join(m.heyaHome, name), { readOnly: true });
      try { db.prepare('VACUUM INTO ?').run(join(stage, name)); } finally { db.close(); }
    }
    writeFileSync(join(stage, 'migrate.json'), JSON.stringify({ version: 1, home: m.home, heyaHome: m.heyaHome, user: m.user, createdAt: new Date().toISOString() }));
    const items = readdirSync(m.heyaHome).filter(name => !LEAVE.some(pattern => pattern.test(name))).sort();
    const tar = m.run(['tar', '-czf', out, '--exclude', 'agent/hook.sock', '--exclude', 'agent/hook-endpoint.json', '--exclude', '*.sock',
      '--exclude', 'agent-chrome/profile*', '--exclude', 'agent-chrome/*.log',
      '-C', m.heyaHome, ...items, '-C', stage, ...snapshot, 'migrate.json']);
    if (tar.status !== 0) { rmSync(out, { force: true }); throw new Error('migrate: 打包失败'); }
    privateFiles.protect(out, 0o600);
    return { items: [...items, ...snapshot] };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function importBundle(m: Machine, bundle: string): { rewrote: boolean } {
  if (['heya.db', 'config.json'].some(name => existsSync(join(m.heyaHome, name)))) {
    throw new Error(`migrate: ${m.heyaHome} 里已经有 heya 的状态，不覆盖；要换就先挪走这个目录`);
  }
  mkdirSync(m.heyaHome, { recursive: true, mode: 0o700 });
  privateFiles.protect(m.heyaHome, 0o700);
  if (m.run(['tar', '-xzf', bundle, '-C', m.heyaHome]).status !== 0) throw new Error('migrate: 解包失败');
  const meta = JSON.parse(readFileSync(join(m.heyaHome, 'migrate.json'), 'utf8')) as { home: string; heyaHome: string; user: string };
  renameSync(join(m.heyaHome, 'migrate.json'), join(m.heyaHome, 'migrated-from.json'));
  const config = join(m.heyaHome, 'config.json');
  if (!existsSync(config) || (meta.home === m.home && meta.heyaHome === m.heyaHome && meta.user === m.user)) return { rewrote: false };
  // Another user name or state directory: point the absolute paths and the
  // keychain account at this Mac.
  let text = readFileSync(config, 'utf8');
  for (const [from, to] of [[meta.heyaHome, m.heyaHome], [meta.home, m.home]] as const) {
    text = text.split(from + '/').join(to + '/').split(`"${from}"`).join(`"${to}"`);
  }
  const value = JSON.parse(text) as unknown;
  if (meta.user !== m.user) {
    const walk = (node: unknown) => {
      if (Array.isArray(node)) {
        const a = node.indexOf('-a');
        if (node.includes('find-generic-password') && a >= 0 && node[a + 1] === meta.user) node[a + 1] = m.user;
        node.forEach(walk);
      } else if (node && typeof node === 'object') Object.values(node).forEach(walk);
    };
    walk(value);
  }
  writeFileSync(config, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  return { rewrote: true };
}
