import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ReleaseProblem, ReleaseState } from './drift.ts';
import { git, SHA } from './target.ts';
import type { DeployBoot } from '../daemon/deploy-restart.ts';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { command } from './command.ts';

export type Host = { name: string; ssh?: string; home: '.heya' | '.heya-peer'; label: 'ai.heya.daemon' | 'ai.heya.peer-daemon' };
export type Daemon = { pid: number; startedAt: string; commit: string | null; lastError: unknown; deployBoot?: DeployBoot | null };
export type StepOut = Record<string, string>;
export type Operation = 'preflight' | 'checkout' | 'restart' | 'status' | 'rollback' | 'ios-target' | 'relay-reload' | 'stage' | 'switch' | 'heal' | 'prune' | 'merge-submit' | 'merge-receipt' | 'merge-status' | 'merge-repository' | 'merge-report';
export class HostStepError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
export type HostStep = (h: Host, op: Operation, args?: string[], reportProgress?: (detail: string) => void) => Promise<StepOut>;
const script = ['deploy-release', 'deploy-host'].map(file => readFileSync(new URL('../../bin/' + file, import.meta.url), 'utf8')).join('\n');
const arg = /^[a-zA-Z0-9_.-]+$/;
const mergeBranch = /^refs\/heads\/merge\/[a-zA-Z0-9_-]{1,64}-[0-9]{1,29}$/;
const operationTimeout = (op: Operation) => ['merge-repository', 'merge-receipt'].includes(op) ? 8000 : op === 'merge-status' ? 20_000 : op === 'ios-target' ? 900_000 : ['checkout', 'rollback', 'stage', 'heal', 'switch'].includes(op) ? 600_000 : 60_000;
const snapshotPreparationTimeout = 180_000;
const snapshotLimit = 256 * 1024 * 1024;
const privateDiagnostics = new Set([
  'SQLite 一致性备份失败', '快照压缩失败', '快照传输失败', '备份或压缩超时',
  '无法读取启动迁移文件', '无法读取守卫规则文件',
  '守卫规则文件配置不是字符串', '守卫规则文件路径无效', '守卫规则文件路径和启动迁移文件重名',
  '守卫规则文件路径不能经过软链接', '守卫规则文件不存在或不是普通文件', '守卫规则文件超过 1 MiB',
]);

export function snapshotTransferTimeout(bytes: number) {
  // Measured at about 220 KB/s. Budget for 100 KiB/s plus a minute of headroom.
  return 60_000 + Math.ceil(bytes * 1000 / (100 * 1024));
}

