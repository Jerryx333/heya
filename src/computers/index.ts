import { noteProtocolBlock, taskSendGate } from './outbound.ts';
import { askDeadline } from './handoff-asks.ts';
import { canSend, canSendEnvelope, canSendRpc, compatibility, incompatible, NO_DEADLINE_ASK_FEATURE, TASK_AUTO_QUEUE_NOW_FEATURE, TASK_QUEUE_NOW_FEATURE, UNSUPPORTED_FEATURE } from './compatibility.ts';
import { isStart, rejectUnsent } from './unsupported.ts';
import { DutyPeer, HANDOVER, MIRROR } from '../triage/duty-peer.ts';
import { markPeerWaitStale } from './task-wait-state.ts';
import { localNames } from '../triage/duty.ts';
import { bindBackgroundComputers } from '../agent/task-background.ts';
import { ComputerUndo, type UndoInput, type UndoResult } from './task-undo.ts';
import { createHash } from 'node:crypto';
import type { ApiProviders } from '../providers/service.ts';
import { PROVIDER_SYNC_FEATURE } from '../providers/sync.ts';
import { elsewhere, localSubscriptions, type Subscription } from '../providers/subscriptions.ts';
import { providerHandlers, pullProviders, retryProviders } from './providers.ts';
import { liveModels } from '../models/runtime.ts';
import { EXACT_FEATURE } from '../models/types.ts';
// The daemon's one place to start the computers layer (docs/design/computers.md):
// this computer's status sampler, the directory of the others, and the signed
// /api/computer/* routes. Off without a cloud account; nothing here runs a task yet.
import { randomBytes } from 'node:crypto';
import { NO_CAP } from './types.ts';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { readActiveCloudIdentity } from '../cloud/identity.ts';
import { detectLocalClis } from '../setup/local-cli.ts';
import { codeRepos, ComputerProtocolError, Directory, readSettings, type ComputerRow, type DirectoryDeps } from './directory.ts';
import { LocalToday } from './today-local.ts';
import { ComputerRoutes } from './routes.ts';
import { StatusSampler, type StatusDeps } from './status.ts';
import { attachmentsFitEnvelope } from './envelope.ts';
import { Handoff } from './handoff.ts';
import { bindPauseSync, holdPauses, pausesAcked, sendChecked, PAUSE_SYNC_FEATURE, refreshTable, selfDevice, sendOwedPauses, type PauseSyncContext } from './pause-sync.ts';
import { bindSettingsSync, holdSettings, observeSettings, sendOwedSettings, settingsAcked, SETTINGS_SYNC_FEATURE, type SettingsSyncContext } from './settings-sync.ts';
import { syncItems } from '../settings/sync-items.ts';
import { syncTeam } from '../team/service.ts';
import { readRaw } from '../setup/account.ts';
import type { Catalog } from '../agents/types.ts';
import { seatsLog } from '../seats/aiw.ts';
import { Mover } from './move.ts';
import type { AgentTask } from '../store/agent-tasks.ts';
import { BorrowDesk, borrowForTask } from './borrow.ts';
import { LedgerDesk, ledgerForTask, resendLedger, type LedgerAnswer, type LedgerCall, type LedgerOp, type LedgerRun } from './ledger.ts';
import { readFileSync, statSync } from 'node:fs';
import { guardPath, parseGuard } from '../agent/guard.ts';
import { isPeerMachine, namedPeer, peerMachine, peerOf } from './machine.ts';
import { readRegistry } from '../seats/remote.ts';
import { healHosts, RemoteHeal } from './heal.ts';
import { inCodeRepo, needsOf, pinRefusal, placeTask } from './placement.ts';
import { readConfig } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { PlaceInput } from '../agent/placement.ts';

