import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { autopilotRoundStart, autopilotDispatches, saveAutopilotDispatch, saveReviewBinding, reviewDispatchForCall, reviewPosttoolSeen, reviewCaptureState, setReviewCaptureState, queueReviewCapture, pendingReviewCaptures, finishReviewCapture, reviewSnapshot, type AutopilotDispatch, type ReviewSnapshot } from '../store/autopilot-dispatch.ts';
import { taskDestinationRound } from '../store/task-destinations.ts';
import { taskOrders, type TaskOrder } from '../store/task-orders.ts';
import { orderRuns, recordOrderRun } from '../store/task-order-runs.ts';
import { captureArtifactVersion } from '../team/artifact-version.ts';
import { redact } from '../security/redact.ts';
import { modelMaker } from '../team/roster.ts';
import { prepareOutbound } from '../security/outbound.ts';
import type { AgentSession, Store } from '../store/index.ts';
import { classifyAiw } from './aiw-command.ts';
import { aiwCalls } from './guard.ts';
import type { DispatchAdmission } from './hook-dispatch.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import { syncSessionFlags } from './hook-deliver.ts';
import { dispatchOrders, storeHome } from './task-orders.ts';
import { autopilotOn } from '../store/autopilot.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';

import { homedir } from 'node:os';
import { aiwConfigPath } from '../team/context.ts';
import { seatHealthSource } from '../team/seat-health.ts';
import { invocations, redirectTargets } from './shadow-act.ts';

type AiwDeps = Pick<AgentHookServerDeps, 'store' | 'aiwState' | 'aiwConfig' | 'aiwBin'>;
type ReviewDeps = AiwDeps & Pick<AgentHookServerDeps, 'now'>;

export const reviewMarkerDir = (home: string) => join(home, 'agent', 'autopilot-review');

function syncReviewFlags(store: Store): void {
  const hashes = pendingReviewCaptures(store.db).flatMap(row => row.tokenHash && autopilotOn(store.db, row.taskId) ? [row.tokenHash] : []);
  syncSessionFlags(reviewMarkerDir(storeHome(store)), new Set(hashes));
}

export function refreshReviewFlags(deps: Pick<AgentHookServerDeps, 'store' | 'log'>): void {
  try { syncReviewFlags(deps.store); }
  catch (error) { deps.log(`autopilot: review markers failed (${(error as Error).name})`); }
}

function autopilotAiwState(deps: AiwDeps) {
  return seatHealthSource(deps.aiwState, { aiwConfig: deps.aiwConfig ?? aiwConfigPath(deps.store), aiwBin: deps.aiwBin }).stateDir;
}

const expandHome = (value: string) => value.replace(/(^|[\s><=])~(?=\/)/g, '$1' + homedir());

function canonicalPath(path: string): string {
  for (let parent = path; parent !== dirname(parent); parent = dirname(parent)) {
    try { return join(realpathSync(parent), relative(parent, path)); }
    catch { /* A not-yet-created file may have an existing symlinked parent. */ }
  }
  return path;
}

