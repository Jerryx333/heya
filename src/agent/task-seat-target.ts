import type { Seat, SeatTable } from '../config/index.ts';
import type { AgentTask, Store } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import { seatAdmission } from '../team/context.ts';
import type { AdmissionCode } from '../team/admission.ts';

type LeadSeat = Seat & { adapter: 'claude' | 'codex' | 'agy' | 'native-api' };
type Refusal = { error: 'seat' | 'seat-lead' | 'machine-account' | 'seat-disabled'; reason: AdmissionCode | 'cannot-lead' | 'native-peer' | 'native-lock' };
// Reopen and an explicit switch have identical target eligibility. Task status is the caller's gate.
export function taskSeatTarget(store: Store, task: AgentTask, name: string, seats: SeatTable | undefined,
  disabled: ReadonlySet<string>): { seat: LeadSeat } | Refusal {
  const seat = seats && Object.hasOwn(seats, name) ? seats[name] : undefined;
  if (!seat) return { error: 'seat', reason: 'missing' };
  if (seat.adapter !== 'claude' && seat.adapter !== 'codex' && seat.adapter !== 'agy' && seat.adapter !== 'native-api') return { error: 'seat-lead', reason: 'cannot-lead' };
  if ((seat.adapter === 'native-api' || seat.adapter === 'agy') && task.via === 'peer') return { error: 'machine-account', reason: 'native-peer' };
  const lock = taskLock(store.db, task.id);
  if (seat.adapter === 'native-api' && lock) return { error: 'seat-disabled', reason: 'native-lock' };
  // Shared accounts remain allowed; the existing admission and lock checks are unchanged.
  const admission = seatAdmission(store, seats, disabled, name, lock);
  if (!admission.ok) return { error: 'seat-disabled', reason: admission.code };
  return { seat: seat as LeadSeat };
}
