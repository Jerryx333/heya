// 一次性改名过渡。过渡结束后，删除本文件、调用点、过渡测试和旧命令薄壳即可去掉旧名。
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWritePrivate } from '../store/atomic.ts';
import { acquireLock, AlreadyRunningError, lockHeld } from '../daemon/lock.ts';
import { readPrivateFile } from './private-read.ts';
import { windowsPrivateFiles } from './windows-private.ts';
import { windowsTaskKey, type TaskScheduler } from './windows-task.ts';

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

const databaseNames = ['.db', '-archive.db'].flatMap(database =>
  ['', '-wal', '-shm', '-journal'].map(suffix => [`pal${database}${suffix}`, `heya${database}${suffix}`] as const));

function rewritePaths(contents: string, previous: ReadonlySet<string>, destination: string, windows: boolean): string {
  if (!previous.size) return contents;
  const escaped = (path: string) => JSON.stringify(path).slice(1, -1);
  const replacements = new Map<string, string>();
  const key = (value: string) => windows ? value.toLowerCase() : value;
  for (const path of previous) for (const separator of windows ? ['/', '\\'] : ['/']) {
    const spell = (value: string) => windows ? value.replace(/[\\/]/g, separator) : value;
    const target = path === '~/.pal' ? '~/.heya' : destination;
    for (const tail of ['', separator]) {
      const source = spell(path) + tail;
      const replacement = spell(target) + tail;
      replacements.set(key(source), replacement);
      replacements.set(key(escaped(source)), escaped(replacement));
    }
  }
  const alternatives = [...replacements.keys()].sort((a, b) => b.length - a.length)
    .map(path => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}\p{M}/\\._~-])(?:${alternatives})(?<=/|\\|(?=\\?["']|$))`, windows ? 'giu' : 'gu');
  return contents.replace(pattern, match => replacements.get(key(match))!);
}

function rewriteStandbyLabels(contents: string): string {
  // Leave malformed standby configuration for the existing reader to diagnose.
  let value: Record<string, unknown>;
  try { value = JSON.parse(contents); } catch { return contents; }
  if (!value || typeof value !== 'object') return contents;
  let changed = false;
  for (const field of ['stop', 'start']) {
    const labels = value[field];
    if (!Array.isArray(labels)) continue;
    value[field] = labels.map(label => {
      if (typeof label !== 'string' || !label.startsWith(legacyLaunchPrefix)) return label;
      changed = true;
      return currentLaunchLabel(label.slice(legacyLaunchPrefix.length));
    });
  }
  return changed ? JSON.stringify(value, null, 2) + '\n' : contents;
}

function prepareMovedConfig(file: string, name: string, previous: ReadonlySet<string>, destination: string, windows: boolean) {
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const contents = readFileSync(file, 'utf8');
  let updated = rewritePaths(contents, previous, destination, windows);
  if (name === 'standby.json') updated = rewriteStandbyLabels(updated);
  if (updated === contents) return;
  const backup = file + '.pre-heya';
  const existing = lstatSync(backup, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || readFileSync(backup, 'utf8') !== contents))
    throw new Error('迁移配置备份已存在且内容不同，请检查后重试');
  return { name, contents, updated, backup, needsBackup: !existing };
}

function stateMigrationError(error: unknown): unknown {
  return ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException | null)?.code ?? '')
    ? new Error('无法迁移状态目录，请关闭占用目录的进程并检查权限后重试', { cause: error })
    : error;
}

type StateMigrationIO = {
  paths?: typeof posix;
  rename?: (from: string, to: string) => void;
  writeConfig?: typeof atomicWritePrivate;
};

function stateMigration(destination: string, env: NodeJS.ProcessEnv, home: string, windows: boolean, io: StateMigrationIO) {
  const paths = io.paths ?? (windows ? win32 : posix);
  const previous = oldStateHome(env, home, windows && !io.paths);
  const current = currentStateName(previous);
  const present = (file: string) => Boolean(lstatSync(file, { throwIfNoEntry: false }));
  const comparesEqual = (first: string, second: string) => sameStatePath(first, second, windows && !io.paths);
  const target = paths.resolve(destination);
  const bothExist = existsSync(previous) && present(current) && !comparesEqual(previous, current);
  const source = !present(target) && existsSync(previous) && comparesEqual(target, current) ? previous : target;
  const moveDirectory = source !== target;
  const destinationParent = normalizedStatePath(paths.dirname(target), windows && !io.paths);
  const lock = paths.join(destinationParent, 'migrate.lock');
  const warnings = bothExist ? [`旧目录 ${JSON.stringify(previous)} 和新目录 ${JSON.stringify(current)} 同时存在。正在使用 ${JSON.stringify(destination)}。请核对并备份两份数据，再手动归档不再使用的目录。`] : [];

  const plan = () => {
    const databases = databaseNames.filter(([before]) => present(paths.join(source, before)));
    if (!moveDirectory && !databases.length) return;
    if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error('无法迁移状态目录，请先检查目录路径');
    if (moveDirectory && present(target)) throw new Error('新状态目录已存在，已保留原目录');
    for (const [, after] of databases) {
      if (present(paths.join(source, after))) throw new Error('新旧状态库文件同时存在，请检查状态目录后重试');
    }
    const oldStandby = paths.join(home, '.pal-standby'), newStandby = paths.join(home, '.heya-standby');
    const standbyExists = !windows && present(oldStandby);
    const standbyBlocked = standbyExists && present(newStandby);
    const spellings = moveDirectory ? new Set([source, normalizedStatePath(source, windows && !io.paths), '~/.pal']) : new Set<string>();
    const configHome = paths.join(destinationParent, paths.basename(target));
    const updates = (moveDirectory ? ['config.json', 'standby.json'] : ['standby.json']).flatMap(name => {
      const update = prepareMovedConfig(paths.join(source, name), name, spellings, configHome, windows);
      return update ? [update] : [];
    });
    return { databases, updates, standbyBlocked, oldStandby, newStandby, moveStandby: standbyExists && !standbyBlocked };
  };
  return { paths, source, target, moveDirectory, warnings, present, plan, lock, targetConflict: comparesEqual(target, current) && bothExist };
}

