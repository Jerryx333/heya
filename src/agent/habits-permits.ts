import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { matchGuard } from './guard.ts';
import { habitsCommand, normalizeHabits } from './habits-command.ts';
import { habitsContext, habitsRequest } from './habits-hook.ts';
import { habitsBase, readHabitsState } from './habits.ts';
import { habitsDiff } from './habits-diff.ts';
import { split } from '../outbox/split.ts';
import { redact } from '../security/redact.ts';
import { APP_OUTLET, chunkLimit, isOwnerPrivate } from '../channels/outlet.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import type { AgentSession } from '../store/index.ts';
import type { HookResponse } from './hook-socket.ts';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const refused = (error: string): HookResponse => ({ decision: 'deny', reason: error, result: error });
export class HabitsPermits {
  private permits = new Map<string, { expires: number; batch: string; base: string; notice?: { source: string; to: string } }>();
  private seen = new Set<string>();
  private deps: AgentHookServerDeps;
  constructor(deps: AgentHookServerDeps) { this.deps = deps; }
  consume(session: AgentSession, payload: Record<string, unknown>): HookResponse {
    const change = normalizeHabits(payload.args, payload.text), context = habitsContext(this.deps, session);
    if (!context) return { ok: false, error: 'habits-denied' };
    if (!change) return { ok: false, error: 'habits-invalid' };
    const key = `${session.id}:${digest(change)}`, permit = this.permits.get(key);
    this.permits.delete(key);
    if (!permit || permit.expires <= this.deps.now() || permit.batch !== context.batch) return { ok: false, error: 'habits-permit-required' };
    const response = habitsRequest(this.deps, session, payload, change.args[0] === 'rm' ? permit.base : undefined);
    if (response.ok && permit.notice) {
      const { source, to } = permit.notice;
      const content = redact(`已记下做事习惯：${change.args[1]}（不对就在设置里删）`);
      try {
        const parts = split(content, chunkLimit(to));
        this.deps.store.transaction(() => parts.forEach((part, chunk) => this.deps.store.enqueueNotice(`${source}:${chunk}`,
          { to, content: part, replyTo: source, chunk, chunks: parts.length }, this.deps.now())));
      } catch { /* Display failure must not turn a completed write into a failed save. */ }
    }
    return response;
  }
  async pretool(session: AgentSession, payload: Record<string, unknown>, signal: AbortSignal): Promise<HookResponse | undefined> {
    const input = payload.tool_input as Record<string, unknown> | undefined;
    if (payload.tool_name !== 'Bash') return;
    const change = habitsCommand(input?.command);
    if (!change) return;
    const { store, now, guard } = this.deps, context = habitsContext(this.deps, session);
    if (!context || payload.agent_id !== undefined) return refused('habits-denied');
    const call = `${session.id}:${String(payload.session_id)}:${String(payload.tool_use_id)}`;
    if (this.seen.has(call)) return refused('habits-replayed');
    this.seen.add(call);
    const current = readHabitsState(dirname(store.attachmentsDir));
    if (current.invalid) return refused('habits-invalid');
    const [action, value] = change.args;
    const line = action === 'rm' ? current.text.split('\n').filter(x => x.trim())[Number(value) - 1] : value;
    if (line === undefined) return refused('habit-not-found');
    const grant = (notify = false): HookResponse => {
      if (signal.aborted || habitsContext(this.deps, session)?.batch !== context.batch) return refused('habits-denied');
      for (const [key, p] of this.permits) if (p.expires <= now()) this.permits.delete(key);
      this.permits.set(`${session.id}:${digest(change)}`, { expires: now() + 120_000, batch: context.batch, base: habitsBase(current.text),
        ...(notify ? { notice: { source: `habits-notice:${call}`, to: this.deps.destination(session.logical) } } : {}) });
      return { decision: 'allow' };
    };
    const extra = this.deps.policy?.(session.logical) ?? [];
    const otherRule = matchGuard({ ...guard, rules: [...guard.rules.filter(rule => rule.id !== 'setting:habits:0'), ...extra] }, 'Bash', input);
    if (action === 'add' && !context.mixed && !otherRule) return grant(true);
    const preview = redact(action === 'set' ? [...change.text!].slice(0, 200).join('') : line);
    const detail = action === 'set' ? redact(habitsDiff(current.text, change.text!)) : undefined;
    const label = action === 'rm' ? '删除做事习惯' : action === 'set' ? '替换做事习惯' : '记下做事习惯';
    const outlet = this.deps.destination(session.logical), to = isOwnerPrivate(outlet, this.deps) ? outlet : this.deps.ownerUserId;
    const approval = store.createApproval(`agent:${call}`, 'Bash', input!, to, guard.ttlMs, now(), () => `${label}：\n${detail ?? preview}`,
      { summary: label, label, why: `${label}：${preview}`, preview, detail, completeDetail: action === 'set', splitMessage: true });
    try { this.deps.progress?.(session.logical, { summary: label, approvalId: approval.id }); } catch { /* display only */ }
    try {
      for (;;) {
        const row = store.approval(approval.id);
        if (signal.aborted || habitsContext(this.deps, session)?.batch !== context.batch) { store.voidApproval(approval.id); return refused('habits-denied'); }
        if (!row || row.expiresAt <= now()) { store.voidApproval(approval.id); return refused('habits-expired'); }
        if (row.status === 'approved') {
          if (!store.useApproval(`agent:${call}`, 'Bash', input!, now())) return refused('habits-expired');
          const response = grant(); return { ...response, via: store.approvalVia(approval.id) ?? (to === APP_OUTLET ? 'app' : 'discord') };
        }
        if (row.status !== 'pending') return refused('habits-rejected');
        await delay(this.deps.pollMs ?? 250, undefined, { signal }).catch(() => {});
      }
    } catch (error) { store.voidApproval(approval.id); throw error; }
  }
}
