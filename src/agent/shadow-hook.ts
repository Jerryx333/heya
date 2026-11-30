import type { SeatRoles, ToolConfig } from '../config/index.ts';
import { redact } from '../security/redact.ts';
import type { AgentRequest, Store } from '../store/index.ts';
import { addShadowCall, failShadowCall, shadowReviewed } from '../store/shadow.ts';
import { taskLock } from '../store/task-locks.ts';
import type { HookRequest, HookRequestHandler, HookResponse } from './hook-socket.ts';
import { toolArgv } from '../tools/index.ts';
import { ACTS, classifyArgv, noteLine, ownerNamed, ownerSaid, parseShadowWire, shadowVerdict, type Said, type ShadowWire, type Who } from './shadow-act.ts';
import { shadowOn } from './shadow-flag.ts';
import { hashAgentToken } from './token.ts';

// 派单新流程第一步（docs/design/tasks.md「派单新流程：先只记不拦」）：套在执行前入口外面的一层，只记不拦。
// 开关见 shadow-flag.ts；关着时这一层什么都不做。
export type ShadowDeps = {
  home: string; store: Store; seatRoles?: SeatRoles; now(): number; log(line: string): void;
  // 落库放到答完钩子之后做，不让记录拖慢工具调用；测试里换成同步的。
  later?(work: () => void): void;
};

const isTask = (logical: string) => /^task:[1-9]\d*$/.test(logical);
const ownerWords = (store: Store, request: AgentRequest): string => store.ownerRequestText(request);
const fromOwner = (request: AgentRequest) => request.origin === 'owner' || request.originalText != null;

// 记一次工具调用。response 是现有入口已经给出的答复，这里只读它。
export function recordShadow(deps: ShadowDeps, request: HookRequest, wire: ShadowWire, response: HookResponse | undefined, at: number): void {
  const { store } = deps;
  if (!/^[a-f0-9]{64}$/.test(request.token)) return;
  const session = store.agentSessionByTokenHash(hashAgentToken(request.token));
  if (!session) return;
  const logical = session.logical, pretool = request.op === 'pretool';
  const who: Who = wire.sub ? 'executor' : 'lead';
  const via = wire.sub ? 'subagent' : logical === 'main' ? 'main' : isTask(logical) ? 'task' : 'channel';
  const latest = store.inFlightAgentRequests(logical).filter(fromOwner).map(r => ownerWords(store, r));
  const earlier = (store.prepare("SELECT * FROM agent_requests WHERE logical=? AND (origin='owner' OR originalText IS NOT NULL) ORDER BY createdAt DESC LIMIT 30")
    .all(logical) as AgentRequest[]).map(r => ownerWords(store, r));
  const approved = pretool && response?.decision === 'allow' && (response.via === 'app' || response.via === 'discord');
  const said: Said = approved ? 'approved' : ownerSaid(wire.acts, [...earlier, ...latest], latest);
  const named = ownerNamed(wire.acts, [...earlier, ...latest]);
  // 派给评审座位的也算评审，不只看只读开关。
  const reviewers = new Set(store.seatRoles(deps.seatRoles).review);
  const target = wire.target === 'executor' && wire.seats?.length && wire.seats.every(seat => reviewers.has(seat)) ? 'reviewer' : wire.target ?? null;
  const verdict = shadowVerdict({ who, acts: wire.acts, exempt: wire.exempt === true, said, named, reviewed: shadowReviewed(store.db, logical) });
  // 锁定任务的内容留在它自己里面：只记类别，不留摘要。
  const taskId = isTask(logical) ? Number(logical.slice(5)) : null;
  const summary = taskId !== null && taskLock(store.db, taskId) ? '' : wire.note ?? '';
  addShadowCall(store.db, { at, logical, taskId, sessionRow: session.id, toolUseId: wire.id, who, via, tool: wire.tool,
    act: ACTS.find(act => wire.acts.includes(act)) ?? 'other', acts: wire.acts.join(','), verdict, said, exempt: wire.exempt === true, unknown: wire.unknown === true,
    target, seats: wire.seats?.join(',') ?? null, ran: !pretool || response?.decision === 'allow', summary });
}

// 套住钩子入口：先照旧答复，再记一笔。记录出什么错都只写一行日志，不影响答复。
export function shadowed(handle: HookRequestHandler, deps: ShadowDeps): HookRequestHandler {
  const later = deps.later ?? (work => { setImmediate(work); });
  const quiet = (work: () => void) => {
    try { work(); } catch (error) {
      // 只记错误的种类：错误信息里可能带着命令或内容。
      try { deps.log(JSON.stringify({ event: 'shadow-error', name: error instanceof Error ? error.name : typeof error })); } catch { /* 日志也不能影响答复。 */ }
    }
  };
  return async (request, signal) => {
    let on = false;
    quiet(() => { on = shadowOn(deps.home); });
    if (!on) return handle(request, signal);
    // 钩子报「这次调用失败了」：只有这一层认识的操作，标一下就答复。
    if (request.op === 'shadow') {
      quiet(() => {
        const id = request.payload?.failed;
        const session = /^[a-f0-9]{64}$/.test(request.token) ? deps.store.agentSessionByTokenHash(hashAgentToken(request.token)) : undefined;
        if (session && typeof id === 'string' && id) failShadowCall(deps.store.db, session.id, id.slice(0, 120));
      });
      return {};
    }
    let wire: ShadowWire | undefined, at = 0;
    if (request.op === 'progress' || request.op === 'pretool') quiet(() => { at = deps.now(); wire = parseShadowWire(request.payload?.shadow); });
    const response = await handle(request, signal);
    if (wire) { const found = wire; quiet(() => later(() => quiet(() => recordShadow(deps, request, found, response, at)))); }
    return response;
  };
}

// 轻量模式（core/tools.ts 的 beforeTool）：工具都是配置里的外部命令，按它真正执行的 argv（占位符已换成参数）认动作，
// 审批有了结果再记：ran 是放行了没有。没有老板原话可对；要审批的工具放行了就是老板在卡上批了。
export function lightShadow(home: string, store: Store, now: () => number = Date.now): (id: string, name: string, tool: ToolConfig | undefined, args: unknown, ran: boolean) => void {
  return (id, name, tool, args, ran) => {
    if (!shadowOn(home) || !tool) return;
    const argv = toolArgv(tool, args !== null && typeof args === 'object' ? args as Record<string, unknown> : {});
    const found = tool.level === 'read' ? { acts: ['other' as const], exempt: false, unknown: false } : classifyArgv(argv);
    const said: Said = tool.level === 'danger' && ran ? 'approved' : '';
    const verdict = shadowVerdict({ who: 'lead', acts: found.acts, exempt: found.exempt, said, named: [], reviewed: shadowReviewed(store.db, 'light') });
    addShadowCall(store.db, { at: now(), logical: 'light', taskId: null, sessionRow: null, toolUseId: String(id).slice(0, 120), who: 'lead', via: 'light', tool: name.slice(0, 80),
      act: found.acts[0]!, acts: found.acts.join(','), verdict, said, exempt: found.exempt, unknown: found.unknown, target: found.target ?? null, seats: found.seats?.join(',') ?? null,
      ran, summary: noteLine(name) });
  };
}