/** Run every read-only check before stopping services or creating backups. */
export function preflightStateMigration(destination: string, env = process.env, home = homedir(),
  windows = process.platform === 'win32', beforeRetiringServices = false): boolean {
  try {
    const migration = stateMigration(destination, env, home, windows, {});
    if (beforeRetiringServices && migration.targetConflict)
      throw new Error('新状态目录已存在，已保留原目录，请先核对两份数据');
    return Boolean(migration.plan());
  } catch (error) { throw stateMigrationError(error); }
}

export function migrateStateHome(destination: string, env = process.env, home = homedir(), windows = process.platform === 'win32',
  warn = console.error, io: StateMigrationIO = {}): void {
  const migration = (() => {
    try { return stateMigration(destination, env, home, windows, io); }
    catch (error) { throw stateMigrationError(error); }
  })();
  const { paths, source, target, moveDirectory, warnings, present, plan, lock } = migration;
  const rename = io.rename ?? renameSync;
  const writeConfig = io.writeConfig ?? atomicWritePrivate;
  for (const warning of warnings) warn(warning);
  const undo: (() => void)[] = [];
  const backups: string[] = [];
  let dataHome = source;
  let unlockMigration: (() => void) | undefined;
  let unlockDaemon: (() => void) | undefined;
  try {
    // The completed database names can be visible before configuration is committed.
    if (!plan() && !lockHeld(lock + '.guard')) return;
    unlockMigration = acquireLock(lock);
    // An earlier contender may already have finished the same move.
    if (moveDirectory && !present(source) && present(target)) return;
    const changes = plan();
    if (!changes) return;
    const daemonLock = paths.join(source, 'daemon.lock');
    if (windows && moveDirectory) {
      // Close all handles inside the directory before Windows renames it.
      if (lockHeld(daemonLock + '.guard') || lockHeld(daemonLock)) throw new AlreadyRunningError();
    } else {
      unlockDaemon = acquireLock(daemonLock);
    }

    const move = (from: string, to: string) => {
      rename(from, to);
      undo.push(() => rename(to, from));
    };
    for (const update of changes.updates) {
      if (!update.needsBackup) continue;
      writeFileSync(update.backup, update.contents, { flag: 'wx', mode: 0o600 });
      backups.push(update.backup);
    }
    for (const [before, after] of changes.databases) {
      rename(paths.join(source, before), paths.join(source, after));
      undo.push(() => rename(paths.join(dataHome, after), paths.join(dataHome, before)));
    }
    if (moveDirectory) {
      if (present(target)) throw new Error('新状态目录已存在，已保留原目录');
      rename(source, target);
      dataHome = target;
    }
    if (changes.moveStandby) {
      if (present(changes.newStandby)) throw new Error('无法迁移状态目录：新冷备目录已存在');
      move(changes.oldStandby, changes.newStandby);
    }
    for (const update of changes.updates) {
      const file = paths.join(target, update.name);
      undo.push(() => writeConfig(file, update.contents));
      writeConfig(file, update.updated);
    }
    if (changes.standbyBlocked) warn('旧冷备目录 ~/.pal-standby 和新目录 ~/.heya-standby 同时存在，已保留两份，请核对。');
  } catch (error) {
    let rollbackFailed = false;
    for (const restore of undo.reverse()) {
      try { restore(); } catch { rollbackFailed = true; }
    }
    if (dataHome !== source) {
      try { rename(target, source); } catch { rollbackFailed = true; }
    }
    if (!rollbackFailed) for (const backup of backups) {
      try { unlinkSync(backup); } catch { rollbackFailed = true; }
    }
    if (rollbackFailed) warn('部分迁移回滚失败，请核对新旧目录和 .pre-heya 备份。');
    throw stateMigrationError(error);
  } finally {
    try { unlockDaemon?.(); } finally { unlockMigration?.(); }
  }
}

type Run = (argv: string[]) => { status: number | null; stdout: string };

const legacyLaunchPrefix = 'ai.pal.';
const currentLaunchLabel = (suffix: string) => 'ai.heya.' + (suffix === 'herdr' ? 'hc' : suffix);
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
}): { watchdog: boolean; installFailed: boolean; stopped: boolean } {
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
    const replacement = currentLaunchLabel(suffix);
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
  return { watchdog: watchdog.automatic && (pending.includes(watchdog) || existsSync(watchdog.backup)), installFailed, stopped: pending.length > 0 };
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

export function legacyWindowsTaskKeys(path: string, sid: string, env = process.env, home = homedir()): string[] {
  const previous = oldStateHome(env, home, true);
  const paths = [win32.resolve(path)];
  if (sameStatePath(path, currentStateName(previous), true)) paths.push(previous);
  for (const candidate of [...paths]) {
    if (existsSync(candidate)) paths.push(realpathSync(candidate));
  }
  return [...new Set(paths.map(candidate => windowsTaskKey(candidate, sid)))];
}

export function guardLegacyWindowsTasks(scheduler: TaskScheduler, keys: readonly string[]): void {
  if (keys.some(key => scheduler.read('HeyaPal-' + key)))
    throw new Error('检测到旧 Windows 计划任务，请运行 heya service install 换装');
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
