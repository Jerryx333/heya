import type { DatabaseSync } from 'node:sqlite';
import type { Store } from './index.ts';

// The one screen action heya takes on a typed batch: when the
// text it typed is still sitting in the input box, it sends one Enter. The record is
// by batch, so a daemon restart never presses a second time, and only the marker or the matching paste line/character
// count or unambiguous visible prefix can stand for "this batch's words are in the box".
// It never changes a request: the marker-bearing UserPromptSubmit alone claims the turn.
export type PromptEnter = {
  batchId: string; marker: string; lines: number; pasteChars: number | null; pastePrefix: string | null; sessionRow: number; startGen: number;
  // 0: waiting for the early check or retrying with at as the last attempt time.
  // 1: early check complete; 2: final check complete.
  checks: number;
  pressed: number; createdAt: number; at: number;
};

export function ensurePromptEnterTables(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_prompt_enters (
    batchId TEXT PRIMARY KEY, marker TEXT NOT NULL, lines INTEGER NOT NULL,
    sessionRow INTEGER NOT NULL, startGen INTEGER NOT NULL,
    checks INTEGER NOT NULL DEFAULT 0, pressed INTEGER NOT NULL DEFAULT 0,
    createdAt INTEGER NOT NULL, at INTEGER NOT NULL, pasteChars INTEGER, pastePrefix TEXT)`);
  const columns = db.prepare('PRAGMA table_info(agent_prompt_enters)').all();
  if (!columns.some(column => column.name === 'pastePrefix'))
    db.exec('ALTER TABLE agent_prompt_enters ADD COLUMN pastePrefix TEXT');
  if (!columns.some(column => column.name === 'pasteChars'))
    db.exec('ALTER TABLE agent_prompt_enters ADD COLUMN pasteChars INTEGER');
}

// Before anything is typed: the marker that will be appended, how many lines the very
// text has, and the session row/generation it was typed into — the only screen the words
// can be on. A row already there (the same batch typed again) keeps its first record.
export function recordPromptEnter(store: Store, batchId: string, marker: string, lines: number,
  sessionRow: number, startGen: number, now = Date.now(), pasteChars: number | null = null, pastePrefix: string | null = null): void {
  store.prepare(`INSERT OR IGNORE INTO agent_prompt_enters(batchId,marker,lines,sessionRow,startGen,checks,pressed,createdAt,at,pasteChars,pastePrefix)
    VALUES (?,?,?,?,?,0,0,?,?,?,?)`).run(batchId, marker, lines, sessionRow, startGen, now, now, pasteChars, pastePrefix);
}

export function promptEnter(store: Store, batchId: string): PromptEnter | undefined {
  return store.prepare('SELECT * FROM agent_prompt_enters WHERE batchId=?').get(batchId) as PromptEnter | undefined;
}

// The check and the press only ever move forward: a late write from a race cannot undo
// either, so one batch is never pressed twice.
export function markPromptEnter(store: Store, batchId: string, checks: number, pressed: boolean, now = Date.now()): void {
  store.prepare('UPDATE agent_prompt_enters SET checks=MAX(checks,?),pressed=MAX(pressed,?),at=? WHERE batchId=?')
    .run(checks, pressed ? 1 : 0, now, batchId);
}

export function matchesPromptEnterPrefix(store: Store, note: PromptEnter, visible: string): boolean {
  return !!note.pastePrefix && note.pastePrefix.startsWith(visible) &&
    !store.prepare(`SELECT 1 FROM agent_prompt_enters WHERE sessionRow = ? AND startGen = ?
      AND batchId <> ? AND substr(pastePrefix, 1, length(?)) = ? LIMIT 1`)
      .get(note.sessionRow, note.startGen, note.batchId, visible, visible);
}