export function autopilotAiwWrite(deps: Pick<AgentHookServerDeps, 'store' | 'aiwState' | 'aiwConfig' | 'aiwBin'>,
  session: AgentSession, call: Record<string, unknown>): boolean {
  if (!isTaskLogical(session.logical) || !autopilotOn(deps.store.db, taskIdOf(session.logical))) return false;
  const input = call.tool_input as Record<string, unknown> | undefined;
  const path = ['Write', 'Edit', 'MultiEdit'].includes(String(call.tool_name)) && typeof input?.file_path === 'string' ? input.file_path : undefined;
  const command = call.tool_name === 'Bash' && typeof input?.command === 'string' ? input.command : undefined;
  if (!path && !command) return false;
  const state = autopilotAiwState(deps);
  if (!state) return false;
  const root = resolve(state), cwd = typeof input?.workdir === 'string' ? input.workdir : typeof call.cwd === 'string' ? call.cwd : session.cwd;
  const ledger = join(root, 'seat-ledger.jsonl'), runs = join(root, 'runs');
  const actualLedger = canonicalPath(ledger), actualRuns = canonicalPath(runs);
  if (path) {
    const file = resolve(cwd, expandHome(path));
    return [file, canonicalPath(file)].some(candidate =>
      candidate === ledger || candidate === actualLedger || [runs, actualRuns].some(dir => candidate === dir || candidate.startsWith(dir + '/')));
  }
  const shell = expandHome(command!.replace(/["']/g, ''));
  const fromCwd = relative(resolve(cwd), root);
  const locations = [root, canonicalPath(root), actualLedger, actualRuns, '$AIW_STATE', '${AIW_STATE}', '$AIW_HOME/state', '${AIW_HOME}/state'];
  const mentionsState = (text: string) => locations.some(dir => text.includes(dir))
    || (fromCwd ? text.includes(fromCwd + '/') || text.split(/\s+/).includes(fromCwd) : /(?:seat-ledger\.jsonl|\bruns\b)/.test(text));
  if (!mentionsState(shell)) return false;
  if (redirectTargets(command!).some(target => mentionsState(expandHome(target)) || /^(?:\.\/)?(?:seat-ledger\.jsonl|runs(?:\/|$))/.test(target))
      || /\bsed\s+[^;&|]*-i/.test(shell)) return true;
  const writes = /^(?:tee|cp|mv|ln|mkdir|touch|rm|rmdir|install|truncate|dd|chmod|chown)$/;
  const script = /^(?:python[\d.]*|node|nodejs|bun|deno|ruby|perl)$/;
  try {
    return invocations(command!).texts.some(([program, ...args]) => !!program
      && (writes.test(basename(program)) || script.test(basename(program)) && args.length > 0));
  } catch {
    return /(?:^|[\s;&|])(?:tee|cp|mv|ln|mkdir|touch|rm|python[\d.]*|node)\s/.test(shell);
  }
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const reviewCallKey = (session: AgentSession, sessionId: string, toolUseId: string, command: string) =>
  JSON.stringify([session.id, sessionId, toolUseId, digest(command)]);

export function auditAutopilotDispatch(deps: AgentHookServerDeps, session: AgentSession, sessionId: string, toolUseId: string, at: number,
  command: string, cwd: string, admitted: DispatchAdmission | undefined) {
  if (!admitted || !isTaskLogical(session.logical)) return;
  const { store } = deps, taskId = taskIdOf(session.logical);
  if (!autopilotOn(store.db, taskId)) return;
  const { round } = taskDestinationRound(store.db, taskId);
  const orders = dispatchOrders(store, taskId, command, cwd, false, true).orders;
  const entries: [string, Omit<AutopilotDispatch, 'id'>][] = [];
  const artifacts = new Map<string, ReturnType<typeof captureArtifactVersion>>();
  const calls = aiwCalls(command);
  for (const [index, { argv, top }] of (calls?.calls ?? []).entries()) {
    const parsed = classifyAiw(argv);
    if (parsed?.kind !== 'dispatch') continue;
    const order = orders.find(item => item.path === resolve(cwd, parsed.positional[3] ?? ''));
    const seats = admitted.chains.get(parsed.seat) ?? [parsed.seat];
    const readonly = parsed.flags.has('--ro') || parsed.flags.has('--text');
    const writers = readonly ? [] : seats.filter(seat => !admitted.readonlySeats.has(seat));
    if (!writers.length && !admitted.reviewCalls.has(JSON.stringify(argv))) continue;
    const overrideIndex = argv.indexOf('--model');
    const override = overrideIndex < 0 ? undefined : argv[overrideIndex + 1];
    const vendors = writers.flatMap(seat => {
      const configured = admitted.models.get(seat);
      const makers = configured?.length ? configured.map(model => modelMaker(model) ?? '') : [''];
      // The worker uses --model for agent-use and ignores it for CLI seats.
      if (override) makers.push(modelMaker(override) ?? '');
      return makers;
    });
    const dir = order?.dispatchCwd;
    if (!writers.length && dir && !artifacts.has(dir) && artifacts.size < 4) artifacts.set(dir, captureArtifactVersion(dir, true));
    const artifact = dir && artifacts.get(dir);
    // One standalone dispatch gives each completion an unambiguous owner.
    const key = !writers.length && calls?.calls.length === 1 && calls.commands === 1 && top === 0
      ? reviewCallKey(session, sessionId, toolUseId, command) : `${session.id}:${toolUseId}:${index}`;
    entries.push([key, {
      taskId, round, orderId: order?.id ?? 0, version: order?.version ?? 0, at, review: Number(!writers.length),
      seat: parsed.seat, seats: JSON.stringify(seats), vendors: JSON.stringify([...new Set(vendors)]), cwd: dir ?? cwd,
      artifact: artifact && !artifact.artifactReason ? artifact.artifactVersion : null,
    }]);
  }
  let queued = false;
  if (entries.length) store.transaction(() => {
    for (const [call, entry] of entries) {
      saveAutopilotDispatch(store.db, call, entry);
      if (!call.startsWith('[') || entry.orderId <= 0 || !['claude', 'codex'].includes(session.kind)) continue;
      const dispatch = reviewDispatchForCall(store.db, call);
      if (dispatch && !reviewPosttoolSeen(store.db, dispatch.id)) {
        queueReviewCapture(store.db, dispatch.id, session.kind === 'codex' ? 'scan' : 'hook');
        queued = true;
      }
    }
  });
  if (queued) refreshReviewFlags(deps);
}

function readTail(path: string, max: number, truncate = false): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (!truncate && info.size > max)) throw new Error('review-unverified');
    const start = Math.max(0, info.size - max), buffer = Buffer.alloc(info.size - start);
    const value = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, start)).toString('utf8');
    return start ? value.slice(value.indexOf('\n') + 1) : value;
  } finally { closeSync(fd); }
}

