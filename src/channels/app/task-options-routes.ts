import { canSend, compatibility } from '../../computers/compatibility.ts';
import { STALE_MS } from '../../computers/placement.ts';
import { localOwns } from '../../computers/index.ts';
import { hostname } from 'node:os';
import { readFileSync } from 'node:fs';
import { guardPath, parseGuard } from '../../agent/guard.ts';
import { readSettings } from '../../computers/directory.ts';
import type { AppChannel } from './index.ts';
import type { ComputerRow } from '../../computers/directory.ts';
import { liveModels } from '../../models/runtime.ts';
import { taskOptions } from '../../models/cells.ts';
import type { DraftFacts } from '../../models/types.ts';
import { detectLocalClis } from '../../setup/local-cli.ts';
import { readConfig } from '../../config/index.ts';
import { NO_CAP } from '../../computers/types.ts';

const readiness = new WeakMap<AppChannel, import('../../computers/types.ts').ComputerStatus['agents']>();
export async function refreshModelReadiness(app: AppChannel): Promise<void> {
  if (app.options.computers?.status) return;
  const home = app.options.taskStart?.heyaHome;
  if (!home) return;
  try {
    const token = !!readConfig(home).agent?.claudeTokenCommand;
    const rows = app.options.taskStart?.modelAgents ? await app.options.taskStart.modelAgents() : (await detectLocalClis(home)).map(cli => ({
      kind: cli.kind === 'chatgpt' ? 'codex' : cli.kind, ready: cli.found && !cli.tooOld && (cli.kind === 'claude' && token || cli.signedIn === true),
    }));
    readiness.set(app, rows);
  } catch { readiness.set(app, [{ kind: 'claude', ready: false }, { kind: 'codex', ready: false }]); }
}
export function appModelFacts(app: AppChannel) {
  const status = app.options.computers?.status?.();
  // Unknown load stays unknown, but never makes this daemon's own computer offline.
  // Tool sign-in and the other admission checks still apply, even without a sampler.
  const localStatus = status ?? { computer: 'local', name: hostname(), boot: '', protocol: 1, cores: 1,
    cpuIdle: 1, memTotalMiB: 1, memFreeMiB: 1, memPressure: null, userActive: null, onBattery: null,
    capacity: NO_CAP, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: readiness.get(app) ?? [], owns: localOwns(), repos: [] };
  const live = liveModels(app.store, app.options.taskStart?.heyaHome, status ?? (readiness.has(app) ? localStatus : undefined));
  const home = app.options.taskStart?.heyaHome;
  let peerAllowed = false;
  try { peerAllowed = !!home && readSettings(home).enabled !== false && !!parseGuard(readFileSync(guardPath(home!), 'utf8')); } catch { /* No policy means no cross-computer task. */ }
  return { ...live, self: { id: 'local', name: app.options.computers?.name?.() ?? hostname(),
    reading: { status: localStatus, receivedAt: app.now() }, offers: live.offers, shelf: live.shelf, sources: live.sources },
    peers: ((app.options.computers?.list() ?? []) as ComputerRow[]).filter(p => p.mode === 'peer').map(p => ({
      id: p.id, name: p.name, reading: peerAllowed ? p.reading : undefined, offers: p.offers ?? [] })) };
}
export function appTaskOptions(app: AppChannel, draft: DraftFacts) {
  const facts = appModelFacts(app);
  return taskOptions(facts.self, facts.peers, draft, app.now());
}

// Legacy seats are translated before any placement; an unresolvable alias retains the old path.
import { parsePickKey, pickKey } from '../../agents/catalog.ts';
import { resolveName } from '../../agents/aliases.ts';
import { modelIdentity, parseSelection, choiceKey, selectionKey } from '../../models/identity.ts';
import { noteMeteredSwitch } from '../../models/task-local.ts';
import { isPeerMachine, peerOf } from '../../computers/machine.ts';
import { resolveSelection } from '../../models/bindings.ts';
import { placeTask, needsOf } from '../../computers/placement.ts';
import { privateWork, privacyOptions } from '../../team/context.ts';
import type { TaskStartDeps } from '../../agent/tasks.ts';

