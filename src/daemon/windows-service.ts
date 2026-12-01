import { existsSync, realpathSync, rmSync } from 'node:fs';
import { hasLegacyDefaultState, migrateStateHome, legacyWindowsTaskHomes, removeLegacyWindowsTasks, migrateWindowsInstallRecord } from '../platform/legacy-brand.ts';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig } from '../config/index.ts';
import { installedWindowsHcTarget, protectStateDirectory, verifyStartupState, windowsHcExecutable } from '../platform/index.ts';
import { canConnectWindowsHc, windowsChildEnv } from '../platform/windows-hc.ts';
import { windowsHcIdentity } from '../platform/windows-hc-identity.ts';
import { ensureIndependentHc, stopIndependentHc } from '../platform/windows-hc-service.ts';
import { initWindowsInstall, readWindowsInstall, windowsInstallEndpoint } from '../platform/windows-install.ts';
import { redact } from '../security/redact.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { readPrivateFile } from '../platform/private-read.ts';
import { hostedWindowsActivation } from './windows-activation.ts';
import { windowsBoundTool } from '../platform/windows-tool-bindings.ts';
import { windowsCurrentSid } from '../platform/windows-private.ts';
import { logonAutostartHint, windowsTaskStartDeferral, taskMatches, windowsTaskAutostart, withWindowsAutostart, windowsTaskDefinition, windowsTaskKey, windowsTaskName, windowsHostLayout, windowsTaskInstallAccess, windowsTaskScheduler, type TaskDefinition, type TaskInspection, type TaskScheduler } from '../platform/windows-task.ts';
import { windowsServiceLogPath } from './windows-service-log.ts';
import { acquireLock, lockHeld } from './lock.ts';
import { requestRestart } from './restart-queue.ts';
import { FatalWindowsServiceConfiguration, liveSupervisor, readSupervisor, superviseWindows, supervisorLock, windowsSupervisorDeps, type SupervisorSnapshot } from './windows-supervisor.ts';

const bootstrap = fileURLToPath(new URL('../../bin/heya-bootstrap.mjs', import.meta.url));
const daemonLock = (home: string) => join(home, 'daemon.lock');
const serviceLock = (home: string) => join(home, 'runtime', 'windows-service.lock');
const expectedTask = (home: string) => {
  const local = process.env.LOCALAPPDATA;
  const entry = windowsHostLayout(bootstrap, local) ? bootstrap : realpathSync(bootstrap);
  return windowsTaskDefinition(home, windowsCurrentSid(), realpathSync(process.execPath), entry, local);
};
const registeredDaemon = '计划任务已注册，请使用 heya service install 或 heya status --json';
const wrongDefinition = 'Windows 计划任务定义与当前安装不一致，请卸载后重新安装';

const readyWaitMs = 120_000;
const startupErrorPath = (home: string) => join(home, 'runtime', 'windows-service-error.txt');

function step<T>(name: string, action: () => T, out?: (line: string) => void): T {
  const started = performance.now();
  try { return action(); }
  catch (error) { throw new Error(name + '：' + (error as Error).message); }
  finally { out?.(`heya service install：${name}耗时 ${Math.round(performance.now() - started)} ms`); }
}

