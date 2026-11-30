import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { AgentSession, Store } from '../store/index.ts';
import { effectiveOrderRisk, effectiveRisk, orderInput, saveOrder, taskOrders, type TaskOrder } from '../store/task-orders.ts';
import { approvedOrder, orderDigest, type DispatchOrder } from '../store/task-order-approvals.ts';
import { localWrittenAsIs } from './dispatch-scan.ts';
import { orderRuns } from '../store/task-order-runs.ts';
import { declareSelf, taskHandsoff } from '../store/task-handsoff.ts';
import { aiwCalls } from './guard.ts';
import { classifyAiw } from './aiw-command.ts';
import { repoSpec } from './tasks.ts';
import type { HookResponse } from './hook-socket.ts';
import { prepareOutbound } from '../security/outbound.ts';

// 高风险工作单正文加「反方审视」一节（，学卡兹克的 Prompt）。
const redTeamSection = '## 反方审视（评审时做）\n评审时先假设这个改动是错的，站在最强反对者的角度找能推翻它的证据、反例和边界情况（含对其他模块的连带影响），每条写能复现的步骤或代码位置；找不到也写清试过哪些角度。写代码的一方交付前也按这一节自查一遍。';

export const storeHome = (store: Store): string => dirname(dirname(store.inboxDir));
export function orderOutput(answer: HookResponse): string {
  return typeof answer.path === 'string' ? `#${answer.id} v${answer.version} ${answer.path}` : typeof answer.message === 'string' ? answer.message : JSON.stringify(answer);
}
export function taskOrderCommand(store: Store, session: AgentSession, payload: Record<string, unknown>, now: number): HookResponse {
  const match = /^task:([1-9]\d*)$/.exec(session.logical);
  if (!match) return { ok: false, error: 'not-task' };
  const taskId = Number(match[1]), task = store.agentTask(taskId);
  if (!task) return { ok: false, error: 'no-task' };
  if (payload.action === 'self') {
    if (!taskHandsoff(store.db, taskId)) return { ok: true, message: '这一单没开主导不动手，不用声明' };
    return declareSelf(store.db, taskId, payload.reason, now) ? { ok: true, id: taskId } : { ok: false, error: 'self-reason' };
  }
  if (payload.list === true) return { ok: true, orders: taskOrders(store.db, taskId).map(({ id, version, doing, risk, path }) => ({ id, version, doing, risk, path, runs: orderRuns(store.db, id) })) };
  const input = orderInput(payload), id = payload.id;
  if (!input || id !== undefined && (!Number.isSafeInteger(id) || Number(id) < 1)) return { ok: false, error: 'order-invalid' };
  if (id !== undefined && !taskOrders(store.db, taskId).some(order => order.id === id)) return { ok: false, error: 'order-not-found' };
  const old = id === undefined ? undefined : taskOrders(store.db, taskId).find(order => order.id === id);
  // 按生效风险判断：回调里拿不到 riskFloor，就用旧单的生效风险（与 saveOrder 同一口径）。
  const risk = effectiveRisk(input.risk, old ? effectiveOrderRisk(old) : undefined);
  try {
    const order = store.transaction(() => saveOrder(store.db, taskId, input, id as number | undefined, now, (orderId, version) => {
      const body = [`# 工作单 ${orderId} · 任务 #${taskId} · v${version}`, `风险：${input.risk}`, `工作目录：${task.cwd}`,
        ...(repoSpec(task.cwd) ? [`规格：${repoSpec(task.cwd)}`] : []), `## 做什么\n${input.doing}`, `## 不做什么\n${input.notDoing}`,
        `## 从哪下手（文件、现状）\n${input.context}`, `## 验收命令和证据\n${input.acceptance}`,
        ...(risk === 'high' ? [redTeamSection] : []),
        '最后一行单独写「结果：成功」或「结果：失败：<原因>」；没有完成或验收未过都写失败。', ''].join('\n\n');
      const dir = join(storeHome(store), 'agent', 'orders');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `task-${taskId}-order-${orderId}-v${version}-${randomBytes(6).toString('hex')}.md`);
      writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
      return { path, body };
    }));
    if (old) rmSync(old.path, { force: true });
    return { ok: true, id: order.id, version: order.version, path: order.path };
  } catch { return { ok: false, error: 'order-write' }; }
}

// Preflight adds execution guidance, not a new acceptance contract. Keep old
// exports for audit/replay; dispatchOrders still rejects every stale version.
export function orderPreflightVersion(store: Store, order: TaskOrder, labels: string[], now: number): TaskOrder {
  // Approval binds the exact version/body, including a pending risk downgrade.
  if (effectiveOrderRisk(order) === 'high') return order;
  const note = labels.length ? `<!-- heya:preflight:begin -->\n## 派单前环境预检\n以下验收项执行方做不到，由主导补做：${labels.join('；')}。\n<!-- heya:preflight:end -->\n\n` : '';
  if (!note && !order.body.includes('<!-- heya:preflight:begin -->')) return order;
  const oldNote = /<!-- heya:preflight:begin -->\n[\s\S]*?<!-- heya:preflight:end -->\n\n/g;
  const clean = order.body.replace(oldNote, ''), end = clean.lastIndexOf('最后一行单独写「结果：成功」');
  if (end < 0) throw new Error('order-preflight-body');
  const nextBody = clean.slice(0, end) + note + clean.slice(end);
  if (nextBody === order.body) return order;
  return store.transaction(() => saveOrder(store.db, order.taskId, order, order.id, now, (id, version) => {
    const body = nextBody.replace(/^# 工作单 \d+ · 任务 #\d+ · v\d+/, `# 工作单 ${id} · 任务 #${order.taskId} · v${version}`);
    const dir = join(storeHome(store), 'agent', 'orders');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `task-${order.taskId}-order-${id}-v${version}-${randomBytes(6).toString('hex')}.md`);
    writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
    return { path, body };
  }));
}

