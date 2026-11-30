import { stopBackground, holdsSession } from './background.ts';
import { callName } from './personal.ts';
import { reportEnd } from './report-end.ts';

// A report that ends 「收工」 says nothing is left running (the task prompt: 「后台没留着在跑的活」), yet a command
// started for the work and forgotten kept running behind it:, a grep over ~/code moved to the background at its
// two-minute timeout sat under the task for 47 minutes after 收工.
// So the Stop of such a report is sent back once, naming what still runs: stop it, or take 收工 off. Claude Code sets
// stop_hook_active on the Stop that follows, which always goes on, so a turn is never held twice. The Artifact tool's
// watcher holds nothing open (background.ts) and is no reason. Anything unexpected in the payload is no reason either.
export function leftoverReason(payload: unknown): string | undefined {
  try {
    if (payload === null || typeof payload !== 'object') return undefined;
    const p = payload as Record<string, unknown>;
    if (p.stop_hook_active === true || typeof p.last_assistant_message !== 'string') return undefined;
    if (!reportEnd(p.last_assistant_message).done) return undefined;
    // Shells only: stopBackground counts any type it does not know as a command, which is no reason here (codex-sol 评审).
    const shells = Array.isArray(p.background_tasks) ? p.background_tasks.filter(task => task !== null && typeof task === 'object' && (task as { type?: unknown }).type === 'shell') : [];
    const left = stopBackground(shells, [], 0).filter(item => item.kind === 'command' && holdsSession(item));
    if (!left.length) return undefined;
    const names = left.map(item => `${item.id}（${item.label}）`).join('、');
    return `回报写了「收工」，后台还有命令在跑：${names}。用不着了就用 TaskStop 停掉再结束；是有意留着的，就把「收工」那行去掉，并在回报里说明它在干什么。`;
  } catch { return undefined; }
}

// A 收工 report whose plan still has steps not ticked (:  reported a new plan of eight steps, did them all,
// and ticked none, so Heya showed 0/8 on a finished task). Whether to ask: the
// same Stop as above, not already sent back. The daemon answers which steps are left (hook-server.ts planleft).
export function asksPlanLeft(payload: unknown): boolean {
  try {
    if (payload === null || typeof payload !== 'object') return false;
    const p = payload as Record<string, unknown>;
    // A subagent's Stop is not the task's report (codex 评审).
    return p.stop_hook_active !== true && p.agent_id === undefined && typeof p.last_assistant_message === 'string' && reportEnd(p.last_assistant_message).done === true;
  } catch { return false; }
}

export function planLeftReason(left: unknown): string | undefined {
  if (!Array.isArray(left) || !left.length || left.some(n => !Number.isSafeInteger(n) || n < 1 || n > 99)) return undefined;
  const steps = left.join('、');
  return `回报写了「收工」，计划还有第 ${steps} 步没打勾。做完了的用 heya task plan --done ${left.join(',')} 补勾，${callName()}叫停或不用做了的用 heya task plan --drop <第几步> 标成不做，再原样结束；确实没做完的就把「收工」那行去掉，在回报里说明还差什么。`;
}