export function exactTask(app: AppChannel, body: Record<string, unknown>): { exact?: TaskStartDeps['exact']; body: Record<string, unknown> } | { error: string } {
  const facts = appModelFacts(app);
  let selection = parseSelection(body.selection);
  if (body.selection !== undefined && !selection) return { error: 'invalid' };
  if (body.meteredOk !== undefined && typeof body.meteredOk !== 'boolean') return { error: 'invalid' };
  if (!selection && typeof body.seat === 'string') {
    const pick = resolveName(app.store, body.seat, 'main')?.pick;
    const agent = pick && facts.catalog[pick.agent], account = pick && agent?.accounts[pick.account];
    const model = account?.models.find(m => m.id === (body.model ?? pick?.model));
    const ref = model && account && agent ? modelIdentity(model, account, agent, facts.accounts) : null;
    if (ref) selection = { model: ref, effort: (body.effort ?? pick?.effort ?? null) as import('../../models/types.ts').Selection['effort'] };
  }
  if (!selection) return { body };
  if (body.computer !== undefined && (typeof body.computer !== 'string' || !/^(local|[\w-]{1,128})$/.test(body.computer))) return { error: 'computer-offline' };
  const marked = body.privateWork === true;
  const sensitive = marked || privateWork(body.prompt, false, Array.isArray(body.attachments) && body.attachments.length > 0, privacyOptions(app.store));
  const makers = body.lock && typeof body.lock === 'object' ? (body.lock as { makers?: string[] }).makers : undefined;
  const needs = needsOf({ title: body.title, prompt: body.prompt, cwd: body.cwd, agents: [], home: 'local', homeName: facts.self.name });
  // The uploaded files' real sizes: a file any envelope could not carry keeps the task here.
  // An id with no row cannot be checked and is treated as too large; the route refuses it below anyway.
  const attachmentBytes = Array.isArray(body.attachments)
    ? body.attachments.map(id => typeof id === 'string' ? app.store.appAttachment(id)?.size ?? Number.POSITIVE_INFINITY : Number.POSITIVE_INFINITY)
    : [];
  const draft = { needs: needs.needs, cwd: typeof body.cwd === 'string' ? body.cwd : undefined, attachments: attachmentBytes, privateWork: sensitive, lockMakers: makers };
  const options = taskOptions(facts.self, facts.peers, draft, app.now());
  if (!options.models.some(m => m.choice === choiceKey(selection.model))) return { error: facts.self.reading.status.agents.length && facts.self.reading.status.agents.every(a => a.ready !== true) && (body.computer === undefined || body.computer === 'local') ? 'computer-agent' : 'model-missing' };
  if (!options.models.find(m => m.choice === choiceKey(selection.model))!.efforts.includes(selection.effort)) return { error: 'effort-unsupported' };
  const cells = options.cells.filter(c => c.choice === choiceKey(selection.model) && c.effort === selection.effort);
  let computer = body.computer;
  if (computer === undefined) {
    const placed = placeTask(needs, facts.self.reading, facts.peers.flatMap(p => p.reading ? [p.reading] : []), app.now(), undefined, cells);
    // This Mac can run the model but its load was tight, and no other computer could take it:
    // a task must run somewhere, so fall back here rather than reporting another computer's refusal
    // (the same as placeWithoutSelf's local-tight for a task placed without the exact table).
    computer = placed.reason !== 'no-ready' ? placed.computer
      : cells.some(c => c.computer === 'local' && c.state === 'ready') ? 'local' : undefined;
    if (!computer) return { error: cells.find(c => c.state === 'blocked')?.why ?? (cells.some(c => c.state === 'metered-consent') ? 'metered-consent' : 'model-missing') };
  }
  if (typeof computer !== 'string') return { error: 'computer-offline' };
  const cell = cells.find(c => c.computer === computer);
  if (!cell) return { error: options.computers.some(c => c.id === computer) ? 'model-missing' : 'computer-offline' };
  if (cell.state === 'blocked') return { error: cell.why };
  if (cell.state === 'metered-consent' && body.meteredOk !== true) return { error: 'metered-consent' };
  const { selection: _s, computer: _c, meteredOk: _m, seat: _seat, model: _model, effort: _effort, kind: _kind, ...clean } = body;
  const resolved = resolveSelection(facts.bindings, selection, { meteredOk: body.meteredOk === true, lockMakers: makers, makerOf: facts.makerOf });
  // A stand-in is not bound to an account on the origin when the model exists only on its peer.
  const binding = computer === 'local' && 'binding' in resolved ? resolved.binding : undefined;
  if (computer === 'local' && !binding) return { error: 'refuse' in resolved ? resolved.refuse : 'model-missing' };
  return { exact: { selection, computer, pinned: body.computer !== undefined, meteredOk: body.meteredOk === true, name: options.computers.find(c => c.id === computer)!.name },
    body: { ...clean, ...(binding ? { seat: pickKey(binding.pick) } : { kind: exactKind(selection, computer, facts) ?? app.options.taskStart?.kinds.find(k => k !== 'native-api') ?? 'claude' }),
      ...(binding && binding.pick.model !== '@default' ? { model: binding.pick.model } : {}), ...(selection.effort ? { effort: selection.effort } : {}) } };
}

// The runtime a task another computer runs is recorded as: what that computer offers the model with, else the runner this
// Mac has for the same model ('s rule), never this Mac's default kind (2026-11-20: Opus tasks sent to the other Mac
// were recorded and listed as codex, the main's kind). Undefined only when an older heya says nothing and this Mac lacks the model.
export function exactKind(selection: import('../../models/types.ts').Selection, computer: string,
  facts: Pick<ReturnType<typeof appModelFacts>, 'peers' | 'bindings' | 'catalog'>): 'claude' | 'codex' | 'agy' | undefined {
  const sameModel = (s: import('../../models/types.ts').Selection) => choiceKey(s.model) === choiceKey(selection.model);
  const offers = (facts.peers.find(p => p.id === computer)?.offers ?? []).filter(o => sameModel(o.selection) && o.kind && !o.localOnly);
  const offered = offers.find(o => selectionKey(o.selection) === selectionKey(selection)) ?? offers[0];
  if (offered?.kind) return offered.kind;
  for (const binding of facts.bindings) {
    const runner = facts.catalog[binding.pick.agent]?.runner;
    if (sameModel(binding.selection) && (runner === 'claude' || runner === 'codex' || runner === 'agy')) return runner;
  }
  return undefined;
}

