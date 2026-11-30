import { privateFiles } from '../platform/index.ts';
// The owner's seat switch (docs/design.md「座位开关」): a seat is off when aiw's
// local override (`aiwConfig`, normally ~/.config/aiw/seats.local.json) says
// `seats.<name>.disabled: true`. aiw then skips it, and heya leaves it out of its
// dispatch lists. Only that one key is read or written; everything else in the
// file, its layout included, stays as it was.
import { appendFileSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicWritePrivate } from '../store/atomic.ts';
import type { SeatTable } from '../config/index.ts';

// code: 'seat' (not in heya's table), 'seat-switch' (aiw does not list it), 'aiw-config' (file unreadable or unwritable).
export class AiwSeatsError extends Error {
  readonly code: 'seat' | 'seat-switch' | 'aiw-config';
  constructor(code: AiwSeatsError['code'], message: string) { super(message); this.code = code; }
}
export type AiwSeats = { disabled: Set<string>; listed: Set<string> };
export type SeatSwitchRow = { name: string; label: string; disabled: boolean; switchable: boolean };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function parse(text: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new AiwSeatsError('aiw-config', 'aiw 本地配置不是有效的 JSON'); }
  const root = object(value);
  if (!root) throw new AiwSeatsError('aiw-config', 'aiw 本地配置顶层不是对象');
  return root;
}
function entries(root: Record<string, unknown>): AiwSeats {
  const seats = object(root.seats) ?? {}, result: AiwSeats = { disabled: new Set(), listed: new Set() };
  for (const [name, seat] of Object.entries(seats)) {
    if (!object(seat)) continue;
    result.listed.add(name);
    if (object(seat)!.disabled === true) result.disabled.add(name);
  }
  return result;
}

// Throws on a missing or broken file; callers that only filter lists use aiwDisabled.
export function readAiwSeats(path: string): AiwSeats {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { throw new AiwSeatsError('aiw-config', '读不到 aiw 本地配置'); }
  return entries(parse(text));
}
// What is off now; nothing when not configured or unreadable (aiw itself refuses a broken file).
export function aiwDisabled(path: string | undefined): Set<string> {
  if (path === undefined) return new Set();
  try { return readAiwSeats(path).disabled; } catch { return new Set(); }
}

// Only seats in heya's table that aiw's local override already lists can be
// switched: a new entry there would be a seat aiw cannot run.
export function seatSwitchRows(seats: SeatTable, aiw: AiwSeats): SeatSwitchRow[] {
  return Object.entries(seats).map(([name, seat]) => ({ name, label: seat.label, disabled: aiw.disabled.has(name), switchable: aiw.listed.has(name) }));
}

// Spans of a JSON text that JSON.parse already accepted.
type Value = { start: number; end: number; members?: Member[] };
type Member = { key: string; keyStart: number; value: Value };
function scan(text: string): Value {
  let i = 0;
  const space = () => { while (/\s/.test(text[i] ?? '')) i++; };
  const string = () => { const start = i++; while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1; i++; return JSON.parse(text.slice(start, i)) as string; };
  const value = (): Value => {
    space();
    const start = i;
    if (text[i] === '{') {
      i++; space();
      const members: Member[] = [];
      while (text[i] !== '}') {
        const keyStart = i, key = string();
        space(); i++;
        members.push({ key, keyStart, value: value() });
        space();
        if (text[i] === ',') { i++; space(); }
      }
      return { start, end: ++i, members };
    }
    if (text[i] === '[') {
      i++; space();
      while (text[i] !== ']') { value(); space(); if (text[i] === ',') { i++; space(); } }
      return { start, end: ++i };
    }
    if (text[i] === '"') { string(); return { start, end: i }; }
    while (i < text.length && !/[\s,}\]]/.test(text[i]!)) i++;
    return { start, end: i };
  };
  return value();
}
const splice = (text: string, start: number, end: number, insert: string) => text.slice(0, start) + insert + text.slice(end);

// The file's text with seats.<name>.disabled set (true) or removed (false),
// keeping the rest of the text; undefined when nothing changes.
export function switchText(text: string, name: string, disabled: boolean): string | undefined {
  return seatKeyText(text, name, 'disabled', disabled ? true : undefined);
}

