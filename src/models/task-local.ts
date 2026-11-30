// Re-entering this computer must honor the stored model contract before any turn starts.
import { liveModels } from './runtime.ts';
import { parseSelection, selectionKey } from './identity.ts';
import type { Selection } from './types.ts';
import { resolveSelection } from './bindings.ts';
import { pickKey } from '../agents/catalog.ts';
import type { Store, AgentTask } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import { say } from '../l10n/index.ts';

// What the owner said about this one task: its yes to metered billing (New task's confirm, tasks.ts) and its private
// mark (set later by its words or a lock). Both belong to the task, wherever it runs; the private mark no longer
// chooses an account, while metered consent still gates this rebinding.
export const taskMeteredOk = (store: Store, id: number): boolean =>
  store.prepare('SELECT value FROM metadata WHERE key=?').get(`task-metered:${id}`)?.value === 'true';

// The switch in Heya whose yes may still be refused where the task runs (工作单 228): which choice it was and
// whether the task had a yes before it, so a refusal puts back exactly that and not one given earlier (New task's).
const switchKey = (id: number) => `task-metered-switch:${id}`;
function setTaskMetered(store: Store, id: number, yes: boolean): void {
  if (yes) store.metadata(`task-metered:${id}`, true);
  else store.prepare('DELETE FROM metadata WHERE key=?').run(`task-metered:${id}`);
}

// The switches noted, oldest first. A note written before 工作单 228 v4 is the one switch it held.
type SwitchNote = { selection: string; was: boolean };
const SWITCHES_KEPT = 16;
function readSwitches(store: Store, id: number): SwitchNote[] {
  let note: unknown;
  try { note = store.readMetadata(switchKey(id)); } catch { /* Written by heya; a broken note undoes nothing. */ }
  const list = note && typeof note === 'object' && Array.isArray((note as { switches?: unknown }).switches)
    ? (note as { switches: unknown[] }).switches : note ? [note] : [];
  return list.filter((n): n is SwitchNote => !!n && typeof n === 'object' && typeof (n as SwitchNote).selection === 'string')
    .map(n => ({ selection: normalKey(n.selection), was: n.was === true }));
}
// A note written before  kept the id as spelled ('GPT-6-Astra'); selectionKey now lowercases it.
function normalKey(key: string): string {
  try {
    const parsed = JSON.parse(key) as unknown;
    if (Array.isArray(parsed) && parsed.length === 3 && typeof parsed[1] === 'string') return JSON.stringify([parsed[0], parsed[1].toLowerCase(), parsed[2]]);
  } catch { /* Not one heya wrote: compared as it is. */ }
  return key;
}

// Before a switch is written: notes what the task had, on top of the switches before it. A taken switch sends nothing
// back, so those stay noted; an older computer's refusal (no `rejected`) undoes the newest one still noted, and each
// further one the one before it, so refusing every switch puts back the yes the task had before all of them.
export function noteMeteredSwitch(store: Store, id: number, selection: Selection): void {
  const switches = [...readSwitches(store, id), { selection: selectionKey(selection), was: taskMeteredOk(store, id) }];
  store.metadata(switchKey(id), { switches: switches.slice(-SWITCHES_KEPT) });
}

// The computer running it refused a switch: the yes goes back to what it was before that switch. `rejected` is the
// choice refused: only the newest switch is undone, and only when it is that one; the notes go with it (as before
// v4: a late refusal of an earlier switch was told apart by `rejected` and changes nothing). An older computer does
// not say it: the newest switch noted is undone and the ones before it stay for its next refusals.
export function undoMeteredSwitch(store: Store, id: number, rejected: Selection | null): void {
  const switches = readSwitches(store, id);
  const last = switches.at(-1);
  if (!last) return;
  if (rejected && selectionKey(rejected) !== last.selection) return;
  store.transaction(() => {
    setTaskMetered(store, id, last.was);
    if (rejected || switches.length === 1) store.prepare('DELETE FROM metadata WHERE key=?').run(switchKey(id));
    else store.metadata(switchKey(id), { switches: switches.slice(0, -1) });
  });
}

// A whole move (move.ts), to another computer or back here: the yes stays behind, as the start there says no.
export function forgetTaskMetered(store: Store, id: number): void {
  store.prepare('DELETE FROM metadata WHERE key IN (?,?)').run(`task-metered:${id}`, switchKey(id));
}

// Where the task's model contract lands here: a binding, or why it cannot. Reads only, changes nothing.
function resolveHere(store: Store, task: AgentTask, home: string | undefined) {
  let selection;
  try { selection = parseSelection(JSON.parse(task.selection!)); } catch { selection = null; }
  const live = liveModels(store, home);
  const lock = taskLock(store.db, task.id);
  const result = selection ? resolveSelection(live.bindings, selection, {
    meteredOk: taskMeteredOk(store, task.id),
    lockMakers: lock ? [...lock.makers] : undefined, makerOf: live.makerOf,
  }) : { refuse: 'invalid' as const };
  return { live, result };
}

// Why the task's model cannot run on this computer, undefined when it can (or it has no contract). Reopen asks it
// first: a closed or stopped task stays as it is and the owner is told why, in words, not a bare 「状态不对」.
export function localRefusal(store: Store, task: AgentTask, home: string | undefined): string | undefined {
  if (!task.selection) return undefined;
  const { result } = resolveHere(store, task, home);
  return 'refuse' in result ? result.refuse : undefined;
}

// `quiet`: the caller has already told the owner why the task stopped (a refusal), so no second line.
export function bindLocalTask(store: Store, task: AgentTask, home: string | undefined, now: number, quiet = false): boolean {
  if (!task.selection) return true;
  const { live, result } = resolveHere(store, task, home);
  if ('refuse' in result) {
    // In the task's own timeline, in the owner's language, as a refused hand-off is (handoff.ts takeBack).
    if (!quiet) store.reportAgentTask(`local-selection:${task.id}:${now}`, [], task.id, say().taskLocalRefused(result.refuse), 'uncertain', now, 'error');
    // After the report: a stopped task's report is dropped (store reportAgentTask hears only running or idle ones).
    store.prepare("UPDATE agent_tasks SET status='stopped', closedAt=?, updatedAt=? WHERE id=?").run(now, now, task.id);
    return false;
  }
  const binding = result.binding;
  store.prepare('UPDATE agent_tasks SET seat=?, kind=?, model=?, effort=?, lead=? WHERE id=?').run(
    pickKey(binding.pick), live.catalog[binding.pick.agent]!.runner,
    binding.pick.model === '@default' ? null : binding.pick.model, binding.selection.effort, pickKey(binding.pick), task.id);
  return true;
}
