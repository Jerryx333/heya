import { ownerItem } from '../../agent/task-destinations.ts';
import type { WaitReason } from '../../agent/wait-reason.ts';
import { say } from '../../l10n/index.ts';
import type { YouReason } from './task-columns.ts';

export type TaskActionClient = 'mac' | 'ios' | 'legacy';
type Action = { id: string; label: string; method: 'POST' | 'DELETE' | 'open' | 'client'; path: string; messageId?: string; body?: { text: string } | { id: string; action: string } };
type Who = { id: number; title: string };
export type YouActivity = {
  kind: 'you' | 'quiet'; minutes?: number; stuck?: true; since?: number; reason: YouReason; cards: number; decide: boolean; who: Who; why: string; moreChildren?: number; actions: Action[];
};

const post = (id: string, label: string, endpoint = id, text?: string): Action => ({
  id, label, method: 'POST', path: `/${endpoint}`, ...(text ? { body: { text } } : {}),
});
const close = post('close', '关掉');
const stuck = [post('progress', '问问进度', 'messages', '现在进度怎样？卡在哪？'), post('interrupt', '打断'), close];
type Reason = { relay?: true; actions: readonly Action[]; childActions?: readonly Action[] };
const look: Action = { id: 'look', label: '看看', method: 'open', path: '' };

export const YOU_REASONS: Record<YouReason, Reason> = {
  card: { actions: [close], childActions: [look, close] },
  error: { actions: [post('retry', '重试', 'messages', '刚才出错了，重试一次'), close] },
  stuck: { actions: stuck },
  undelivered: { actions: [close] },
  'quiet-stuck': { actions: stuck },
  'long-command': { actions: stuck },
  halfway: { actions: [post('continue', '继续', 'messages', '继续'), close] },
  decide: { relay: true, actions: [post('progress', '请重述问题', 'messages', '请重述需要我决定的问题。')], childActions: [look] },
  do: { relay: true, actions: [], childActions: [look] },
  reopened: { relay: true, actions: [post('continue', '继续', 'messages', '继续')] },
};

export type YouContext = { cards: number; paused: boolean; now: number; since?: number; delivery?: { id: string; computer?: string; withdraw: boolean; stored?: boolean }; withdrawUnavailable?: boolean; onlyNonOwnerOverdue?: boolean; item?: string; moreChildren?: number; safeguarded?: string; errorDetail?: string; blocked?: boolean; terminalPermission?: boolean; replyRef?: string; provider?: string };

// Keep the finer  distinctions within stuck and the paused-queue action.
export function youReason(fallback: YouReason, wait: WaitReason | undefined, { paused }: YouContext): YouReason {
  switch (wait?.kind) {
    case 'approval': return 'card';
    case 'question': return 'decide';
    case 'do': return 'do';
    case 'error': return 'error';
    case 'stuck': return fallback === 'card' && paused || fallback === 'quiet-stuck' || fallback === 'long-command'
      || fallback === 'halfway' ? fallback : 'stuck';
    default: return fallback;
  }
}

export function youSummary(taskId: number, { id, title }: Who, reason: YouReason, context: YouContext, wait?: WaitReason) {
  const words = say(), { cards, paused, since, now } = context;
  const minutes = since === undefined ? undefined : Math.max(0, Math.floor((now - since) / 60_000));
  // Login comes before an undelivered message (父任务定): a resend cannot get in until someone logs in.
  // The undelivered actions (resend, withdraw, close) and its minutes stay; only the words name the login.
  const why = context.safeguarded ?? (wait?.kind === 'auth' && wait.machineName ? words.taskYouAuth(wait.machineName)
    : reason === 'undelivered' && minutes !== undefined ? words.taskYouUndelivered(minutes, context.delivery?.computer, context.delivery?.stored)
    : reason !== 'undelivered' && wait?.kind === 'external' ? words.taskWaitingExternal
    : context.terminalPermission ? words.taskYouTerminalPermission
    : context.blocked ? words.taskYouBlocked
    : context.errorDetail ? context.errorDetail
    : reason === 'card' && cards > 0 ? words.taskYouCards(cards)
    : reason === 'card' && paused ? words.taskYouPaused
    : (reason === 'decide' || reason === 'do') && context.item ? ownerItem(context.item)
    : minutes === undefined ? words.taskYouReason[reason] : words.taskYouElapsed(words.taskYouReason[reason], minutes));
  const explanation = context.withdrawUnavailable ? words.taskYouWithdrawUnavailable(why) : why;
  const named = id === taskId ? explanation : words.taskYouChild(id, explanation);
  const current = wait?.stale ? words.taskYouStale(named) : named;
  return { kind: 'you' as const, reason, who: { id, title },
    ...(context.moreChildren && context.moreChildren > 0
      ? { why: words.taskYouMoreChildren(current, context.moreChildren), moreChildren: context.moreChildren }
      : { why: current }),
    ...(minutes === undefined ? {} : { minutes, since }) };
}

