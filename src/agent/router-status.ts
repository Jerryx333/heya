import { lang, say } from '../l10n/index.ts';
import { HANDOFF_OUTLET, DEFAULT_ROTATE, type RotateConfig } from './rotation.ts';
import { isTaskLogical } from './tasks.ts';
import type { AgentSession } from '../store/agent-sessions.ts';
import type { StatusData } from './status-data.ts';
import type { AgentRouterDeps } from './router.ts';

// /status and its data, split out of router.ts ( keeps that file shrinking).
const time = (ms: number | null) => ms === null ? '—'
  : new Date(ms).toLocaleString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

function currentSeat(deps: AgentRouterDeps, session: AgentSession | undefined) {
  const name = session?.seat ?? deps.seat;
  return session && !isTaskLogical(session.logical) && name ? deps.seats?.[name] : undefined;
}

function rotateConfig(deps: AgentRouterDeps, session: AgentSession | undefined): RotateConfig {
  const rotate = deps.rotate ?? DEFAULT_ROTATE;
  const windowTokens = currentSeat(deps, session)?.contextWindow;
  return windowTokens === undefined ? rotate : { ...rotate, windowTokens };
}

export function routerStatusData(deps: AgentRouterDeps, format = time): StatusData {
  const { store, now } = deps;
  const session = store.currentAgentSession('main');
  const rotate = rotateConfig(deps, session);
  const seat = currentSeat(deps, session);
  const seatName = session?.seat ?? deps.seat;
  const counts = store.agentPendingCounts(now());
  const inFlight = store.inFlightAgentRequests('main').filter(request => request.destination !== HANDOFF_OUTLET).length;
  const tasks = store.openAgentTasks();
  const model = session?.model ?? (seat ? seat.model : deps.model) ?? null;
  const effort = session?.effort ?? (seat ? seat.effort : deps.effort) ?? null;
  return {
    session: session ? {
      seat: seat && seatName ? { name: seatName, label: seat.label } : null,
      kind: session.kind, model, effort, modelIsDefault: model === null, effortIsDefault: effort === null,
      contextTokens: session.contextTokens, windowTokens: rotate.windowTokens, contextRatio: rotate.contextRatio,
      status: session.status === 'active' ? 'active' : 'starting', createdAt: session.createdAt,
      lastTurnAt: session.lastTurnAt, pendingAction: session.pendingAction,
    } : null,
    turn: { inFlight, ...counts },
    tasks: { running: tasks.filter(task => task.status === 'running').length,
      idle: tasks.filter(task => task.status === 'idle').length, total: tasks.length },
  };
}

export function routerStatusText(deps: AgentRouterDeps, format = time): string {
  const { store } = deps;
  const data = routerStatusData(deps, format), { session, turn, tasks } = data;
  const lines = [say().noticeStatusHeading];
  if (!session) lines.push(say().noticeStatusNoSession);
  else {
    lines.push(say().noticeStatusSeat(session.seat));
    const fallback = say().noticeStatusDefault(session.kind === 'codex' ? 'codex' : session.kind === 'agy' ? 'Antigravity' : 'Claude');
    lines.push(say().noticeStatusModel(session.model ?? fallback, session.kind, session.effort ?? fallback));
    lines.push(say().noticeStatusContext(session.contextTokens, session.windowTokens, session.contextRatio));
    lines.push(say().noticeStatusSession(session.status === 'active', format(session.createdAt), format(session.lastTurnAt)));
    if (session.pendingAction) lines.push(say().noticeStatusPending(session.pendingAction));
  }
  lines.push(say().noticeStatusTurn(turn.inFlight, turn.queued, !!(turn.queued && store.agentQueueHeld('main')), turn.approvals, turn.questions));
  // Only when there is something to show, like the task line below.
  const schedules = store.activeAgentScheduleCount();
  const missed = store.agentSchedules().some(row => row.missedAt !== null && row.missedAt >= deps.now() - 86_400_000);
  if (schedules || missed) lines.push(say().noticeStatusSchedules(schedules, missed));
  if (tasks.total) lines.push(say().noticeStatusTasks(tasks.running, tasks.idle));
  return lines.join('\n');
}
