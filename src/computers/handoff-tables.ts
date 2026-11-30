import { addColumn } from '../store/columns.ts';
import type { Store } from '../store/index.ts';

// The handoff's own tables, made on first use (handoff.ts keeps them out of its line count).
export function handoffTables(store: Store): void {
  store.db.exec(`CREATE TABLE IF NOT EXISTS computer_away (task INTEGER PRIMARY KEY, peer TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, remote INTEGER, refused TEXT, at INTEGER NOT NULL, stateSeq INTEGER NOT NULL DEFAULT 0, selection TEXT, prev_selection TEXT);
    CREATE TABLE IF NOT EXISTS computer_hosted (task INTEGER PRIMARY KEY, origin TEXT NOT NULL, originTask INTEGER NOT NULL, epoch INTEGER NOT NULL, sent TEXT, at INTEGER NOT NULL, stateSeq INTEGER NOT NULL DEFAULT 0, policy TEXT, UNIQUE(origin, originTask));
    CREATE TABLE IF NOT EXISTS computer_actions (seq INTEGER PRIMARY KEY AUTOINCREMENT, task INTEGER NOT NULL, action TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS computer_retired (task INTEGER PRIMARY KEY, origin TEXT NOT NULL, originTask INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS computer_barriers (origin TEXT NOT NULL, originTask INTEGER NOT NULL, epoch INTEGER NOT NULL, PRIMARY KEY(origin, originTask));
    CREATE TABLE IF NOT EXISTS computer_asks (approval TEXT PRIMARY KEY, peer TEXT NOT NULL, remote TEXT NOT NULL, task INTEGER NOT NULL, answered INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS computer_asks_task ON computer_asks(task, approval);
    CREATE TABLE IF NOT EXISTS computer_asked (approval TEXT PRIMARY KEY, task INTEGER NOT NULL, at INTEGER NOT NULL, ended INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS computer_heard (task INTEGER NOT NULL, ref TEXT NOT NULL, request TEXT NOT NULL, PRIMARY KEY(task, ref));
    CREATE TABLE IF NOT EXISTS computer_done (task INTEGER NOT NULL, ref TEXT NOT NULL, PRIMARY KEY(task, ref));`);
  if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_actions') WHERE name='requestId'").get())
    addColumn(store.db, 'ALTER TABLE computer_actions ADD COLUMN requestId TEXT');
  if (!store.prepare("SELECT 1 FROM pragma_table_info('computer_actions') WHERE name='safeguardSource'").get())
    addColumn(store.db, 'ALTER TABLE computer_actions ADD COLUMN safeguardSource TEXT');
  // A database from before the rules came along (3c725406).
  if (!(store.prepare("SELECT 1 FROM pragma_table_info('computer_hosted') WHERE name='policy'").get())) store.db.exec('ALTER TABLE computer_hosted ADD COLUMN policy TEXT');
  // When it left this computer, kept over moves from one other computer to the next (move.ts resumePrompt).
  if (!(store.prepare("SELECT 1 FROM pragma_table_info('computer_away') WHERE name='since'").get())) store.db.exec('ALTER TABLE computer_away ADD COLUMN since INTEGER');
  if (!(store.prepare("SELECT 1 FROM pragma_table_info('computer_hosted') WHERE name='selection'").get())) store.db.exec('ALTER TABLE computer_hosted ADD COLUMN selection TEXT');
  // The selection the stand-in's computer was last told to run, and the one before it: a refusal
  // from a computer too old to say what it runs falls back to that one.
  if (!(store.prepare("SELECT 1 FROM pragma_table_info('computer_away') WHERE name='selection'").get())) store.db.exec('ALTER TABLE computer_away ADD COLUMN selection TEXT');
  if (!(store.prepare("SELECT 1 FROM pragma_table_info('computer_away') WHERE name='prev_selection'").get())) store.db.exec('ALTER TABLE computer_away ADD COLUMN prev_selection TEXT');
}
