import { readAiwTable } from '../agent/aiw-config.ts';
import { allowSeats, type TaskAllow } from '../agent/tasks.ts';
import type { SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { aiwConfigPath, dispatchRoster, seatAdmission } from './context.ts';
import { workCapability } from './work-capabilities.ts';

export function verifiedPromptAllow(store: Store, allow: TaskAllow, seats?: SeatTable, disabled: ReadonlySet<string> = new Set()): TaskAllow {
  const empty = { write: null, review: null, draft: null };
  const path = aiwConfigPath(store);
  if (!path) return empty;
  let rows;
  try { rows = readAiwTable(path).seats; } catch { return empty; }
  const roster = dispatchRoster(store, seats, disabled, rows);
  const keep = (lane: keyof TaskAllow, need: string | undefined, readonly: boolean) => allowSeats(allow[lane]).filter(name => {
    const model = roster.models.find(seat => !seat.compatibilityOnly && (seat.seat === name || seat.dispatchNames?.[lane] === name))
      ?? roster.models.find(seat => seat.seat === name || seat.dispatchNames?.[lane] === name);
    if (!model || model.paused || model.state === 'paused' || model.dispatchable === false
      || model.dispatchNames && model.dispatchNames[lane] !== name || disabled.has(name)) return false;
    if (!Object.hasOwn(rows, name)) return false;
    const row = rows[name]!;
    return !row.disabled && !row.disabled_by_user
      && seatAdmission(store, seats, disabled, name, undefined, true, rows).ok
      && (need === undefined || workCapability(model, row, need, readonly));
  }).join('+') || null;
  // Same needs as `heya task pick`: writing needs write; review and drafting ask nothing more (pick --review has need []).
  return { write: keep('write', 'write', false), review: keep('review', undefined, true), draft: keep('draft', undefined, true) };
}
