import { isWindows, manualDaemon } from '../platform/index.ts';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, statSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir, userInfo } from 'node:os';
import { hcLogPaths, logPaths, relayLogPaths } from './logs.ts';
import { renderCheckout } from './checkout.ts';
import { DEFAULT_LAUNCHD_PATH } from '../config/index.ts';

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Homebrew's node reports its Cellar path, which `brew cleanup` removes after
// an upgrade and leaves launchd unable to start the daemon. Prefer the stable
// bin/ link of the same prefix when it points at this very node.
export function stableNode(executable: string): string {
  const match = /^(.+)\/Cellar\/node(?:@[^/]+)?\/[^/]+\/bin\/node$/.exec(executable);
  if (!match) return executable;
  const link = `${match[1]}/bin/node`;
  try { return realpathSync(link) === realpathSync(executable) ? link : executable; }
  catch { return executable; }
}

const sessionNode = /(?:^|\/)(?:fnm_multishells|\.?nvm|fnm\/node-versions|\.?mise\/(?:installs|shims)|\.asdf\/(?:installs|shims)|\.volta\/tools|\.nodenv|n\/versions)(?:\/|$)/;

function launchdExecutable(file: string): boolean {
  if (!isAbsolute(file) || sessionNode.test(file)) return false;
  try {
    if (sessionNode.test(realpathSync(file)) || !statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

export function launchdNode(label: string, options: {
  configured?: string; agents?: string; executable?: string; stablePaths?: readonly string[];
} = {}): string {
  const { configured, agents = join(homedir(), 'Library', 'LaunchAgents'), executable = process.execPath,
    stablePaths = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'] } = options;
  if (configured !== undefined) {
    if (launchdExecutable(configured)) return configured;
    throw new Error(`${label} 的 launchd.node 必须指向可执行的稳定 Node：${configured}`);
  }
  const file = join(agents, `${label}.plist`);
  if (existsSync(file)) {
    const key = label.endsWith('watchdog') ? 'EnvironmentVariables.HEYA_NODE' : 'ProgramArguments.0';
    const result = spawnSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', file], { encoding: 'utf8' });
    const installed = result.stdout?.replace(/\n$/, '');
    if (result.status === 0 && installed && launchdExecutable(installed) && !['env', 'sh', 'bash', 'zsh'].includes(basename(installed))) return installed;
  }
  const current = stableNode(executable);
  if (heyaApp(current) && launchdExecutable(current)) return current;
  const fallback = [...stablePaths, current].find(launchdExecutable);
  if (fallback) return fallback;
  throw new Error(`${label} 找不到可执行的稳定 Node，不能将当前 Node 写入 plist：${executable}。请配置 launchd.node 或使用稳定路径后重试`);
}

// The launchd job running the daemon whose pid this HEYA_HOME's heya.db records: ai.heya.daemon, or on
// the other Mac the one taking tasks from this one (ai.heya.peer-daemon) or the standby that took over
// (ai.heya.standby-daemon), each with its own HEYA_HOME. Matched by pid, not by paths in the job's
// environment (inherited ones, links, two jobs alike). `print(label)` is `launchctl print gui/<uid>/<label>`,
// null when there is no such job. None running that pid: ai.heya.daemon, whose check then refuses.
export const DAEMON_JOBS = ['ai.heya.daemon', 'ai.heya.peer-daemon', 'ai.heya.standby-daemon'] as const;
export function launchdJobPid(print: string | null): number | null {
  const pid = print === null ? null : /^\s*pid = (\d+)$/m.exec(print);
  return pid ? Number(pid[1]) : null;
}
export function daemonJobFor(dbPid: string | null, print: (label: string) => string | null): string {
  if (dbPid) for (const label of DAEMON_JOBS) if (String(launchdJobPid(print(label))) === dbPid) return label;
  return DAEMON_JOBS[0];
}

// Heya for friends runs heya from the Node in its App (Heya.app/Contents/Resources/engine/node,
// scripts/engine.ts). Its LaunchAgents name the App (AssociatedBundleIdentifiers), so that
// macOS shows "Heya" for them in Login Items and the background notification instead of
// "node" and "env". macOS takes the name only from an App signed by the program's team, so
// it shows from the Developer ID build on (docs/design/app.md「Heya 朋友版」); an ad-hoc
// build keeps "node".
export const HEYA_BUNDLE_ID = 'ai.heya.mac';
export function heyaApp(executable = process.execPath): string | undefined {
  return /\.app\/Contents\/Resources\/engine\/node$/.test(resolve(executable)) ? HEYA_BUNDLE_ID : undefined;
}

const ASSOCIATED = 'AssociatedBundleIdentifiers';
// The key goes last in the plist's dict, where associate() puts it into an older plist too.
function association(app: string | undefined): string {
  return app ? `  <key>${ASSOCIATED}</key><array><string>${xml(app)}</string></array>\n` : '';
}
const END = '</dict>\n</plist>\n';

/** A plist rendered before LaunchAgents named the App, as it is rendered now; any other unchanged. */
export function associate(plist: string, app: string): string {
  if (plist.includes(`<key>${ASSOCIATED}</key>`) || !plist.endsWith(END)) return plist;
  return plist.slice(0, -END.length) + association(app) + END;
}

/**
 * A friend's LaunchAgents written by an earlier engine get the App's name (associate), once the
 * daemon runs from the engine. Only the file changes: launchd keeps the loaded job, and macOS
 * reads the file again for Login Items. Returns the files changed.
 */
export function associateAgents(files: string[], app: string | undefined): string[] {
  if (!app) return [];
  const changed: string[] = [];
  for (const file of files) {
    let plist: string;
    try { plist = readFileSync(file, 'utf8'); } catch { continue; }
    const next = associate(plist, app);
    if (next === plist) continue;
    // Written beside it and renamed over it: launchd and macOS read the old plist or the new, never half.
    const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`);
    try { writeFileSync(tmp, next); renameSync(tmp, file); changed.push(file); } catch { rmSync(tmp, { force: true }); }
  }
  return changed;
}

/** The daemon's and herdr-core's LaunchAgents of this user, when this heya runs from Heya's engine. */
export function associateOwnAgents(dir = join(homedir(), 'Library', 'LaunchAgents')): void {
  if (isWindows) { console.error(manualDaemon); return; }
  for (const file of associateAgents([join(dir, 'ai.heya.daemon.plist'), join(dir, 'ai.heya.hc.plist')], heyaApp())) console.log(`launchd: ${file} names Heya now`);
}

/** Render only: no filesystem changes or launchctl calls. */
export function renderLaunchAgent(
  home: string,
  executable = launchdNode('ai.heya.daemon'),
  cli = join(renderCheckout(), 'src', 'cli.ts'),
  path = DEFAULT_LAUNCHD_PATH,
): string {
  return renderHeyaAgent('ai.heya.daemon', 'daemon', logPaths(home), home, executable, cli, path);
}

/** Render only. The relay service (docs/design/relay-service.md): the same node and checkout as the daemon. */
export function renderRelayAgent(
  home: string,
  executable = launchdNode('ai.heya.relay'),
  cli = join(renderCheckout(), 'src', 'cli.ts'),
  path = DEFAULT_LAUNCHD_PATH,
): string {
  return renderHeyaAgent('ai.heya.relay', 'relay', relayLogPaths(home), home, executable, cli, path);
}

/** Installed only on the instance configured as the deployment coordinator. */
export function renderDeployAgent(home: string, executable: string | undefined, cli: string, path = DEFAULT_LAUNCHD_PATH): string {
  return renderQueueAgent('deploy', home, executable, cli, path);
}

export function renderMergeAgent(home: string, executable: string | undefined, cli: string, path = DEFAULT_LAUNCHD_PATH): string {
  return renderQueueAgent('merge', home, executable, cli, path);
}

function renderQueueAgent(service: 'deploy' | 'merge', home: string, executable: string | undefined, cli: string, path: string) {
  return renderHeyaAgent(`ai.heya.${service}`, [service, '--run-queued'], {
    out: join(home, `logs/${service}.out.log`), err: join(home, `logs/${service}.err.log`),
  }, home, executable ?? launchdNode(`ai.heya.${service}`), cli, path, join(home, `${service}-queue`), service === 'merge');
}

export function renderWatchdogAgent(home: string, options: {
  checkout?: string; peer?: boolean; path?: string; executable?: string;
} = {}): string {
  const label = options.peer ? 'ai.heya.peer-watchdog' : 'ai.heya.watchdog';
  const daemon = options.peer ? 'ai.heya.peer-daemon' : 'ai.heya.daemon';
  const script = join(options.checkout ?? renderCheckout(), 'bin', 'heya-watchdog');
  const string = (value: string) => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>${['/bin/sh', script, daemon, 'auto'].map(string).join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>30</integer>
  <key>StandardErrorPath</key>${string(join(resolve(home), 'logs/watchdog.err.log'))}
  <key>EnvironmentVariables</key>
  <dict>
    <key>HEYA_HOME</key>${string(resolve(home))}
    <key>PATH</key>${string(options.path ?? DEFAULT_LAUNCHD_PATH)}
    <key>HEYA_NODE</key>${string(options.executable ?? launchdNode(label))}
  </dict>
</dict>
</plist>
`;
}

function renderHeyaAgent(label: string, command: string | string[], logs: { out: string; err: string }, home: string, executable: string, cli: string, path: string, queue?: string, nightly = false): string {
  const absoluteHome = resolve(home);
  const string = (value: string) => `<string>${xml(value)}</string>`;
  const key = (value: string) => `<key>${xml(value)}</key>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  ${key('Label')}${string(label)}
  ${key('ProgramArguments')}
  <array>
    ${string(resolve(executable))}
    ${string(resolve(cli))}
    ${[command].flat().map(string).join('\n    ')}
  </array>
  ${key('RunAtLoad')}<${queue ? 'false' : 'true'}/>${queue ? `
  ${key('QueueDirectories')}<array>${string(resolve(queue))}</array>` : `
  ${key('KeepAlive')}<dict>${key('SuccessfulExit')}<false/></dict>`}
  ${key('ThrottleInterval')}<integer>10</integer>${nightly ? `
  ${key('StartCalendarInterval')}<dict>${key('Hour')}<integer>3</integer>${key('Minute')}<integer>0</integer></dict>` : ''}
  ${key('EnvironmentVariables')}
  <dict>
    ${key('HEYA_HOME')}${string(absoluteHome)}
    ${key('PATH')}${string(path)}
    ${key('NODE_COMPILE_CACHE')}${string(join(homedir(), 'Library/Caches/heya/node-compile-cache'))}
  </dict>
  ${key('StandardOutPath')}${string(logs.out)}
  ${key('StandardErrorPath')}${string(logs.err)}
  ${key('WorkingDirectory')}${string(absoluteHome)}
${association(heyaApp(executable))}</dict>
</plist>
`;
}

export type HcLaunchAgentOptions = {
  hcBin: string; session: string; path?: string;
  user?: string; homeDir?: string; shell?: string; lang?: string;
  // The App it belongs to (heyaApp): by default the one whose engine runs this heya.
  app?: string;
};

/**
 * Render only. Run herdr-core in the foreground (`serve`) under `env -i` with the
 * listed variables. Its terminals live in holder processes and survive a core crash.
 */
export function renderHcLaunchAgent(home: string, options: HcLaunchAgentOptions): string {
  return renderRuntimeAgent('ai.heya.hc', hcLogPaths(home), options, [resolve(options.hcBin), 'serve'], { HC_SESSION: options.session });
}

function renderRuntimeAgent(label: string, logs: { out: string; err: string }, options: Omit<HcLaunchAgentOptions, 'hcBin' | 'session'>,
  program: string[], extra: Record<string, string>): string {
  const info = userInfo();
  const user = options.user ?? info.username;
  const lang = options.lang ?? (/^[A-Za-z_]+\.UTF-8$/.test(process.env.LANG ?? '') ? process.env.LANG! : 'en_US.UTF-8');
  const env = {
    HOME: options.homeDir ?? info.homedir, USER: user, LOGNAME: user, SHELL: options.shell ?? (info.shell || '/bin/zsh'),
    LANG: lang, TERM: 'xterm-256color', PATH: options.path ?? DEFAULT_LAUNCHD_PATH, ...extra,
  };
  const string = (value: string) => `<string>${xml(value)}</string>`;
  const key = (value: string) => `<key>${xml(value)}</key>`;
  const args = ['/usr/bin/env', '-i', ...Object.entries(env).map(([name, value]) => `${name}=${value}`), ...program];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  ${key('Label')}${string(label)}
  ${key('ProgramArguments')}
  <array>
${args.map(arg => `    ${string(arg)}`).join('\n')}
  </array>
  ${key('RunAtLoad')}<true/>
  ${key('KeepAlive')}<dict>${key('SuccessfulExit')}<false/></dict>
  ${key('ThrottleInterval')}<integer>10</integer>
  ${key('StandardOutPath')}${string(logs.out)}
  ${key('StandardErrorPath')}${string(logs.err)}
  ${key('WorkingDirectory')}${string(env.HOME)}
${association('app' in options ? options.app : heyaApp())}</dict>
</plist>
`;
}
