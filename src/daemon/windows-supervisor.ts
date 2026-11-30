import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWritePrivate } from '../store/atomic.ts';
import { acquireLock, lockHeld } from './lock.ts';
import { RESTART_DUE } from './restart-queue.ts';
import { readPrivateFile } from '../platform/private-read.ts';
import { windowsProcess } from '../platform/processes.ts';
import { redact, streamingRedactor } from '../security/redact.ts';
import { openWindowsServiceLog } from './windows-service-log.ts';
import { windowsDaemonEnv } from '../platform/windows-hc.ts';

type Identity = { pid: number; created: string };
export interface SupervisorSnapshot {
  supervisor: Identity;
  generation: string;
  daemon: Identity | null;
  daemonReady: boolean;
  trialReady?: string;
  hcReady: boolean;
  failures: number;
  errorCode: number | null;
  error?: string;
}
const snapshotPath = (home: string) => join(home, 'runtime', 'windows-supervisor.json');
export const supervisorLock = (home: string) => join(home, 'runtime', 'windows-supervisor.lock');
const backoff = [1000, 2000, 5000, 10_000, 30_000];
export const FAILURE_BUDGET = 8;
const STABLE_MS = 60_000;
const HC_FAILED = 70;
const PREPARATION_FAILED = 73;
export class FatalWindowsServiceConfiguration extends Error {}
const DAEMON_FAILED = 71;
export const WINDOWS_UPDATE_DUE = 75;
const MANUAL_DAEMON = 72;

export function readSupervisor(home: string): SupervisorSnapshot | null {
  try {
    const snapshot: SupervisorSnapshot = JSON.parse(readPrivateFile(snapshotPath(home), 512 * 1024));
    // Explicit projection keeps status output limited to the snapshot schema.
    function identity(value: Identity): Identity {
      if (!Number.isSafeInteger(value.pid) || value.pid <= 0 || typeof value.created !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(value.created))
        throw new Error('无效的进程标识');
      return { pid: value.pid, created: value.created };
    }
    if (typeof snapshot.generation !== 'string' || !/^[0-9a-f-]{36}$/.test(snapshot.generation) ||
        !Number.isSafeInteger(snapshot.failures) || (snapshot.errorCode !== null && !Number.isSafeInteger(snapshot.errorCode))) return null;
    return { supervisor: identity(snapshot.supervisor), generation: snapshot.generation, daemon: snapshot.daemon === null ? null : identity(snapshot.daemon),
      hcReady: snapshot.hcReady === true, daemonReady: snapshot.daemonReady === true,
      failures: snapshot.failures, errorCode: snapshot.errorCode, ...(typeof snapshot.error === 'string' ? { error: snapshot.error } : {}) };
  } catch { return null; }
}

export function liveSupervisor(home: string, inspect = windowsProcess): SupervisorSnapshot | null {
  const snapshot = readSupervisor(home);
  if (!snapshot || !lockHeld(supervisorLock(home)) || inspect(snapshot.supervisor.pid)?.created !== snapshot.supervisor.created) return null;
  if (snapshot.daemonReady && (!snapshot.daemon || !lockHeld(join(home, 'daemon.lock')) ||
    inspect(snapshot.daemon.pid)?.created !== snapshot.daemon.created)) return { ...snapshot, daemonReady: false };
  return snapshot;
}

export interface SupervisorDeps {
  trial?: string;
  trialPending?(): boolean;
  releaseForUpdate?(): boolean;
  supervisor(): Identity;
  prepare?(): void;
  ensureHc(): Promise<void>;
  daemon(report: (identity: Identity, ready: boolean) => void, trial?: string): Promise<number>;
  publish(snapshot: SupervisorSnapshot): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  generation(): string;
  error?(line: string): void;
}

