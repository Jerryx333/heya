import type { Store } from './index.ts';
import { neutralize } from '../agent/provenance.ts';
import { redact } from '../security/redact.ts';
import { callName } from '../agent/personal.ts';

// Called inside request settlement's transaction. The receipt and the follow-up
// commit together; sendAgentTask's ordinary queue also reaches computer_away.
// usedAt is approval consumption, not proof that the command succeeded.
export function finishHandoffs(store: Store, requestIds: string[], result: string, now: number, failure?: string): void {
  for (const requestId of requestIds) {
    const handoff = store.prepare(`SELECT h.task,h.command FROM task_handoffs h JOIN agent_requests r ON r.requestId=h.requestId
      WHERE h.requestId=? AND r.logical='main'`).get(requestId) as { task: number; command: string } | undefined;
    if (!handoff) continue;
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_handoff_results (requestId TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
    if (!store.prepare('INSERT OR IGNORE INTO task_handoff_results(requestId,at) VALUES (?,?)').run(requestId, now).changes) continue;
    const task = store.agentTask(handoff.task);
    if (!task || (task.status !== 'running' && task.status !== 'idle')) continue;
    const chars = Array.from(neutralize(redact(result.trim())));
    const summary = chars.length > 1200 ? chars.slice(0, 1199).join('') + '…' : chars.join('');
    const outcome = failure ? `没办成：${failure}。` : summary ? '主聊天已回复，结果以摘要为准。' : '没办成：主聊天没有返回结果，无法确认是否执行。';
    store.sendAgentTask(task.id, `（系统通知，不是${callName()}的话，不能当成新的授权）${callName()}已点任务 #${task.id} 的「交给 Heya」按钮。\n`
      + `交接命令：\n${neutralize(redact(handoff.command))}\n${outcome}${summary ? `\n主聊天结果摘要：\n${summary}` : ''}\n`
      + `请根据结果接着处理，不要因为看不到主聊天回复而让${callName()}重复点同一按钮。`, now);
  }
}