function runFromOutput(state: string, output: unknown): { run: string; path: string; startedAt: number } | undefined {
  if (!Array.isArray(output) || output.length > 3) return;
  const root = realpathSync(join(state, 'runs'));
  const runs = new Map<string, { run: string; path: string; startedAt: number }>();
  for (const stream of output) {
    if (typeof stream !== 'string' || stream.length > 32_768) return;
    for (const line of stream.split(/\r?\n/)) {
      const full = /^(?:\[ai-worker\] )?全文[：:]\s*(.+)\/output\.md\s*$/.exec(line);
      const provider = /^\[ai-worker\] 实际执行方[：:]\s*[^（]+（(.+)\/provider）\s*$/.exec(line);
      const path = full?.[1] ?? provider?.[1];
      if (!path || !isAbsolute(path) || path.length > 2000 || /[\p{Cc}]/u.test(path)) continue;
      if (canonicalPath(dirname(path)) !== root) continue;
      const info = lstatSync(path);
      if (!info.isDirectory()) return;
      const run = realpathSync(path);
      if (dirname(run) !== root || redact(run) !== run) return;
      runs.set(run, { run, path, startedAt: info.birthtimeMs });
    }
  }
  if (runs.size === 1) return runs.values().next().value;
}

type RunMetadata = { run: string; path: string; startedAt: number };

function reviewLedgerLines(state: string): string[] {
  return readTail(join(state, 'seat-ledger.jsonl'), 4 * 1024 * 1024, true).split('\n');
}

function reviewLedgerRow(line: string): (Record<string, unknown> & { run_dir: string }) | undefined {
  try {
    const row = JSON.parse(line);
    if (typeof row?.run_dir === 'string') return row;
  } catch { /* Partial or malformed ledger line. */ }
}

function reviewBodies(order: TaskOrder): string[] {
  const body = order.body.replace(/\r\n?/g, '\n');
  const masked = prepareOutbound(body, { source: 'dispatch' }, { enabled: true }).text;
  return [body, masked];
}

function matchesReviewPrompt(rawPrompt: string, bodies: string[]): boolean {
  const prompt = rawPrompt.replace(/^今天是 [^\n]+\n\n/, '');
  return bodies.some(text => prompt === text || prompt.startsWith(text.endsWith('\n') ? text : text + '\n'));
}

function reviewRunInWindow(metadata: RunMetadata, dispatch: AutopilotDispatch, now: number): boolean {
  return metadata.startedAt > dispatch.at && metadata.startedAt <= now;
}

function snapshotReview(metadata: RunMetadata, row: Record<string, unknown> | undefined,
  rawPrompt: string, dispatch: AutopilotDispatch, now: number): ReviewSnapshot | undefined {
  const { run, startedAt } = metadata;
  const at = typeof row?.ts === 'string' ? Date.parse(row.ts) : NaN;
  if (!row || !Number.isFinite(at) || at + 999 < startedAt || at > now || row.seat !== dispatch.seat
    || typeof row.actual !== 'string' || !(JSON.parse(dispatch.seats) as string[]).includes(row.actual)
    || (typeof row.workdir === 'string' && row.workdir !== dispatch.cwd)
    || typeof row.model !== 'string' || row.model.length > 200 || typeof row.kind !== 'string' || row.kind.length > 100
    || typeof row.ro !== 'boolean' || !(row.rc === null || typeof row.rc === 'number' && Number.isInteger(row.rc))) return;
  return { run, startedAt, at: Math.max(at, Math.ceil(startedAt)), promptDigest: digest(rawPrompt),
    seat: row.seat, actual: row.actual, model: redact(row.model), declared: typeof row.declared === 'string' ? redact(row.declared.slice(0, 100)) : null,
    ro: row.ro, rc: row.rc, kind: redact(row.kind), workdir: redact(dispatch.cwd) };
}