export type Computers = { duty?: DutyPeer; localToday: LocalToday; undo: ComputerUndo; routes: ComputerRoutes; directory: Directory; sampler: StatusSampler; handoff: Handoff; list: () => ComputerRow[];
  tick: () => Promise<void>;
  borrow: (taskId: number, payload: Record<string, unknown>) => ReturnType<typeof borrowForTask>;
  // A hosted task's ledger call, sent to where it started (ledger.ts).
  ledger: (taskId: number, call: LedgerOp) => Promise<LedgerAnswer>;
  mover: Mover;
  // The router's `away`: stand-ins go out, and a turn here may move first.
  away: { forward: (task: AgentTask) => void; action: Handoff['action']; select: Handoff['select'] };
  // Where a new task runs: another computer as `peer:<device>`; null when it decided here;
  // undefined when it has nothing to compare and the SSH computers of before may.
  place: (input: PlaceInput) => string | null | undefined;
  // The owner named another computer in New task: its name when it takes the task, else why not (an error code).
  pin: (input: PlaceInput, device: string) => { name: string } | { error: string };
  // `--machine <name>`: the device of the computer taking tasks whole by that name or id, or the one an SSH
  // computer of that name is linked to (computers.json `peer`); undefined when none, or more than one, matches.
  named: (name: string) => string | undefined;
  // This computer's own name, for New task's 电脑 menu.
  status: () => import('./types.ts').ComputerStatus; name: () => string; stop: () => void };

export type ComputersOptions = {
  providers?: ApiProviders;
  triageDuty?: string;
  todaySources?: Pick<import('../agent/today-sources.ts').TodaySourceOptions, 'aiwState' | 'aiwConfig' | 'seats'>;
  home: string; now: () => number; log: (line: string) => void; store: Store;
  taskDir: () => string; kinds: readonly string[]; outlet: () => string; poke: () => void;
  taskAction: import('../daemon/computer-task-action.ts').ComputerTaskAction;
  queueNow?: import('./handoff.ts').HandoffDeps['queueNow'];
  taskUndo?: (id: number, input: UndoInput) => Promise<UndoResult>;
  taskStep?: import('./handoff.ts').HandoffDeps['taskStep'];
  switchSeat?: import('./handoff.ts').HandoffDeps['switchSeat'];
  // A task that must stay on this Mac (a seat on its account).
  pinned?: (task: AgentTask) => boolean;
  // Nothing of the task runs here (the router's asleepHere).
  asleep?: (task: number) => boolean;
  // What the hook server does for a task of this computer's that another one runs (AgentHookServer.ledgerRun); set once it exists.
  ledgerRun?: () => LedgerRun | undefined;
};

export function localOwns(): import('./types.ts').Capability[] {
  try { return statSync(process.env.HEYA_UPDATE_KEY || join(homedir(), '.config', 'heya', 'update-keys', 'mygo-update.key')).isFile() ? ['release-key'] : []; } catch { return []; }
}

const REPO_TTL_MS = 5 * 60_000;

// Only the local login snapshot survives a restart; load/peer freshness stays in memory.
const AGENTS_KEY = 'computer-agents';
const AGENTS_TTL_MS = 60 * 60_000;
export function agentStatusCache(store: Pick<Store, 'readMetadata' | 'metadata'>, now: () => number):
  Required<Pick<StatusDeps, 'seedAgents' | 'saveAgents'>> {
  return {
    seedAgents: () => {
      try {
        const value = store.readMetadata(AGENTS_KEY);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
        const { at, agents } = value as { at?: unknown; agents?: unknown };
        if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return undefined;
        const age = now() - at;
        if (age < 0 || age > AGENTS_TTL_MS || !Array.isArray(agents)) return undefined;
        if (!agents.every(agent => agent && typeof agent === 'object' && !Array.isArray(agent)
          && typeof agent.kind === 'string' && agent.kind.length > 0
          && (agent.ready === true || agent.ready === false || agent.ready === 'unknown'))) return undefined;
        return agents.map(({ kind, ready }) => ({ kind, ready }));
      } catch { return undefined; } // Includes corrupt JSON in metadata.
    },
    saveAgents: agents => { store.metadata(AGENTS_KEY, { at: now(), agents }); },
  };
}

