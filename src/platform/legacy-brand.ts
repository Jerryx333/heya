// 一次性改名过渡。过渡结束后，删除本文件、调用点、过渡测试和旧命令薄壳即可去掉旧名。
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWritePrivate } from '../store/atomic.ts';
import { acquireLock } from '../daemon/lock.ts';
import { readPrivateFile } from './private-read.ts';
import { windowsPrivateFiles } from './windows-private.ts';
import type { TaskScheduler } from './windows-task.ts';

const legacyEnvironmentKeys = (env: NodeJS.ProcessEnv) => Object.keys(env).filter(key => /^PAL_[A-Z0-9_]+$/.test(key));

export function clearLegacyEnvironment(env: NodeJS.ProcessEnv): void {
  for (const key of legacyEnvironmentKeys(env)) delete env[key];
}

export function migrateEnvironment(env = process.env, warn = console.error): void {
  if (env.PAL_HOME !== undefined && env.HEYA_HOME !== undefined && !sameStatePath(env.PAL_HOME, env.HEYA_HOME)) {
    warn('PAL_HOME 与 HEYA_HOME 指向不同目录，使用 HEYA_HOME；请核对后移除旧的 PAL_HOME 设置。');
  }
  let used = false;
  for (const key of legacyEnvironmentKeys(env)) {
    const replacement = 'HEYA_' + key.slice(4);
    if (env[replacement] === undefined && env[key] !== undefined) {
      const previous = replacement === 'HEYA_HOME' ? oldStateHome(env, homedir(), process.platform === 'win32') : undefined;
      env[replacement] = previous && sameStatePath(previous, env[key]) ? currentStateName(previous) : env[key];
      used = true;
    }
    delete env[key];
  }
  if (used) warn('PAL_* 已弃用，请改用对应的 HEYA_* 环境变量。');
}

const currentStateName = (previous: string) => previous.replace(/pal$/, 'heya');

