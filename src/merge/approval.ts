import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { hashAgentToken } from '../agent/token.ts';
import { argsDigest } from '../store/approval.ts';
import { askHookSocket } from '../agent/hook-socket.ts';
import { emergencyMerge } from './identity.ts';
import { Store } from '../store/index.ts';
import { MergeRefused } from './errors.ts';

type Binding = { head: string; patch: string; repository: string; source: string; branch: string };
export function mergeBinding(target: Binding, args: readonly string[]) {
  const { head, patch, repository, source, branch } = target;
  return argsDigest({ head, patch, repository, source, branch, args });
}

// A successful hook call grants one CLI invocation of the approved artifact.
const permitDuration = 60_000;
export const approvalLimit = 20 * 60_000;
type Permit = { task?: number; expires: number; approvedAt?: number; reservation?: string;
  reservedUntil?: number; pid?: number; started?: string; reservedAt?: number };

function processStart(pid: number) {
  try {
    return execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return undefined;
    throw new MergeRefused('无法核实合入进程的启动时间');
  }
}

function held(permit: Permit | undefined, now: number) {
  if (!permit?.reservation || (permit.reservedUntil ?? 0) <= now) return false;
  if (!permit.pid || !permit.started) return true; // Reservations from the previous version remain bounded by their original timeout.
  return processStart(permit.pid) === permit.started;
}

export function grantMerge(store: Store, session: number, binding: string, task: number | undefined, now: number) {
  store.transaction(() => {
    store.prepare("DELETE FROM metadata WHERE key GLOB 'merge-permit:*' AND max(json_extract(value,'$.expires'),coalesce(json_extract(value,'$.reservedUntil'),0))<=?").run(now);
    const key = `merge-permit:${session}:${binding}`;
    const permit = store.readMetadata(key) as Permit | undefined;
    if (!held(permit, now)) store.metadata(key, { task, approvedAt: now, expires: now + permitDuration });
  });
}

export function reserveApprovedMerge(store: Store, session: number, binding: string, pid: number, now: number) {
  return store.transaction(() => {
    const key = `merge-permit:${session}:${binding}`;
    const permit = store.readMetadata(key) as Permit | undefined;
    if (held(permit, now)) throw new MergeRefused('这份合入许可正在提交');
    if (!permit || permit.expires <= now) return;
    const started = processStart(pid);
    if (!started) throw new MergeRefused('无法核实合入进程的启动时间');
    const reservation = randomUUID();
    const approvedAt = permit.approvedAt ?? permit.expires - permitDuration;
    store.metadata(key, { ...permit, approvedAt, reservation, pid, started, reservedAt: now,
      reservedUntil: now + approvalLimit });
    return { key, reservation, task: permit.task };
  });
}

function mergePermit(home: string, task?: number, key?: string, reservation?: string) {
  return { task, finish(submitted: boolean) {
    if (!key || !reservation) return;
    const store = new Store(join(home, 'heya.db'));
    try {
      store.transaction(() => {
        const permit = store.readMetadata(key) as Permit | undefined;
        if (permit?.reservation !== reservation) return;
        if (submitted) store.prepare('DELETE FROM metadata WHERE key=?').run(key);
        else {
          const approvedAt = permit.approvedAt ?? permit.expires - permitDuration;
          store.metadata(key, { task: permit.task, approvedAt,
            expires: Math.min(Date.now() + permitDuration, approvedAt + approvalLimit) });
        }
      });
    } finally { store.close(); }
  } };
}

export function reserveMerge(home: string, token: string, binding: string) {
  const store = new Store(join(home, 'heya.db'));
  try {
    const session = store.agentSessionByTokenHash(hashAgentToken(token));
    const permit = session?.status === 'active' ? reserveApprovedMerge(store, session.id, binding, process.pid, Date.now()) : undefined;
    if (!permit) throw new MergeRefused('这次合入缺少对应版本的审批，请重新运行 heya merge 并审批');
    return mergePermit(home, permit.task, permit.key, permit.reservation);
  } finally { store.close(); }
}

export async function requestMergePermit(home: string, target: Binding, args: string[], cwd: string, staging: string) {
  const response = await askHookSocket(home, { v: 1, op: 'merge.permit', token: process.env.HEYA_AGENT_TOKEN ?? '',
    payload: { cwd, args, staging, binding: mergeBinding(target, args), pid: process.pid } }, approvalLimit + 25_000);
  if (!response) throw new MergeRefused(`未能从本机 daemon 收到合入许可（不可达或等待超时）。${emergencyMerge}`);
  if (response.ok !== true) throw new MergeRefused(typeof response.reason === 'string' ? response.reason : `本机 daemon 未发出合入许可。${emergencyMerge}`);
  const task = typeof response.task === 'number' ? response.task : undefined;
  const key = typeof response.key === 'string' ? response.key : undefined;
  const reservation = typeof response.reservation === 'string' ? response.reservation : undefined;
  return mergePermit(home, task, key, reservation);
}

type MergeArtifact = Pick<Binding, 'head' | 'patch' | 'repository'>;
const receiptKey = (staging: string) => `merge-receipt:${staging}`;
const receiptDigest = ({ head, patch, repository }: MergeArtifact, task?: number) =>
  argsDigest({ head, patch, repository, task: task ?? null });

export function recordMergeReceipt(store: Store, staging: string, artifact: MergeArtifact, task: number | undefined, now: number) {
  store.prepare("DELETE FROM metadata WHERE key GLOB 'merge-receipt:*' AND json_extract(value,'$.expires')<=?").run(now);
  const prior = store.readMetadata(receiptKey(staging));
  if (prior) throw new MergeRefused('合入中转分支已经获得过许可');
  store.metadata(receiptKey(staging), { digest: receiptDigest(artifact, task), expires: now + approvalLimit });
}

export function confirmedMergeReceipt(store: Store, staging: string, artifact: MergeArtifact, task: number | undefined, now: number) {
  const receipt = store.readMetadata(receiptKey(staging)) as { digest: string; expires: number } | undefined;
  return receipt !== undefined && receipt.expires > now && receipt.digest === receiptDigest(artifact, task);
}
