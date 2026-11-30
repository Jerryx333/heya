import type { DatabaseSync, StatementSync } from 'node:sqlite';

// Marks the owner puts on tasks in Heya's task list, shared by every device:
// pinned to the top and kept for
// later. Each has its own table, made on
// first use, so the store's schema and its code-only rollback stay as they are.
// The statements are made once per connection (docs/spec.md「代码约定」).
type Statements = { all: StatementSync; one: StatementSync; add: StatementSync; remove: StatementSync };
function mark(table: string, column: string) {
  const made = new WeakMap<DatabaseSync, Statements>();
  const statements = (db: DatabaseSync): Statements => {
    let found = made.get(db);
    if (!found) {
      db.exec(`CREATE TABLE IF NOT EXISTS ${table} (taskId INTEGER PRIMARY KEY, ${column} INTEGER NOT NULL)`);
      found = {
        all: db.prepare(`SELECT taskId FROM ${table}`),
        one: db.prepare(`SELECT 1 FROM ${table} WHERE taskId=?`),
        add: db.prepare(`INSERT OR IGNORE INTO ${table}(taskId,${column}) VALUES (?,?)`),
        remove: db.prepare(`DELETE FROM ${table} WHERE taskId=?`),
      };
      made.set(db, found);
    }
    return found;
  };
  return {
    // The marked tasks' numbers: one read for a whole list.
    all: (db: DatabaseSync): Set<number> => new Set((statements(db).all.all() as { taskId: number }[]).map(row => row.taskId)),
    has: (db: DatabaseSync, taskId: number): boolean => statements(db).one.get(taskId) !== undefined,
    // Marks or unmarks; true when that changed anything.
    set: (db: DatabaseSync, taskId: number, on: boolean, now = Date.now()): boolean => {
      const s = statements(db);
      return Number((on ? s.add.run(taskId, now) : s.remove.run(taskId)).changes) > 0;
    },
  };
}

const pins = mark('app_task_pins', 'pinnedAt');
export const pinnedTasks = pins.all, taskPinned = pins.has, setTaskPinned = pins.set;

// Kept for later: useful, not for now. Heya lists these under Later whatever their
// age, closed or not, so the list carries them past its one day of closed tasks.
const later = mark('app_task_later', 'laterAt');
export const laterTasks = later.all, taskLater = later.has, setTaskLater = later.set;
