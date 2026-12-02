import { refreshReviewFlags } from './autopilot-dispatch.ts';
import { gitCommand } from './git-command-guard.ts';
import { isMergeSubmit } from '../merge/identity.ts';
import { reportPlan, taskPlanState } from '../store/task-plans.ts';
import { gitPushDisposition, privateBranchTarget, verifiedRepositoryCommand, verifyPrivateBranch, type RepositoryRead } from './repository-guard.ts';
import { githubMergeCommand } from './github-write-guard.ts';
import { classifyCall, invocations } from './shadow-act.ts';
import { matchGuard, canonicalJson, simpleCommands, singleCommand, type GuardFile } from './guard.ts';
import { autopilotGrant, autopilotHardStop, type GrantInput } from './autopilot-policy.ts';
import { approveAutopilotDrops, autopilotOn, autopilotEvents, autopilotGrants, setAutopilot } from '../store/autopilot.ts';
import { taskLock } from '../store/task-locks.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';
import { taskStartArgs } from './task-start-args.ts';
import { requestProvenance, type Store, type AgentSession } from '../store/index.ts';

export async function autopilotCall(guard: GuardFile, tool: string, input: Record<string, unknown>, cwd: string, aiwWrite = false, gitSshOverride = false, readRepository?: RepositoryRead) {
  let otherMerge = false;
  const shadow = classifyCall(tool, input, { cwd, versionAction: (act, argv) => {
    if (act === 'merge' && !isMergeSubmit(argv)) otherMerge = true;
  } });
  // A wrapped heya merge gets its card at the CLI. Keep the guard for other merge actions.
  const acts = shadow.acts.filter(act => act !== 'merge' || otherMerge);
  const command = tool === 'Bash' && typeof input.command === 'string' ? input.command : undefined;
  const argv = command ? singleCommand(command) : undefined;
  const branch = argv && command?.trim().split(/[ \t]+/).join(' ') === argv.join(' ') && privateBranchTarget(argv) ? argv : undefined;
  let commands: readonly string[][] = [];
  try { if (command) commands = invocations(command).texts; } catch { /* The guard marks unparseable commands. */ }
  if (!branch && commands.some(githubMergeCommand)) acts.push('merge');
  let newPush: string | undefined;
  for (const words of commands) {
    if (gitCommand(words)?.sub !== 'push') continue;
    const disposition = await gitPushDisposition(words, cwd,
      !gitSshOverride && !!argv && command?.trim().split(/[ \t]+/).join(' ') === argv.join(' '), readRepository);
    if (disposition === 'approval') { acts.push('merge'); break; }
    if (disposition === 'new') newPush = command;
  }
  if (commands.some(words => words[0] === 'git' && words.includes('push')
    && words.some(word => word === '--delete' || word === '-d' || word === '--mirror' || word.startsWith(':')))) acts.push('delete');
  const rules = [...new Set(guard.rules.flatMap(rule => {
    const hit = matchGuard({ ...guard, rules: [rule] }, tool, input);
    return hit ? [hit.id] : [];
  }))];
  if (aiwWrite) rules.push('aiw-state-write');
  return {
    acts, rules, branch, newPush, hard: autopilotHardStop(acts, rules),
    compound: tool === 'Bash' && !argv,
  };
}

export function autopilotStartCommand(tool: string, command: unknown, cwd: string): Record<string, unknown> | undefined {
  const args = tool === 'Bash' && typeof command === 'string' ? singleCommand(command) : undefined;
  if (args?.slice(0, 3).join(' ') !== 'heya task start') return;
  if (typeof command !== 'string' || simpleCommands(command)[0]?.slice(0, 3).join(' ') !== 'heya task start') return;
  const start = taskStartArgs(args.slice(3), cwd);
  return start?.autopilot === true ? start : undefined;
}

export class AutopilotStartPermits {
  private readonly permits = new Map<number, { start: string; turn: string; expires: number }>();

  grant(session: AgentSession, start: Record<string, unknown>, turn: string, now: number): void {
    this.permits.set(session.id, { start: canonicalJson(start), turn, expires: now + 60_000 });
  }

  consume(session: AgentSession, start: Record<string, unknown>, turn: string, now: number): boolean {
    const permit = this.permits.get(session.id);
    this.permits.delete(session.id);
    return !!permit && permit.expires > now && permit.turn === turn && permit.start === canonicalJson(start);
  }
}

