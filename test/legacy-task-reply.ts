import type { AgentRequest, Store } from '../src/store/index.ts';
import { firstSentence } from '../src/agent/tasks.ts';

// A reply of heya's to task reports as closeTurn wrote them before #166 (老板
// 2026-11-02「我们压根不需要 heya 插话啊」): the database keeps such, and the task
// detail, the chat and Discord quoting still read them.
export function legacyTaskReply(store: Store, batch: readonly AgentRequest[], source: string, content: string, now: number): boolean {
  const tasks = replyTasks(batch), last = batch.at(-1)!;
  return store.enqueueAgentReply(source, { to: last.destination, content, replyTo: last.requestId.replace(/^discord:/, ''), chunk: 0, chunks: 1 },
    batch.map(request => request.requestId), now, 'answered', { tasks, delivered: taskReplyLine(store, tasks, content) });
}

// Task reports recorded since #178 never go into the main session; before, they
// queued for it. Puts those not yet taken in back in the queue, as they were then.
export function legacyReportQueue(store: Store): void {
  store.db.prepare("UPDATE agent_requests SET status='queued' WHERE logical='main' AND replyTo LIKE 'task:%' AND status='answered' AND batchId IS NULL").run();
}

// As the main session's code had them before #648 removed its turns on task messages.
// The tasks a batch reports on, in order, when every request is a task's report
// or notice (they reply to `task:N`); none when anything else is in it.
export function replyTasks(batch: readonly Pick<AgentRequest, 'replyTo'>[]): number[] {
  const ids = batch.map(request => /^task:([1-9]\d*)$/.exec(request.replyTo)?.[1]);
  return batch.length && ids.every(id => id !== undefined) ? [...new Set(ids.map(Number))] : [];
}

// What Discord got for heya's reply to task reports, before #166 stopped them: the tasks, the reply's first
// sentence, and where the whole is.
export function taskReplyLine(store: Pick<Store, 'agentTask'>, tasks: readonly number[], content: string): string {
  const sentence = firstSentence(content);
  const head = tasks.length === 1 ? `#${tasks[0]} ${store.agentTask(tasks[0]!)?.title ?? ''}`.trim() : tasks.map(id => `#${id}`).join('、') + ' 有新回报';
  return `${head}：${sentence || '有新回报'}\n（全文在 Heya 的${tasks.length === 1 ? `任务 #${tasks[0]}` : '各任务'}里）`;
}