export function startComputers(options: ComputersOptions, transport?: { dial: NonNullable<DirectoryDeps['dial']>; manual: boolean;
  protocolRange?: DirectoryDeps['protocolRange']; sample?: () => import('./types.ts').ComputerStatus; borrowRun?: import('./borrow.ts').Run; borrowHome?: string }): Computers | undefined {
  let identity;
  try { identity = readActiveCloudIdentity(join(options.home, 'cloud.json')); } catch { return undefined; }
  if (!identity || identity.revoked) return undefined;
  const device = identity.device;
  let subscriptions: Subscription[] = [], subscriptionsAt = 0;
  let repos: { at: number; list: { name: string; head: string }[] } | undefined;
  const name = hostname().replace(/\.local$/, '');
  const sampler = new StatusSampler({
    ...agentStatusCache(options.store, options.now),
    computer: device, name, boot: randomBytes(8).toString('hex'),
    // No fixed number of others' tasks here (「不做上限」): load alone decides, as for this heya's own.
    // A number set in settings (0 pauses) still holds.
    capacity: () => readSettings(options.home).capacity ?? NO_CAP,
    // Other computers' tasks running here now.
    running: () => Number((options.store.prepare("SELECT COUNT(*) AS n FROM computer_hosted h JOIN agent_tasks t ON t.id=h.task WHERE t.status='running'").get() as { n: number }).n),
    // Every heya task running here (its own and hosted): placement counts them on both computers alike.
    runningTasks: () => Number((options.store.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status='running'").get() as { n: number }).n),
    reserved: () => ({ cpu: 0, memMiB: 0 }),
    // A Claude Code this heya gives its own token (agent.claudeTokenCommand, sessions get CLAUDE_CODE_OAUTH_TOKEN) is
    // signed in for its tasks, whatever `claude auth status` says of the Mac's own sign-in (example-mac-b).
    agents: async () => {
      subscriptions = await localSubscriptions(options.home); subscriptionsAt = options.now();
      const token = (() => { try { return !!readConfig(options.home).agent?.claudeTokenCommand; } catch { return false; } })();
      return (await detectLocalClis(options.home)).map(cli => ({ kind: cli.kind === 'chatgpt' ? 'codex' : cli.kind,
        ready: cli.found && !cli.tooOld ? cli.kind === 'claude' && token ? true : cli.signedIn === null ? 'unknown' as const : cli.signedIn : false }));
    },
    // What only this computer has, checked as each status is read: the release signing key's file.
    // A regular file, as build-dist.sh's `-f` takes it (codex-sol review: a directory named by HEYA_UPDATE_KEY is no key).
    owns: localOwns,
    repos: () => {
      const now = options.now();
      if (!repos || now - repos.at > REPO_TTL_MS) repos = { at: now, list: codeRepos(join(homedir(), 'code')) };
      return repos.list;
    },
  });
  const sample = transport?.sample ?? (() => sampler.status());
  const syncVersion = (status: import('./types.ts').ComputerStatus) => JSON.stringify([
    status.boot, status.protocol, status.minProtocol, Array.isArray(status.features) ? [...status.features].sort() : [],
  ]);
  const refreshSyncRejections = (peer: string, status: import('./types.ts').ComputerStatus) => {
    const key = `computer-sync-version:${peer}`, version = syncVersion(status);
    if (options.store.readMetadata(key) === version) return;
    options.store.transaction(() => {
      for (const table of ['pause_sent2', 'setting_sent']) {
        if (options.store.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table))
          options.store.prepare(`UPDATE ${table} SET acked=0 WHERE peer=? AND acked=2`).run(peer);
      }
      options.store.metadata(key, version);
    });
  };
  const syncBlocked = new Map<string, string>();
  const recordSyncBlock = (peer: string, kind: 'pause' | 'setting' | 'provider' | 'duty', result: ReturnType<typeof compatibility>) => {
    const key = `${peer}:${kind}`;
    if (syncBlocked.get(key) === result) return;
    const line = `${kind === 'pause' ? '暂停' : kind === 'setting' ? '设置' : kind === 'provider' ? '供应商' : '值班'}同步已暂缓（${peer.slice(0, 8)}）：${result === 'local-too-old' ? '请更新本机后台' : '对方后台版本不支持'}`;
    options.log(line);
    seatsLog(options.home, { at: new Date(options.now()).toISOString(), sync: line });
    syncBlocked.set(key, result);
  };
  const directory: Directory = new Directory({ home: options.home, now: options.now, log: options.log, dial: transport?.dial, protocolRange: transport?.protocolRange,
    onQuiet: peer => markPeerWaitStale(options.store, peer),
    onRecovered: peer => handoff.refreshHosted(peer),
    onStatus: (status, peer) => {
      duty?.learn(status.triageDuty);
      const key = `computer-wire-status:${peer}`, result = directory.compatibility(status);
      if (options.providers && directory.providerAllowed(peer) && result !== 'compatible') recordSyncBlock(peer, 'provider', result);
      else syncBlocked.delete(`${peer}:provider`);
      if (result !== 'compatible' || options.store.readMetadata(key)) options.store.metadata(key,
        result === 'compatible' ? null : { status: { protocol: status.protocol, minProtocol: status.minProtocol }, at: options.now() });
    },
    providers: options.providers ? (peer, status, session, lastRev) => pullProviders(options.providers!, device, peer, status, session, lastRev, () => directory.providerAllowed(peer)) : undefined });
  options.providers?.configureSync(device, () => ({
    elsewhere: options.now() - subscriptionsAt <= 45_000 ? elsewhere(subscriptions, directory.list(), options.now()) : [],
    blocked: directory.list().filter(r => r.providerSyncError).map(r => ({ computer: r.name, reason: r.providerSyncError === 'key-changed' ? '对方公钥已变化，需要重新确认' : '供应商同步失败，等待重试' })),
  }), { name: peer => directory.list().find(row => row.id === peer)?.name,
    retry: (peer, uid) => retryProviders(options.providers!, device, peer, uid, directory) });
  const duty = options.triageDuty === undefined ? undefined : new DutyPeer(options.store, {
    self: device, name, aliases: localNames(options.home), list: () => directory.list(),
    post: async (id, path, body) => {
      let checked;
      try { checked = await directory.checkedSession(id); }
      catch (error) {
        if (!(error instanceof ComputerProtocolError)) throw error;
        recordSyncBlock(id, 'duty', error.result);
        return { status: 409, body: { error: 'computer-protocol' } };
      }
      if (!canSendRpc(checked.status, path)) {
        recordSyncBlock(id, 'duty', 'compatible');
        return { status: 409, body: { error: 'computer-old' } };
      }
      syncBlocked.delete(`${id}:duty`);
      const reply = await checked.session.request('POST', path, body, { timeoutMs: 15_000 });
      return { status: reply.status, body: JSON.parse(reply.body.toString()) };
    },
  }, options.triageDuty, options.now);
  // The owner's switches, kept the same on the account's other computers: applied from the inbox,
  // sent on the timer to each computer that says it takes them.
  const pauseContext = (): PauseSyncContext => {
    // Provider adoption can update credentials before the daemon's idle restart; use the current file.
    const config = readRaw(options.home);
    return { self: selfDevice(options.home), catalog: config.agentCatalogVersion === 1 ? config.agents as Catalog : undefined, accounts: config.accounts,
      log: line => { options.log(line); seatsLog(options.home, { at: new Date(options.now()).toISOString(), sync: line }); } };
  };
  bindPauseSync(options.store, pauseContext);
  const sendPauses = () => {
    refreshTable(options.store, () => syncTeam(options.store)); // what came from elsewhere, into the dispatch table
    const peers = directory.list().filter(row => takesPauses(row.id)).map(row => row.id);
    if (peers.length) sendOwedPauses(options.store, peers, pauseContext(), options.now());
  };
  const takes = (peer: string, kind: string) => {
    const status = directory.freshStatus(peer), result = directory.compatibility(status);
    const allowed = result === 'compatible' && canSend(status?.features, kind);
    if (status && (kind === 'pause' || kind === 'setting')) {
      refreshSyncRejections(peer, status);
      if (!allowed) recordSyncBlock(peer, kind, result);
      else syncBlocked.delete(`${peer}:${kind}`);
    }
    return allowed;
  };
  const takesPauses = (peer: string) => takes(peer, 'pause');
  // The owner's settings likewise: watched on the timer, sent to each computer that says it takes them.
  const settingsContext = (): SettingsSyncContext => ({ self: selfDevice(options.home), items: syncItems({ store: options.store, home: options.home, config: () => readConfig(options.home) }),
    log: line => { options.log(line); seatsLog(options.home, { at: new Date(options.now()).toISOString(), sync: line }); } });
  bindSettingsSync(options.store, settingsContext);
  const takesSettings = (peer: string) => takes(peer, 'setting');
  const sendSettings = () => {
    const ctx = settingsContext();
    observeSettings(options.store, ctx, options.now());
    const peers = directory.list().filter(row => takesSettings(row.id)).map(row => row.id);
    if (peers.length) sendOwedSettings(options.store, peers, ctx, options.now());
  };
  bindBackgroundComputers(options.store.db, () => directory.list());
  // The live guard file, as the hook server judges this Mac's own sessions (heya-guard-live-file).
  const liveGuard = () => { try { return parseGuard(readFileSync(guardPath(options.home), 'utf8')); } catch { return undefined; } };
  const handoff = new Handoff({ store: options.store, heyaHome: options.home, now: options.now, taskDir: options.taskDir, poke: options.poke,
    taskAction: options.taskAction, queueNow: options.queueNow, status: sample, taskStep: options.taskStep, switchSeat: options.switchSeat, outlet: options.outlet, kinds: options.kinds, log: options.log,
    judgeProtocol: status => directory.compatibility(status),
    peerStatus: device => directory.freshStatus(device),
    featuresOf: device => directory.freshStatus(device)?.features,
    nameOf: device => directory.list().find(row => row.id === device)?.name, moving: id => mover.moving.has(id), policy: liveGuard,
    send: async (peer, all) => {
      let checked;
      try { checked = await directory.checkedSession(peer); }
      catch (error) {
        if (!(error instanceof ComputerProtocolError) || error.result === 'unknown') throw error;
        const result = error.result;
        if (all.some(e => e.kind === 'pause')) recordSyncBlock(peer, 'pause', result);
        if (all.some(e => e.kind === 'setting')) recordSyncBlock(peer, 'setting', result);
        options.store.transaction(() => {
          for (const envelope of holdPauses(options.store.db, peer, holdSettings(options.store.db, peer, all, false), false))
            noteProtocolBlock(options.store, peer, envelope, options.now(), result);
        });
        return [];
      }
      const { session, status } = checked;
      const heldSettings = holdSettings(options.store.db, peer, all, canSend(status.features, 'setting'));
      if (heldSettings.length < all.length) recordSyncBlock(peer, 'setting', 'compatible');
      if (!canSend(status.features, 'pause') && heldSettings.some(e => e.kind === 'pause')) recordSyncBlock(peer, 'pause', 'compatible');
      return sendChecked(options.store.db, peer, heldSettings, () => canSend(status.features, 'pause'), async () => session, async (session, batch) => {
        const envelopes = options.store.transaction(() => {
          const rejectedStarts = new Set<string>();
          return batch.filter(e => {
            const taskEpoch = `${e.task}:${e.epoch}`;
            if (rejectedStarts.has(taskEpoch)) return false;
            if (canSendEnvelope(status.features, e)) return true;
            rejectUnsent(options.store, peer, e, options.now(), options.log, (peer, start) => handoff.takeBackUnsentStart(peer, start));
            if (isStart(e)) rejectedStarts.add(taskEpoch);
            return false;
          });
        });
        if (!envelopes.length) return [];
        const outgoing = envelopes.map(e => e.kind === 'ask' && typeof e.expiresAt === 'number' && typeof e.at === 'number'
          ? { ...e, expiresAt: askDeadline(e.expiresAt, e.at, status.features, liveGuard()?.ttlMs) } : e);
        const response = await session.request('POST', '/api/computer/inbox', { envelopes: outgoing }, { timeoutMs: 60_000 });
        if (response.status !== 200) throw new Error(`inbox ${response.status}`);
        const body = JSON.parse(response.body.toString()) as { stored?: unknown; pauses?: unknown };
        // A switch counts as there only when that heya says it took it as one (an older heya acks it unread).
        if (Array.isArray(body.pauses)) {
          const named = body.pauses.filter((id): id is string => typeof id === 'string');
          pausesAcked(options.store.db, peer, named); settingsAcked(options.store.db, peer, named); // the same answer names both
        }
        return Array.isArray(body.stored) ? body.stored.filter((id): id is string => typeof id === 'string') : [];
      }, pauseContext);
    } });
  const desk = new BorrowDesk({ store: options.store, now: options.now, log: options.log, guard: liveGuard, run: transport?.borrowRun, home: transport?.borrowHome });
  // A hosted task's session borrowing from where it came from (hook server op `borrow`).
  const borrow = (taskId: number, payload: Record<string, unknown>) => borrowForTask(options.store, taskId, payload, async (origin, body, timeoutMs) => {
    let session;
    try { ({ session } = await directory.checkedSession(origin)); }
    catch (error) {
      if ((error as { code?: string }).code === 'computer-protocol') return { status: 409, body: { error: 'computer-protocol' } };
      throw error;
    }
    const response = await session.request('POST', '/api/computer/borrow', body, { timeoutMs });
    return { status: response.status, body: JSON.parse(response.body.toString() || '{}') };
  });
  // Where a hosted task started: its ledger calls. An answer of 4xx is a refusal (an older heya has no such route, not its task).
  const sendLedger = async (origin: string, body: LedgerCall): Promise<LedgerAnswer> => {
    let session;
    try { ({ session } = await directory.checkedSession(origin)); }
    catch (error) {
      if (!(error instanceof ComputerProtocolError)) throw error;
      throw Object.assign(new Error('computer-protocol'), { code: 'computer-protocol', refused: true });
    }
    const response = await session.request('POST', '/api/computer/ledger', body, { timeoutMs: 90_000 });
    if (response.status >= 400 && response.status < 500) throw Object.assign(new Error(response.status === 404 ? 'old-origin' : `http-${response.status}`), { refused: true });
    if (response.status !== 200) throw new Error(`ledger ${response.status}`);
    return JSON.parse(response.body.toString() || '{}') as LedgerAnswer;
  };
  const ledgerDesk = new LedgerDesk({ store: options.store, now: options.now, log: options.log,
    run: (task, cause, call) => { const run = options.ledgerRun?.(); if (!run) throw new Error('hook server not up'); return run(task, cause, call); } });
  const ledger = (taskId: number, call: LedgerOp) => ledgerForTask(options.store, taskId, call, sendLedger, options.now);
  let resending = false;
  const resend = () => { if (resending) return; resending = true; void resendLedger(options.store, sendLedger, options.now).catch(error => options.log(`computers: ledger resend failed: ${(error as Error).message}`)).finally(() => { resending = false; }); };
  const offerPage = () => {
    const offers = liveModels(options.store, options.home, sampler.status()).offers;
    return { offers, offerRev: createHash('sha256').update(JSON.stringify(offers)).digest('hex') };
  };
  const status = () => ({ ...sampler.status(), ...transport?.protocolRange, triageDuty: duty?.status(), offerRev: offerPage().offerRev, features: [EXACT_FEATURE, NO_DEADLINE_ASK_FEATURE, PAUSE_SYNC_FEATURE, SETTINGS_SYNC_FEATURE, UNSUPPORTED_FEATURE, TASK_QUEUE_NOW_FEATURE, ...(options.queueNow ? [TASK_AUTO_QUEUE_NOW_FEATURE] : []), ...(options.providers ? [PROVIDER_SYNC_FEATURE] : [])],
    ...(options.providers ? { providersRev: options.providers.snapshot().providersRev } : {}), subscriptions: options.now() - subscriptionsAt <= 45_000 ? subscriptions : [] });
  const undo = new ComputerUndo(options.store, async (peer, path, body, timeoutMs) => {
    const { session, status } = await directory.checkedSession(peer);
    if (!canSendRpc(status, path)) return { status: 409, body: { error: 'computer-old' } };
    const reply = await session.request('POST', path, body as object, { timeoutMs });
    return { status: reply.status, body: JSON.parse(reply.body.toString()) };
  }, (id, input) => options.taskUndo?.(id, input) ?? Promise.resolve({ status: 'idle', error: 'undo-unavailable' }), options.now,
    taskSendGate(options.store, peer => directory.freshStatus(peer), options.now, undefined, status => directory.compatibility(status)));
  const localToday = new LocalToday({ ...options.todaySources, db: options.store.db }, options.now);
  const routes = new ComputerRoutes({ status, today: localToday.handle, todayAllowed: id => directory.todayAllowed(id), peerKey: id => directory.peerKey(id), now: Date.now, onStatusPull: id => handoff.refreshHostedAfterGap(id), seen: id => directory.heard(id),
    incompatible: peer => incompatible(directory.compatibility(directory.freshStatus(peer))),
    handlers: { ...(options.providers ? providerHandlers(options.providers, device, from => directory.providerAllowed(from)) : {}),
      ...(duty ? { [`POST ${MIRROR}`]: duty.mirror.bind(duty), [`POST ${HANDOVER}`]: duty.handover.bind(duty) } : {}),
      'GET /api/computer/offers': () => ({ status: 200, body: offerPage() }), 'POST /api/computer/inbox': (from, body) => handoff.inbox(from, body), 'POST /api/computer/borrow': (from, body) => desk.handle(from, body),
      'POST /api/computer/ledger': (from, body) => ledgerDesk.handle(from, body),
      'POST /api/computer/undo-offer': (from, body) => undo.handle(from, body),
      'POST /api/computer/undo': (from, body) => undo.handle(from, body, true),
      'POST /api/computer/stop': (from, body) => handoff.stop(from, body) } });
  const mover = new Mover({ store: options.store, now: options.now, log: options.log, self: sample, computers: () => directory.list(),
    kinds: options.kinds, kick: () => { void handoff.tick(); }, poke: options.poke, ...(options.pinned ? { pinned: options.pinned } : {}),
    ...(options.asleep ? { asleep: options.asleep } : {}), policy: liveGuard,
    stop: async (peer, originTask, epoch) => {
      const response = await (await directory.checkedSession(peer)).session.request('POST', '/api/computer/stop', { task: originTask, epoch }, { timeoutMs: 120_000 });
      return response.status === 200 && (JSON.parse(response.body.toString()) as { stopped?: unknown }).stopped === true;
    } });
  // A computer gone quiet whose heya is no longer loaded there is loaded again over SSH (heal.ts).
  // A test's own transport never reaches a real Mac over SSH.
  const heal = new RemoteHeal({ now: options.now, log: options.log, rows: () => directory.list(), ssh: () => [...readRegistry(options.home).computers, ...healHosts(options.home)],
    ...(transport ? { ensure: async () => ({ code: null, out: 'test transport' }) } : {}) });
  const relay = handoff.relay.bind(handoff);
  options.store.taskReportRelays.add(relay);
  const offReport = () => { options.store.taskReportRelays.delete(relay); };
  if (!transport?.manual) { sampler.start(); directory.start(); }
  const tick = () => {
    try { sendPauses(); } catch (error) { options.log(`computers: switches not sent: ${(error as Error).message}`); }
    try { sendSettings(); } catch (error) { options.log(`computers: settings not sent: ${(error as Error).message}`); }
    const sent = handoff.tick();
    resend();
    try { mover.watch(); } catch (error) { options.log(`computers: watch failed: ${(error as Error).message}`); }
    try { heal.check(); } catch (error) { options.log(`computers: heal failed: ${(error as Error).message}`); }
    return sent;
  };
  const timer = transport?.manual ? undefined : setInterval(() => { void tick(); }, 5_000);
  timer?.unref();
  // Tasks sent to a computer that has not taken them yet count against its slots.
  const pending = (peer: string) => Number((options.store.prepare("SELECT COUNT(*) AS n FROM computer_away WHERE peer=? AND remote IS NULL AND refused IS NULL").get(peer) as { n: number }).n);
  const place = (input: PlaceInput): string | null | undefined => {
    // Files too large for the first envelope stay in this Mac's inbox: the task runs here.
    const tooBig = input.attachments.length > 0 && !attachmentsFitEnvelope(input.attachments);
    if (readSettings(options.home).enabled === false || tooBig) return input.attachments.length ? null : undefined;
    const others = directory.readings().map(r => {
      const pendingHere = pending(r.status.computer);
      return { ...r, status: { ...r.status, running: r.status.running + pendingHere,
        ...(r.status.runningTasks == null ? {} : { runningTasks: r.status.runningTasks + pendingHere }) } };
    });
    // Without this Mac's rules to send along, nothing goes elsewhere (handoff policyOf).
    if (!others.length || !liveGuard()) return undefined;
    const now = options.now();
    const self = sample();
    const needs = needsOf({ title: input.title, prompt: input.prompt, cwd: input.cwd, agents: [options.kinds[0] ?? 'claude'], home: 'local', homeName: self.name });
    // A task another task started: where that one runs, when that computer can take it.
    const parent = input.parent ? options.store.agentTask(input.parent) : undefined;
    const withParent = parent ? (isPeerMachine(parent.machine) ? peerOf(parent.machine) : parent.machine ? undefined : 'local') : undefined;
    const placed = placeTask(needs, { status: self, receivedAt: now }, others, now, withParent, undefined, status => directory.compatibility(status));
    const short = (id: string) => id === 'local' ? 'local' : id.slice(0, 8);
    options.log(JSON.stringify({ event: 'computer-placement', computer: placed.computer, reason: placed.reason, ...(needs.stays ? { stays: needs.stays } : {}),
      pressure: placed.pressure.map(p => ({ computer: short(p.computer), value: Math.round(p.value * 100) / 100,
        ...(p.parts ? { cpu: Math.round(p.parts.cpu * 100) / 100, mem: Math.round(p.parts.mem * 100) / 100,
          ...(p.parts.gpu === undefined ? {} : { gpu: Math.round(p.parts.gpu * 100) / 100 }) } : {}) })),
      ...(placed.excluded ? { excluded: placed.excluded.map(e => ({ computer: short(e.computer), why: e.why })) } : {}) }));
    return placed.computer === 'local' ? null : peerMachine(placed.computer);
  };
  const pin = (input: PlaceInput, device: string): { name: string } | { error: string } => {
    const row = directory.list().find(r => r.id === device && r.mode === 'peer');
    const refused = ((): string | undefined => {
      if (readSettings(options.home).enabled === false) return 'computer-off';
      // Files too large for the first envelope stay in this Mac's inbox (as place above).
      if (input.attachments.length > 0 && !attachmentsFitEnvelope(input.attachments)) return 'computer-files';
      if (!row) return 'computer';
      if (!liveGuard()) return 'computer-off';
      // A folder of this Mac's that is not a repo there has no counterpart on the other one.
      if (typeof input.cwd === 'string' && input.cwd !== '' && !inCodeRepo(input.cwd)) return 'computer-dir';
      const self = sample();
      const needs = needsOf({ title: input.title, prompt: input.prompt, cwd: input.cwd, agents: [options.kinds[0] ?? 'claude'], home: 'local', homeName: self.name });
      return pinRefusal(needs, row.reading, options.now(), status => directory.compatibility(status));
    })();
    options.log(JSON.stringify({ event: 'computer-pin', computer: device.slice(0, 8), refused: refused ?? null }));
    return refused || !row ? { error: refused ?? 'computer' } : { name: row.name };
  };
  const named = (name: string) => namedPeer(directory.list(), readRegistry(options.home).computers, name);
  const away = { forward: (task: AgentTask) => handoff.forward(task), action: handoff.action.bind(handoff), select: handoff.select.bind(handoff) };
  return { duty, localToday, undo, routes, tick, directory, sampler, handoff, borrow, ledger, mover, away, list: () => directory.list(), place, pin, named, status, name: () => sampler.status().name,
    stop: () => { clearInterval(timer); offReport(); sampler.stop(); directory.stop(); } };
}
