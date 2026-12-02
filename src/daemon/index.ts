import { isWindows, manualDaemon, prepareHcRuntime, protectStateDirectory, verifyStartupState } from '../platform/index.ts';
import { stableRoot } from '../release.ts';
import { routerComputerTaskAction } from './computer-task-action.ts';
import { topicClassifier } from './topic-classifier.ts';
import { relayService, startDaemonRelay, windowsTrial } from './relay-fallback.ts';
import { recoverTaskTopics, taskTopicRouting } from '../agent/task-topic-routing.ts';
import { redact } from '../security/redact.ts';
import { checkTaskInvariants } from '../channels/app/task-columns.ts';
import { askHalfway } from '../channels/app/task-halfway.ts'; import { localSocketPath, relaySocketPath } from '../channels/app/origin.ts';
import { prepareAgy } from './agy.ts'; import { saveCatalogModels } from '../agents/model-refresh.ts';
import { startCatalogRefresh } from '../agents/catalog-refresh-timer.ts';
import { resumeAgentCutover, prepareCatalogDispatch, activateAgentCatalog, rememberCatalogConfig, catalogFailureReason } from '../agents/startup.ts';
import { refreshSourceModels, sourceModels } from '../free/catalog.ts';
import { computerOp } from '../computers/hook-ops.ts';
import { settingsRev } from '../store/settings-rev.ts';
import { assertAccountMigrationComplete } from '../agents/account-migration-guard.ts';
import { say, useStoredLang } from '../l10n/index.ts';
import { daemonPlugins } from './plugins.ts'; import { daemonDoctor, sweepDoctorTerminals } from './doctor.ts';
import { startCircleWatch } from '../channels/app/circle-watch.ts';
import { startCircleInbox } from '../channels/app/circle-throw.ts';
import { initializeTeam, syncTeam } from '../team/service.ts';
import { todayAiwState } from '../team/seat-health.ts';
import { currentRoster, currentPausedSeats } from '../team/context.ts';
import { deliverAgentSchedules } from '../agent/schedules.ts';
import { recordPrivacy, recordPrivacyEverywhere, watchPrivacyRequests } from '../setup/privacy.ts';
import { isPoolAccount } from '../setup/xhz-pool.ts';
import { ReviewRunner, type ReviewSpawn } from '../review/runner.ts';
import { APP_OUTLET, defaultOutlet } from '../channels/outlet.ts';
import { startTask, taskData, switchTaskSeat } from '../agent/tasks.ts';
import { DirLock } from '../agent/dir-lock.ts'; import { LoadGate } from '../agent/load-gate.ts';
import { TaskWorktrees } from '../agent/task-worktree.ts';
import { boundHere } from '../agent/remote-task.ts';
import { alertCheckout } from './checkout.ts'; import { notifyMigration, type MigrationFailure } from '../providers/migrate.ts'; import { enqueueLocalAlert } from '../store/local-alerts.ts';
import { armWatchdogAfterStart, publishWatchdogMode } from './watchdog.ts'; import { watchResources } from './resources.ts';
import { homedir } from 'node:os';
import { alertViews, claudeProbe, readTokenRecord, tokenStamp, type ProbeResult, type TokenRecord } from '../agent/claude-auth.ts';
import { cliAlertMessage, cliProbe, cliVersion, cliWatcher, sendCliAlert, type CliWatchDeps } from '../agent/cli-watch.ts';
import { notifyCliProbe, notifyToolkit } from '../channels/app/notify.ts';
import { taskMachine, type PlaceInput } from '../agent/placement.ts';
import { bindActiveConfig, mainBackupLabel, mainBackupSeats, pickLogin, pickMetered } from '../agents/compat.ts';
import { bundledAiw, dispatchPaths } from '../seats/runtime.ts';
import { aiwProgram } from '../agent/aiw-config.ts';
import { CLAUDE_MODELS, runClaudeAlias, runCodexModels } from '../seats/models.ts';
import { readDispatch } from '../seats/dispatch.ts';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig, type AgentConfig, type Config } from '../config/index.ts';
import { setFeedbackDrafts } from '../agent/feedback.ts';
import { setHeyaSkills } from '../agent/skills.ts';
import { httpFetch, type Fetch } from '../skills/catalog.ts';
import { defaultElsewhere, adopt as adoptSkills, sweep as sweepSkills, type ElsewhereRoot, type Home as SkillsHome } from '../skills/home.ts';
import { whitelisted } from '../channels/app/skill-routes.ts';
import { pendingFeedback } from '../store/feedback.ts';
import type { Herdr } from '../agent/herdr.ts';
import type { AgentRouter } from '../agent/router.ts';
import { progressDisplay } from './progress-display.ts';
import type { listenHookSocket } from '../agent/hook-socket.ts';
import { resolveApiKey, resolveClaudeToken, resolveDiscordTokenWithRetry, type TokenRetryOptions } from '../config/key.ts';
import { claudeApiSettings, codexApiConfig } from '../agent/api.ts';
import { rotateLogs } from './logs.ts';
import { archiveTranscripts, transcriptArchiver } from '../agent/transcript-archive.ts';
import { terminalPlace, terminalResolver } from './terminal.ts';
import { nativeAware, openNative } from './native.ts';
import type { Core } from '../core/index.ts';
import { Store, readPragmas } from '../store/index.ts';
import { backfillCategories, setRecordJobs } from '../store/categories.ts';
import { FileChannel } from '../channels/file/index.ts';
import { ChannelFatalError, type Channel } from '../channels/types.ts';
import type { ChannelKind } from '../channels/outlet.ts';
import { acceptMessage } from '../channels/guard.ts';
import type { AppChannel, AppChannelOptions } from '../channels/app/index.ts';
import { deliver } from '../outbox/index.ts';
import { acquireLock, LockReplacedError } from './lock.ts';
import { busy } from './restart.ts';
import { AccountsApi } from '../channels/app/accounts.ts'; import { createProviders, finishCandidateProviders, initializeProviders, notifyProviderSync, upgradeProviderIdentity } from './providers.ts';
import { cachedCloudLock } from '../cloud/lock.ts';
import { recordDeployBoot, recordAccountsRestart, recordAccountsRestartDeadline, type DeployBoot } from './deploy-restart.ts';
import { captureSourceCommit, watchSource } from './source-watch.ts';
import { restartWhenAccountsIdle, RESTART_CHECK_MS, RESTART_DUE, RestartQueue } from './restart-queue.ts';
import { ENGINE_CHECK_MS, ENGINE_REPLACED, daemonEngine, replacedWith } from './engine.ts';
import { dueSchedules, localTime, submitSchedule } from '../schedule/index.ts';
import { dailyBackup } from '../backup/index.ts';
import { stopTools } from '../tools/index.ts';
import { toolkitAlertMessage, toolkitWatcher, runUse, type UseRun } from '../toolkit/index.ts';
export const SHUTDOWN_TIMEOUT_MS = 8_000;
export type DaemonOptions = {
  // `heya daemon` dialled the relay itself before loading this module, no relay service running (relay-fallback.ts).
  relay?: import('./relay-fallback.ts').DaemonRelay;
  openCore?: typeof Core.open;
  // The Discord channel (the file transport stands in for it).
  channel?: (config: Exclude<Config['discord'], { transport: 'none' }>, store: Store) => Channel;
  // Test-only: channels of other kinds, such as a fake App channel, used instead of the ones built from config.
  extraChannels?: (store: Store) => Partial<Record<Exclude<ChannelKind, 'discord'>, Channel>>;
  // Test-only: builds the App channel from the options made from the `app`
  // config section (tests swap in port 0, a clock or short intervals).
  appChannel?: (options: AppChannelOptions) => AppChannel;
  herdr?: (config: AgentConfig) => Pick<Herdr, 'prompt' | 'getAgent' | 'createWorkspace' | 'paneTerminal' | 'closeWorkspace' | 'startClaude' | 'readAgent'>;
  now?: () => Date;
  spawn?: ReviewSpawn;
  tokenRetry?: TokenRetryOptions;
  // Test-only: replaces SHUTDOWN_TIMEOUT_MS.
  shutdownTimeoutMs?: number;
  // Test-only: the short Claude call that says whether Claude answers again; a fake runtime has none otherwise.
  claudeProbe?: (token: string | undefined) => Promise<ProbeResult>;
  // Test-only: how the CLIs' versions are read and probed; with a fake runtime there is no check otherwise.
  cliWatch?: Pick<CliWatchDeps, 'version' | 'probe'>;
  // Test-only: how `use` runs on each Mac for the Toolkit page; with a fake runtime there is no check otherwise.
  toolkit?: UseRun;
  providerMigration?: Omit<import('../providers/migrate.ts').MigrationDeps, 'heyaHome' | 'notify'>;
  // Test-only: the engine.json to look at, and how often, as if the daemon ran from that engine.
  engine?: { file: string; everyMs?: number };
  // Batched restarts: how often the daemon looks; tests shorten it.
  restartCheckMs?: number;
  providerTrial?: ReturnType<typeof windowsTrial>; // Test-only Host activation.
  windowsService?: (ready: boolean) => void;
  windowsActiveChanged?(): boolean;
  // Test-only: how the skills page reaches the store and GitHub, and other programs' skills folders; the network and the usual three otherwise.
  skillFetch?: Fetch; skillsElsewhere?: readonly ElsewhereRoot[];
};
// Thrown into a channel's receive once the daemon has halted: the channel stops
// there, and what it has not handed over stays unadmitted (the file transport
// reads it again on the next start). Not a failure of the receive.
class AdmissionHalted extends Error {}
export async function daemon(home: string, options: DaemonOptions = {}) {
  verifyStartupState(home);
  const sourceCommit = captureSourceCommit();
  assertAccountMigrationComplete(home);
  const configAt = Date.now(), config = readConfig(home);
  const taskKinds = [...new Set([config.agent?.kind ?? 'claude', 'claude', 'codex', 'agy', 'native-api'])];
  try { rotateLogs(home); } catch { console.error('Log rotation failed'); }
  if (config.discord.transport === 'file') console.error('警告：file 传输仅用于测试');
  const token = config.discord.transport === 'discord' ? await resolveDiscordTokenWithRetry(config.discord, options.tokenRetry) : undefined;
  const apiKey = await resolveApiKey(config.model);
  protectStateDirectory(join(home, 'agent'));
  mkdirSync(join(home, 'agent', 'tasks'), { recursive: true, mode: 0o700 });
  // A friend's seats made from the accounts: the recommended orders, which the roles the friend did not change follow.
  const recommendedRoles = config.seats && config.aiwConfig === dispatchPaths(home).aiwConfig ? config.seatRoles : undefined;
  let release;
  try { release = acquireLock(join(home, 'daemon.lock')); assertAccountMigrationComplete(home); }
  catch (error) {
    release?.();
    if (error instanceof LockReplacedError) {
      console.error(error.message); process.exitCode = 75;
      let diagnosticStore: Store | undefined;
      try { diagnosticStore = new Store(join(home, 'heya.db')); diagnosticStore.metadata('lastError', error.message); }
      catch { console.error('Lock diagnostic write failed'); }
      finally { try { diagnosticStore?.close(); } catch { console.error('Daemon cleanup failed'); } }
      return;
    }
    throw error;
  }
  let store: Store | undefined, core: Core | undefined;
  // Each outlet's channel by kind: Discord (or the file transport) and, from phase 1, the App.
  const channels = new Map<ChannelKind, Channel>();
  let endpoints: import('../agent/endpoint.ts').AgentEndpointManager | undefined;
  let freeBridge: import('../free/bridge.ts').Bridge | undefined;
  let router: AgentRouter | undefined;
  let native: import('../agent/native/runtime.ts').NativeRuntime | undefined;
  let reviewRunner: ReviewRunner | undefined;
  // The owner's other computers over the relay (src/computers/).
  let computers: import('../computers/index.ts').Computers | undefined;
  // The hook server's ledgerRun, once it is up: what another computer's run of a task here asks of its ledger.
  let ledgerRunner: import('../computers/ledger.ts').LedgerRun | undefined;
  let app: AppChannel | undefined;
  let plugins: ReturnType<typeof daemonPlugins> | undefined;
  let progress: import('../agent/progress.ts').AgentProgress | undefined;
  let hookSocket: Awaited<ReturnType<typeof listenHookSocket>> | undefined;
  let closingHookSocket: Promise<void> | undefined;
  let cleanupError: unknown;
  const clean = async (operation: () => unknown) => {
    try { await operation(); } catch (error) { cleanupError ??= error; console.error('Daemon cleanup failed'); }
  };
  const closeHookSocket = () => {
    if (hookSocket && !closingHookSocket) closingHookSocket = clean(() => hookSocket!.close());
    return closingHookSocket;
  };
  let exitCode = 0, deployBoot: DeployBoot | undefined, accountRestart = false;
  let lockTimer: ReturnType<typeof setInterval> | undefined;
  let engineTimer: ReturnType<typeof setInterval> | undefined;
  let restartTimer: ReturnType<typeof setInterval> | undefined;
  let stopCircleWatch: (() => void) | undefined, stopCircleInbox: (() => void) | undefined, stopCatalogRefresh: (() => void) | undefined;
  let stopResources: (() => void) | undefined, stopSourceWatch: (() => void) | undefined, stopPrivacyWatch: (() => void) | undefined;
  let stopping = false;
  // Chores still waiting on the small model (task-title.ts) are dropped on the way out.
  const chores = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let closingCore: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let scheduledWork: Promise<void> | undefined;
  let archive: ReturnType<typeof transcriptArchiver> | undefined;
  let archivedAt = -Infinity;
  let cliWatch: ReturnType<typeof cliWatcher> | undefined;
  let toolkit: ReturnType<typeof toolkitWatcher> | undefined;
  let services: { tick(at: number): void } | undefined;
  let triage: ReturnType<typeof import('../triage/start.ts').startTriage>;
  let feishu: import('../feishu/watch.ts').FeishuWatcher | undefined;
  // Every channel receives and delivers in tasks of its own, so one that is slow
  // or stuck never holds up another. The loop starts a task when the previous
  // one of its kind has finished; shutdown waits for those still running.
  const tasks = new Map<string, Promise<void>>();
  // A task's error ends the daemon, as it did when the loop ran the work itself.
  let failure: { error: unknown } | undefined;
  // Set once the loop has ended for any reason.
  let leaving = false;
  const trial = options.providerTrial ?? windowsTrial(home);
  let trialPending = trial !== undefined;
  const halted = () => stopping || leaving || failure !== undefined;
  const launch = (key: string, work: () => Promise<unknown>) => {
    if (tasks.has(key) || halted()) return;
    tasks.set(key, work().then(() => {}, error => { if (!(error instanceof AdmissionHalted)) failure ??= { error }; })
      .finally(() => { tasks.delete(key); }));
  };
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  let restartWanted = false, providerReloadPending = false;
  const accountsApi = new AccountsApi({ heyaHome: home, repoRoot: stableRoot(), changed: () => accountsChanged(),
    installed: () => { const main = store?.currentAgentSession('main'); if (main) store!.setAgentSessionOptions(main.id, { pendingAction: 'restart' }); }, restarting: () => restartWanted, log: line => console.error(line), now: Date.now }); const providersApi = createProviders({ heyaHome: home, starting: trial && (() => trialPending), keychain: options.providerMigration?.keychain, changed: () => accountsChanged(),
      notifySync: state => { if (store) notifyProviderSync(store, config.app ? APP_OUTLET : defaultOutlet(config.discord), state); },
      migration: { notify: failure => { if (store) notifyMigration(store, config.app ? APP_OUTLET : defaultOutlet(config.discord), failure); } } });
  let windingDown: Promise<void> | undefined;
  const windDown = () => windingDown ??= (async () => {
    options.windowsService?.(false);
    leaving = true;
    chores.abort();
    accountsApi.stop(); // a ChatGPT sign-in ends on every way out, the error path too
    reviewRunner?.stop();
    computers?.stop();
    stopTools();
    clearInterval(timer);
    clearInterval(lockTimer);
    clearInterval(engineTimer);
    clearInterval(restartTimer);
    stopCircleWatch?.(); stopCircleInbox?.(); stopCatalogRefresh?.();
    void plugins?.stop();
    stopPrivacyWatch?.(); stopSourceWatch?.(); stopResources?.();
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const finished = await Promise.race([Promise.all(tasks.values()).then(() => true),
      new Promise<false>(resolve => { expiry = setTimeout(resolve, shutdownTimeoutMs, false); })]);
    clearTimeout(expiry);
    if (!finished) { if (accountRestart) cleanupError ??= new Error('Daemon wind-down deadline exceeded'); console.error('Daemon wind-down deadline exceeded; in-flight sends uncertain'); }
  })();
  const closeCore = () => {
    if (core && !closingCore) {
      closingCore = core.close();
      // Observe rejection immediately, even while receive/deliver is still pending.
      void closingCore.catch(() => {});
    }
  };
  // Every way out gets the shutdown deadline once: a stop from the start, an error from the cleanup.
  const armDeadline = () => {
    deadline ??= setTimeout(() => {
      console.error('Daemon shutdown deadline exceeded; exiting with in-flight sends uncertain');
      if (accountRestart) recordAccountsRestartDeadline(store, deployBoot);
      process.exit(exitCode || (stopping ? 0 : 1)); // an error's way out stays a failure, so launchd starts again
    }, shutdownTimeoutMs);
  };
  const stop = () => {
    if (stopping) return;
    stopping = true;
    options.windowsService?.(false);
    chores.abort();
    void closeHookSocket();
    reviewRunner?.stop();
    computers?.stop();
    stopTools();
    clearInterval(timer);
    clearInterval(lockTimer);
    clearInterval(engineTimer);
    clearInterval(restartTimer);
    stopCircleWatch?.(); stopCircleInbox?.(); stopCatalogRefresh?.();
    void plugins?.stop();
    stopPrivacyWatch?.(); stopSourceWatch?.(); stopResources?.();
    armDeadline();
    for (const channel of channels.values()) {
      try { channel.stop(); } catch (error) { if (accountRestart) cleanupError ??= error; console.error('Channel stop failed'); }
    }
    try { closeCore(); } catch (error) { if (accountRestart) cleanupError ??= error; console.error('Core close failed'); }
    accountsApi.stop();
  };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  const accountsChanged = () => {
    if (isWindows && !options.windowsService) { console.error(manualDaemon); return; }
    if (restartWanted || stopping) return;
    restartWanted = true;
    restartWhenAccountsIdle(() => stopping, () => busy(store!.db, Date.now()), () => accountsApi.signingIn(), () => { accountRestart = true; exitCode = options.windowsService ? RESTART_DUE : 75; stop(); });
  };
  let teamClassifier: import('../team/classify.ts').Classifier | undefined;
  let inbox: import('../cloud/roster-inbox.ts').RosterInbox | undefined;
  // An old config found beside the cut-over database and replaced at this start: the owner is told.
  let configSetAside: string | undefined, relay = options.relay;
  try {
    if (!isWindows) publishWatchdogMode(home, !!config.agent);
    if (isWindows && !options.engine && config.app && !relay) relay = startDaemonRelay(home);
    store = new Store(join(home, 'heya.db'), { owner: true });
    deployBoot = recordDeployBoot(store, await sourceCommit);
    const providerDeps = { ...options.providerMigration, notify: (failure: MigrationFailure) =>
      notifyMigration(store!, config.app ? APP_OUTLET : defaultOutlet(config.discord), failure) };
    if (!trialPending) await initializeProviders(providersApi, home, providerDeps, console.error, true);
    Object.assign(config, readConfig(home));
    stopSourceWatch = await watchSource({ db: store.db, initial: await sourceCommit, now: () => (options.now?.() ?? new Date()).getTime() });
    if (stopping) { stopSourceWatch(); return; }
    if (resumeAgentCutover(store, home, aside => { configSetAside = aside; }) || activateAgentCatalog(store, config, home, stableRoot())) {
      for (const key of ['seats', 'seatRoles', 'plannedSeats'] as const) delete config[key];
      Object.assign(config, readConfig(home));
    }
    if (config.agentCatalogVersion !== 1 && (config.agent || config.seats)) {
      const reason = catalogFailureReason() ?? '原因没有记下来，详见后台日志';
      // launchd's KeepAlive restarts an unsuccessful exit, and a failure that cannot fix itself
      // would loop every ThrottleInterval ('s crash loop). Stopping with exit 0 is the
      // deliberate stop launchd leaves alone, as when yielding to a standby machine.
      throw Object.assign(new Error(`Agent 名录切换没有完成：${reason}。后台停下，不带着半旧的设置运行；修好原因后运行 heya daemon restart --now`),
        { stopWithoutRestart: true });
    }
    useStoredLang(store); // the language Heya showed last
    inbox = new (await import('../cloud/roster-inbox.ts')).RosterInbox({ home, store, log: line => console.error(line) });
    inbox.start();
    const boot = { store: Math.round(performance.now()), core: 0 };
    // `heya account …` or `heya ai small-model` from a task or the terminal asked for the next start: the same idle restart as Heya's AI page.
    const restartCheck = setInterval(() => { try { if (!trialPending && (settingsRev(store!.db).restartAt ?? 0) >= configAt) { clearInterval(restartCheck); accountsChanged(); } } catch { /* Closed. */ } }, 2000);
    restartCheck.unref();
    const homeChannelId = config.discord.transport === 'discord' ? config.discord.homeChannelId : undefined;
    const alertOutlet = config.app ? APP_OUTLET : defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId });
    store.setEventOutlets({ ownerUserId: config.discord.ownerUserId, homeChannelId, alertOutlet });
    void alertCheckout(store, alertOutlet, (options.now?.() ?? new Date()).getTime(), () => stopping);
    stopResources = watchResources(home, store, () => (options.now?.() ?? new Date()).getTime());
    setRecordJobs(store.db, config.app?.highlights?.records ?? []);
    try { backfillCategories(store.db); } catch { console.error('Event categories could not be filled in; older events stay without one'); }
    try { armWatchdogAfterStart(store, home, alertOutlet, (options.now?.() ?? new Date()).getTime()); } catch (error) { console.error(`daemon: watchdog alert not written (${error instanceof Error ? error.message : 'error'})`); }
    const runningCommit = await sourceCommit;
    store.transaction(() => { store!.metadata('pid', process.pid); store!.metadata('startedAt', new Date().toISOString()); store!.metadata('sourceCommit', runningCommit); });
    store.metadata('backupAt', config.backup!.at);
    // What macOS grants the daemon (Settings → Permissions in Heya, heya privacy).
    recordPrivacy(home);
    // Again, task sessions too, when Heya opens Settings → Permissions, never on a timer (：切换时检查一次).
    if (!isWindows) stopPrivacyWatch = watchPrivacyRequests(home, () => recordPrivacyEverywhere(home, config.agent && { hcBin: config.agent.hcBin, hcSession: config.agent.herdrSession }));
    store.recoverSending();
    recoverTaskTopics(store, (options.now?.() ?? new Date()).getTime());
    // Refresh the official catalog for App model picks and 小浣熊 pool prices.
    if (Object.values(config.accounts ?? {}).some(a => a.kind === 'api' && a.free === 'xhz')
      || Object.values(config.agents ?? {}).some(def => Object.values(def.accounts).some(a => isPoolAccount(a)))) await refreshSourceModels();
    await prepareCatalogDispatch(store, config, home, stableRoot());
    if (config.agentCatalogVersion === 1) saveCatalogModels(store, config, home, { codex: [], claude: CLAUDE_MODELS, agy: await prepareAgy(home, config) }, sourceModels());
    bindActiveConfig(store, config, isWindows);
    initializeTeam(store, config, Date.now(), stableRoot());
    // aiw's table: one that cannot be written now waits for the next settings change.
    try { syncTeam(store); } catch (error) { console.error(`派活表同步失败，派单可能暂停：${error instanceof Error ? error.message : String(error)}`); }
    lockTimer = setInterval(() => {
      if (release.intact()) return;
      const hint = 'daemon lock file replaced; stopping';
      console.error(hint);
      exitCode = 75;
      try { store!.metadata('lastError', hint); }
      catch { console.error('Lock diagnostic write failed'); }
      finally { stop(); }
    }, 5_000);
    const { file: engineFile, commit: engine } = daemonEngine(options.engine);
    store.metadata('engine', engine);
    // Its LaunchAgents, written by an earlier engine, name Heya in Login Items from now on (launchd.ts).
    if (!isWindows && !options.engine && engine !== null && process.env.XPC_SERVICE_NAME === 'ai.heya.daemon') (await import('./launchd.ts')).associateOwnAgents();
    // Heya for friends drafts feedback for the friend to send: the agent is told, Heya gets the drafts.
    setFeedbackDrafts(engine !== null);
    // A friend's agent makes skills under <home>/skills and reads them where the sessions' plugin links them.
    setHeyaSkills(engine !== null ? join(resolve(home), 'agent', 'plugin', 'skills') : null);
    mkdirSync(join(home, 'skills'), { recursive: true, mode: 0o700 });
    // The skills page  manages <home>/skills on every heya. The owner's too since 11-12
    //: the skills it whitelists (agent.skills) are handed over to the page
    // as links, once each, and its sessions take them from there.
    const skillsHome: SkillsHome = { home, managed: true, now: () => (options.now?.() ?? new Date()).getTime(), fetch: options.skillFetch ?? httpFetch, elsewhere: options.skillsElsewhere ?? defaultElsewhere(), get builtin() { return engine !== null || native !== undefined ? join(stableRoot(), 'skills') : null; } };
    try {
      sweepSkills(skillsHome);
      const made = adoptSkills(skillsHome, config.agent?.skills ?? [], join(homedir(), '.claude', 'skills'));
      if (made.length > 0) console.log(`heya skills: ${made.length} whitelisted skills handed over to the skills page`);
    } catch (error) { console.error(`heya skills: ${error instanceof Error ? error.message : String(error)}`); }
    //...and stops working without its account (src/cloud/lock.ts).
    const lock = cachedCloudLock(home, () => (options.now?.() ?? new Date()).getTime(), engine !== null);
    if (engine !== null) engineTimer = setInterval(() => {
      const next = replacedWith(engine, engineFile);
      if (next === null || stopping) return;
      const waiting = busy(store!.db, (options.now?.() ?? new Date()).getTime());
      if (waiting.sending || waiting.approvals || waiting.questions) return;
      console.error(`heya engine replaced (${engine.slice(0, 7)} -> ${next.slice(0, 7)}); restarting`);
      exitCode = ENGINE_REPLACED;
      stop();
    }, options.engine?.everyMs ?? ENGINE_CHECK_MS);
    const restarts = new RestartQueue({ db: store.db, commit: runningCommit, now: () => (options.now?.() ?? new Date()).getTime(), startedAt: Math.floor(performance.timeOrigin),
      immediate: true, activeChanged: options.windowsActiveChanged, held: () => accountsApi.signingIn(), log: line => console.error(line), restart: () => { if (!stopping) { exitCode = RESTART_DUE; stop(); } } });
    const checkRestarts = () => setInterval(() => { if (stopping) return; try { if (restarts.check()) clearInterval(restartTimer); } catch (error) { console.error(`restart: check failed (${(error as Error).message.slice(0, 80)})`); } }, options.restartCheckMs ?? (options.windowsService ? 2000 : RESTART_CHECK_MS));
    if (!isWindows && !options.windowsService) restartTimer = checkRestarts();
    // Load the model and Discord stacks only after winning the lock.
    const openCore = options.openCore ?? (await import('../core/index.ts')).Core.open;
    core = await openCore(join(home, 'state.db'), config.model, apiKey, store, config.tools,
      { owner: config.discord.ownerUserId, ttlMs: config.approval?.ttlMs ?? 3_600_000 }, config.instructions, config.discord.transport === 'discord' ? config.discord.allowedChannelIds : [],
      { digestChars: config.memory!.digestChars, timezone: config.timezone! }, homeChannelId);
    if (stopping) { closeCore(); return; }
    boot.core = Math.round(performance.now());
    if (config.discord.transport === 'none') { /* the App channel below is the only one */ }
    else if (options.channel) channels.set('discord', options.channel(config.discord, store));
    else if (config.discord.transport === 'file') channels.set('discord', new FileChannel(config.discord, store));
    else {
      const { DiscordChannel, AGENT_SLASH_COMMANDS } = await import('../channels/discord/index.ts');
      if (stopping) return;
      // Without agent mode heya has no slash commands; either way stale ones are removed.
      const discord = new DiscordChannel(config.discord, undefined, undefined, store, undefined, config.agent ? AGENT_SLASH_COMMANDS : []);
      channels.set('discord', discord);
      await discord.start(token!);
    }
    if (stopping) return;
    const extra = options.extraChannels?.(store) ?? {};
    for (const kind of Object.keys(extra) as (keyof typeof extra)[]) {
      const channel = extra[kind];
      if (channel) channels.set(kind, channel);
    }
    // Only with real task sessions in hc: a test's fake runtime never moves a task.
    const machine = taskMachine(home);
    // Every new task is compared across the account's computers (computers/placement.ts). The SSH computers of
    // before no longer place automatically: their「本机不忙不派」was a different, one-sided rule ( migration path).
    const place: ((input: PlaceInput) => string | undefined) | undefined =
      config.agent && !options.herdr ? input => computers?.place(input) ?? undefined : undefined;
    const pin = (input: PlaceInput, device: string) => computers?.pin(input, device) ?? { error: 'computer-off' }, peerNamed = (name: string) => computers?.named(name); // the owner named another computer
    let tokenCache: { at: number; record: TokenRecord | undefined } | undefined;
    const claudeTokenRecord = () => {
      if (!config.agent?.claudeTokenCommand) return undefined;
      const at = Date.now();
      if (!tokenCache || at - tokenCache.at >= 10_000) tokenCache = { at, record: readTokenRecord(home) };
      return tokenCache.record;
    };
    if (config.app && !channels.has('app')) {
      const { AppChannel } = await import('../channels/app/index.ts');
      if (stopping) return;
      // The small model (app.suggest.model) does the chores: the composer's grey text and naming untitled tasks.
      const small = config.app.suggest === undefined ? undefined : (await import('../core/review.ts')).createReviewModel(config.app.suggest.model);
      if (small) teamClassifier = { model: small, sourceNow: () => {
        const model = config.app!.suggest!.model;
        if (model.provider === 'faux') return undefined;
        const matches = Object.entries(config.accounts ?? {}).filter(([, account]) => account.kind === 'api' && account.baseUrl.replace(/\/$/, '') === model.baseUrl.replace(/\/$/, ''));
        return matches.length === 1 ? currentRoster(store!).sources.find(source => source.id === `account:${matches[0][0]}`) : undefined;
      } };
      const namer = small && (await import('../agent/task-title.ts')).taskNamer(small, store, line => console.error(line), { stop: chores.signal });
      plugins = daemonPlugins(config, home, engine !== null ? engineFile : undefined);
      if (config.agent && !options.herdr) computers = (await import('../computers/index.ts')).startComputers({ providers: providersApi, home, triageDuty: config.agent.runtime === 'hc' ? config.triage?.duty.default : undefined, now: () => (options.now?.() ?? new Date()).getTime(), log: line => console.error(line),
        todaySources: { aiwState: todayAiwState(config, home), aiwConfig: config.aiwConfig, seats: config.seats },
        taskUndo: (id, input) => router ? router.taskUndo(id, input.request, input.revision, input.confirmed, input.mode) : Promise.resolve({ status: 'idle', error: 'undo-unavailable' }),
        taskStep: logical => progress?.taskStep(logical) ?? null,
        switchSeat: (id, input) => switchTaskSeat(store!, id, input, config.seats, currentPausedSeats(store!)),
        store, taskDir: () => join(home, 'agent', 'tasks'), kinds: taskKinds, outlet: () => router?.outlet('main') ?? defaultOutlet(config.discord), poke: () => { if (!stopping) router?.poke(); },
        taskAction: routerComputerTaskAction(() => router ?? undefined),
        queueNow: (requestId, automatic) => router?.queueNow(requestId, automatic) ?? Promise.reject(new Error('Router unavailable')),
        pinned: task => typeof task.seat === 'string' && boundHere(config.seats?.[task.seat]), asleep: id => router?.asleepHere(id) ?? false,
        ledgerRun: () => ledgerRunner });
      const watchAlert = config.agent?.cliAlert;
      const appOptions: AppChannelOptions = { localSocket: localSocketPath(home), relaySocket: relaySocketPath(home), starting: trial && (() => trialPending), callNameManaged: engine === null, store, config: config.app, timezone: config.timezone, noncesPath: join(home, 'app-nonces.json'), relayPath: join(home, 'relay.json'), cloudPath: join(home, 'cloud.json'),
        ...(watchAlert ? { watchAlert: (title, body) => sendCliAlert(watchAlert.command, JSON.stringify({ title, body: redact(body), target_type: 'recipients', recipient_keys: watchAlert.recipients, channels: ['bark'] }), line => console.error(line)) } : {}),
        claudeLimits: join(home, 'claude-rate-limits.json'), todayAiwState: todayAiwState(config, home),
        // Off the request that closed the minute: the write waits for a locked store. What it came to is logged.
        requestAlert: (title, body) => { setImmediate(() => {
          try { console.error(`daemon: request alert ${enqueueLocalAlert(store!, { key: 'heya-requests', title, body, outlet: APP_OUTLET }, (options.now?.() ?? new Date()).getTime()).status}: ${body.split('\n')[0]}`); }
          catch (error) { console.error(`daemon: request alert not written (${error instanceof Error ? error.message : 'error'}): ${body.split('\n')[0]}`); }
        }); },
        seats: config.seats, seatRoles: config.seatRoles, ...(recommendedRoles ? { recommendedRoles } : {}), mainSeat: config.agent?.seat,
        ...(config.app.aiwState === undefined ? {} : { aiwState: config.app.aiwState, dispatchLogHome: home }),
        ...(config.app.researchHome === undefined ? {} : { researchHome: config.app.researchHome }),
        ...(config.app.cloudUsers === undefined ? {} : { cloudUsers: config.app.cloudUsers, cloudUsersFile: join(home, 'cloud-users.json') }),
        plugins: plugins.runtime.plugins, aiOnce: plugins.ai, courses: plugins.courses, ...(computers ? { computers: { retryDelivery: computers.handoff.retryDelivery.bind(computers.handoff), resolveForwarded: computers.handoff.resolveForwarded.bind(computers.handoff), undo: computers.undo, localToday: computers.localToday, directory: computers.directory, routes: computers.routes, list: computers.list, name: computers.name, status: computers.status, select: computers.away.select } } : {}),
        ...(config.schedules?.some(job => job.id === 'github_daily') ? { githubIntros: join(home, 'agent', 'home', 'github-daily', 'intros') } : {}), toolkitHome: home,
        ...(small === undefined ? {} : { suggest: small }),
        ...(config.aiwConfig === undefined ? {} : { aiwConfig: { path: config.aiwConfig, home } }),
        accounts: accountsApi, providers: providersApi, skills: { home: skillsHome, whitelist: () => whitelisted(config.agent?.skills) },
        ...(config.seats === undefined ? {} : { codexModels: runCodexModels, claudeModels: runClaudeAlias }),
        ...(config.review === undefined ? {} : { reviewDir: join(home, 'review'),
          reviewInfo: { machines: config.review.sources.filter(source => source.kind !== 'chatgpt').map(source => source.name), at: config.review.at } }),
        localStatus: seat => endpoints ? endpoints.status(seat) : Promise.resolve({ state: 'unreachable' }),
        taskStart: { defaultCwd: join(home, 'agent', 'tasks'), kinds: taskKinds, heyaHome: home, mainSeat: config.agent?.seat, machine, inferCwd: { home: homedir() }, ...(place ? { place } : {}), pin, peerNamed, ...(namer ? { namer } : {}), ...(teamClassifier ? { classifier: teamClassifier } : {}),
          destination: () => router?.outlet('main') ?? defaultOutlet(config.discord), poke: () => { if (!stopping) router?.poke(); } }, now: () => (options.now?.() ?? new Date()).getTime(),
        log: line => console.error(line), statusData: () => router?.statusData(),
        taskUndo: (id, request, revision, confirmed, mode) => router!.taskUndo(id, request, revision, confirmed, mode),
        taskAction: (...args) => router ? router.taskAction(...args) : Promise.reject(new Error('Router unavailable')),
        cardDecided: () => router?.poke(),
        queueNow: requestId => router ? router.queueNow(requestId) : Promise.reject(new Error('Router unavailable')),
        taskProgress: { taskStep: logical => computers?.handoff.taskStep(logical) ?? progress?.taskStep(logical) ?? null, taskTurnAt: logical => progress?.taskTurnAt(logical) ?? null },
        taskData: () => taskData(store!.agentTasksListed((options.now?.() ?? new Date()).getTime() - 86_400_000), logical => computers?.handoff.taskStep(logical) ?? progress?.taskStep(logical) ?? null,
          logical => progress?.taskTurnAt(logical) ?? null),
        ...(config.agent ? { alerts: () => alertViews(store!.claudeAlert(), claudeTokenRecord(), (options.now?.() ?? new Date()).getTime(),
          mainBackupLabel(store!, config)), doctor: daemonDoctor(home, store!), recheckClaude: () => router?.checkClaude(true) } : {}),
        ...(engine !== null ? { feedback: () => pendingFeedback(store!) } : {}), cloudLock: lock };
      appOptions.topicRouting = taskTopicRouting({ store, now: appOptions.now!, enabled: () => config.app?.taskTopicRouting?.enabled === true,
        classifier: teamClassifier && topicClassifier(store, config, config.app.suggest!.model, teamClassifier), pausedSeats: () => app?.offSeats() ?? new Set(), stop: chores.signal,
        start: () => ({ ...appOptions.taskStart!, store: store!, now: appOptions.now!, seats: appOptions.seats, seatRoles: appOptions.seatRoles,
          disabledSeats: () => app?.offSeats() ?? new Set(), dispatchOff: () => readDispatch(appOptions.aiwState, appOptions.now!()).off }),
        changed: () => { router?.poke(); app?.push(); }, log: line => console.error(line) });
      app = options.appChannel?.(appOptions) ?? new AppChannel(appOptions);
      try {
        const port = await app.start();
        rememberCatalogConfig(home);
      console.error(`daemon: app listening ${Math.round(performance.now())} ms after start (store open ${boot.store}, core open ${boot.core})`);
        if (!stopping) plugins.runtime.start(port);
        channels.set('app', app);
        if (!stopping && config.agentCatalogVersion === 1 && app.models) stopCatalogRefresh = startCatalogRefresh({ store, home, models: app.models, now: () => (options.now?.() ?? new Date()).getTime(), log: line => console.error(line) });
        // Under launchd: install or update the relay service; installed now, this daemon lets go of the links to it.
        if (!stopping && config.app) setTimeout(() => void relayService(home, config, relay), 0).unref();
        if (app.circle && app.circlePrefs) stopCircleWatch = startCircleWatch({ home, circle: app.circle,
          apps: () => (app!.options.plugins ?? []).map(p => p.name), prefs: () => app!.circlePrefs!.get(),
          appTitle: name => app!.options.plugins?.find(p => p.name === name)?.title ?? name,
          notify: async (title, body) => { app!.notifyCircle(title, body); },
          online: (name, title, seconds) => app!.toastCircleOnline(name, title, seconds), now: options.now });
        if (app.circle && app.circleAmmo) stopCircleInbox = startCircleInbox({ home, circle: app.circle, apps: () => (app!.options.plugins ?? []).map(p => p.name),
          state: app.circleState, connections: name => app!.circleV2(name), receipts: (name, items) => app!.circleSeen(name, items), clients: () => app!.circleClients(), broadcast: (name, items, late) => app!.circleThrown(name, items, late) });
      } catch {
        // The daemon runs on without the App: Discord is its fallback (docs/design.md).
        // The port is the only detail; the listen error may name more of the machine.
        const hint = `App channel could not listen on port ${config.app.port}`;
        console.error(`${hint}; running without the App`);
        store.metadata('lastError', hint);
      }
      if (stopping) return;
    }
    const free = await (await import('../free/daemon.ts')).startFreeBridgeFor(config.accounts, config.app?.port, home, line => console.error(line));
    freeBridge = free.bridge;
    if (free.error) store.metadata('lastError', free.error);
    if (stopping) return;
    await core.reconcile(store, config.discord.ownerUserId);
    if (stopping) return;
    store.metadata('storage', { stateDb: core.pragmas, heyaDb: readPragmas(store.db) });
    if (!trialPending) core.resume();
    if (config.agent) {
      const { Hc } = await import('../agent/hc.ts');
      const { RoutedRuntime, pushToRemote, remoteAttachments, remotePlugin, sessionHost, REMOTE_HC_SESSION } = await import('../agent/remote-session.ts');
      const { AgentEndpointManager } = await import('../agent/endpoint.ts');
      const { AgentSessionManager } = await import('../agent/session.ts');
      const { AgentRouter } = await import('../agent/router.ts');
      const { listProcesses } = await import('../agent/background.ts');
      const { serviceSweeper, listListeners } = await import('../agent/background-services.ts');
      const { listenHookSocket } = await import('../agent/hook-socket.ts');
      const { buildGuard, writeGuard } = await import('../agent/guard.ts');
      const { AgentHookServer } = await import('../agent/hook-server.ts');
      const { AgentProgress } = await import('../agent/progress.ts');
      const { sessionContext } = await import('../agent/persona.ts');
      if (stopping) return;
      const approvalTtlMs = config.approval!.ttlMs;
      const guard = buildGuard(config.tools ?? {}, config.agent.guard.rules, approvalTtlMs, { ...config.agent.guard, seats: config.seats !== undefined, review: config.agent.review !== undefined });
      // Hooks judge locally from this file; a missing file denies every call.
      writeGuard(home, guard);
      // Waiting hook calls died with the previous daemon; so do their approvals.
      store.voidAgentApprovals();
      store.voidAgentQuestions();
      // A task on another Mac (`heya task start --machine`) runs in that Mac's hc; the rest here.
      const machineOfTask = (logical: string) => logical.startsWith('task:') ? store!.agentTask(Number(logical.slice(5)))?.machine ?? null : null;
      const machineOfAgent = (agentName: string) => {
        const row = store!.db.prepare('SELECT logical FROM agent_sessions WHERE agentName=? ORDER BY id DESC LIMIT 1').get(agentName) as { logical: string } | undefined;
        return row ? machineOfTask(row.logical) : null;
      };
      const { herdrSession, hcBin } = config.agent, injected = options.herdr?.(config.agent);
      const { session, address: socketPath } = injected ? { session: herdrSession, address: '' } : await prepareHcRuntime(herdrSession, hcBin, home, !options.windowsService);
      const herdr = nativeAware(injected ?? new RoutedRuntime(new Hc({ socketPath, session }), machineOfAgent, name => sessionHost(home, name)), store, () => native);
      if (!options.herdr) sweepDoctorTerminals(session, home);
      app?.setTerminalProvider({
        resolve: terminalResolver(store, herdr),
        read: (agent, signal, lines = 120) => herdr.readAgent(agent, lines, signal),
        place: terminalPlace({ hcBin, herdrSession: session }, machineOfTask, machine => sessionHost(home, machine), REMOTE_HC_SESSION),
      });
      if (!options.herdr) {
        const { liveProvider } = await import('./live-terminal.ts');
        app?.setLiveProvider(liveProvider({ home, hcSession: session, store, resolve: terminalResolver(store, herdr), machineOfAgent }));
      }
      const now = () => (options.now?.() ?? new Date()).getTime();
      const log = (line: string) => console.error(line);
      if (!isWindows) services = serviceSweeper({ store, log, processes: () => listProcesses(), listeners: () => listListeners(), agentPid: async session => (await herdr.getAgent(session.agentName))?.pid });
      endpoints = new AgentEndpointManager({ log });
      // Source and model pauses are read on each admission, without restarting.
      const disabledSeats = () => currentPausedSeats(store!);
      const dispatchState = () => readDispatch(config.app?.aiwState, now());
      const dispatchOff = () => dispatchState().off;
      const tokenCommand = config.agent.claudeTokenCommand;
      // Never the error's detail: the command's output may hold the token.
      const claudeToken = tokenCommand ? async () => {
        try { return await resolveClaudeToken(tokenCommand); }
        catch { log('claude token: unavailable, sessions use the login Claude Code keeps'); return undefined; }
      } : undefined;
      // The main agent's relay account (agent.api): the probes go there as the sessions do, which read its key themselves.
      const { api, kind: agentKind, model: agentModel } = config.agent;
      // With seats the Claude probe is for the Claude sign-in, whatever the main seat runs on.
      const apiSettings = api && agentKind === 'claude' && !config.seats ? JSON.stringify(claudeApiSettings(api, agentModel)) : undefined;
      const codexApi = api && agentKind === 'codex'
        ? { args: [...codexApiConfig(api, undefined, agentModel).flatMap(value => ['-c', value]), ...agentModel ? ['-m', agentModel] : []] } : undefined;
      const probe = options.claudeProbe ?? (options.herdr ? undefined : claudeProbe(join(home, 'agent', 'probe'), process.env, apiSettings));
      native = await openNative({ home, store, config, repoRoot: stableRoot(), now, log, gate: () => hookServer });
      const sessions = new AgentSessionManager({ native, endpoints, timezone: config.timezone, home, store, herdr, config: config.agent, ...(config.accounts ? { accounts: config.accounts } : {}), discord: config.discord.transport !== 'none', agentCatalogVersion: config.agentCatalogVersion, aiwConfig: config.aiwConfig, plannedSeats: config.plannedSeats, seats: config.seats, seatRoles: config.seatRoles, disabledSeats,
        ...(claudeToken ? { claudeToken } : {}),
        repoRoot: stableRoot(), approvalTtlMs, now, log,
        context: logical => sessionContext(store!, logical,
          { digestChars: config.memory!.digestChars, dateOf: ms => localTime(new Date(ms), config.timezone!).date, ...(config.memory!.aliases ? { aliases: config.memory!.aliases } : {}) },
          // A task goes by its own seat, never the main session's (a seatless task gets no profile).
          config.seats?.[store!.currentAgentSession(logical)?.seat ?? (/^task:/.test(logical) ? store!.agentTask(Number(logical.slice(5)))?.seat : config.agent!.seat) ?? '']),
        ingest: () => router!.ingest(),
        notice: (kind, content, task) => router!.notice(`${kind}:${now()}`, content, undefined, task),
        remote: logical => { const machine = machineOfTask(logical); return machine ? sessionHost(home, machine) : undefined; },
        push: (host, source, target) => pushToRemote(host, source, target),
        remotePlugin: (host, skills) => remotePlugin(host, skills),
        ...(engine !== null ? { heyaSkills: true } : {}),
        task: logical => {
          const task = store!.agentTask(Number(logical.slice(5)));
          return task && { seat: task.seat, cwd: task.cwd, kind: task.kind, model: task.model, effort: task.effort, web: task.web === 1 };
        },
      });
      // Tasks whose repository is taken get worktrees of their own, removed once closed clean and merged.
      const worktreeOutlet = app ? APP_OUTLET : defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId });
      // heya's own checkout is live: tasks working on it always get worktrees, so it only pulls and deploys.
      const worktrees = new TaskWorktrees({ store, heyaHome: home, now, log, live: [stableRoot()], ...(config.app?.aiwState ? { aiwState: config.app.aiwState } : {}),
        alert: (title, body) => { enqueueLocalAlert(store!, { key: 'heya-worktrees', title, body, outlet: worktreeOutlet }, now()); } });
      void worktrees.sweep();
      if (configSetAside) enqueueLocalAlert(store, { key: 'heya-config-restored', title: say().alertConfigRestoredTitle, body: say().alertConfigRestoredBody(configSetAside), outlet: worktreeOutlet }, now());
      router = new AgentRouter({ native, endpoints, timezone: config.timezone, home, store, herdr, sessions, ownerUserId: config.discord.ownerUserId, locked: () => lock() !== undefined,
        ...(computers ? { away: computers.away } : {}),
        sessionState: state => app?.publishSession(state), halfway: task => { askHalfway(store!, task, now()); },
        ...(process.env.HEYA_LOAD_GATE === '0' ? {} : { loadGate: new LoadGate({ now, poke: () => router?.poke() }) }),
        dirLock: new DirLock({ store, defaultCwd: join(home, 'agent', 'tasks'), now, log, worktrees,
          ...(config.app?.aiwState ? { aiwState: config.app.aiwState } : {}) }), worktrees,
        homeChannelId, now, log, launchReloadPending: options.windowsService ? () => providerReloadPending || (settingsRev(store!.db).restartAt ?? 0) >= configAt : undefined, seats: config.seats, ...(config.accounts ? { accounts: config.accounts } : {}), seatRoles: config.seatRoles, disabledSeats, dispatchState, seat: config.agent.seat, rotate: config.agent.rotate, dateOf: ms => localTime(new Date(ms), config.timezone!).date,
        ...(config.agent.model === undefined ? {} : { model: config.agent.model }),
        ...(config.agent.effort === undefined ? {} : { effort: config.agent.effort }),
        archiveTranscripts: () => { if (!stopping) void archive?.request(); }, processes: env => listProcesses(5000, env),
        mainBackups: () => mainBackupSeats(store!, config), mainBackupMetered: name => !!config.agents && pickMetered(config.agents, name), seatLogin: pick => config.agents ? pickLogin(config.agents, pick, config.accounts) : undefined, // main's backups
        ...(probe ? { claudeProbe: async () => probe(await claudeToken?.()) } : {}), ...(apiSettings ? { claudeApi: true } : {}),
        tokenRecord: claudeTokenRecord, tokenStamp: () => tokenCommand ? tokenStamp(home) : undefined,
        attachments: async (logical, text) => {
          const machine = machineOfTask(logical), host = machine ? sessionHost(home, machine) : undefined;
          return host ? remoteAttachments(host, store!.inboxDir, text, id => {
            const path = store!.appAttachment(id)?.path;
            return path && existsSync(path) ? path : undefined;
          }) : text;
        },
        ...(computers ? { deliveryRecovered: (id: number, sources: string[]) => computers!.handoff.deliveryCorrected(id, sources) } : {}) });
      archive = transcriptArchiver(() => archiveTranscripts(store!, home, config.agent!.transcripts, now(), log), log);
      // Claude Code / codex upgrades: a short turn when a version changes, a Bark when it fails.
      const probeDir = join(home, 'agent', 'probe');
      const watch = options.cliWatch ?? (options.herdr ? undefined : { version: (kind: Parameters<CliWatchDeps['version']>[0]) => cliVersion(kind, home),
        probe: cliProbe(probeDir, probe ?? claudeProbe(probeDir, process.env, apiSettings), async () => claudeToken?.(), codexApi) });
      if (watch) cliWatch = cliWatcher({ home, now, log, ...watch, alert: (kind, from, to) => {
        const alert = config.agent!.cliAlert, notify = config.app?.notify;
        if (alert) sendCliAlert(alert.command, cliAlertMessage(kind, from, to, alert.recipients), log);
        else if (notify) notifyCliProbe(notify, { kind, from, to, now: now() }, log);
        else log(`cli watch: ${kind} ${to} failed its probe; no agent.cliAlert or app.notify to send a Bark`);
      } }, now());
      if (config.feishu && !options.herdr) {
        const [{ FeishuWatcher }, { larkCli }, { claudeJudge }, { taskSafeguard }] = await Promise.all([import('../feishu/watch.ts'), import('../feishu/lark.ts'), import('../feishu/judge.ts'), import('../store/task-safeguards.ts')]);
        const outlet = app ? APP_OUTLET : defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId });
        feishu = new FeishuWatcher({ home, config: config.feishu, store, lark: larkCli(config.feishu.lark), judge: claudeJudge(config.feishu, join(home, 'feishu', 'work'), async () => claudeToken?.()),
          outlet: () => outlet, now, log, timezone: config.timezone, poke: () => { if (!stopping) router!.poke(); }, handoff: ({ title, prompt, cwd, existing }) => {
            if (existing !== undefined && taskSafeguard(store!.db, existing)) return { error: 'task-safeguarded' };
            if (existing !== undefined && store!.sendAgentTask(existing, prompt, now())) { router!.poke(); return { id: existing }; }
            return startTask({ title, prompt, cwd }, { classifier: teamClassifier, defaultCwd: join(home, 'agent', 'tasks'), kinds: taskKinds, heyaHome: home, mainSeat: config.agent!.seat,
              store: store!, now, seats: config.seats, seatRoles: config.seatRoles, disabledSeats, dispatchOff,
              destination: () => router!.outlet('main'), poke: () => { if (!stopping) router!.poke(); } });
          } });
        if (!trialPending) feishu.start();
      }
      progress = new AgentProgress({ store, now, log, ...progressDisplay(channels) });
      app?.subscribeProgress(progress);
      const { createReviewModel } = await import('../core/review.ts');
      if (config.triage && !options.herdr) triage = (await import('../triage/start.ts')).startTriage(config, home,
        { store, now, place, defaultCwd: join(home, 'agent', 'tasks'), kinds: taskKinds, heyaHome: home, mainSeat: config.agent.seat, seats: config.seats, seatRoles: config.seatRoles, disabledSeats, dispatchOff,
          destination: () => router!.outlet('main'), poke: () => { if (!stopping) router!.poke(); } }, app ? APP_OUTLET : defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId }), chores.signal, computers?.duty);
      const hookServer = new AgentHookServer({ ...(computers ? { computer: (op: 'borrow' | 'move', session: import('../store/index.ts').AgentSession, payload: Record<string, unknown>) => computerOp(computers!, op, session, payload), policy: (logical: string) => computers!.handoff.policyFor(logical),
          ledger: (task: number, call: import('../computers/ledger.ts').LedgerOp) => computers!.ledger(task, call) } : {}),
        seats: config.seats, seatRoles: config.seatRoles, aiwConfig: config.aiwConfig, aiwState: config.app?.aiwState,
        aiwBin: config.plannedSeats ? join(dispatchPaths(home).bin, 'aiw') : aiwProgram(),
        remoteSession: logical => Boolean(machineOfTask(logical)), githubLogin: config.agent.guard.githubLogin,
        ...(config.plannedSeats ? { aiwPublicConfig: resolve(bundledAiw(stableRoot())!, '../../seats.json') } : {}),
        disabledSeats, dispatchOff, ...(config.privacy ? { privacy: config.privacy } : {}), store, ownerUserId: config.discord.ownerUserId, guard, now, log, homeChannelId, timezone: config.timezone,
        ...(config.agent.review === undefined ? {} : { review: { timeoutMs: config.agent.review.timeoutMs,
          model: createReviewModel(config.agent.review.model ?? config.model) } }),
        triagePropose: triage?.propose, ...feishu?.hookDeps(config.feishu?.projects.some(project => project.autoSend) && config.agent.review ? { model: createReviewModel(config.agent.review.model ?? config.model), timeoutMs: config.agent.review.timeoutMs } : undefined),
        destination: logical => router!.outlet(logical), appOnline: () => app?.online() ?? false, progress: progress.note, ingest: () => router!.ingest(), reopen: id => router!.reopen(id, false),
        tasks: { peerClose: !!computers, classifier: teamClassifier, defaultCwd: join(home, 'agent', 'tasks'), kinds: taskKinds, heyaHome: home, mainSeat: config.agent.seat, inferCwd: { home: homedir() }, poke: () => { if (!stopping) router!.poke(); },
          machine, ...(place ? { place } : {}), pin, peerNamed } }, chores.signal);
      ledgerRunner = (task, cause, call) => hookServer.ledgerRun(task, cause, call);
      hookSocket = await listenHookSocket(home, () => { if (!stopping && !trialPending) router!.poke(); }, (await import('../agent/shadow-hook.ts')).shadowed((request, signal) => trialPending ? Promise.resolve({ error: 'starting' }) : hookServer.handle(request, signal), { home, store, seatRoles: config.seatRoles, now, log })); // 影子判断，只记不拦
      if (stopping) return;
      await router.recover();
      const currentSeat = store.currentAgentSession('main')?.seat ?? config.agent.seat;
      if (currentSeat && config.seats?.[currentSeat]?.endpoint) await sessions.ensure();
    }
    const useRun = options.toolkit ?? (config.app && config.agent && !options.herdr ? runUse : undefined);
    if (useRun) toolkit = toolkitWatcher({ home, timezone: config.timezone!, run: useRun, now: () => (options.now?.() ?? new Date()).getTime(), log: line => console.error(line),
      alert: lines => {
        const alert = config.agent?.cliAlert, notify = config.app?.notify;
        if (alert) sendCliAlert(alert.command, toolkitAlertMessage(lines, alert.recipients), line => console.error(line.replace('cli watch', 'toolkit')));
        else if (notify) notifyToolkit(notify, { lines, now: (options.now?.() ?? new Date()).getTime() }, line => console.error(line));
        else console.error('toolkit: upgrades waiting; no agent.cliAlert or app.notify to send a Bark');
      } }, (options.now?.() ?? new Date()).getTime());
    if (config.review) reviewRunner = new ReviewRunner({ review: config.review, timezone: config.timezone!, store,
      now: () => (options.now?.() ?? new Date()).getTime(), log: line => console.error(line),
      outlet: defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId }), spawn: options.spawn });
    const tick = () => {
      if (stopping || trialPending) return;
      router?.poke();
      reviewRunner?.tick();
      const at = (options.now?.() ?? new Date()).getTime();
      if (archive && at - archivedAt >= 3_600_000) { archivedAt = at; void archive.request(); }
      cliWatch?.tick(at);
      toolkit?.tick(at);
      services?.tick(at);
      feishu?.tick(at);
      if (app) checkTaskInvariants(app, join(home, 'heya.db'), at, app.log);
      if (scheduledWork || lock()) return;
      scheduledWork = (async () => {
        const now = options.now?.() ?? new Date(), timezone = config.timezone!;
        for (const run of dueSchedules(config.schedules!, timezone, now, store!.scheduleRuns())) {
          if (stopping) return;
          const job = config.schedules!.find(job => job.id === run.jobId)!;
          // Jobs with an agentPrompt go to the agent main session when it is configured.
          if (router && job.agentPrompt !== undefined)
            await submitSchedule({ ...job, prompt: job.agentPrompt }, run.date, config.discord.ownerUserId, { submit: message => router!.admitScheduled(message, job.quiet === true) }, store!, homeChannelId);
          else await submitSchedule(job, run.date, config.discord.ownerUserId, core!, store!, homeChannelId);
        }
        if (!stopping && router) deliverAgentSchedules(store!, timezone, now);
        if (!stopping) await dailyBackup(home, config.backup!, timezone, now, core!, store!, console.error, native);
      })().catch(() => { if (!stopping) console.error('Scheduled operation failed'); })
        .finally(() => { scheduledWork = undefined; });
    };
    if (trial) {
      await core.refreshMemory();
      while (!stopping && trial.starting()) {
        options.windowsService?.((!config.app || channels.has('app')) && trial.relayReady(config, relay));
        await delay(250);
      }
      if (stopping) return;
      await finishCandidateProviders(providersApi, home, providerDeps, () => { providerReloadPending = true; accountsChanged(); });
      if (stopping) return;
      trialPending = false;
      core.resume(); feishu?.start();
    }
    timer = setInterval(tick, 1000);
    tick();
    const receive = (kind: ChannelKind, channel: Channel) => channel.receive(async (message, offset) => {
      // After a failure, or once stopping, nothing more is admitted; a message
      // already being admitted finishes as before.
      if (halted()) throw new AdmissionHalted();
      await acceptMessage(message, config.discord.ownerUserId, store!, core!, undefined,
        config.discord.transport === 'discord' ? config.discord.allowedChannelIds : [], homeChannelId, router);
      if (!stopping) router?.poke();
      // Admission is durable before advancing the transport offset; only the file transport has one.
      if (kind === 'discord' && config.discord.transport === 'file') store!.setOffset(config.discord.inbox, offset);
    });
    const unrouted = new Set<ChannelKind>();
    const deliverTo = async (kind: ChannelKind, channel: Channel) => {
      for (const other of await deliver(store!, channel, config.outbox.retryBaseMs, undefined, Math.random, halted, kind)) {
        if (channels.has(other) || unrouted.has(other)) continue;
        // These rows stay pending, untouched, until that channel runs.
        unrouted.add(other);
        console.error(`Outbox rows for the ${other} channel wait; that channel is not running`);
      }
    };
    if (!trial && !isWindows) launch('provider-identity', () => upgradeProviderIdentity(providersApi, chores.signal));
    while (!stopping) {
      for (const [kind, channel] of channels) launch(`receive:${kind}`, () => receive(kind, channel));
      await core.reconcile(store, config.discord.ownerUserId);
      await core.refreshMemory();
      // Admission, hook and App paths already poke the router, as does the timer.
      for (const [kind, channel] of channels) launch(`deliver:${kind}`, () => deliverTo(kind, channel));
      if (!stopping) void progress?.tick();
      if (options.windowsService && !restartTimer && !stopping) { restartTimer = checkRestarts(); options.windowsService(true); }
      if (!stopping) await delay(50);
      if (failure) throw failure.error;
    }
  } catch (error) {
    if (stopping) return;
    // Sends in flight finish first, so their results cannot hide why the daemon stopped.
    await windDown();
    store?.metadata('lastError', error instanceof ChannelFatalError || (error as { stopWithoutRestart?: boolean } | null)?.stopWithoutRestart
      ? (error as Error).message : 'Daemon operation failed');
    throw error;
  } finally {
    // After an error the sends had their wait (windDown above); the cleanup gets the deadline of its own.
    armDeadline();
    try {
      await clean(windDown);
      await closeHookSocket();
      await clean(() => plugins?.stop());
      await clean(() => router?.close()); await clean(() => feishu?.stop());
      await clean(() => triage?.stop());
      await clean(() => router?.drain());
      await clean(() => native?.close());
      await clean(() => progress?.drain());
      await clean(() => endpoints?.close());
      await clean(() => freeBridge?.close());
      await clean(() => scheduledWork); await clean(() => archive?.settled());
      for (const channel of channels.values()) await clean(() => channel.stop());
      await clean(() => relay?.stop()); await clean(() => inbox?.stop());
      await clean(() => { closeCore(); return closingCore; });
      for (const channel of channels.values()) await clean(() => channel.close?.());
      await clean(() => providersApi.close());
      if (accountRestart && deployBoot) await clean(() => recordAccountsRestart(store!, deployBoot!, cleanupError ? 'error' : undefined));
      else if (exitCode === 75 && !accountRestart) await clean(() => store?.metadata('lastError', 'daemon lock file replaced; stopping'));
      await clean(() => store?.close()); await clean(release);
      if (exitCode) process.exitCode = exitCode;
      process.off('SIGTERM', stop); process.off('SIGINT', stop);
    } finally { clearTimeout(deadline); }
    if (cleanupError && exitCode !== 75) throw cleanupError;
  }
}
