import { parsePickKey, pickKey } from '../agents/catalog.ts';
import { catalogConfigured } from '../agents/catalog-roles.ts';
import { resolveName } from '../agents/aliases.ts';
import { writeActiveTeam } from '../agents/active-page.ts';
import { dirname } from 'node:path';
import { readConfig } from '../config/index.ts';
import { say } from '../l10n/index.ts';
import { SEAT_NAME, type SeatTable } from '../config/index.ts';
import type { AgentSession, Store } from '../store/index.ts';
import { seatAdmission } from '../team/context.ts';
import { admissionWords } from '../team/admission.ts';

// The command and Heya's “用作聊天” use this same change, before any handoff begins.
export function chatSeatCommand(store: Store, seats: SeatTable | undefined, configured: string | undefined, session: AgentSession | undefined,
  argument: string, disabled: ReadonlySet<string>, fallbackBusy: string): string {
  if (!seats) return say().noticeSeatsMissing;
  const current = session?.seat ?? configured, display = (key: string) => `${seats[key]!.label}（${key}）`;
  if (!argument) return [say().noticeSeatCurrent(current && seats[current] ? display(current) : undefined),
    ...Object.entries(seats).filter(([, seat]) => seat.canMain).map(([key]) => say().noticeSeatAvailability(display(key), seatAdmission(store, seats, disabled, key).ok))].join('\n');
  let target = parsePickKey(argument) ? argument : argument.toLowerCase();
  const resolved = resolveName(store, target, 'main'); if (resolved) target = pickKey(resolved.pick);
  if (!SEAT_NAME.test(target) && !parsePickKey(target)) return say().noticeSeatInvalid;
  const seat = seats[target];
  if (!seat) return say().noticeSeatMissing(target);
  if (!seat.canMain) return say().noticeSeatNoMain(target, seat.adapter === 'aiw');
  const admission = seatAdmission(store, seats, disabled, target);
  if (!admission.ok) return say().noticeSeatRefused(target, admissionWords(admission.code));
  if (target === current) return say().noticeSeatAlready(display(target));
  if (!session || session.pendingAction === 'fallback') return session ? fallbackBusy : say().noticeNoSession;
  // A config before the cutover has no catalog to write; its seat roles stop living in old tables.
  if (catalogConfigured(store.db)) {
    const rev = String(store.prepare("SELECT value FROM agent_choice WHERE key='rev'").get()?.value ?? 0);
    writeActiveTeam(store, readConfig(dirname(store.attachmentsDir)), { rev, main: parsePickKey(target) });
  }
  store.setAgentSessionOptions(session.id, { pendingSeat: target, pendingAction: 'new' });
  return say().noticeSeatPending(display(target));
}
