// What the origin does when the computer running an exact stand-in refuses its model choice:
// put the task's selection back to what that computer really runs, and tell the owner, in words.
import { say } from '../l10n/index.ts';
import { parseSelection, selectionKey } from '../models/identity.ts';
import type { Selection } from '../models/types.ts';
import { claudeModelOption } from '../seats/models.ts';
import { undoMeteredSwitch } from '../models/task-local.ts';
import type { AgentTask } from '../store/agent-tasks.ts';
import type { Store } from '../store/index.ts';
import type { Envelope } from './outbox.ts';

// An exact selection kept as JSON in a column, or nothing (a stand-in that has none, a seat-shaped one).
export function storedSelection(text: unknown): Selection | null {
  if (typeof text !== 'string') return null;
  try { return parseSelection(JSON.parse(text)); } catch { return null; }
}
// The name the owner knows a model by, for the report a refused switch writes.
function selectionLabel(selection: Selection): string {
  return selection.model.ns === 'anthropic' ? claudeModelOption(selection.model.id)?.label ?? selection.model.id : selection.model.id;
}

export function applySelectionRefused(store: Store, task: AgentTask, from: string, e: Envelope, now: number): void {
  if (typeof e.ref === 'string') store.prepare('INSERT OR IGNORE INTO computer_done(task,ref) VALUES (?,?)').run(task.id, e.ref);
  const reason = String(e.reason ?? 'model-missing');
  // An exact stand-in here: put its selection back to what the computer really runs. A newer choice of the
  // owner's is not undone by a late refusal of an older one (`rejected`).
  const current = storedSelection(task.selection);
  const rejected = parseSelection(e.rejected);
  const host = parseSelection(e.selection);
  const row = store.prepare('SELECT selection, prev_selection FROM computer_away WHERE task=?').get(task.id) as
    { selection: string | null; prev_selection: string | null } | undefined;
  // What the computer says it runs; a computer too old to say falls back to the choice before this one.
  const fallback = host ?? storedSelection(row?.prev_selection) ?? storedSelection(row?.selection);
  // A refusal of an older choice while the owner has already picked another: leave the newer one alone.
  // Without `rejected` (an older computer) there is no way to tell, and the choice before this one stands.
  const stale = !!(current && fallback && rejected && selectionKey(current) !== selectionKey(fallback)
    && selectionKey(current) !== selectionKey(rejected));
  if (current && stale) return;
  if (current && fallback) {
    // The yes given with the refused switch goes with it (工作单 228); one the task had before stays.
    undoMeteredSwitch(store, task.id, rejected);
    store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify(fallback), task.id);
    store.prepare('UPDATE computer_away SET selection=?, prev_selection=NULL WHERE task=?').run(JSON.stringify(fallback), task.id);
    store.reportAgentTask(`computer:${from}:${e.id}`, [], task.id,
      say().taskSelectionReverted(selectionLabel(fallback), reason, typeof e.ref === 'string'), 'answered', now, 'report');
    return;
  }
  // Not an exact task (a seat switch of), or too old a refusal to know what it runs: the old words.
  store.reportAgentTask(`computer:${from}:${e.id}`, [], task.id, say().taskSelectionRefused(reason), 'uncertain', now, 'error');
}