export async function superviseWindows(home: string, deps: SupervisorDeps): Promise<number> {
  mkdirSync(join(home, 'runtime'), { recursive: true });
  const unlock = acquireLock(supervisorLock(home));
  try {
    const supervisor = deps.supervisor();
    let failures = 0;
    let errorCode: number | null = null;
    let lastError: string | undefined;
    let prepared = false;
    while (unlock.intact()) {
      const snapshot: SupervisorSnapshot = { supervisor, generation: deps.generation(), daemon: null,
        daemonReady: false, hcReady: false, failures, errorCode, error: lastError };
      const publish = () => deps.publish({ ...snapshot });
      const reportError = (line: string) => {
        snapshot.error = redact(line);
        deps.error?.(snapshot.error);
      };
      publish();
      if (lockHeld(join(home, 'daemon.lock'))) {
        snapshot.errorCode = MANUAL_DAEMON;
        reportError('启动 daemon：已有 daemon 持有 daemon.lock');
        publish();
        return MANUAL_DAEMON;
      }
      try { if (!prepared) { deps.prepare?.(); prepared = true; } }
      catch (error) {
        snapshot.errorCode = errorCode = PREPARATION_FAILED;
        reportError('准备 Windows 服务：' + (error as Error).message);
        lastError = snapshot.error;
        snapshot.failures = ++failures;
        publish();
        if ((deps.trial && (deps.trialPending?.() ?? true)) || error instanceof FatalWindowsServiceConfiguration) return PREPARATION_FAILED;
        await deps.sleep(retryDelay(failures));
        continue;
      }
      let readyAt: number | undefined;
      let code: number;
      try { await deps.ensureHc(); snapshot.hcReady = true; }
      catch (error) { reportError('准备 hc：' + (error as Error).message); }
      if (snapshot.hcReady) {
        const trial = deps.trial && (deps.trialPending?.() ?? true) ? deps.trial : undefined;
        snapshot.error = undefined;
        publish();
        try {
          code = await deps.daemon((identity, ready) => {
            snapshot.daemon = identity;
            snapshot.daemonReady = ready;
            snapshot.trialReady = ready ? trial : undefined;
            if (ready) readyAt ??= deps.now();
            publish();
          }, trial);
          if (code !== 0 && code !== RESTART_DUE) reportError('运行 daemon：退出码 ' + code);
        } catch (error) {
          code = DAEMON_FAILED;
          reportError('运行 daemon：' + (error as Error).message);
        }
      } else code = HC_FAILED;
      lastError = snapshot.error;
      snapshot.daemonReady = false;
      snapshot.trialReady = undefined;
      snapshot.errorCode = errorCode = code === 0 || code === RESTART_DUE ? null : code;
      if (readyAt !== undefined && deps.now() - readyAt >= STABLE_MS) failures = 0;
      if (code !== 0 && code !== RESTART_DUE) failures++;
      snapshot.failures = failures;
      publish();
      if (deps.trial && (deps.trialPending?.() ?? true)) return code || DAEMON_FAILED;
      if (code === RESTART_DUE && deps.releaseForUpdate?.()) return WINDOWS_UPDATE_DUE;
      if (code === 0) return code;
      if (code !== RESTART_DUE) await deps.sleep(retryDelay(failures));
    }
    return DAEMON_FAILED;
  } finally { unlock(); }
}

function retryDelay(failures: number): number {
  return failures >= FAILURE_BUDGET ? 300_000 : backoff[Math.min(failures - 1, backoff.length - 1)]!;
}

export function windowsSupervisorDeps(home: string, executable: string, bootstrap: string, cwd: string,
  ensureHc: () => Promise<void>): SupervisorDeps {
  let log: ReturnType<typeof openWindowsServiceLog> | undefined;
  const write = (line: string) => {
    try {
      log ??= openWindowsServiceLog(home);
      log(line);
    } catch (error) {
      console.error(redact('Windows 服务日志写入失败：' + (error as Error).message));
    }
  };
  return {
    supervisor() {
      const created = windowsProcess(process.pid)?.created;
      if (!created) throw new Error('无法确认 Windows 监督器的创建时间');
      return { pid: process.pid, created };
    },
    ensureHc,
    publish: snapshot => atomicWritePrivate(snapshotPath(home), JSON.stringify(snapshot) + '\n'),
    sleep: delay,
    now: () => performance.now(),
    generation: randomUUID,
    error: line => write('heya service run：' + line + '\n'),
    daemon(report, trial) {
      return new Promise((resolve, reject) => {
        const env = windowsDaemonEnv(process.env, home);
        // A daemon respawn after activation no longer belongs to the Host's trial.
        if (!trial) { delete env.HEYA_HEYA_TRIAL; delete env.HEYA_HEYA_TRIAL_VERSION; }
        const child = spawn(executable, [bootstrap, 'daemon', '--windows-supervised'], {
          cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env,
        });
        for (const stream of [child.stdout, child.stderr]) {
          if (!stream) continue;
          const redactor = streamingRedactor(write);
          stream.setEncoding('utf8');
          stream.on('data', text => redactor.write(text));
          stream.once('end', () => redactor.end());
        }
        let fault: unknown;
        let identity: Identity | undefined;
        let knownReady: boolean | undefined;
        const update = (ready: boolean) => {
          try {
            if (fault !== undefined || child.pid === undefined || knownReady === ready) return;
            const created = identity?.created ?? windowsProcess(child.pid)?.created;
            if (created) { identity = { pid: child.pid, created }; report(identity, ready); knownReady = ready; }
            else if (ready) throw new Error('无法确认 Windows daemon 的创建时间');
          } catch (error) { fault = error; child.kill(); }
        };
        child.once('spawn', () => update(false));
        child.on('message', value => {
          if (value === 'daemon-ready') update(true);
          else if (value === 'daemon-stopping') update(false);
        });
        child.once('error', error => { fault ??= error; });
        child.once('close', code => { if (fault !== undefined) reject(fault); else resolve(code ?? DAEMON_FAILED); });
      });
    },
  };
}