export function youActivity(taskId: number, target: Who, reason: YouReason, context: YouContext, wait?: WaitReason, platform: TaskActionClient = 'mac'): YouActivity {
  const { id } = target;
  const rule = YOU_REASONS[reason], child = id !== taskId;
  const words = say();
  const client = (id: string, label: string, text?: string): Action => ({ id, label, method: 'client', path: '', ...(text ? { body: { text } } : {}) });
  let choices = reason === 'card' && context.cards === 0 && context.paused
    ? [post('continue', '继续', 'messages', '继续')]
    : reason === 'undelivered' && context.onlyNonOwnerOverdue ? stuck
    : child ? rule.childActions ?? rule.actions : rule.actions;
  const command = context.provider === 'claude' ? 'claude setup-token && heya claude-token set'
    : context.provider === 'codex' ? 'codex login' : undefined;
  if (context.safeguarded) choices = [close, ...(platform === 'legacy' ? [] : [
    client('new-task', words.taskYouNewTask, words.taskYouNewDraft(target.title, context.safeguarded)),
  ])];
  else if (wait?.kind === 'auth' && reason !== 'undelivered' && platform !== 'legacy') choices = [
    ...(platform === 'mac' && command ? [client('copy-login', words.taskYouCopyLogin, command)] : []),
    client('terminal', platform === 'ios' && context.provider === 'claude' ? words.taskYouTerminalLogin : words.taskYouTerminal),
    post('signed-in', words.taskYouSignedIn, 'messages', words.taskYouContinueText),
  ];
  else if (platform !== 'legacy' && context.terminalPermission) choices = [client('terminal', words.taskYouTerminal), ...choices];
  else if (platform !== 'legacy' && context.blocked && reason === 'stuck') choices = [client('terminal', words.taskYouTerminal), ...choices];
  else if (reason === 'do') choices = [post('done-item', words.taskYouDoneItem, 'messages', words.taskYouDoneText), ...(child ? [look] : [])];
  else if (platform !== 'legacy' && reason === 'decide') choices = [{
    ...client('reply-item', words.taskYouReply, context.item ? ownerItem(context.item) : undefined),
    ...(context.replyRef ? { messageId: context.replyRef } : {}),
  }, ...(child ? [look] : [])];
  const actions = choices.map(action => ({ ...action, path: `/api/tasks/${id}${action.path}` }));
  if (reason === 'undelivered' && context.delivery) {
    const { id: messageId, computer } = context.delivery;
    const path = computer ? '/api/outbox/resolve' : `/api/queue/${messageId}`;
    const words = say();
    actions.unshift(
      { id: 'resend', label: words.taskYouResend, messageId, method: 'POST', path: computer ? path : `${path}/now`,
        ...(computer ? { body: { id: messageId, action: 'retry' } } : {}) });
    if (context.delivery.withdraw) actions.splice(1, 0,
      { id: 'withdraw', label: words.taskYouWithdraw, messageId, method: computer ? 'POST' : 'DELETE', path,
        ...(computer ? { body: { id: messageId, action: 'drop' } } : {}) });
  }
  const summary = youSummary(taskId, target, reason, context, wait);
  const timed = (!wait || wait.kind === 'stuck') && (reason === 'quiet-stuck' || reason === 'long-command');
  return { ...summary, ...(timed ? { kind: 'quiet', stuck: true } as const : {}), cards: context.cards, decide: reason === 'decide', actions };
}
