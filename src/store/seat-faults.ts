// 供应商列表按号的「上次使用时发现」(需求屏 3、6; 老板经  定): the last fault heya met on a seat — a lost
// sign-in, a used-up quota, anything else (provider-fault.ts) — until the 号 answers a turn again or 24 hours pass.
// Two metadata rows a seat: `seat-fault:<seat>` the last fault, `seat-answer:<seat>` when it last answered. Both are
// put on the seat the turn really ran on: the one its session ran when the turn's requests went in (`turnSeat`, set
// by the trigger below), never the session's seat now — a task moved to another seat has its row changed in place
// while the turn before still runs on the old one. A turn with none known notes nothing.
// The App's list folds a 号's seats together and drops a fault older than any of its seats' last answer
// (agents/provider-accounts.ts entryFaults). What is written here only feeds that list: a write that fails is logged
// and taken back on its own (a savepoint), never stopping what called it (a task's stop, a turn's close).
import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './index.ts';

export type SeatFaultKind = 'auth' | 'quota' | 'other';
export type SeatFault = { kind: SeatFaultKind; at: number };
const FAULT = 'seat-fault:', ANSWER = 'seat-answer:';
export const SEAT_FAULT_MS = 24 * 3_600_000;

// A request's `turnSeat`: its session's seat as the request went in (its sessionRow set); none while that session
// waits to restart (a change of seat, a lost sign-in): what it runs then is not what its row says. Store's migrations.
export function ensureTurnSeats(db: DatabaseSync): void {
  if (!db.prepare('PRAGMA table_info(agent_requests)').all().some(row => row.name === 'turnSeat')) db.exec('ALTER TABLE agent_requests ADD COLUMN turnSeat TEXT');
  db.exec(`CREATE TRIGGER IF NOT EXISTS agent_requests_turn_seat AFTER UPDATE OF sessionRow ON agent_requests
    WHEN NEW.sessionRow IS NOT OLD.sessionRow BEGIN
      UPDATE agent_requests SET turnSeat=(SELECT seat FROM agent_sessions WHERE id=NEW.sessionRow AND pendingAction IS NULL) WHERE requestId=NEW.requestId;
    END`);
}

function aside(store: Store, what: string, write: () => void): void {
  try {
    store.db.exec('SAVEPOINT seat_fault');
  } catch (error) {
    console.error(`seat-fault: ${what} not noted (${error instanceof Error ? error.message : 'error'})`);
    return;
  }
  try {
    write();
    store.db.exec('RELEASE seat_fault');
  } catch (error) {
    store.db.exec('ROLLBACK TO seat_fault');
    store.db.exec('RELEASE seat_fault');
    console.error(`seat-fault: ${what} not noted (${error instanceof Error ? error.message : 'error'})`);
  }
}

// The seat a turn ran on: its requests' turnSeat; null when none is known (nothing is noted then).
export function turnSeat(store: Store, requestIds: readonly string[]): string | null {
  if (!requestIds.length) return null;
  const row = store.prepare(`SELECT turnSeat FROM agent_requests WHERE requestId IN (${requestIds.map(() => '?').join(',')}) AND turnSeat IS NOT NULL LIMIT 1`).get(...requestIds);
  return typeof row?.turnSeat === 'string' ? row.turnSeat : null;
}

// The turn of these requests met a fault.
export function recordTurnFault(store: Store, requestIds: readonly string[], kind: SeatFaultKind, now: number): void {
  const seat = turnSeat(store, requestIds);
  if (seat) aside(store, 'fault', () => store.metadata(FAULT + seat, { kind, at: now }));
}

// The turn of these requests was truly answered (not one interrupted, nor a late reply to one): its seat answered
// now, and whatever it met before is over.
export function noteTurnAnswer(store: Store, requestIds: readonly string[], now: number): void {
  const seat = turnSeat(store, requestIds);
  if (!seat) return;
  aside(store, 'answer', () => {
    store.metadata(ANSWER + seat, now);
    store.prepare('DELETE FROM metadata WHERE key=?').run(FAULT + seat);
  });
}

// Drops rows read as stale, each only while it still holds the value read: a new one written since stays.
export function dropSeatRows(store: Store, rows: readonly [key: string, value: string][]): void {
  if (rows.length) aside(store, 'cleanup', () => { for (const [key, value] of rows) store.prepare('DELETE FROM metadata WHERE key=? AND value=?').run(key, value); });
}

// Reads one kind of row, dropping on the way  those 24 hours old or older, and those of a seat the
// seat table no longer has (`known`; not given: none dropped for that).
function rows(store: Store, prefix: string, now: number, known: ReadonlySet<string> | undefined, at: (value: unknown) => number | undefined): Map<string, unknown> {
  const out = new Map<string, unknown>(), gone: [string, string][] = [];
  for (const row of store.prepare('SELECT key,value FROM metadata WHERE substr(key,1,?)=?').all(prefix.length, prefix)) {
    const seat = String(row.key).slice(prefix.length);
    let value: unknown;
    try { value = JSON.parse(String(row.value)); } catch { gone.push([String(row.key), String(row.value)]); continue; }
    const when = at(value);
    if (when === undefined || now - when >= SEAT_FAULT_MS || (known && !known.has(seat))) { gone.push([String(row.key), String(row.value)]); continue; }
    if (when <= now) out.set(seat, value);
  }
  dropSeatRows(store, gone);
  return out;
}

// Seat → when it last answered a turn, the last 24 hours.
export function seatAnswers(store: Store, now: number, known?: ReadonlySet<string>): Map<string, number> {
  return rows(store, ANSWER, now, known, value => typeof value === 'number' ? value : undefined) as Map<string, number>;
}

// Seat → its fault, the last 24 hours only.
export function seatFaults(store: Store, now: number, known?: ReadonlySet<string>): Map<string, SeatFault> {
  const faults = new Map<string, SeatFault>();
  const read = rows(store, FAULT, now, known, value => {
    const fault = value as Partial<SeatFault> | null;
    return fault && ['auth', 'quota', 'other'].includes(String(fault.kind)) && typeof fault.at === 'number' ? fault.at : undefined;
  });
  for (const [seat, value] of read) faults.set(seat, { kind: (value as SeatFault).kind, at: (value as SeatFault).at });
  return faults;
}