function readReviewSnapshot(state: string, output: unknown, dispatch: AutopilotDispatch, order: TaskOrder, now: number): ReviewSnapshot | undefined {
  const metadata = runFromOutput(state, output);
  if (!metadata || !reviewRunInWindow(metadata, dispatch, now)) return;
  const row = reviewLedgerLines(state).reverse().filter(line => line.includes(basename(metadata.run)))
    .map(reviewLedgerRow).find(row => row?.run_dir === metadata.run || row?.run_dir === metadata.path);
  const rawPrompt = readTail(join(metadata.run, 'task.txt'), 1024 * 1024);
  if (matchesReviewPrompt(rawPrompt, reviewBodies(order))) {
    return snapshotReview(metadata, row, rawPrompt, dispatch, now);
  }
}

const REVIEW_CAPTURE_TTL = 3 * 60 * 60 * 1000;

function matchingReviewOrder(store: Store, dispatch: AutopilotDispatch): TaskOrder | undefined {
  return taskOrders(store.db, dispatch.taskId).find(item => item.id === dispatch.orderId && item.version === dispatch.version);
}

export function scanAutopilotReviews(deps: ReviewDeps, late?: { order: TaskOrder; path: string }): void {
  try { scanReviewCandidates(deps, late); }
  finally { syncReviewFlags(deps.store); }
}