export async function installWindowsTask(definition: TaskDefinition, deps: {
  scheduler: TaskScheduler;
  preflight(registered: boolean): void;
  migrate?(): void;
  legacyDefault?(): boolean;
  beforeStart?(): void;
  deferStart?(): string | undefined;
  ready(): Promise<void>;
  locked(action: () => void): void;
  out?(line: string): void;
}): Promise<boolean> {
  const { scheduler, out } = deps;
  const active = (task: TaskInspection) => task.status === 'Running' || task.status === 'Queued';
  let deferred: string | undefined;
  step('持安装锁配置任务', () => deps.locked(() => {
    const name = definition.name;
    let current = step('回读计划任务', () => scheduler.read(name), out);
    const disabled = current?.status === 'Disabled' && taskMatches(current, { ...definition, enabled: false });
    const oldExecutable = current?.definition.executable;
    const nodeChanged = !!current && !!oldExecutable && oldExecutable.toLowerCase() !== definition.executable.toLowerCase() &&
      taskMatches(current, { ...definition, executable: oldExecutable, enabled: current.status !== 'Disabled' });
    if (current && !disabled && !nodeChanged && !taskMatches(current, definition)) throw new Error(wrongDefinition);
    step('校验启动条件', () => deps.preflight(current !== null), out);
    if (nodeChanged && current && active(current)) {
      step('停止使用旧 Node 路径的计划任务', () => scheduler.stop(name), out);
      const stopped = scheduler.read(name);
      if (!stopped || active(stopped) || !taskMatches(stopped, { ...definition, executable: oldExecutable!, enabled: true }))
        throw new Error('旧计划任务尚未停止或定义已改变，请重新执行 heya service install');
    }
    if (!nodeChanged && deps.legacyDefault?.() && current && active(current)) {
      step('停止使用旧会话的计划任务', () => {
        scheduler.stop(name);
        current = scheduler.read(name);
        if (!current || !taskMatches(current, definition)) throw new Error(wrongDefinition);
        if (active(current)) throw new Error('旧任务仍在停止，请重新执行 heya service install');
      }, out);
    }
    if (deps.migrate) step('准备安装记录', deps.migrate, out);
    if (!current || nodeChanged) {
      step('注册计划任务', () => scheduler.register(definition, nodeChanged), out);
      current = step('校验注册结果', () => scheduler.read(name), out);
      if (!current || !taskMatches(current, definition)) throw new Error(wrongDefinition);
    } else if (disabled) {
      step('重新启用计划任务', () => scheduler.enable(name), out);
      current = step('校验启用结果', () => scheduler.read(name), out);
      if (!current || !taskMatches(current, definition) || current.status === 'Disabled') throw new Error(wrongDefinition);
    }
    deferred = deps.deferStart?.();
    if (!deferred && !active(current)) step('启动计划任务', () => {
      deps.beforeStart?.();
      scheduler.start(name);
    }, out);
  }), out);
  if (deferred) { out?.(deferred); return false; }
  const started = performance.now();
  out?.(`heya service install：等待 daemon 和 hc 就绪，上限 ${readyWaitMs / 1000} 秒`);
  try { await deps.ready(); }
  catch (error) { throw new Error('等待 daemon 和 hc 就绪：' + (error as Error).message); }
  finally { out?.(`heya service install：等待就绪耗时 ${Math.round(performance.now() - started)} ms`); }
  return true;
}

export async function waitForWindowsServiceReady(deps: {
  supervisor(): SupervisorSnapshot | null;
  probe(): Promise<boolean>;
  diagnostic(): string;
  sleep(ms: number): Promise<unknown>;
  now(): number;
}): Promise<void> {
  const deadline = deps.now() + readyWaitMs;
  let lastError: string | undefined;
  do {
    const supervisor = deps.supervisor();
    if (supervisor?.daemonReady && await deps.probe()) return;
    lastError = supervisor?.error ?? lastError;
    const remaining = deadline - deps.now();
    if (remaining <= 0) break;
    await deps.sleep(Math.min(1000, remaining));
  } while (deps.now() < deadline);
  throw new Error(`超时（${readyWaitMs / 1000} 秒）；${deps.diagnostic()}${lastError ? '；' + lastError : ''}`);
}

export function uninstallWindowsTask(name: string, scheduler: TaskScheduler, sid: string): void {
  const task = scheduler.read(name);
  if (!task) return;
  if (task.definition.sid !== sid) throw new Error(wrongDefinition);
  if (task.status === 'Running' || task.status === 'Queued') scheduler.stop(name);
  scheduler.remove(name);
  if (scheduler.read(name)) throw new Error('Windows 计划任务仍然存在');
}

export function enterManualWindowsDaemon(home: string): () => void {
  const canonical = existsSync(home) ? realpathSync(home) : win32.resolve(home);
  const name = windowsTaskName(canonical, windowsCurrentSid());
  const scheduler = windowsTaskScheduler();
  const runtime = join(canonical, 'runtime');
  if (!existsSync(runtime)) {
    if (scheduler.read(name)) throw new Error(registeredDaemon);
    if (!existsSync(join(canonical, 'config.json'))) return () => {};
    protectStateDirectory(runtime);
  }
  const release = acquireLock(serviceLock(canonical));
  try {
    if (scheduler.read(name)) throw new Error(registeredDaemon);
    return acquireLock(supervisorLock(canonical));
  } finally { release(); }
}

