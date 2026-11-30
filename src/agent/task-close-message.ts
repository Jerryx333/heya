import type { AgentTask } from '../store/index.ts';
import { callName } from './personal.ts';
import { plainLine } from './progress.ts';
import { redact } from '../security/redact.ts';
export type CloseRequest = { id: number; title: string; reason: string; ended: boolean; status: AgentTask['status']; children: AgentTask[] };

const parentState = (close: CloseRequest) => ({ closed: '已经关了', closing: '正在关', stopped: '已经停了', stopping: '正在停' })[close.status as 'closed' | 'closing' | 'stopped' | 'stopping'];

export function closeMessage(close: CloseRequest, minutes: number | undefined, why: string): string {
  const reason = plainLine(Array.from(redact(close.reason).replace(/\s+/g, ' ').trim()).slice(0, 200).join(''));
  const scope = close.children.length ? (close.ended
    ? `任务 #${close.id}「${plainLine(close.title)}」${parentState(close)}，允许关掉它下面还开着的 ${close.children.length} 个子任务吗？`
    : `允许关掉任务 #${close.id}「${plainLine(close.title)}」吗？下面还开着的 ${close.children.length} 个子任务也会一起关。`)
    + `\n${close.children.slice(0, 5).map(task => `#${task.id}「${plainLine(task.title)}」`).join('、')}${close.children.length > 5 ? `等 ${close.children.length} 个` : ''}`
    : `允许关掉任务 #${close.id}「${plainLine(close.title)}」吗？`;
  return `${scope}${close.children.length ? '\n批准时下面新开的子任务也会一起关。' : ''}\nheya 给的理由：${reason || '（没写理由）'}\n为什么要批：${why}\n`
    + `${minutes === undefined ? '审批不过期。' : `${minutes} 分钟内有效，过期算不同意。`}点按钮，或引用回复这条消息写「批准」/「拒绝，理由」。`;
}
export const closeRejected = (close: CloseRequest, reason: string | undefined) => `${callName()}没同意${close.ended ? `关掉任务 #${close.id} 下面还开着的 ${close.children.length} 个子任务，上级${parentState(close)}，子任务还开着` : `关掉任务 #${close.id}，任务还开着${close.children.length ? '，下面的子任务也还开着' : ''}`}。`
  + `${reason ? `${callName()}的理由（${callName()}的原话）：${reason}。` : ''}不要换写法或换工具去关它；需要的话用文字问${callName()}。`;
export const closeExpired = (close: CloseRequest) => `${callName()}没同意${close.ended ? `关掉任务 #${close.id} 下面还开着的 ${close.children.length} 个子任务` : `关掉任务 #${close.id}`}（审批过期，${callName()}没有回复），${close.ended ? `上级${parentState(close)}，子任务还开着` : `任务还开着${close.children.length ? '，下面的子任务也还开着' : ''}`}；不要换写法或换工具去关它，需要的话用文字问${callName()}。`;