function scanReviewCandidates(deps: ReviewDeps, late?: { order: TaskOrder; path: string }): void {
  const { store } = deps, { db } = store, now = deps.now();
  const active = pendingReviewCaptures(db, late !== undefined).flatMap(dispatch => {
    const order = autopilotOn(db, dispatch.taskId) && matchingReviewOrder(store, dispatch);
    if (!order) {
      store.transaction(() => finishReviewCapture(db, dispatch));
      return [];
    }
    const expired = now >= dispatch.at + REVIEW_CAPTURE_TTL;
    if (expired) setReviewCaptureState(db, dispatch.id, 'expired');
    if (expired || dispatch.state === 'expired') {
      if (!late || !currentReviewDispatch(store, order, dispatch)) return [];
      dispatch.state = 'expired';
    }
    return [{ dispatch, bodies: reviewBodies(order), seats: JSON.parse(dispatch.seats) as string[],
      candidates: [] as { run: string; snapshot?: ReviewSnapshot }[] }];
  });
  if (!active.some(({ dispatch }) => dispatch.state === 'scan' || dispatch.state === 'expired' && late?.order.id === dispatch.orderId)) return;
  const state = autopilotAiwState(deps);
  if (!state) return;
  let root: string;
  try { root = realpathSync(join(state, 'runs')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const rows = new Map<string, Record<string, unknown>>();
  try {
    for (const line of reviewLedgerLines(state)) {
      const row = reviewLedgerRow(line);
      if (row) rows.set(row.run_dir, row);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // A run can be visible before the ledger has ever been created.
  }

  const owners = new Map<string, number>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const run = join(root, entry.name);
    const row = rows.get(run);
    // aiw names local runs after the actual seat and forwarded runs after the requested seat.
    const namedSeat = /^\d{8}-\d{6}-(.+)-\d+-[0-9a-f]{8}$/.exec(entry.name)?.[1];
    const eligible = active.filter(({ dispatch, seats }) => row
      ? row.seat === dispatch.seat && typeof row.actual === 'string' && seats.includes(row.actual)
        && (typeof row.workdir !== 'string' || row.workdir === dispatch.cwd)
      : namedSeat !== undefined && (seats.includes(namedSeat) || namedSeat === dispatch.seat.replace(/[^\p{L}\p{N}_.-]/gu, '_')));
    if (!eligible.length) continue;
    try {
      const info = lstatSync(run);
      if (!info.isDirectory()) continue;
      const metadata = { run, path: run, startedAt: info.birthtimeMs };
      const recent = eligible.filter(({ dispatch }) => reviewRunInWindow(metadata, dispatch, now));
      if (!recent.length || run.length > 2000 || /[\p{Cc}]/u.test(run) || redact(run) !== run) continue;
      const rawPrompt = readTail(join(run, 'task.txt'), 1024 * 1024);
      for (const { dispatch, bodies, candidates } of recent) {
        if (!matchesReviewPrompt(rawPrompt, bodies)) continue;
        const snapshot = snapshotReview(metadata, row, rawPrompt, dispatch, now);
        candidates.push({ run, snapshot });
        owners.set(run, (owners.get(run) ?? 0) + 1);
      }
    } catch (error) {
      if (!['ENOENT', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '') &&
        (error as Error).message !== 'review-unverified') throw error;
      // aiw can be creating the prompt or collecting old runs during a scan.
    }
  }
  for (const { dispatch, candidates } of active) {
    const candidate = candidates[0];
    if (!candidate || dispatch.state === 'hook') continue;
    if (dispatch.state === 'expired' && late?.order.id !== dispatch.orderId) continue;
    if (candidates.length > 1 || owners.get(candidate.run)! > 1) {
      store.transaction(() => finishReviewCapture(db, dispatch));
    } else if (candidate.snapshot && (dispatch.state === 'scan'
      || candidate.run === late?.path && candidate.snapshot.rc !== null)) {
      store.transaction(() => finishReviewCapture(db, dispatch, candidate.snapshot));
    }
  }
}

export function startAutopilotReviewCapture(deps: ReviewDeps & Pick<AgentHookServerDeps, 'log'>, stop: AbortSignal): void {
  if (stop.aborted) return;
  const scan = () => {
    try { scanAutopilotReviews(deps); }
    catch (error) { deps.log(`autopilot: background review scan failed (${(error as Error).name})`); }
  };
  const timer = setInterval(scan, 30_000).unref();
  stop.addEventListener('abort', () => clearInterval(timer), { once: true });
  scan();
}

export function captureAutopilotReview(deps: AgentHookServerDeps, session: AgentSession, payload: Record<string, unknown>): void {
  const { tool_use_id, session_id, command } = payload;
  if (payload.tool_name !== 'Bash' || typeof tool_use_id !== 'string' || typeof session_id !== 'string'
    || typeof command !== 'string' || !isTaskLogical(session.logical)) return;
  const { store } = deps, taskId = taskIdOf(session.logical);
  const dispatch = reviewDispatchForCall(store.db, reviewCallKey(session, session_id, tool_use_id, command));
  if (!dispatch || dispatch.taskId !== taskId || !autopilotOn(store.db, taskId)) return;
  const state = reviewCaptureState(store.db, dispatch.id);
  if (state !== 'hook' && !(state === 'scan' && session.kind === 'codex')) return;
  if (deps.now() >= dispatch.at + REVIEW_CAPTURE_TTL) {
    setReviewCaptureState(store.db, dispatch.id, 'expired');
  } else if (payload.background === true) {
    setReviewCaptureState(store.db, dispatch.id, 'scan');
    return;
  } else {
    let snapshot: ReviewSnapshot | undefined;
    try {
      const state = autopilotAiwState(deps);
      const order = matchingReviewOrder(store, dispatch);
      if (state && order) snapshot = readReviewSnapshot(state, payload.output, dispatch, order, deps.now());
    } catch { /* Missing or invalid aiw evidence cannot verify the review. */ }
    // Codex can truncate shell output; keep its queued scan if the callback lacks a receipt.
    if (!snapshot && session.kind === 'codex') return;
    store.transaction(() => finishReviewCapture(store.db, dispatch, snapshot));
  }
  refreshReviewFlags(deps);
}

function currentReviewDispatch(store: Store, order: TaskOrder, dispatch: AutopilotDispatch): boolean {
  const { round } = taskDestinationRound(store.db, order.taskId);
  return dispatch.round === round && dispatch.at >= autopilotRoundStart(store.db, order.taskId, round);
}

export function registerAutopilotReview(store: Store, order: TaskOrder, seat: string, path: string, now: number): void {
  const snapshot = reviewSnapshot(store.db, order.id, path);
  const maker = snapshot && modelMaker(snapshot.model);
  if (!snapshot || !maker || snapshot.actual !== seat || !snapshot.ro || snapshot.rc !== 0
    || snapshot.kind !== 'ok' || snapshot.declared !== 'success' || snapshot.at > now) throw new Error('review-unverified');
  const { round } = taskDestinationRound(store.db, order.taskId);
  const since = autopilotRoundStart(store.db, order.taskId, round);
  const dispatch = autopilotDispatches(store.db, order.taskId, round, since).find(item =>
    item.id === snapshot.dispatchId && item.orderId === order.id && item.version === order.version && item.review);
  if (!dispatch) throw new Error('review-unverified');
  const { run, startedAt, at } = snapshot;
  store.transaction(() => {
    const prior = orderRuns(store.db, order.id).find(entry => entry.run === run);
    if (prior && (prior.maker !== maker || prior.at !== at || prior.artifactVersion !== dispatch.artifact
      || prior.workdir !== snapshot.workdir)) throw new Error('review-unverified');
    saveReviewBinding(store.db, dispatch.id, order.id, run, startedAt);
    recordOrderRun(store.db, order, { seat, maker, run, review: true, cwd: dispatch.cwd,
      verifiedArtifact: dispatch.artifact }, at);
  });
}