function requireInstalledEndpoint(home: string) {
  const endpoint = windowsInstallEndpoint(home, windowsCurrentSid);
  if (!endpoint) throw new Error('缺少 Windows 安装记录，请先运行 heya init 或重新执行 heya service install');
  return endpoint;
}

function serviceHcTarget(home: string, address: string, agent: ReturnType<typeof readConfig>['agent']) {
  return installedWindowsHcTarget(home, address, agent?.hcBin ?? windowsHcExecutable(homedir(), home));
}

async function stopInstalledHc(home: string, sid: string): Promise<boolean> {
  const endpoint = windowsInstallEndpoint(home, () => sid);
  if (!endpoint) throw new Error('缺少 Windows 安装记录');
  return stopIndependentHc(endpoint.address, endpoint.session, async () => {
    const target = serviceHcTarget(home, endpoint.address, readConfig(home).agent);
    await windowsHcIdentity(target).verify();
    return target.executable;
  });
}

export async function windowsService(home: string, args: string[], installAccess = () => windowsTaskInstallAccess(),
  deps = { scheduler: windowsTaskScheduler(), currentSid: windowsCurrentSid, stopHc: stopInstalledHc }): Promise<number> {
  const [verb, encoded] = args;
  const { scheduler } = deps;
  if (verb === 'run' && encoded && args.length === 2) {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    if (!win32.isAbsolute(decoded) || Buffer.from(decoded).toString('base64url') !== encoded) throw new Error('计划任务 HEYA_HOME 参数无效');
    const canonical = realpathSync(decoded);
    const expected = expectedTask(canonical);
    const hostActivation = hostedWindowsActivation(canonical);
    const lostHost = () => process.exit(71);
    if (hostActivation) {
      process.stdin.once('end', lostHost);
      process.stdin.once('error', lostHost);
      process.stdin.resume();
    }
    try {
      if (windowsHostLayout(bootstrap, process.env.LOCALAPPDATA) && !existsSync(join(canonical, 'config.json'))) {
        const task = scheduler.read(expected.name);
        if (task?.status !== 'Running' || !taskMatches(task, withWindowsAutostart(expected, windowsTaskAutostart(task) ?? 's4u')))
          throw new FatalWindowsServiceConfiguration('请由匹配的 Windows 计划任务启动监督器');
        return 0;
      }
      let startHc: () => Promise<void>;
      const entry = realpathSync(bootstrap);
      const cwd = windowsHostLayout(bootstrap, process.env.LOCALAPPDATA) ? canonical : win32.dirname(win32.dirname(entry));
      const deps = windowsSupervisorDeps(canonical, realpathSync(process.execPath), entry, cwd, () => startHc());
      deps.prepare = () => {
        const task = scheduler.read(expected.name);
        if (task?.status !== 'Running' || !taskMatches(task, withWindowsAutostart(expected, windowsTaskAutostart(task) ?? 's4u')))
          throw new FatalWindowsServiceConfiguration('请由匹配的 Windows 计划任务启动监督器');
        step('复查私有状态权限', () => verifyStartupState(canonical));
        let agent: ReturnType<typeof readConfig>['agent'];
        try { agent = readConfig(canonical).agent; }
        catch (error) {
          if ((error as Error).message.startsWith('Invalid config:'))
            throw new FatalWindowsServiceConfiguration((error as Error).message);
          throw error;
        }
        const { address, session } = step('读取安装记录', () => requireInstalledEndpoint(canonical));
        const target = serviceHcTarget(canonical, address, agent);
        const identity = windowsHcIdentity(target);
        startHc = () => ensureIndependentHc(target.executable, address, session, cwd,
          join(canonical, 'runtime'), { probe: identity.probe });
      };
      if (hostActivation) {
        deps.trial = process.env.HEYA_HEYA_TRIAL || undefined;
        deps.trialPending = hostActivation.trialPending;
        deps.releaseForUpdate = hostActivation.releaseForUpdate;
      }
      return await superviseWindows(canonical, deps);
    } catch (error) {
      const detail = redact((error as Error).message);
      try { atomicWritePrivate(startupErrorPath(canonical), detail); }
      catch (writeError) { console.error(redact('heya service run：写入诊断失败：' + (writeError as Error).message)); }
      throw new Error(detail);
    } finally {
      if (hostActivation) {
        process.stdin.off('end', lostHost);
        process.stdin.off('error', lostHost);
        process.stdin.pause();
      }
    }
  }
  const stopHc = verb === 'uninstall' && encoded === '--stop-hc' && args.length === 2;
  if (!stopHc && ((verb !== 'install' && verb !== 'uninstall') || args.length !== 1))
    throw new Error('用法 heya service install | heya service uninstall [--stop-hc]');
  if (process.env.HEYA_AGENT_TOKEN) throw new Error('请在 Windows 用户终端运行 heya service install|uninstall');
  const packagedInstall = verb === 'install' && windowsHostLayout(bootstrap, process.env.LOCALAPPDATA);
  const checkAccess = () => {
    const access = installAccess();
    if (access?.hint) throw new Error(access.hint);
    if (access?.warning) console.warn('heya service install：' + access.warning);
    return access;
  };
  const ordinaryAccess = verb === 'install' && !packagedInstall ? checkAccess() : null;
  if (packagedInstall && win32.resolve(home).toLowerCase() !== packagedInstall.home.toLowerCase())
    throw new Error('Heya 每用户安装需要使用固定 HEYA_HOME');
  if (verb === 'install' && (packagedInstall || existsSync(home) || hasLegacyDefaultState(home))) {
    const sid = windowsCurrentSid();
    const path = existsSync(home) ? realpathSync(home) : win32.resolve(home);
    removeLegacyWindowsTasks(scheduler, sid, legacyWindowsTaskHomes(path).map(state => windowsTaskKey(state, sid)));
    migrateStateHome(home);
    if (existsSync(home)) migrateWindowsInstallRecord(realpathSync(home));
  }
  if (!existsSync(home) && packagedInstall) protectStateDirectory(home);
  if (!existsSync(home)) {
    if (verb === 'uninstall') {
      const sid = deps.currentSid();
      uninstallWindowsTask(windowsTaskName(win32.resolve(home), sid), scheduler, sid);
      return 0;
    }
    throw new Error('缺少 Windows 安装目录，请先运行 heya init');
  }
  const canonical = realpathSync(home);
  function locked(action: () => void) {
    if (!existsSync(join(canonical, 'runtime'))) { action(); return; }
    const release = acquireLock(serviceLock(canonical));
    try { action(); } finally { release(); }
  }
  if (verb === 'uninstall') {
    const sid = deps.currentSid();
    const name = windowsTaskName(canonical, sid);
    locked(() => uninstallWindowsTask(name, scheduler, sid));
    if (!stopHc) return 0;
    try {
      if (await deps.stopHc(canonical, sid)) console.log('heya service uninstall：独立 Windows hc 已停止');
    } catch (error) {
      console.warn(redact('heya service uninstall：未能停独立 hc：' + (error as Error).message));
    }
    return 0;
  }
  const out = (line: string) => console.log(redact(line));
  const definition = step('生成计划任务定义', () => expectedTask(canonical), out);
  const existing = packagedInstall ? scheduler.read(definition.name) : null;
  const registeredS4U = existing && windowsTaskAutostart(existing) === 's4u';
  const access = packagedInstall && !registeredS4U ? checkAccess() : ordinaryAccess;
  const expected = withWindowsAutostart(definition, access?.autostart ?? 's4u');
  const checkManual = (registered: boolean) => {
    if ((lockHeld(daemonLock(canonical)) || (!registered && lockHeld(supervisorLock(canonical)))) && (!registered || !liveSupervisor(canonical)))
      throw new Error('已有非计划任务启动的 daemon 或正在手动启动，请先在原终端退出');
  };
  const unconfigured = !!packagedInstall && !existsSync(join(canonical, 'config.json'));
  step('复查私有状态权限与配置', () => {
    verifyStartupState(canonical);
    if (!unconfigured) readConfig(canonical);
  }, out);
  step('准备运行目录', () => protectStateDirectory(join(canonical, 'runtime')), out);
  const ready = await installWindowsTask(expected, {
    scheduler, locked, out, preflight: checkManual,
    deferStart: () => windowsTaskStartDeferral(expected, !unconfigured),
    legacyDefault: () => readWindowsInstall(canonical)?.hcSession === 'heya',
    migrate() {
      const previous = readWindowsInstall(canonical);
      if (previous?.hcSession === 'heya' && (lockHeld(supervisorLock(canonical)) || lockHeld(daemonLock(canonical))))
        throw new Error('旧计划任务仍在退出，请重新执行 heya service install');
      const hcExecutable = unconfigured ? undefined : windowsBoundTool(canonical, 'hc') ?? readConfig(canonical).agent?.hcBin ?? windowsHcExecutable(homedir(), canonical);
      const record = initWindowsInstall(canonical, true, undefined, undefined, hcExecutable);
      if (previous?.hcSession === 'heya')
        out(`Windows hc 已迁移到 ${record.hcSession}，旧默认 hc 会话 heya 不会被接管，请自行结束旧会话。`);
    },
    beforeStart() {
      if (lockHeld(daemonLock(canonical)) || lockHeld(supervisorLock(canonical)))
        throw new Error('上一代 Windows 后台仍在退出，请重新执行 heya service install');
      rmSync(startupErrorPath(canonical), { force: true });
      rmSync(join(canonical, 'runtime', 'windows-supervisor.json'), { force: true });
    },
    ready: () => waitForWindowsServiceReady({
      supervisor() {
        const snapshot = readSupervisor(canonical);
        return snapshot?.daemonReady ? liveSupervisor(canonical) : snapshot;
      },
      probe: () => canConnectWindowsHc(requireInstalledEndpoint(canonical).address),
      diagnostic() {
        let latest = '';
        try { latest = readPrivateFile(startupErrorPath(canonical), 512 * 1024); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') latest = (error as Error).message; }
        try {
          const task = scheduler.read(expected.name);
          return [task ? `任务状态 ${task.status}，上次返回码 ${task.lastResult}` : '找不到计划任务', latest].filter(Boolean).join('；');
        } catch (error) { return latest || '读取计划任务失败：' + (error as Error).message; }
      },
      sleep: delay, now: () => performance.now(),
    }),
  });
  if (ready) console.log('Windows 计划任务已注册，daemon 已就绪');
  if (expected.logon === 'Interactive') console.log(logonAutostartHint);
  return 0;
}

export async function restartWindowsDaemon(home: string, args: string[]): Promise<number> {
  const mode = args.join(' ');
  if (!['--if-idle', '--if-idle --wait', '--now'].includes(mode)) throw new Error('用法 heya daemon restart --if-idle|--now');
  if (!existsSync(home)) throw new Error('Windows 计划任务未注册，请先运行 heya service install');
  const canonical = realpathSync(home);
  const expected = expectedTask(canonical);
  return restartInstalledWindowsTask(canonical, mode === '--now', expected, {
    scheduler: windowsTaskScheduler(), supervisor: () => liveSupervisor(canonical),
    now: Date.now, clock: ms => new Date(ms).toLocaleTimeString(), token: process.env.HEYA_AGENT_TOKEN,
    out: console.log, err: console.error, wait: mode !== '--if-idle', waitMs: mode === '--now' ? 120_000 : undefined,
  });
}

export async function restartInstalledWindowsTask(home: string, immediate: boolean, expected: TaskDefinition, deps:
  Pick<Parameters<typeof requestRestart>[1], 'now' | 'clock' | 'token' | 'out' | 'err' | 'waitMs' | 'pollMs'> & {
    scheduler: Pick<TaskScheduler, 'read'>;
    wait?: boolean;
    supervisor(): SupervisorSnapshot | null;
  }): Promise<number> {
  const task = deps.scheduler.read(expected.name);
  if (!task) throw new Error('Windows 计划任务未注册，请先运行 heya service install');
  if (!taskMatches(task, withWindowsAutostart(expected, windowsTaskAutostart(task) ?? 's4u'))) throw new Error(wrongDefinition);
  const before = deps.supervisor();
  if (task.status !== 'Running' || !before?.daemonReady || !before.daemon)
    throw new Error('Windows 计划任务的 daemon 未就绪，请运行 heya status --json');
  return requestRestart(home, {
    ...deps, immediate, launchdPid: () => before.daemon!.pid, label: expected.name,
    ready: () => {
      const after = deps.supervisor();
      return !!after?.daemonReady && after.generation !== before.generation;
    },
  }, immediate || deps.wait === true);
}

export function tailscaleUnattended(run = spawnSync): boolean | null {
  const path = win32.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
  try {
    const result = run(path, ['debug', 'prefs'], { encoding: 'utf8', windowsHide: true, timeout: 5000, env: windowsChildEnv(process.env) });
    if (result.status !== 0) return null;
    const value: unknown = JSON.parse(result.stdout)?.ForceDaemon;
    return typeof value === 'boolean' ? value : null;
  } catch { return null; }
}

export function windowsServiceDoctorFailed(windows: {
  task: { registered: boolean | null; definitionMatches: boolean | null }; hcReady: boolean; daemonReady: boolean;
}): boolean {
  return windows.task.registered !== false && (!windows.task.definitionMatches || !windows.hcReady || !windows.daemonReady);
}

export async function windowsServiceStatus(home: string, deps = {
  expectedTask, scheduler: windowsTaskScheduler(), readSupervisor, liveSupervisor,
  endpoint: (home: string) => windowsInstallEndpoint(home, windowsCurrentSid),
  probe: canConnectWindowsHc, tailscaleUnattended,
}) {
  const canonical = existsSync(home) ? realpathSync(home) : win32.resolve(home);
  let task = { registered: false as boolean | null, state: null as string | null, lastResult: null as number | null,
    sidMatches: null as boolean | null, definitionMatches: null as boolean | null, error: null as string | null };
  let autostart: ReturnType<typeof windowsTaskAutostart> = null;
  try {
    const expected = deps.expectedTask(canonical);
    const installed = deps.scheduler.read(expected.name);
    autostart = windowsTaskAutostart(installed);
    if (installed) task = { registered: true, state: installed.status, lastResult: installed.lastResult,
      sidMatches: installed.definition.sid === expected.sid, definitionMatches: taskMatches(installed, withWindowsAutostart(expected, autostart ?? 's4u')),
      error: installed.definition.executable && (!existsSync(installed.definition.executable) ||
        installed.definition.executable.toLowerCase() !== expected.executable.toLowerCase())
        ? `计划任务绑定的 ${win32.basename(expected.executable, '.exe') === 'HeyaHost' ? 'HeyaHost' : 'Node'} 路径已变化，请运行 heya service install` : null };
  } catch (error) { task.registered = null; task.error = redact('无法读取 Windows 计划任务定义：' + (error as Error).message); }
  const supervisor = deps.readSupervisor(canonical);
  let hcReady = false;
  let hc: ReturnType<typeof windowsInstallEndpoint>;
  try {
    hc = deps.endpoint(canonical);
    if (hc) hcReady = await deps.probe(hc.address);
  } catch { /* Invalid or unavailable install record. */ }
  const unattended = deps.tailscaleUnattended();
  return { task, autostart, autostartHint: autostart === 'logon' ? logonAutostartHint
      : task.registered === false && windowsHostLayout(bootstrap, process.env.LOCALAPPDATA)
        ? '尚未设置开机自启，请在 Heya 安装目录运行 HeyaHost.exe install-service 补装' : null, supervisor, logPath: windowsServiceLogPath(canonical), hc: hc ?? null, hcReady, daemonReady: deps.liveSupervisor(canonical)?.daemonReady ?? false,
    tailscale: { unattended, hint: unattended === null ? '无法读取 tailscale debug prefs 的 ForceDaemon，请检查 Tailscale CLI 和服务' : null } };
}
