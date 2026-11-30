// Where a new task's session runs when not on this Mac (startTask): a registered SSH
// computer, or another heya of the owner's that takes the task whole.
import { isPeerMachine, peerOf } from '../computers/machine.ts';
import type { Seat } from '../config/index.ts';
import { resolveName } from '../agents/aliases.ts';
import { modelIdentity, parseSelection } from '../models/identity.ts';
import { resolveSelection } from '../models/bindings.ts';
import { liveModels } from '../models/runtime.ts';
import type { ModelDef } from '../agents/types.ts';
import type { ModelRef, Selection } from '../models/types.ts';
import type { TaskStartDeps } from './tasks.ts';

// What only this Mac can run: a seat on one of its accounts, or one reaching its model through this
// Mac's own tunnel (endpoint, the local Qwen): another Mac's heya has neither and would put the task on its
// main instead, a metered API account there.
export const boundHere = (seat: Seat | undefined): boolean => seat?.account !== undefined || seat?.endpoint !== undefined;
// A local model only (no account of this Mac's): another heya with a same-named seat of its own reaches the model
// directly, so a task the owner put on that heya may run it there, and nothing else stands in for it.
export const ownModelThere = (seat: Seat | undefined): boolean => seat?.endpoint !== undefined && seat.account === undefined;
// A seat no other heya of the owner's may take a task on (New task greys those computers or that model out
// beforehand): one only this Mac can run, unless it is a local model the other heya has too.
export const hereOnly = (seat: Seat | undefined): boolean => (seat?.adapter === 'native-api' || seat?.adapter === 'agy') || (boundHere(seat) && !ownModelThere(seat));

export type PlacedSelection = { selection: Selection; kind: 'claude' | 'codex'; model?: string };
// What a new task's seat, model and tier mean as the contract every computer knows, converted the
// way New task's exact table does (channels/app/task-options-routes.ts exactTask, models/bindings.ts): a
// model identity and a tier, bound here to this Mac's account. A task placed on another heya must carry it:
// that heya starts the runtime the model needs (start-exact) instead of this Mac's default kind, and Heya can
// change the model there. Null: no conversion, so it stays here rather than go over as a guess.
export function placedSelection(payload: Record<string, unknown>, deps: TaskStartDeps): PlacedSelection | null {
  const live = liveModels(deps.store, deps.heyaHome);
  // The native runtime and a local model are this Mac's own: another heya has no same-named thing to run.
  const there = live.bindings.filter(binding => {
    const runner = live.catalog[binding.pick.agent]?.runner;
    return (runner === 'claude' || runner === 'codex') && deps.kinds.includes(runner) && binding.selection.model.ns !== 'local';
  });
  if (!there.length) return null;
  const bound = (selection: Selection): PlacedSelection | null => {
    const resolved = resolveSelection(there, selection);
    if ('refuse' in resolved) return null;
    const { binding } = resolved, runner = live.catalog[binding.pick.agent]!.runner as 'claude' | 'codex';
    return { selection: binding.selection, kind: runner, ...(binding.pick.model !== '@default' ? { model: binding.pick.model } : {}) };
  };
  const given = parseSelection(payload.selection);
  if (given) return bound(given);
  const seatName = typeof payload.seat === 'string' ? payload.seat : undefined;
  const pick = seatName === undefined ? undefined : resolveName(deps.store, seatName, 'main')?.pick;
  const wanted = typeof payload.model === 'string' ? payload.model : pick?.model;
  if (!wanted) return null;
  // The identity may come from the seat's pick, or from any account here that runs this model.
  const refs = new Map<string, { ref: ModelRef; defaults: Set<Selection['effort']> }>();
  const add = (ref: ModelRef | null, def: ModelDef) => {
    if (!ref) return;
    const key = `${ref.ns}/${ref.id}`, row = refs.get(key) ?? { ref, defaults: new Set<Selection['effort']>() };
    row.defaults.add(def.defaultEffort ?? null); refs.set(key, row);
  };
  if (pick) {
    // A named seat: the model is the one its own account serves (exactTask does the same).
    const agent = live.catalog[pick.agent], account = agent?.accounts[pick.account];
    const def = account?.models.find(m => m.id === wanted);
    if (def && account && agent) add(modelIdentity(def, account, agent, live.accounts), def);
  } else {
    for (const agent of Object.values(live.catalog)) for (const account of Object.values(agent.accounts)) for (const def of account.models) {
      if (def.id === wanted) { add(modelIdentity(def, account, agent, live.accounts), def); continue; }
      // An alias ('opus') is listed under its own id: match the identity it expands to.
      const ref = modelIdentity(def, account, agent, live.accounts);
      if (ref?.id === wanted) add(ref, def);
    }
  }
  const asked = typeof payload.effort === 'string' ? payload.effort as Selection['effort'] : pick?.effort as Selection['effort'] | undefined;
  for (const { ref, defaults } of refs.values()) for (const effort of asked !== undefined ? [asked] : [...defaults, null]) {
    const found = bound({ model: ref, effort });
    if (found) return found;
  }
  return null;
}