// A model change of a task another computer runs exactly: the owner picks on New task's own table,
// the choice is kept here, and the computer running it hears now (Handoff.select) or with the next message.
// Only a stand-in started exact has no seat here; a local task keeps switchTaskSeat and its seats.
export function exactTaskSwitch(app: AppChannel, task: import('../../store/index.ts').AgentTask,
  body: Record<string, unknown>): { selection: import('../../models/types.ts').Selection; changed: boolean } | { error: string } {
  if (!task.selection || task.seat || !isPeerMachine(task.machine)) return { error: 'seat' };
  if (task.status !== 'running' && task.status !== 'idle') return { error: 'task-state' };
  if (body.seat !== undefined || body.model !== undefined || body.effort !== undefined) return { error: 'invalid' };
  if (body.meteredOk !== undefined && typeof body.meteredOk !== 'boolean') return { error: 'invalid' };
  // The owner's yes to metered billing for this switch only: New task's confirm, asked again for each change.
  const meteredOk = body.meteredOk === true;
  const selection = parseSelection(body.selection);
  if (!selection) return { error: 'invalid' };
  const facts = appModelFacts(app);
  const options = taskOptions(facts.self, facts.peers, { privateWork: false }, app.now());
  const model = options.models.find(m => m.choice === choiceKey(selection.model));
  if (!model) return { error: 'model-missing' };
  if (!model.efforts.includes(selection.effort)) return { error: 'effort-unsupported' };
  const peer = facts.peers.find(p => p.id === peerOf(task.machine!));
  const reading = peer?.reading;
  const age = reading && app.now() - reading.receivedAt;
  if (reading && age !== undefined && age >= 0 && age <= STALE_MS &&
    (compatibility(reading.status) !== 'compatible' || !canSend(reading.status.features, 'selection'))) return { error: 'computer-old' };
  // Known offers settle it exactly; an older or quiet peer may have none left, and the host judges the rest.
  const offers = peer?.offers ?? [];
  // Unknown offers: the computer running it judges, so a yes given goes along.
  let needsConsent = true;
  if (offers.length) {
    const offered = offers.filter(o => choiceKey(o.selection.model) === choiceKey(selection.model));
    if (!offered.length) return { error: 'model-missing' };
    if (!offered.some(o => o.selection.effort === selection.effort)) return { error: 'effort-unsupported' };
    // The same order the computer running it judges: drop the kinds it cannot run, then
    // what is left all billed by use needs the owner's consent. Doing each `every` on the whole list
    // let a localOnly + metered pair through here only to be refused there.
    const usable = offered.filter(o => o.selection.effort === selection.effort && !o.localOnly);
    if (!usable.length) return { error: 'unsupported-kind' };
    needsConsent = usable.every(o => o.billing === 'metered');
    if (needsConsent && !meteredOk) return { error: 'metered-consent' };
  }
  // Kept only when it was asked for: the task's own yes, so a start not sent yet carries it (forward) and a
  // reopen here may rebind by it. Not another task's, a subtask's or a move's (move.ts sends false).
  const consent = meteredOk && needsConsent;
  let previous: import('../../models/types.ts').Selection | null = null;
  try { previous = parseSelection(JSON.parse(task.selection)); } catch { /* Written by heya; a broken one is replaced. */ }
  const changed = !previous || selectionKey(previous) !== selectionKey(selection);
  if (changed) {
    app.store.transaction(() => {
      // What the task's yes was before this switch, put back if the computer running it refuses (selection-refused.ts).
      noteMeteredSwitch(app.store, task.id, selection);
      app.store.prepare("UPDATE agent_tasks SET selection=? WHERE id=? AND status IN ('running','idle')").run(JSON.stringify(selection), task.id);
      if (consent) app.store.metadata(`task-metered:${task.id}`, true);
    });
    const saved = app.store.agentTask(task.id);
    // Sent on only with a yes that was asked for: a switch the owner was not asked about stays refused there if
    // that computer turns out to have only a metered account for it.
    if (saved) app.options.computers?.select?.(saved, selection, consent);
  }
  return { selection, changed };
}

export async function taskOptionsRequest(app: AppChannel, request: import('./http.ts').AppRequest, response: import('./http.ts').AppResponse): Promise<void> {
  if (!Object.keys(appModelFacts(app).catalog).length) { response.error(404, 'not-found'); return; }
  await refreshModelReadiness(app);
  // `attachments=true` says only that there are some, not how large they are: they may travel (the
  // sizes are judged when the task opens, exactTask).
  const options = appTaskOptions(app, { cwd: request.query.get('cwd') ?? undefined,
    privateWork: request.query.get('privateWork') === 'true', lockMakers: request.query.getAll('lockMaker') });
  if (!options.models.length) response.error(404, 'not-found'); else response.json(200, options);
}