export function makeHostStep(rawLog: (line: string) => void = () => {}): HostStep {
  async function execute(h: Host, op: Operation, args: string[], timeout = operationTimeout(op), reportProgress?: (detail: string) => void) {
    const words = [h.home, h.label, op, ...args];
    if (!words.every((word, index) => (op === 'merge-submit' || op === 'merge-receipt') && index === 3 ? mergeBranch.test(word) : arg.test(word) || /^sha256:[a-f0-9]{64}$/.test(word)) || (h.ssh && (!arg.test(h.ssh) || h.ssh.startsWith('-')))) throw new Error('无效主机参数');
    const snapshot = op === 'status' && args[0] === 'snapshot';
    const privateOutput = snapshot || (op === 'status' && args[0] === 'migration-files');
    let headerBytes = 0, size = 0, received = 0, lastProgress = -Infinity;
    let prefix = '';
    const onOutput = privateOutput ? (chunk: string) => {
      received += Buffer.byteLength(chunk);
      if (!snapshot) return;
      let budget: number | undefined;
      if (!headerBytes) {
        prefix += chunk.slice(0, 32 - prefix.length);
        const header = /^snapshot-gzip=(\d{1,9})\n/.exec(prefix);
        if (!header || Number(header[1]) <= 0 || Number(header[1]) > snapshotLimit) return;
        headerBytes = header[0].length;
        size = Number(header[1]);
        received -= headerBytes;
        budget = snapshotTransferTimeout(size);
      }
      if (received === size || performance.now() - lastProgress >= 5000) {
        lastProgress = performance.now();
        const detail = `${h.name} snapshot 已接收 ${received}/${size} 字节`;
        rawLog(detail);
        reportProgress?.(detail);
      }
      return budget;
    } : undefined;
    const privateFailure = (code: number, diagnostic?: string) =>
      new Error(`${h.name} status ${args[0]}：退出 ${code}，已接收 ${received} 字节${diagnostic ? `，${diagnostic}` : ''}`);
    const result = await command(h.ssh ? 'ssh' : '/bin/sh', h.ssh
      ? ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', h.ssh, `sh -s -- ${words.join(' ')}`]
      : ['-s', '--', ...words], { cwd: homedir(), input: script,
      timeout: snapshot ? snapshotPreparationTimeout : op === 'status' && (args.length === 0 || args[0] === 'relay') ? 15_000 : timeout,
      ...(privateOutput ? { onOutput, processGroup: true, gracefulTimeout: true,
        limit: snapshot ? snapshotLimit + 32 : 8 * 1024 * 1024 } : {}) })
      .catch(error => { throw privateOutput ? privateFailure(125, '无法执行或接收私密输出') : error; });
    if (privateOutput && result.code) {
      const diagnostics = result.err.split('\n').filter(line => privateDiagnostics.has(line));
      throw privateFailure(result.code, result.code === 124 ? (snapshot && !size ? '备份或压缩超时' : '传输超时') : diagnostics.join('，'));
    }
    if (snapshot) {
      if (!size || received !== size || result.out.length - headerBytes !== size) {
        throw privateFailure(125, '快照传输长度无效');
      }
      return { ...result, out: result.out.slice(headerBytes) };
    }
    if (!privateOutput && op !== 'merge-repository' && (result.code || !['status', 'preflight', 'merge-status'].includes(op))) rawLog(`${h.name} ${op}\n${result.out}${result.err}`);
    return result;
  }
  return async (h, op, args = [], reportProgress) => {
    let result = await execute(h, op, args, undefined, reportProgress);
    // The staging ref is the submission key, so an SSH acknowledgement lost
    // after insertion can be replayed without creating a second merge.
    if (h.ssh && op === 'merge-submit' && [124, 255].includes(result.code)) result = await execute(h, op, args);
    const journalOp = op === 'restart' ? `restart-${args[1]}` : op;
    if (h.ssh && [124, 255].includes(result.code) && ['checkout', 'rollback', 'restart', 'ios-target', 'relay-reload', 'stage', 'switch', 'heal', 'prune'].includes(op)) {
      const deadline = performance.now() + operationTimeout(op);
      let emptySince: number | undefined;
      while (performance.now() < deadline) {
        result = await execute(h, 'status', ['journal', args[0]!, journalOp], Math.min(20_000, Math.max(1, deadline - performance.now())));
        if (result.code === 77) {
          emptySince ??= performance.now();
          if (performance.now() - emptySince >= 30_000) {
            throw new Error(`${h.name} ${op}：操作锁空闲且持续无执行记录，判定未执行`);
          }
        } else emptySince = undefined;
        if (![75, 77, 124, 255].includes(result.code)) break;
        await delay(Math.min(2000, Math.max(0, deadline - performance.now())));
      }
    }
    if (result.code) throw new HostStepError(result.code, `${h.name} ${op}：${(result.err || result.out).trim().slice(-2500) || `退出 ${result.code}`}`);
    if (op === 'status' && args[0] === 'snapshot') return { snapshot: result.out.trim() };
    return Object.fromEntries(result.out.split('\n').flatMap(line => {
      const match = /^([\w.]+)=(.*)$/.exec(line);
      return match ? [[match[1]!, match[2]!]] : [];
    }));
  };
}
export const hostStep = makeHostStep();
export const liveRoot = () => process.env.HEYA_LIVE ?? join(homedir(), 'code', 'ai', 'heya-live');
export const releaseRepo = () => join(process.env.HEYA_RELEASES_ROOT ?? join(homedir(), 'code', 'ai', 'heya-releases'), 'repo.git');

export async function prepareReleaseRepo(repo = releaseRepo()) {
  if (!existsSync(repo)) {
    const live = liveRoot();
    const source = existsSync(join(live, '.git')) ? live : join(homedir(), 'code', 'ai', 'heya');
    const url = (await git(source, 'remote', 'get-url', 'origin')).trim();
    await mkdir(dirname(repo), { recursive: true });
    // Clone beside it and rename: an interrupted clone never looks like an initialised repo.
    const staging = await mkdtemp(join(dirname(repo), '.repo.'));
    try {
      // Clone this Mac's own repository (hard links, seconds), then point origin back: a network clone of the
      // whole history outlasts the 60 s command limit ( first migration). The fetch below only adds the rest.
      const common = (await git(source, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim();
      await git(source, 'clone', '-q', '--bare', '--', common, staging);
      await git(staging, 'remote', 'set-url', 'origin', /^[^/]*:/.test(url) ? url : resolve(source, url));
      await rename(staging, repo);
    } catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
  }
  await git(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  await git(repo, 'fetch', '-q', 'origin');
}

export function releaseFrom(out: StepOut): ReleaseState {
  const commit = (value?: string) => value && SHA.test(value) ? value : null;
  return {
    release: commit(out.release), legacy: out.legacy === '1' || out.legacy === undefined,
    // A release-mode receipt must say intact=1 explicitly; legacy hosts have nothing to seal.
    head: commit(out.head), intact: out.legacy === '0' ? out.intact === '1' : out.intact !== '0',
    problems: (out.problems || '').split(',').filter(Boolean) as ReleaseProblem[],
  };
}

export function daemonFrom(out: StepOut): Daemon | null {
  const d = JSON.parse(out.daemon ?? 'null') as (Daemon & { running?: boolean }) | null;
  return d?.running && d.pid > 0 && d.pid === Number(out.launchPid) && Number.isFinite(Date.parse(d.startedAt)) ? d : null;
}

export async function readDaemon(h: Host, step: HostStep = hostStep) {
  const out = await step(h, 'status');
  return { daemon: daemonFrom(out), head: out.head, relay: out.relay ?? '未知' };
}
