// What a stopped task's card can offer, from the router's deps ( ⑥c): kept out of router.ts, at its line limit.
import { taskLock } from '../store/index.ts';
import type { AgentRouterDeps } from './router.ts';
import { switchTaskSeat } from './tasks.ts';
import type { StopDeps, TaskStop } from './task-stop.ts';

type Deps = Pick<AgentRouterDeps, 'store' | 'now' | 'log' | 'seats' | 'accounts' | 'disabledSeats' | 'mainBackups' | 'mainBackupMetered' | 'seatLogin'>;

export function taskStopDeps(deps: Deps): StopDeps {
  const { store } = deps;
  return {
    store, now: deps.now, log: deps.log,
    // A locked task never changes model; the owner's own switch in Heya is refused the same way.
    canSwitch: task => !taskLock(store.db, task),
    // The first of main's backups billed by use that could lead this task: a Claude Code or Codex seat, not stopped,
    // not the seat that failed, and not on the same Claude subscription when that is what failed. The owner is asked
    // about it by name; the send itself still goes through the outbound checks (lock, privacy mask).
    meteredBackup: (t: TaskStop) => {
      for (const name of deps.mainBackups?.() ?? []) {
        const seat = deps.seats?.[name];
        if (!seat || (seat.adapter !== 'claude' && seat.adapter !== 'codex') || deps.disabledSeats?.().has(name) || name === t.seat) continue;
        if (deps.mainBackupMetered?.(name) !== true) continue;
        return { seat: name, label: seat.label };
      }
      return undefined;
    },
    sameProvider: (from, to) => sameProvider(from, to),
    sameProviderSeats: from => Object.keys(deps.seats ?? {}).filter(name => name !== from && sameProvider(from, name)),
    switchMetered: (task, seat) => {
      const result = switchTaskSeat(store, task, { seat }, deps.seats, deps.disabledSeats?.() ?? new Set(), false, true);
      return 'error' in result ? result.error : undefined;
    },
  };
  // Two seats on one provider's own sign-ins (no relay, no endpoint) on different logins: Codex with another
  // CODEX_HOME, or Claude Code with another account. A relay or a key billed by use is another provider; two catalog
  // accounts on one login (one names the credential, the other takes the default) are one 号, never held back (  //  ⑦). The login is the catalog's (account-identity.ts); a seat it cannot name goes by its credential's name.
  function sameProvider(from: string | null, to: string | null): boolean {
    const a = from ? deps.seats?.[from] : undefined, b = to ? deps.seats?.[to] : undefined;
    const keyed = (account: string | undefined) => !!account && deps.accounts?.[account]?.kind === 'api';
    if (!a || !b || a.adapter !== b.adapter || a.endpoint || b.endpoint || keyed(a.account) || keyed(b.account) || a.cost === 'free' || b.cost === 'free') return false;
    // Each seat's login from the pick the seat table says it is (`source`, aliases read through there and only there).
    const loginA = a.source ? deps.seatLogin?.(a.source) : undefined, loginB = b.source ? deps.seatLogin?.(b.source) : undefined;
    return loginA && loginB ? loginA !== loginB : (a.account ?? '') !== (b.account ?? '');
  }
}
