import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_OUTLET, isOwnerPrivate } from '../channels/outlet.ts';
import { approvalLimit, confirmedMergeReceipt, mergeBinding, recordMergeReceipt, reserveApprovedMerge } from '../merge/approval.ts';
import { emergencyMerge, mergePatch, mergeRepo, parseMerge } from '../merge/identity.ts';
import { inspectMerge } from '../merge/local.ts';
import { sha, stagingRef } from '../merge/queue.ts';
import { redact } from '../security/redact.ts';
import type { AgentSession } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import { artifactReviewContext } from './artifact-review.ts';
import { mergeExecution, type MergeCommand } from './merge-command.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import { mergeApprovalDetail } from './merge-guard.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';

const mergeShape = '任务里请单独运行一条 heya merge 命令，也可以用 cd <目录> && heya merge；参数里有 { } ! * ? [ ] 等特殊字符请加单引号。守卫会出审批卡。';

async function prepare(args: string[], cwd: string, task: number | undefined, signal: AbortSignal) {
  const parsed = parseMerge(args);
  if (parsed.status) throw new Error('合入状态无需许可');
  const target = await inspectMerge(cwd, parsed.input, AbortSignal.any([signal, AbortSignal.timeout(20_000)]));
  return { target, binding: mergeBinding(target, args), task: parsed.task ?? task,
    artifact: { cwd: target.source, ref: target.head } };
}

export async function prepareMergeApproval(command: MergeCommand | undefined, cwd: string, shellPath: string | undefined, task: number | undefined, signal: AbortSignal) {
  try {
    if (!command) throw new Error(mergeShape);
    const merge = await prepare(command.args, await mergeExecution(command, cwd, shellPath), task, signal);
    return { ...merge, detail: mergeApprovalDetail(merge.target, task, merge.task) };
  } catch (error) { return { reason: redact(String(error)) }; }
}

export async function permitMerge(deps: AgentHookServerDeps, session: AgentSession | undefined,
  payload: Record<string, unknown>, signal: AbortSignal) {
  const { store, now } = deps;
  const { args, cwd, staging, pid, binding } = payload;
  const deny = (reason: string) => ({ ok: false, reason });
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string') || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      typeof staging !== 'string' || !stagingRef.test(staging) || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
    return deny('合入许可参数错误');

  const active = session?.status === 'active' ? session : undefined;
  const logical = active?.logical ?? 'main';
  const taskId = isTaskLogical(logical) ? taskIdOf(logical) : undefined;
  let merge: Awaited<ReturnType<typeof prepare>>;
  try {
    merge = await prepare(args, cwd, taskId, signal);
    if (merge.binding !== binding) return deny('合入版本已变化，请重新运行 heya merge');
    if (signal.aborted) return deny('合入审批已取消');
    const permit = active && store.transaction(() => {
      const reserved = reserveApprovedMerge(store, active.id, merge.binding, pid, now());
      if (reserved) recordMergeReceipt(store, staging, merge.target, reserved.task, now());
      return reserved;
    });
    if (permit) return { ...permit, ok: true };
  } catch (error) { return deny(redact(String(error))); }

  // 任务会话的直接写法由守卫出卡；走到这里说明命令被包装，卡活不过工具超时，也挂不到任务步骤上。
  if (taskId !== undefined) return deny(mergeShape);
  const label = '提交合入';
  const review = active && await artifactReviewContext(store, active, {}, signal, merge.artifact);
  const detail = [mergeApprovalDetail(merge.target, taskId, merge.task), review].filter(Boolean).join('\n');
  const locked = (taskId !== undefined && taskLock(store.db, taskId)) ||
    (merge.task !== undefined && taskLock(store.db, merge.task));
  const outlet = deps.destination(logical);
  const to = locked || deps.appOnline?.() ? APP_OUTLET : isOwnerPrivate(outlet, deps) ? outlet : deps.ownerUserId;
  const tool = 'heya merge', input = { binding, staging };
  const call = `agent:${active?.id ?? 0}:merge-cli:${randomUUID()}`;
  const ttl = Math.min(approvalLimit, deps.guard.ttlMs);
  if (signal.aborted) return deny('合入审批已取消');
  if (!to) return deny(`本机 daemon 没有可用的老板审批出口。${emergencyMerge}`);
  const approval = store.createApproval(call, tool, input, to, ttl, now(),
    () => `${active ? 'heya' : '未识别会话（无任务令牌）'} 请求提交合入\n${detail}\n请在审批卡上批准或拒绝。`,
    { label, summary: label, detail, preview: tool });
  try {
    deps.tasks?.poke();
    for (;;) {
      if (signal.aborted) return deny('合入审批已取消');
      const row = store.approval(approval.id);
      if (!row || row.expiresAt <= now()) return deny('合入审批已超时');
      if (row.status === 'rejected') return deny('老板已拒绝合入');
      if (row.status === 'approved') {
        const used = store.transaction(() => {
          if (!store.useApproval(call, tool, input, now())) return false;
          recordMergeReceipt(store, staging, merge.target, merge.task, now());
          return true;
        });
        return used ? { ok: true, task: merge.task } : deny('合入审批已失效');
      }
      if (row.status !== 'pending') return deny('合入审批已失效');
      await delay(deps.pollMs ?? 250, undefined, { signal });
    }
  } catch (error) {
    if (signal.aborted) return deny('合入审批已取消');
    return deny(redact(String(error)));
  } finally { store.voidApproval(approval.id, now()); }
}


export function verifyMergeReceipt({ store, now }: AgentHookServerDeps, payload: Record<string, unknown>) {
  const { staging, head, patch, repository, task } = payload;
  return { ok: typeof staging === 'string' && stagingRef.test(staging) && typeof head === 'string' && sha.test(head) &&
    typeof patch === 'string' && mergePatch.test(patch) && typeof repository === 'string' && mergeRepo.test(repository) &&
    (task === undefined || (typeof task === 'number' && Number.isSafeInteger(task) && task > 0)) &&
    confirmedMergeReceipt(store, staging, { head, patch, repository }, task, now()) };
}