// `machine`: the session runs on that Mac, in a directory of that Mac (its
// tasks directory by default); none of it is checked or snapshotted here.
// It reaches heya through its own bin/heya shim, so the prompt names that one.
// The owner's images and files stay in this Mac's inbox; the first turn names them by that path
// and the router copies them over first, as for every later turn (remoteAttachments).
// `attachments`: their sizes in bytes, which decide whether they all fit the first envelope.
export function remoteTask(payload: Record<string, unknown>, deps: TaskStartDeps, attachments: readonly number[]):
  { payload: Record<string, unknown>; machine?: string; cwd?: string; heyaBin?: string; peer?: string; pinned?: { name: string }; selection?: Selection } | { error: string } {
  // A seat only this Mac can run (boundHere) runs here: another Mac has its own sign-ins and tunnels.
  const seat = typeof payload.seat === 'string' ? deps.seats?.[payload.seat] : undefined;
  const bound = payload.kind === 'native-api' || payload.kind === 'agy' || seat?.adapter === 'agy' || boundHere(seat);
  // A computer named by its name, or by an SSH name linked to it, that takes tasks whole: the Main chat's
  // `--machine example-mac-b` went over SSH, and its session never started while the seat it fell back to was paused.
  const device = typeof payload.machine === 'string' && payload.machine !== 'local' && !isPeerMachine(payload.machine) ? deps.peerNamed?.(payload.machine) : undefined;
  if (device) payload = { ...payload, machine: `peer:${device}` };
  const named = payload.machine;
  // A local model, sent to another heya the owner named: that heya runs its own same-named seat or refuses (handoff `exact`).
  const ownCopy = isPeerMachine(typeof named === 'string' ? named : undefined) && ownModelThere(seat);
  if (bound && !ownCopy && named !== undefined && named !== 'local') return { error: 'machine-account' };
  // Another heya of the owner's named by the owner (New task's 电脑): there or not at all, never placed elsewhere.
  if (isPeerMachine(typeof named === 'string' ? named : undefined)) {
    const { machine: _, ...here } = payload, machine = named as string;
    const pinned = deps.pin ? deps.pin({ title: payload.title, prompt: payload.prompt, cwd: payload.cwd, attachments }, peerOf(machine)) : { error: 'computer-off' };
    if ('error' in pinned) return pinned;
    // Named by a name: it travels exact as an Auto-placed one does, so Heya can change its model there.
    const placed = device ? placedSelection(payload, deps) : null;
    if (!placed) return { payload: here, peer: machine, pinned };
    const { seat: _seat, kind: _kind, model: _model, effort: _effort, selection: _selection, ...rest } = here;
    return { payload: { ...rest, selection: placed.selection, kind: placed.kind, ...(placed.model ? { model: placed.model } : {}),
      ...(placed.selection.effort ? { effort: placed.selection.effort } : {}) }, peer: machine, pinned, selection: placed.selection };
  }
  if (payload.machine === undefined || payload.machine === 'local') {
    // `--machine local` pins it here; with no --machine at all heya may move it.
    const { machine: _, ...here } = payload;
    const auto = payload.machine === undefined && !bound ? deps.place?.({ title: payload.title, prompt: payload.prompt, cwd: payload.cwd, attachments, ...(deps.parent ? { parent: deps.parent } : {}) }) : undefined;
    // Another heya of the owner's takes it whole (computers/handoff.ts). It must travel exact: the
    // selection is what that heya binds to its own account and runtime, and what Heya changes there.
    // No selection: it stays here, never goes as this Mac's default kind with a model that kind cannot run.
    if (auto && isPeerMachine(auto)) {
      const placed = placedSelection(payload, deps);
      if (!placed) return { payload: here };
      const { seat: _seat, kind: _kind, model: _model, effort: _effort, selection: _selection, ...rest } = here;
      return { payload: { ...rest, selection: placed.selection, kind: placed.kind, ...(placed.model ? { model: placed.model } : {}),
        ...(placed.selection.effort ? { effort: placed.selection.effort } : {}) }, peer: auto, selection: placed.selection };
    }
    // A computer reached only over SSH (tasks.md「任务会话跨机」) is not picked any more: the task stays here.
    return { payload: here };
  }
  // Named, and not a computer taking tasks whole: new tasks no longer go over SSH (确定 2026-11-23: one way to
  // run a task elsewhere, whole, where its stop and question cards come back). Tasks already running there carry on.
  return { error: 'machine-ssh' };
}