export function ownerTaskStartWords(store: Store): string | undefined {
  const request = store.inFlightAgentRequests('main').at(-1);
  if (!request || requestProvenance(request)?.kind !== 'owner'
    || store.prepare('SELECT 1 FROM task_handoffs WHERE requestId=?').get(request.requestId)) return;
  return store.ownerRequestText(request).trim() || undefined;
}

export function ownerAskedForAutopilot(store: Store, start: Record<string, unknown>, cwd: string): boolean {
  const words = ownerTaskStartWords(store);
  const ownerStart = autopilotStartCommand('Bash', words, cwd);
  return !!ownerStart && canonicalJson(ownerStart) === canonicalJson(start);
}

export function autopilotTaskOperation(store: Store, session: AgentSession, payload: Record<string, unknown>, now: number, log: (line: string) => void) {
  const id = isTaskLogical(session.logical) ? taskIdOf(session.logical) : payload.id;
  if (typeof id !== 'number' || !store.agentTask(id) || (session.logical === 'main' && taskLock(store.db, id))) return { ok: false, error: 'id' };
  if (payload.mode === 'log') return { ok: true, enabled: autopilotOn(store.db, id), events: autopilotEvents(store.db, id), grants: autopilotGrants(store.db, id) };
  if (payload.mode !== 'off' || typeof payload.reason !== 'string' || !payload.reason.trim()) return { ok: false, error: 'autopilot-owner' };
  setAutopilot(store.db, id, false, 'task', now, payload.reason);
  refreshReviewFlags({ store, log });
  return { ok: true, id, enabled: false };
}

export const closeSuperseded = (id: number) => `任务 #${id} 在申请关闭之后又收到了新消息，这次关闭作废，任务还开着；等它回报完再看要不要关，要关就重新申请。`;

export async function autopilotPrivateBranch(call: Awaited<ReturnType<typeof autopilotCall>>, cwd: string, eligible: boolean, login?: string, verifyRepository = verifiedRepositoryCommand) {
  if (!eligible || call.hard) return false;
  if (call.newPush) return verifyRepository(call.newPush, cwd, login);
  return !!call.branch && await verifyPrivateBranch(call.branch, cwd, login);
}

export function activeAutopilotGrant(store: Store, taskId: number, signal: AbortSignal, call: Awaited<ReturnType<typeof autopilotCall>>,
  review: GrantInput['review'] | undefined, reviewPassed: boolean, personal: boolean, locked: boolean, highOrders: number, privateRepo: boolean) {
  if (signal.aborted || !autopilotOn(store.db, taskId)) return;
  const rules = reviewPassed ? [...call.rules, 'browser-read'] : call.rules;
  const result = autopilotGrant({ ...call, rules, personal, locked, highOrders, review: review || false,
    reviewFailed: !!review && !reviewPassed, privateRepo });
  if (result.grant) return result;
}

export function recordOwnerPlanDrops(store: Store, session: AgentSession, id: number, payload: Record<string, unknown>, before: ReturnType<typeof taskPlanState>): void {
  if (!before || payload.drop !== true || !autopilotOn(store.db, id)) return;
  const request = store.inFlightAgentRequests(session.logical).at(-1);
  if (!request || !(request.origin === 'owner' || requestProvenance(request)?.kind === 'owner')) return;
  const match = /^heya task plan --drop ((?:[1-9]\d* ?)+)$/.exec(store.ownerRequestText(request).trim());
  if (!match) return;
  const authorized = new Set(match[1].trim().split(/ +/).map(Number));
  const steps = taskPlanState(store.db, id)?.steps ?? [];
  const newlyDropped = steps.flatMap((step, index) => step.dropped && !before.steps[index]?.dropped && authorized.has(index + 1) ? [index + 1] : []);
  approveAutopilotDrops(store.db, id, before.reportedAt, newlyDropped);
}

export function reportAutopilotPlan(store: Store, session: AgentSession, payload: Record<string, unknown>, now: number) {
  const id = taskIdOf(session.logical);
  const before = payload.drop === true && autopilotOn(store.db, id) ? taskPlanState(store.db, id) : undefined;
  const result = reportPlan(store.db, id, payload, now, session);
  if (result.ok && before) recordOwnerPlanDrops(store, session, id, payload, before);
  return result;
}