function matchesFile(path: string, body: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 100_000) return false;
    const text = readFileSync(fd, 'utf8');
    return text === body || text === prepareOutbound(body, { source: 'dispatch' }, { enabled: true }).text;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}
// Bind named dispatches to the exact exported current version. Old exports retain
// their order id in the filename and must not downgrade a subsequently changed risk.
export function dispatchOrders(store: Store, taskId: number, command: string, cwd: string, required = false, inspect = required): { orders: DispatchOrder[]; error?: string } {
  if (!inspect) return { orders: [] };
  const orders = taskOrders(store.db, taskId), selected: DispatchOrder[] = [];
  for (const call of aiwCalls(command)?.calls ?? []) {
    const parsed = classifyAiw(call.argv);
    if (parsed?.kind !== 'dispatch') continue;
    const path = parsed.positional[3];
    if (!path) { if (required) return { orders: [], error: '先 heya task order 写工作单，再用输出路径派单。' }; continue; }
    const full = resolve(cwd, path);
    const named = /\/task-(\d+)-order-(\d+)-v\d+-[a-f0-9]+\.md$/.exec(full);
    if (named && Number(named[1]) !== taskId) return { orders: [], error: '不能派发其他任务的工作单；请为本任务运行 heya task order。' };
    const order = orders.find(row => row.path === full || named && Number(named[1]) === taskId && Number(named[2]) === row.id);
    if (!order) { if (required && !parsed.flags.has('--ro') && !parsed.flags.has('--text')) return { orders: [], error: '先 heya task order 写工作单，再用输出路径派单。' }; continue; }
    if (order.path !== full || !matchesFile(full, order.body)) return { orders: [], error: '工作单已修改或说明文件不一致，请重新 heya task order 并使用当前路径派单；这条没有执行。' };
    const dispatchPath = resolve(cwd, parsed.positional[1] ?? '.');
    try { selected.push({ ...order, dispatchPath, dispatchCwd: realpathSync(dispatchPath) }); }
    catch { return { orders: [], error: '工作单派单目录不可读，这条没有执行。' }; }
  }
  return { orders: selected };
}
export function ordersUnchanged(store: Store, orders: DispatchOrder[]): boolean {
  return orders.every(before => {
    const task = store.agentTask(before.taskId);
    if (!task || !['running', 'idle'].includes(task.status)) return false;
    try { if (realpathSync(before.dispatchPath) !== before.dispatchCwd) return false; } catch { return false; }
    return taskOrders(store.db, before.taskId).some(now => now.id === before.id && now.version === before.version && orderDigest(now) === orderDigest(before)
      && effectiveOrderRisk(now) === effectiveOrderRisk(before) && now.path === before.path) && matchesFile(before.path, before.body);
  });
}

export function reuseOrderApprovals(store: Store, orders: DispatchOrder[], callId: string, now: number, command: string): boolean {
  const parsed = aiwCalls(command), call = parsed?.calls[0];
  // The shell splitter discards grouping and redirection. Exclude those too;
  // quoted literal punctuation in an argument does not add shell operations.
  const operators = command.trim().replace(/'[^']*'|"[^"]*"/g, '');
  if (!parsed || parsed.commands !== 1 || parsed.calls.length !== 1 || call?.top !== 0
    || !localWrittenAsIs(command, call.argv) || /[;&|(){}<>\n]/.test(operators)) return false;
  const high = [...new Map(orders.filter(order => effectiveOrderRisk(order) === 'high').map(order => [order.id, order])).values()];
  if (!high.length || !ordersUnchanged(store, orders)) return false;
  return store.transaction(() => {
    const approvals = high.map(order => approvedOrder(store.db, order));
    if (approvals.some(id => !id)) return false;
    for (const [i, order] of high.entries()) store.writeEvent(`order-approval-reuse:${callId}:${order.id}`, 'out', `task:${order.taskId}`, null,
      `沿用工作单 #${order.id} 的批准（v${order.version}）；沿用的是工作单正文和目录：${order.dispatchCwd}`,
      { type: 'order-approval-reuse', task: order.taskId, orderId: order.id, version: order.version, cwd: order.dispatchCwd, approvalId: approvals[i] }, now);
    return true;
  });
}

// Approval cards say only what the owner must weigh: to whom and where, what the
// work does and does not do, and a lowered risk. The order's full four
// sections stay in the exported file and the task page, not on the card.
const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim();
const clip = (text: string, limit: number) => {
  const chars = Array.from(oneLine(text));
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
};
export function orderHighlights(orders: TaskOrder[], command = ''): string {
  const dispatch = (aiwCalls(command)?.calls ?? []).flatMap(call => {
    const parsed = classifyAiw(call.argv);
    return parsed?.kind === 'dispatch' ? [`派给 ${parsed.seat} · 目录 ${parsed.positional[1]}`] : [];
  });
  return [...dispatch, ...orders.map(order => [`做什么：${clip(order.doing, 80)}`, `不做什么：${clip(order.notDoing, 60)}`,
    ...(effectiveOrderRisk(order) !== order.risk ? [`风险被下调，按原等级 ${effectiveOrderRisk(order)} 处理；批准这张卡后才按 ${order.risk}。`] : [])].join('\n'))].join('\n');
}
