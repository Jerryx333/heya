import { retryPrompt } from './approval-retry.ts';
import { rotatedPrefix } from '../store/approval-rotation.ts';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_OUTLET } from '../channels/outlet.ts';
import { say } from '../l10n/index.ts';
import { argsDigest } from '../store/approval.ts';
import type { AgentQuestionItem, AgentSession } from '../store/index.ts';
import { OWNER_SILENT } from './guard.ts';
import { INTERRUPTED, INVALID, QUESTION_INVALID } from './hook-messages.ts';
import { askItems, answerResponse } from './hook-questions.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import type { HookResponse } from './hook-socket.ts';
import type { ProgressStep } from './progress.ts';
import { isTaskLogical, TASK_NO_QUESTION } from './tasks.ts';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export async function permissionRequest(deps: AgentHookServerDeps, session: AgentSession, payload: Record<string, unknown>,
  signal: AbortSignal, step: (step: ProgressStep) => void, held: (batchId: string) => Promise<HookResponse>): Promise<HookResponse> {
  const { store, guard, now } = deps;
  const refuse = (message: string, result: string) => ({ behavior: 'deny', message, result });
  // A background task reports to the main session; it never asks the owner.
  if (isTaskLogical(session.logical)) return refuse(TASK_NO_QUESTION, 'task');
  const tool = payload.tool_name, input = payload.tool_input;
  if (!object(input)) return refuse(QUESTION_INVALID, 'invalid');
  let kind: 'ask' | 'plan', questions: AgentQuestionItem[] | undefined;
  if (tool === 'AskUserQuestion') { kind = 'ask'; questions = askItems(input.questions); }
  else if (tool === 'ExitPlanMode') {
    kind = 'plan';
    questions = [{ question: typeof input.plan === 'string' && input.plan.trim() ? input.plan : say().questionPlanEmpty, options: [], multiSelect: false }];
  } else return refuse(QUESTION_INVALID, 'invalid');
  if (!questions) return refuse(QUESTION_INVALID, 'invalid');
  // No card while the owner's new message interrupts this turn: the call is held with the others.
  const open = store.openAgentInterrupt(session.logical);
  if (open) return (await held(open.batchId)).result === 'disconnected' ? refuse(OWNER_SILENT, 'disconnected') : refuse(INTERRUPTED, 'interrupted');
  const destination = deps.destination(session.logical);
  if (destination === APP_OUTLET && (kind === 'ask' || typeof input.plan === 'string' && input.plan.trim())) {
    if (signal.aborted) return refuse(OWNER_SILENT, 'disconnected');
    const binding = argsDigest({ tool, input, cwd: typeof payload.cwd === 'string' ? payload.cwd : session.cwd }) + ':';
    const prefix = `agent:${session.id}:${payload.session_id}:permission:${binding}`;
    const same = store.prepare("SELECT id,status FROM agent_questions WHERE (instr(callId,?)=1 OR instr(callId,?)=1) AND status IN ('pending','answered') ORDER BY createdAt DESC,rowid DESC LIMIT 1").get(prefix, rotatedPrefix(session.id) + binding);
    if (same?.status === 'answered' && !store.readMetadata(`permission-used:${same.id}`)) {
      const response = answerResponse(store.agentQuestion(String(same.id))!, input);
      store.metadata(`permission-used:${same.id}`, true);
      return response;
    }
    if (same?.status !== 'pending') {
      const question = store.createAgentQuestion({ callId: prefix + randomBytes(8).toString('hex'),
        logical: session.logical, destination, kind, questions, retryPrompt: retryPrompt(tool, input, undefined, true) }, undefined, now());
      step({ summary: kind === 'plan' ? say().taskStepWaitPlan : say().taskStepWaitQuestion, questionId: question.id });
    }
    return refuse('已交老板处理。本次调用已拒绝，请先结束本轮，不要换写法或工具绕过。老板决定后，系统会叫醒你。', 'pending');
  }
  // PermissionRequest carries no tool_use_id; each hook call gets its own record.
  const question = store.createAgentQuestion({ callId: `agent:${session.id}:${payload.session_id as string}:q:${randomBytes(8).toString('hex')}`,
    logical: session.logical, destination, kind, questions }, guard.ttlMs, now());
  step({ summary: kind === 'plan' ? say().taskStepWaitPlan : say().taskStepWaitQuestion, questionId: question.id });
  try {
    for (;;) {
      if (signal.aborted) { store.voidAgentQuestion(question.id); return refuse(OWNER_SILENT, 'disconnected'); }
      const row = store.agentQuestion(question.id);
      if (!row) return refuse(QUESTION_INVALID, 'missing');
      if (row.status === 'answered') return answerResponse(row, input);
      if (row.status !== 'pending') {
        const interrupt = store.agentInterruptSince(session.logical, row.createdAt);
        if (!interrupt) return refuse(OWNER_SILENT, 'expired');
        return (await held(interrupt.batchId)).result === 'disconnected' ? refuse(OWNER_SILENT, 'disconnected') : refuse(INTERRUPTED, 'interrupted');
      }
      if (row.expiresAt <= now()) { store.expireAgentQuestion(question.id, now()); continue; }
      try { await delay(deps.pollMs ?? 250, undefined, { signal }); }
      catch { /* Aborted: handled at the top of the loop. */ }
    }
  } catch (error) {
    try { store.voidAgentQuestion(question.id); } catch { /* The store may be closing. */ }
    throw error;
  }
}

// An interrupted turn cannot continue before Escape stops it.
export async function waitForInterrupt(deps: AgentHookServerDeps, batchId: string, signal: AbortSignal) {
  for (;;) {
    if (signal.aborted) return { decision: 'deny' as const, reason: INVALID, result: 'disconnected' as const };
    const interrupt = deps.store.agentInterrupt(batchId);
    if (!interrupt?.open || deps.now() >= (interrupt.keysAt ?? interrupt.createdAt) + (deps.interruptHoldMs ?? 15_000))
      return { decision: 'deny' as const, reason: INTERRUPTED, result: 'interrupted' as const };
    try { await delay(deps.pollMs ?? 250, undefined, { signal }); }
    catch { /* Aborted: handled at the top of the loop. */ }
  }
}