function oldStateHome(env: NodeJS.ProcessEnv, home: string, windows: boolean): string {
  return windows ? win32.join(env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local'), 'Heya', 'pal') : join(home, '.pal');
}

function normalizedStatePath(path: string, windows: boolean): string {
  const paths = windows ? win32 : posix;
  const absolute = paths.resolve(path);
  try { return realpathSync.native(absolute); }
  catch {
    const parent = paths.dirname(absolute);
    return parent === absolute ? absolute : paths.join(normalizedStatePath(parent, windows), paths.basename(absolute));
  }
}

export function sameStatePath(first: string, second: string, windows = process.platform === 'win32'): boolean {
  const a = normalizedStatePath(first, windows), b = normalizedStatePath(second, windows);
  return windows ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function prepareMovedConfig(file: string, previous: ReadonlySet<string>, destination: string, windows: boolean): { contents: string; updated: string } | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const contents = readFileSync(file, 'utf8');
  const escaped = (path: string) => JSON.stringify(path).slice(1, -1);
  const separators = windows ? ['/', '\\'] : ['/'];
  const replacements = new Map<string, string>();
  for (const path of previous) for (const separator of separators) {
    const spell = (value: string) => windows ? value.replaceAll('\\', separator) : value;
    const source = spell(path) + separator;
    const target = spell(destination) + separator;
    replacements.set(source, target);
    replacements.set(escaped(source), escaped(target));
  }
  const alternatives = [...replacements.keys()].sort((a, b) => b.length - a.length)
    .map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}/\\._~-])(?:${alternatives})`, 'gu');
  const updated = contents.replace(pattern, match => replacements.get(match)!);
  if (updated === contents) return;
  const backup = file + '.pre-heya';
  if (!existsSync(backup)) writeFileSync(backup, contents, { flag: 'wx', mode: 0o600 });
  else if (!lstatSync(backup).isFile() || readFileSync(backup, 'utf8') !== contents)
    throw new Error('迁移配置备份已存在且内容不同，请检查后重试');
  return { contents, updated };
}

export function migrateStateHome(destination: string, env = process.env, home = homedir(), windows = process.platform === 'win32', warn = console.error): void {
  const previous = oldStateHome(env, home, windows);
  const paths = windows ? win32 : { join };
  const current = currentStateName(previous);
  if (existsSync(previous) && existsSync(current) && !sameStatePath(previous, current, windows)) {
    warn(`旧目录 ${JSON.stringify(previous)} 和新目录 ${JSON.stringify(current)} 同时存在。正在使用 ${JSON.stringify(destination)}。请核对并备份两份数据，再手动归档不再使用的目录。`);
  }
  const moveDirectory = hasLegacyDefaultState(destination, env, home, windows);
  const source = moveDirectory ? previous : destination;
  if (!existsSync(source)) return;
  const replacements = ['.db', '-archive.db'].flatMap(database =>
    ['', '-wal', '-shm', '-journal'].map(suffix => [`pal${database}${suffix}`, `heya${database}${suffix}`] as const));
  if (!moveDirectory && !replacements.some(([before]) => existsSync(paths.join(source, before)))) return;
  if (!lstatSync(source).isDirectory()) throw new Error('无法迁移状态目录，请先检查目录路径');
  const unlock = acquireLock(paths.join(source, 'daemon.lock'));
  try {
    for (const [before, after] of replacements) {
      if (existsSync(paths.join(source, before)) && existsSync(paths.join(source, after)))
        throw new Error('新旧状态库文件同时存在，请检查状态目录后重试');
    }
    for (const [before, after] of replacements) {
      const from = paths.join(source, before);
      if (existsSync(from)) renameSync(from, paths.join(source, after));
    }
    if (moveDirectory) {
      if (existsSync(destination)) throw new Error('新状态目录已存在，已保留原目录');
      const previousPaths = new Set([source, normalizedStatePath(source, windows)]);
      const destinationPath = normalizedStatePath(destination, windows);
      const updates = ['config.json', 'standby.json'].flatMap(name => {
        const update = prepareMovedConfig(paths.join(source, name), previousPaths, destinationPath, windows);
        return update ? [{ file: paths.join(destinationPath, name), ...update }] : [];
      });
      renameSync(source, destinationPath);
      const started: typeof updates = [];
      try {
        for (const update of updates) {
          started.push(update);
          atomicWritePrivate(update.file, update.updated);
        }
      } catch (error) {
        for (const update of started) atomicWritePrivate(update.file, update.contents);
        renameSync(destinationPath, source);
        throw error;
      }
    }
  } finally { unlock(); }
}

type Run = (argv: string[]) => { status: number | null; stdout: string };

const legacyLaunchPrefix = 'ai.pal.';
const currentLaunchPrefix = 'ai.heya.';
const legacyLaunchSuffixes = [
  'watchdog', 'peer-watchdog', 'daemon', 'relay', 'herdr', 'hc', 'deploy', 'merge',
  'peer-daemon', 'peer-hc', 'standby-daemon', 'standby-relay', 'standby-hc',
  'ios-autoresign', 'tunnel', 'tunnel-peer', 'hc-remote',
];
const setupLaunchSuffixes = ['watchdog', 'daemon', 'relay', 'hc', 'deploy', 'merge'];
const shellWord = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

function launchAgentRecovery(suffix: string, label: string, file: string): string {
  const load = `bin/launchd-safe ensure ${shellWord(label)} ${shellWord(file)}`;
  switch (suffix) {
    case 'herdr': return '将 agent.runtime 改为 hc 后运行 heya setup --start';
    case 'standby-relay':
      return `新版由备用后台进程连接中转。若这台需保留自定义独立中转，生成新版 plist 后运行 ${load}`;
    case 'hc-remote': return '在主机运行 heya computer sessions <电脑名> --back <回连 SSH 主机>';
    case 'peer-watchdog':
      return `先恢复从机后台，按原实例设置 HEYA_HOME，运行 heya launchd render peer-watchdog > ${shellWord(file)}，再运行 ${load}`;
    case 'ios-autoresign':
      return '先将续签配置升级为 HEYA_IOS_*，按原实例设置 HEYA_IOS_CONFIG、HEYA_IOS_STATE，运行 apps/ios/scripts/install-autoresign.sh --label ai.heya --app-dir <原构建目录>';
    default:
      if (setupLaunchSuffixes.includes(suffix)) return '补齐该服务的配置后运行 heya setup --start';
      return `用原安装配置生成新版 plist（${JSON.stringify(file)}），再从 Heya 仓库运行 ${load}`;
  }
}

function autoresignInstaller(file: string, run: Run): string[] | undefined {
  const read = (key: string) => {
    const result = run(['/usr/bin/plutil', '-extract', `EnvironmentVariables.PAL_IOS_${key}`, 'raw', '-o', '-', file]);
    return result.status === 0 ? result.stdout.replace(/\r?\n$/, '') : '';
  };
  const config = read('CONFIG'), state = read('STATE'), app = read('APP_DIR');
  if (!isAbsolute(config) || !isAbsolute(state) || (app && (!isAbsolute(app) || !existsSync(join(app, 'project.yml'))))) return;
  const installer = fileURLToPath(new URL('../../apps/ios/scripts/install-autoresign.sh', import.meta.url));
  if (!existsSync(installer)) return;
  let contents: string;
  try { contents = readFileSync(config, 'utf8'); } catch { return; }
  if (!['TEAM_ID', 'DEVICES', 'BUNDLE_PREFIX'].every(key => new RegExp(`^\\s*(?:HEYA|PAL)_IOS_${key}=.+$`, 'm').test(contents))) return;
  return ['/usr/bin/env', `HEYA_IOS_CONFIG=${config}`, `HEYA_IOS_STATE=${state}`,
    '/bin/bash', installer, '--label', 'ai.heya', ...(app ? ['--app-dir', app] : [])];
}

export function removeLegacyLaunchAgents(options: {
  directory: string; uid: number; run: Run; unloadScript: string; setupLabels?: readonly string[]; start?: boolean;
  peerWatchdogSetup?: string; warn?: (message: string) => void;
}): { watchdog: boolean; installFailed: boolean } {
  const { directory, uid, run, unloadScript, setupLabels, start = true, peerWatchdogSetup, warn = console.error } = options;
  const suffixes = new Set(legacyLaunchSuffixes);
  const files = new Set<string>();
  const domain = run(['launchctl', 'print', `gui/${uid}`]);
  for (const match of domain.status === 0 ? domain.stdout.matchAll(/(?:^|\s)ai\.pal\.([\w.-]+)(?=\s|$)/gm) : []) {
    suffixes.add(match[1]!);
  }
  try {
    for (const name of readdirSync(directory)) {
      if (name.startsWith(legacyLaunchPrefix) && name.endsWith('.plist')) {
        files.add(name);
        suffixes.add(name.slice(legacyLaunchPrefix.length, -'.plist'.length));
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const installed = (label: string) => run(['launchctl', 'print', `gui/${uid}/${label}`]).status === 0;
  const jobs = [...suffixes].map(suffix => {
    const label = legacyLaunchPrefix + suffix;
    const file = join(directory, label + '.plist');
    const replacement = currentLaunchPrefix + (suffix === 'herdr' ? 'hc' : suffix);
    return { suffix, label, file, replacement, backup: file + '.retired', hasFile: files.has(label + '.plist'),
      automatic: setupLabels ? setupLabels.includes(replacement) : setupLaunchSuffixes.includes(suffix) };
  });
  const pending = jobs.filter(job => job.hasFile || installed(job.label));
  const installers = new Map<string, string[][]>();
  if (!start && pending.length) throw new Error('检测到旧 LaunchAgent，请运行 heya setup --start 换装');
  for (const job of pending) {
    if (job.hasFile && existsSync(job.backup)) throw new Error('旧 LaunchAgent 备份已存在：' + JSON.stringify(job.backup));
    const next = join(directory, job.replacement + '.plist');
    if (job.suffix === 'ios-autoresign' && job.hasFile) {
      const install = autoresignInstaller(job.file, run);
      if (install) installers.set(job.label, [install]);
    }
    if (job.suffix === 'peer-watchdog' && peerWatchdogSetup && existsSync(join(directory, 'ai.heya.peer-daemon.plist'))) {
      installers.set(job.label, [['/bin/sh', '-c', peerWatchdogSetup],
        ['/bin/sh', unloadScript, 'ensure', job.replacement, next]]);
    }
    if (installers.has(job.label)) {
      warn(`即将通过现有安装器换装 ${JSON.stringify(job.label)} → ${JSON.stringify(job.replacement)}。`);
    } else if (job.automatic) {
      warn(`即将换装 ${JSON.stringify(job.label)} → ${JSON.stringify(job.replacement)}。换装失败可重跑 heya setup --start。`);
    } else {
      const backup = job.hasFile ? `原配置将保留为 ${JSON.stringify(job.backup)}。` : '';
      warn(`即将卸载 ${JSON.stringify(job.label)}，需手动恢复 ${JSON.stringify(job.replacement)}。${backup}${launchAgentRecovery(job.suffix, job.replacement, next)}`);
    }
  }
  for (const job of pending) {
    if (run(['/bin/sh', unloadScript, 'unload', job.label]).status !== 0 || installed(job.label))
      throw new Error('旧 LaunchAgent 未停止：' + JSON.stringify(job.label));
    if (job.hasFile) renameSync(job.file, job.backup);
  }
  let installFailed = false;
  for (const job of pending) {
    const install = installers.get(job.label);
    if (!install || installed(job.replacement)) continue;
    if (install.some(argv => run(argv).status !== 0) || !installed(job.replacement)) {
      installFailed = true;
      const backup = job.hasFile ? `原配置见 ${JSON.stringify(job.backup)}。` : '';
      const next = join(directory, job.replacement + '.plist');
      warn(`${JSON.stringify(job.replacement)} 换装失败。${backup}${launchAgentRecovery(job.suffix, job.replacement, next)}`);
    }
  }
  const watchdog = jobs.find(job => job.suffix === 'watchdog')!;
  return { watchdog: watchdog.automatic && (pending.includes(watchdog) || existsSync(watchdog.backup)), installFailed };
}

export function removeLegacyWindowsTasks(scheduler: TaskScheduler, sid: string, oldTaskKeys: readonly string[]): void {
  for (const key of new Set(oldTaskKeys)) {
    const name = 'HeyaPal-' + key;
    const task = scheduler.read(name);
    if (!task) continue;
    if (task.definition.sid !== sid) throw new Error('旧计划任务与当前用户不一致');
    if (task.status === 'Running' || task.status === 'Queued') {
      scheduler.stop(name);
      const status = scheduler.read(name)?.status;
      if (status === 'Running' || status === 'Queued') throw new Error('旧计划任务仍在停止，请重试');
    }
    scheduler.remove(name);
    if (scheduler.read(name)) throw new Error('旧计划任务仍然存在');
  }
}

export function legacyWindowsTaskHomes(path: string): string[] {
  const previous = oldStateHome(process.env, homedir(), true);
  return path.toLowerCase() === currentStateName(previous).toLowerCase() ? [path, previous] : [path];
}

// The shim has the same guard and approval requirements as the new command.
export function commandName(command: string): string {
  const name = basename(command);
  return name === 'pal' ? 'heya' : name;
}

export function migrateWindowsInstallRecord(home: string): void {
  const path = win32.join(home, 'runtime', 'windows-install.json');
  if (!existsSync(path)) return;
  const unlock = acquireLock(win32.join(home, 'runtime', 'windows-install.lock'));
  try {
    const record = JSON.parse(readPrivateFile(path, 16 * 1024, false, true));
    if (!record || !Object.hasOwn(record, 'palHome')) return;
    const oldHome = win32.normalize(String(record.palHome)).toLowerCase();
    const expected = win32.normalize(home).toLowerCase();
    const previous = oldStateHome(process.env, homedir(), true);
    if (record.heyaHome !== undefined || (oldHome !== expected
      && !(expected === currentStateName(previous).toLowerCase() && oldHome === previous.toLowerCase())))
      throw new Error('旧 Windows 安装记录与当前目录不匹配');
    delete record.palHome;
    record.heyaHome = home;
    windowsPrivateFiles.write(path, JSON.stringify(record) + '\n');
  } finally { unlock(); }
}

export function hasLegacyDefaultState(destination: string, env = process.env, home = homedir(), windows = process.platform === 'win32'): boolean {
  const previous = oldStateHome(env, home, windows);
  const current = currentStateName(previous);
  return !existsSync(destination) && existsSync(previous) && sameStatePath(destination, current, windows);
}

export function legacyLaunchConfigHome(home: string): string {
  return hasLegacyDefaultState(home) ? oldStateHome(process.env, homedir(), false) : home;
}

export function discordInteractionId(id: string): string {
  return id.replace(/^pal:/, 'heya:');
}

export function legacyCredentialFingerprint(key: string): string {
  return createHash('sha256').update('pal-provider-credential-v1\0').update(key).digest('hex').slice(0, 48);
}

export function notificationSource(source: unknown): unknown {
  return source === 'pal' ? 'heya' : source;
}