// The file's text with seats.<name>.<key> set to value, or removed for undefined.
export function seatKeyText(text: string, name: string, key: string, value: string | boolean | undefined): string | undefined {
  const root = parse(text), seat = object(object(root.seats)?.[name]);
  if (!seat) throw new AiwSeatsError('seat-switch', 'aiw 本地配置里没有这个座位');
  if (value === undefined ? !(key in seat) : seat[key] === value) return undefined;
  if (value === undefined) delete seat[key]; else seat[key] = value;
  const span = scan(text).members!.findLast(member => member.key === 'seats')!.value.members!.filter(member => member.key === name).at(-1)!.value;
  const members = span.members!, index = members.findLastIndex(member => member.key === key), json = JSON.stringify(value);
  let edited: string;
  if (value !== undefined && index >= 0) edited = splice(text, members[index]!.value.start, members[index]!.value.end, json);
  else if (value !== undefined && members.length) {
    // The same spacing as before the first member: its own line and indent, or a space.
    const gap = text.slice(span.start + 1, members[0]!.keyStart);
    edited = splice(text, members[0]!.keyStart, members[0]!.keyStart, `${JSON.stringify(key)}: ${json},${gap || ' '}`);
  } else if (value !== undefined) edited = splice(text, span.start, span.end, `{${JSON.stringify(key)}: ${json}}`);
  else if (members.length === 1) edited = splice(text, span.start, span.end, '{}');
  else if (index < members.length - 1) edited = splice(text, members[index]!.keyStart, members[index + 1]!.keyStart, '');
  else edited = splice(text, members[index - 1]!.value.end, members[index]!.value.end, '');
  // Duplicate keys or anything unexpected: no rewrite from the parsed value, which
  // would round numbers JavaScript cannot hold exactly elsewhere in the file.
  try { if (isDeepStrictEqual(JSON.parse(edited), root)) return edited; } catch { /* Refused below. */ }
  throw new AiwSeatsError('aiw-config', 'aiw 本地配置的写法没法只改这一处（比如有重复的键），没有改，请手动改');
}

// Writes through a symlink to its target (the override often lives in a private
// repository), atomically and with the target's mode. Returns whether it changed.
export function writeAiwSeat(path: string, name: string, disabled: boolean): boolean {
  return writeAiwSeatKeys(path, name, { disabled: disabled ? true : undefined });
}
export function writeAiwSeatKeys(path: string, name: string, values: Record<string, string | boolean | undefined>): boolean {
  let real: string, text: string, mode: number;
  try { real = realpathSync(path); text = readFileSync(real, 'utf8'); mode = statSync(real).mode & 0o777; }
  catch { throw new AiwSeatsError('aiw-config', '读不到 aiw 本地配置'); }
  let edited = text;
  for (const [key, value] of Object.entries(values)) edited = seatKeyText(edited, name, key, value) ?? edited;
  if (edited === text) return false;
  try { atomicWritePrivate(real, edited); privateFiles.protect(real, mode); }
  catch { throw new AiwSeatsError('aiw-config', '写不进 aiw 本地配置'); }
  return true;
}

export type SeatSwitchDeps = {
  seats: SeatTable; aiwConfig: string; home: string; now: number; by: 'cli' | 'app';
  // Tells a running main session at its next message (the seat_switch row).
  markSwitched(now: number): void;
};
// Both the terminal and the App switch through here; no approval, it is the
// owner's own setting, but every switch is logged to logs/seats.log.
export function switchSeat(name: string, disabled: boolean, deps: SeatSwitchDeps): { changed: boolean } {
  if (!Object.hasOwn(deps.seats, name)) throw new AiwSeatsError('seat', '没有这个座位');
  if (!readAiwSeats(deps.aiwConfig).listed.has(name)) throw new AiwSeatsError('seat-switch', '这个座位不归 aiw 派单，开关不了');
  const changed = writeAiwSeat(deps.aiwConfig, name, disabled);
  if (changed) deps.markSwitched(deps.now);
  seatsLog(deps.home, { at: new Date(deps.now).toISOString(), seat: name, disabled, changed, by: deps.by });
  return { changed };
}

// One line in logs/seats.log for each change the owner makes to a seat.
export function seatsLog(home: string, entry: Record<string, unknown>): void {
  const dir = join(home, 'logs');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, 'seats.log'), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch { /* The change itself is done; the daemon log has the App's line too. */ }
}
