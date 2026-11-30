import { isWindows } from '../platform/index.ts';
import { say } from '../l10n/index.ts';
import { finishAgentPrompt } from '../store/agent-sessions.ts';
import { claudeTurnFinished, emptyClaudeComposer } from './input-box.ts';
import type { AgentRouterDeps } from './router.ts';
import { RESTART_DROPPED, type StuckRestarts } from './stuck-restart.ts';
import { createHash } from 'node:crypto';
import { accountAgent, accountApi, accountEnv, type Account, type AccountTable } from '../config/accounts.ts';
import type { AgentConfig, SeatTable } from '../config/index.ts';
import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import { isTaskLogical } from './tasks.ts';
import { claudeApiSettings, codexApiConfig } from './api.ts';

export function startOptions(session: AgentSession, config: AgentConfig, seats?: SeatTable) {
  const name = session.seat ?? (isTaskLogical(session.logical) ? undefined : config.seat);
  const seat = name ? seats?.[name] : undefined;
  const model = session.model ?? (seat ? seat.model : session.kind === config.kind ? config.model : undefined);
  const effort = (session.effort ?? (seat ? seat.effort : config.effort)) as AgentConfig['effort'];
  return { seat, model, effort };
}

export function mainLaunchFingerprint(session: AgentSession, config: AgentConfig, seats: SeatTable | undefined, account: Account | undefined, repoRoot: string) {
  if (session.logical !== 'main' || (session.kind !== 'codex' && session.kind !== 'claude')) return;
  const { seat, model, effort } = startOptions(session, config, seats);
  const accountName = seats ? seat?.account : config.account;
  const api = accountApi(account);
  const provider = api && (session.kind === 'codex' ? codexApiConfig(api, repoRoot, model) : claudeApiSettings(api, session.model ?? config.model));
  return createHash('sha256').update(JSON.stringify([session.kind, model, effort, accountName, account?.kind,
    accountEnv(account), provider, seat?.endpoint?.localPort, seat?.contextWindow])).digest('hex');
}

export function launchAccount(session: AgentSession, config: AgentConfig, seats?: SeatTable, accounts?: AccountTable) {
  const name = seats ? startOptions(session, config, seats).seat?.account : config.account;
  const account = name ? accounts?.[name] : undefined;
  return account && accountAgent(account) === session.kind ? account : undefined;
}

export function recordLaunch(store: Store, id: number, gen: number, fingerprint: string | undefined): void {
  if (fingerprint) store.prepare('UPDATE agent_sessions SET launchFingerprint=? WHERE id=? AND startGen=?').run(fingerprint, id, gen);
}


// Configuration-triggered restarts use the same retry handling as explicit restarts.
export async function restartMainLaunch(deps: Pick<AgentRouterDeps, 'windows' | 'store' | 'herdr' | 'sessions' | 'now'>,
  session: AgentSession, stuck: StuckRestarts, actions: {
    ingest(): void; notice(key: string, text: string): void; wake(at: number): void; event(result: string): void;
  }): Promise<boolean> {
  const { herdr, sessions, store, now } = deps;
  const changed = !session.pendingAction && sessions.launchChanged?.(session);
  if ((!changed && session.pendingAction !== 'restart') || !sessions.restart) return true;
  const agent = await herdr.getAgent(session.agentName);
  if (changed && !agent && (!session.paneId || !await herdr.paneTerminal?.(session.paneId))) return true;
  const status = agent?.agent_status;
  if (changed && (deps.windows ?? isWindows) && session.kind === 'claude') {
    if (status !== 'idle' && status !== 'done' && status !== 'unknown') return false;
    const ready = () => {
      actions.ingest();
      const current = store.currentAgentSession('main');
      return current?.id === session.id && current.startGen === session.startGen && current.status === 'active'
        && current.workspaceId === session.workspaceId && current.terminalId === session.terminalId
        && !current.pendingAction && claudeTurnFinished(current)
        && store.inFlightAgentRequests('main').length === 0 && !store.hasPendingAgentDecisions(now(), 'main');
    };
    if (!ready() || !herdr.readAgent || !emptyClaudeComposer(await herdr.readAgent(session.agentName, 40).catch(() => '')) || !ready()) return false;
  } else if (agent && status !== 'idle' && status !== 'done') return !changed;
  const tried = await stuck.restart(store, sessions, session, now());
  if (typeof tried === 'number') { actions.wake(tried); return false; }
  if (tried !== 'restarted') actions.notice(`restart-failed:${session.id}`, tried === 'dropped' ? RESTART_DROPPED() : say().noticeRestartUnavailable);
  actions.event(tried);
  return !changed;
}

export function finishWindowsClaudeTurn(deps: Pick<AgentRouterDeps, 'windows' | 'store' | 'now'>, request: AgentRequest): void {
  if (!(deps.windows ?? isWindows) || request.logical !== 'main') return;
  const session = deps.store.currentAgentSession('main');
  if (session?.kind === 'claude' && session.id === request.sessionRow)
    finishAgentPrompt(deps.store, session.id, session.startGen, request.promptId, deps.now());
}
