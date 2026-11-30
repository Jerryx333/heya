import { requestProvenance, type AgentRequest, type Store } from '../store/index.ts';
import type { ShadowCall } from '../store/shadow.ts';
import type { Act } from './shadow-act.ts';

// 「一件改动」（ 基线二， 返工）：开口 = 这一单的第一条说明，和老板在这一单里的每一句话；
// 这句话之后、下一句之前动过文件、合入、上线、推送的算一件；做完 = 最后一次这类动作之后的第一条回报。
// 同一段里、交回之前派过执行、派过评审的记下来，用来分组比较（交回以后才派的不算这一件的）。
export type ChangeItem = { logical: string; opened: number; last: number; executor: boolean; reviewer: boolean; done?: AgentRequest };

const CHANGES = new Set<Act>(['edit', 'merge', 'deploy', 'push']);
export const FROM_OWNER = "(origin='owner' OR originalText IS NOT NULL)";
// 任务一轮做完交回来的回报；关闭、出错、还在忙这些通知不算。
export const isReport = (request: AgentRequest): boolean => { const from = requestProvenance(request); return from?.kind === 'task' && from.event === 'report'; };

// rows：已执行且没失败的影子记录，按时间先后。
export function changeItems(store: Store, rows: readonly ShadowCall[]): ChangeItem[] {
  const openers = store.prepare(`SELECT createdAt, ${FROM_OWNER} AS owner FROM agent_requests WHERE logical=? ORDER BY createdAt`);
  const reportAfter = store.prepare("SELECT requestId,logical,replyTo,origin,provenance,createdAt FROM agent_requests WHERE logical='main' AND replyTo=? AND createdAt>? ORDER BY createdAt");
  const windows = new Map<string, ChangeItem>();
  const opened = new Map<string, number[]>();
  const sent = new Map<string, { at: number; target: string }[]>();
  for (const row of rows) {
    if (row.taskId === null || row.who !== 'lead' && row.who !== 'executor') continue;
    const acts = row.acts.split(',');
    const change = acts.some(act => CHANGES.has(act as Act)) && !(row.act === 'edit' && row.exempt);
    const dispatch = acts.includes('dispatch') && (row.target === 'executor' || row.target === 'reviewer');
    if (!change && !dispatch) continue;
    let starts = opened.get(row.logical);
    if (!starts) {
      const list = openers.all(row.logical) as { createdAt: number; owner: number }[];
      // 第一条说明总算一次开口：老板后来才发话的单，之前按说明做的改动也有起点。
      starts = list.filter((item, index) => index === 0 || item.owner === 1).map(item => item.createdAt);
      opened.set(row.logical, starts);
    }
    const start = starts.findLast(at => at <= row.at);
    if (start === undefined) continue;
    const key = `${row.logical}@${start}`;
    const item = windows.get(key) ?? { logical: row.logical, opened: start, last: 0, executor: false, reviewer: false };
    if (change) item.last = Math.max(item.last, row.at);
    if (dispatch) (sent.get(key) ?? sent.set(key, []).get(key)!).push({ at: row.at, target: row.target! });
    windows.set(key, item);
  }
  // 只派了单、主导这边没看到改动的段不算一件（座位自己的改动看不到）。
  const items = [...windows].filter(([, item]) => item.last > 0);
  for (const [key, item] of items) {
    item.done = (reportAfter.all(item.logical, item.last) as AgentRequest[]).find(isReport);
    const before = (sent.get(key) ?? []).filter(d => item.done === undefined || d.at <= item.done.createdAt);
    item.executor = before.some(d => d.target === 'executor');
    item.reviewer = before.some(d => d.target === 'reviewer');
  }
  return items.map(([, item]) => item);
}
