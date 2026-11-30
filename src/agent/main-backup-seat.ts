// Which session runs on the owner's Claude account, and which of main's backups takes over while that account
// is out of order (④c1 replaced the one agent.fallbackSeat with main's ordered backups; ④c2,:
// only a private one takes over unasked, one billed by use is asked about first).
import type { Seat } from '../config/index.ts';
import type { AgentSession } from '../store/index.ts';
import { takesOverUnasked } from '../agents/main-backups.ts';
import { isTaskLogical } from './tasks.ts';
import type { ClaudeDeps } from './ingest.ts';
import type { AgentRouterDeps } from './router.ts';
import { meteredRefused, meteredConsented } from './main-takeover.ts';

type Deps = Pick<AgentRouterDeps, 'store' | 'seats' | 'seat' | 'accounts' | 'claudeApi' | 'disabledSeats' | 'mainBackups' | 'mainBackupMetered' | 'log'>;
// A seat on the owner's Claude account: Claude Code with no local model and no relay account.
const onClaudeAccount = (deps: Deps, seat: Seat | undefined): boolean =>
  !(deps.seats ? seat?.endpoint || deps.accounts?.[seat?.account ?? '']?.kind === 'api' : deps.claudeApi);

export function claudeDeps(deps: Deps): ClaudeDeps {
  return {
    account: (session: AgentSession) => session.kind === 'claude'
      && onClaudeAccount(deps, deps.seats?.[session.seat ?? (isTaskLogical(session.logical) ? '' : deps.seat ?? '')]),
    relay: (session: AgentSession) => !!deps.seats?.[session.seat ?? (isTaskLogical(session.logical) ? '' : deps.seat ?? '')]?.endpoint,
    // The first of main's backups that can take over: a Claude Code or Codex seat, not stopped, not this
    // session's own seat, not on the owner's Claude account (it fails the same way), and private.
    // One billed by use goes to the main session only, which asks the owner first (`metered`), unless the
    // owner already said yes in this fault; a no (or no answer) in this fault means 'spend nothing this time',
    // not 'keep Claude': main skips every one billed by use and takes the next free one.
    // A task never goes to one billed by use: nobody is asked for it.
    fallback: (session: AgentSession) => {
      if (deps.store.agentFallback(session.logical)) return undefined;
      const main = !isTaskLogical(session.logical), refused = main && meteredRefused(deps.store);
      for (const name of deps.mainBackups?.() ?? []) {
        const seat = deps.seats?.[name];
        if (!seat || (seat.adapter !== 'codex' && seat.adapter !== 'claude') || deps.disabledSeats?.().has(name) || session.seat === name
          || seat.adapter === 'claude' && onClaudeAccount(deps, seat)) continue;
        if (!takesOverUnasked(seat)) { deps.log(JSON.stringify({ event: 'claude', logical: session.logical, result: 'backup-skipped:not-private', seat: name })); continue; }
        const metered = deps.mainBackupMetered?.(name) === true;
        if (metered && (!main || refused)) continue;
        return { seat: name, kind: seat.adapter, model: seat.model ?? null, effort: seat.effort ?? null, label: seat.label,
          metered: metered && !meteredConsented(deps.store, name) };
      }
      return undefined;
    },
  };
}
