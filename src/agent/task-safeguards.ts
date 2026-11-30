import { createHash } from 'node:crypto';
import type { AgentRequest, Store } from '../store/index.ts';
import { invalidateSafeguardedSession, setTaskSafeguard, taskSafeguard } from '../store/task-safeguards.ts';
import { enqueueLocalAlert } from '../store/local-alerts.ts';
import { flushTaskTopics } from '../store/task-topic-routes.ts';
import { redact } from '../security/redact.ts';
import { say } from '../l10n/index.ts';
import { zh } from '../l10n/zh.ts';
import { en } from '../l10n/en.ts';
import { neutralize, stamp } from './provenance.ts';

export type SafeguardRefusal = { explanation: string; cyber?: boolean };

// Only pass message text from a synthetic assistant API error.
export function safeguardRefusal(category: unknown, explanation: unknown, message = ''): SafeguardRefusal | undefined {
  const hasCategory = typeof category === 'string' && category.trim().length > 0;
  if (!hasCategory && !/safeguards flagged/i.test(message)) return;
  const cyber = hasCategory ? category === 'cyber' : /\bCyber safeguards flagged\b/i.test(message);
  const raw = typeof explanation === 'string' && explanation.trim() ? explanation : message;
  const chars = Array.from(neutralize(redact(raw)).replace(/\s+/g, ' ').trim());
  return { cyber, explanation: chars.length > 500 ? chars.slice(0, 499).join('') + '…' : chars.join('') };
}

export function isSafeguardReport(id: number, content: string): boolean {
  return content.split('\n', 3).some(line => isSafeguardNotice(id, line));
}

export function isSafeguardNotice(id: number, line: string): boolean {
  return [zh, en].some(lang => [true, false].some(cyber => {
    const notice = lang.taskSafeguardNotice(id, cyber);
    return line === notice || line.startsWith(`${notice} 「`);
  }));
}

function alertSafeguard(store: Store, id: number, source: string, title: string, body: string, now: number): void {
  const outlet = store.eventOutlets?.alertOutlet;
  if (!outlet) return;
  const key = `task-safeguard-${id}`;
  // A new refusal envelope can restate the same interception after a reopen.
  const marker = `${key}:${createHash('sha256').update(source).digest('hex')}`;
  try {
    const status = store.transaction(() => {
      if (store.readMetadata(marker)) return 'deduped';
      const result = enqueueLocalAlert(store, { key, title, body, outlet, task: id, actions: ['open-task'] }, now);
      store.metadata(marker, true);
      return result.status;
    });
    if (status !== 'queued') console.error(`agent: ${key} alert ${status}`);
  } catch {
    console.error(`agent: ${key} alert failed`);
  }
}

export function stopForSafeguard(store: Store, logical: string, source: string, batch: readonly AgentRequest[], refusal: SafeguardRefusal, now: number, sessionRow?: number, safeguardSource = source): boolean {
  const id = Number(logical.slice(5));
  const cyber = refusal.cyber !== false;
  store.db.exec('SAVEPOINT task_safeguard_stop');
  try {
    const task = store.agentTask(id);
    if (!task || taskSafeguard(store.db, id) || store.hasReply(source)) return false;
    if (!['running', 'idle'].includes(task.status)) return false;
    flushTaskTopics(store, id, now, true);
    const ids = [...new Set([...batch, ...store.inFlightAgentRequests(logical), ...store.queuedAgentRequests(logical)].map(r => r.requestId))];
    const lang = say();
    const notice = lang.taskSafeguardNotice(id, cyber);
    const title = `「${Array.from(neutralize(redact(task.title)).replace(/[\u0000-\u0020\u007f\u2028\u2029]+/g, ' ').trim()).slice(0, 300).join('')}」`;
    const detail = [lang.taskSafeguardOwner, ...(refusal.explanation ? [lang.taskSafeguardExplanation(refusal.explanation)] : [])];
    const words = [`${notice} ${title}`, ...detail, lang.taskSafeguardMain].join('\n');
    setTaskSafeguard(store, id, refusal.explanation, safeguardSource, cyber);
    const reported = store.reportAgentTask(source, ids, id, stamp({ kind: 'task', task: id, event: 'error' }, words, task.title),
      'uncertain', now, 'error', undefined, 'execution');
    if (!reported) {
      store.db.exec('ROLLBACK TO task_safeguard_stop');
      return false;
    }
    store.voidAgentApprovals(logical);
    store.voidAgentQuestions(logical);
    const row = sessionRow ?? store.latestAgentSession(logical)?.id;
    if (row !== undefined) invalidateSafeguardedSession(store, row);
    store.prepare("UPDATE agent_tasks SET status='idle',updatedAt=? WHERE id=? AND status='running'").run(now, id);
    const body = [title, lang.taskSafeguardGreeting, ...detail].join('\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' ');
    alertSafeguard(store, id, safeguardSource, notice, body, now);
    return true;
  } catch (error) {
    store.db.exec('ROLLBACK TO task_safeguard_stop');
    throw error;
  } finally {
    store.db.exec('RELEASE task_safeguard_stop');
  }
}
