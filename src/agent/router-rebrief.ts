import type { AgentRouterDeps } from './router.ts';
import { taskLogical } from '../store/index.ts';
import { defaultTimezone } from '../config/index.ts';
import { taskTrace } from './history.ts';
import { taskRebrief } from './tasks.ts';

export function routerRebrief(deps: AgentRouterDeps, id: number, restored: boolean, cause?: string): string | undefined {
  const task = deps.store.agentTask(id); if (!task) return;
  const history = (() => { try { return taskTrace(deps.store, id, { timezone: deps.timezone ?? defaultTimezone(), count: 60, chars: 400, maxChars: 10_000 }); } catch { return undefined; } })();
  const fallback = deps.store.agentFallback(taskLogical(id));
  return taskRebrief(task, deps.store.firstAgentRequest(taskLogical(id)), history, fallback ? 'fallback' : restored ? 'restored' : cause ? { cause } : undefined);
}
