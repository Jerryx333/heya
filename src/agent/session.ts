import { launchAccount, mainLaunchFingerprint, recordLaunch, startOptions } from './start-profile.ts';
import { profileOf } from './runners/index.ts';
import { isWindows, privateFiles } from '../platform/index.ts';
import { bindWindowsClaudeSettings } from './windows-claude-settings.ts';
import { attachCommand, attachHint, codexHookCommand, codexHookMargin, hookCommand, statusLineCommand } from './entry-commands.ts';
import { roundMarker } from './round-journal.ts';
import { beginWaitSample } from './task-wait-observation.ts';
import { bindLocalTask } from '../models/task-local.ts';
import { say } from '../l10n/index.ts';
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  statSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { stableNode } from '../daemon/launchd.ts';
import type { AgentConfig, Seat, SeatTable, SeatRoles } from '../config/index.ts';
import { sessionDispatchEnv } from '../seats/runtime.ts';
import { accountApi, accountEnv, codexHome, realPath, within, type AccountTable } from '../config/accounts.ts';
import { redact } from '../security/redact.ts';
import { claudeStartSettings } from './hc.ts';
import { codexLoginNotice, codexLoginScreen, popupNotice, quotaMenu, startPopupKeys, startStuckNotice, taskPopupNotice } from './popup.ts';
import type { AgentSession, Store } from '../store/index.ts';
import type { AgentEndpointManager } from './endpoint.ts';
import { claudeApiSettings, codexApiConfig, tomlString } from './api.ts';
import { HerdrError, WindowsCliVersionError, type Herdr } from './herdr.ts';
import { AGENT_TIMEOUT_MARGIN_S, HOOK_GRACE_MS } from './guard.ts';
import { contextText, personaText } from './persona.ts';
import { adoptedNames, heyaSkills } from './skills.ts';
import { generateAgentToken, hashAgentToken } from './token.ts';
import { handoffRequestId } from './rotation.ts';
import { triageTaskEvent } from '../store/triage.ts';
import { isTaskLogical, taskIdOf, taskReportText } from './tasks.ts';
import { boundHere } from './remote-task.ts';
import { lockedSeatRefusal, type TaskLock } from './task-lock.ts';
import { taskLock } from '../store/task-locks.ts';
import { markRebrief } from './reopen.ts';
import { closeStartPromptsBefore, oldTerminalGone, startPromptWaiting } from './start-batch.ts';
import { pushToRemote, remoteDir, remoteHookBin, type RemoteHost } from './remote-session.ts';
import { transcriptMissing, writePrivate } from './session-files.ts';
import { claudeTurnFinished, emptyClaudeComposer } from './input-box.ts';
const agy = () => profileOf('agy');
// busy: up and working on something heya did not send, not a start that fails (router.ts waits).
// exited: the agent's terminal ended at start, with hc's exit code when it gave one.
// firstDropped/startFailed: this start did not carry the offered batch (too long, or the process never ran); router.ts requeues.
export type AgentSessionResult = { firstDropped?: true; startFailed?: true } & (
  | { state: 'ready'; session: AgentSession; agentName: string }
  | { state: 'exited'; exitCode?: number }
  | { state: 'failed' } | { state: 'blocked' } | { state: 'offline' } | { state: 'starting' } | { state: 'busy' });
// A batch to give a session that is about to start, as its first prompt; undefined skips it.
export type FirstPrompt = (session: AgentSession) => Promise<string | undefined>;
export type AgentSessionDeps = {
  native?: import('./native/runtime.ts').NativeRuntime;
  home: string; store: Store; windows?: boolean; agyHome?: string;
  herdr: Pick<Herdr, 'createWorkspace' | 'paneTerminal' | 'closeWorkspace' | 'startClaude' | 'getAgent' | 'readAgent'> & Partial<Pick<Herdr, 'startCodex' | 'startAgent' | 'sendKeys'>>;
  endpoints?: Pick<AgentEndpointManager, 'prepare'> & Partial<Pick<AgentEndpointManager, 'release'>>;
  config: AgentConfig; agentCatalogVersion?: 1; aiwConfig?: string; plannedSeats?: true; accounts?: AccountTable; seats?: SeatTable; seatRoles?: SeatRoles; repoRoot: string;
  // False when the daemon runs without Discord (Heya only): the persona drops its Discord wording.
  discord?: boolean; timezone?: string;
  // Seats the owner switched off (aiw's local override), left out of the persona's dispatch lists.
  disabledSeats?(): ReadonlySet<string>;
  // SessionStart material for a logical session; only the main session gets memory and project cards.
  context(logical: string): { memory?: string; projects?: string; handoff?: string };
  // How a task session starts (its own directory and options); undefined for a task that is gone.
  task?(logical: string): { seat?: string | null; cwd: string; kind: string; model: string | null; effort: string | null; web?: number | boolean | null } | undefined;
  // Synchronous hooks (guard approvals, questions) wait up to this long.
  approvalTtlMs: number;
  // The other Mac a task session runs on (remote-session.ts); undefined runs it here.
  remote?(logical: string): RemoteHost | undefined;
  push?(host: RemoteHost, source: string, target: string): Promise<void>;
  // Builds that Mac's plugin from its own installed skills; returns its directory there.
  remotePlugin?(host: RemoteHost, skills: readonly string[]): Promise<string>;
  // Where config.skills are looked up; ~/.claude/skills by default.
  userSkillsDir?: string;
  // Heya for friends: also give the skills under <home>/skills and Heya's own (src/agent/skills.ts).
  heyaSkills?: boolean;
  // The owner's user settings, read for USER_SETTINGS; ~/.claude/settings.json by default.
  userSettingsPath?: string;
  // Claude Code's long-lived token, for a session on the owner's Claude account;
  // undefined leaves it on the login Claude Code keeps itself.
  claudeToken?(): Promise<string | undefined>;
  now(): number; log(line: string): void;
  ingest(): void | Promise<void>;
  notice(kind: 'blocked' | 'offline' | 'stalled' | 'endpoint', content: string, task?: number): void | Promise<void>;
};

const events = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'SessionEnd'];
const syncEvents = ['PreToolUse', 'PermissionRequest'];
// Task sessions only: a SubagentStop strikes an agent off the background list its Stop
// gave; a PostToolUse hands it messages while busy, here only (another Mac's hook would ask over SSH).
const taskEvents = ['SubagentStop'];
const handOverEvents = ['PostToolUse', 'PostToolUseFailure'];
// Task sessions drop tools they never use: their definitions
// cost ~6.5K tokens each start. AskUserQuestion is refused there anyway (TASK_NO_QUESTION).
// A renamed tool only stops saving; test/agent-session.test.ts pins the list.
export const TASK_DENIED_TOOLS = ['Workflow', 'AskUserQuestion', 'ReportFindings', 'SendFeedback'];
// Artifact alone costs ~12.8K and few tasks publish pages (6 of 296 by 2026-11-07): off until
// the task runs `heya task web`, which restarts its session with it.
export const TASK_WEB_TOOL = 'Artifact';
// codex 0.163 (measured 2026-10-21): no StopFailure, Notification or PermissionRequest under
// `--ask-for-approval never`; its only question tool is off outside plan mode.
const codexEvents = ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'];
// A TOML basic string (api.ts).
const toml = tomlString;
// Sessions skip the owner's user settings, but these preferences are not terminal roles: model/effort,
// language, compact window, env, model switching, Remote Control off; hooks, plugins, status
// line and user CLAUDE.md/rules are not copied (Claude's ancestor search could load them), though --model/--effort still override them.
// Keys of the user settings' env that pick the service, the sign-in or the model names: heya decides these.
const SIGN_IN_ENV = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
const USER_SERVICE_ENV = [...SIGN_IN_ENV, 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL', 'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'];
const USER_SETTINGS = ['model', 'language', 'effortLevel', 'modelSettings', 'autoCompactWindow', 'env', 'switchModelsOnFlag', 'disableRemoteControl'];
// The owner's rtk hook, the one user-level hook heya sessions keep. A missing rtk is a no-op.
const RTK_HOOK = { matcher: 'Bash', hooks: [{ type: 'command', command: 'command -v rtk >/dev/null 2>&1 || exit 0; exec rtk hook claude' }] };

export class AgentSessionManager {
  private readonly deps: AgentSessionDeps;
  private readonly pending = new Map<string, Promise<AgentSessionResult>>();
  private readonly blocked = new Set<number>();
  // Attempts per popup kind and start generation; a key-send failure exhausts retries.
  private readonly trustRestarted = new Set<number>();
  private readonly popupAttempts = new Map<number, { gen: number; kinds: Map<string, { count: number; sentAt: number }> }>();
  // When each session row's start began (after a daemon restart: when ensure() first saw it still starting).
  private readonly startingAt = new Map<number, number>();
  private startingSince(id: number): number {
    if (!this.startingAt.has(id)) this.startingAt.set(id, this.deps.now());
    return this.startingAt.get(id)!;
  }
  private readonly stalled = new Map<number, { since: number; noticed: boolean }>();
  // What each session row was last told of a start that is not up: once for a start, and the same screen
  // after a restart (its digits aside: a clock, a counter) is not told again.
  private readonly stuckTold = new Map<number, { gen: number; screen: string }>();
  private readonly missingSkills = new Set<string>();
  private readonly endpointInitialized = new Set<Seat>();
  // Sessions whose process closed for a while (asleep, or gave up starting): they do not keep a local model loaded.
  private readonly parked = new Set<number>();
  // Local models unloaded since they were last prepared: no second unload over a new tunnel.
  private readonly unloaded = new Set<Seat>();
  private readonly endpointNotices = new Map<string, number>();
  private endpointFailedBatch: string | undefined;
  private userSettingsNoticed = false;
  private offlineAt: number | undefined;
  private offlineNoticed = false;

  constructor(deps: AgentSessionDeps) { this.deps = deps; }

  // `first` runs once, only when this call starts an agent process; a call joining a start has none.
  ensure(logical = 'main', first?: FirstPrompt): Promise<AgentSessionResult> {
    if (this.deps.native?.handles(logical)) return this.deps.native.ensure(logical);
    const pending = this.pending.get(logical);
    if (pending) return pending;
    // Any error that leaves ensureSession after the start was issued may have a process
    // carrying the first prompt — also one thrown while handling the start's failure.
    const started = { issued: false }, result = this.ensureSession(logical, first, started).finally(() => this.pending.delete(logical))
      .catch(error => { if (started.issued && error instanceof Error) (error as Error & { ran?: true }).ran = true; throw error; });
    this.pending.set(logical, result);
    return result;
  }

  private prepare(): { agent: string; cwd: string; plugin: string } {
    const agent = resolve(this.deps.home, 'agent'), cwd = join(agent, 'home'), plugin = join(agent, 'plugin');
    for (const directory of [agent, cwd, join(agent, 'context'), join(agent, 'tasks'), plugin, join(plugin, '.claude-plugin'), join(plugin, 'skills')]) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      privateFiles.protect(directory, 0o700);
    }
    this.plugin(plugin);
    return { agent, cwd, plugin };
  }

  private skillNames(): string[] {
    const own = join(resolve(this.deps.home), 'skills'), adopted = adoptedNames(own);
    const names = new Set((this.deps.config.skills ?? []).filter(name => !adopted.has(name)));
    for (const name of heyaSkills(own, this.deps.heyaSkills ? resolve(this.deps.repoRoot, 'skills') : null).keys()) names.add(name);
    return [...names];
  }

  private plugin(plugin: string): void {
    writePrivate(join(plugin, '.claude-plugin'), join(plugin, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'heya', version: '1.0.0', description: 'Skills heya gives its agent sessions' }));
    const source = this.deps.userSkillsDir ?? join(homedir(), '.claude', 'skills'), skills = join(plugin, 'skills');
    const wanted = new Map<string, string>();
    // A whitelisted name handed over to the skills page  is the page's to give or not:
    // its link under <home>/skills, switched on. One never handed over comes as before.
    const own = join(resolve(this.deps.home), 'skills'), adopted = adoptedNames(own);
    for (const name of this.deps.config.skills ?? []) {
      if (adopted.has(name)) continue;
      try {
        const real = realpathSync(join(source, name));
        if (!statSync(join(real, 'SKILL.md')).isFile()) throw new Error('no SKILL.md');
        wanted.set(name, real);
        this.missingSkills.delete(name);
      } catch {
        if (!this.missingSkills.has(name)) this.deps.log(`agent skill not found: ${name}`);
        this.missingSkills.add(name);
      }
    }
    // Heya for friends: the skills the friend's agent made or linked under <home>/skills
    // come without a whitelist, and Heya's own (heya-use, from the engine) last, so that nothing
    // made there takes its name. The skills page's own  on every heya, the owner's too.
    for (const [name, real] of heyaSkills(own, this.deps.heyaSkills ? resolve(this.deps.repoRoot, 'skills') : null)) wanted.set(name, real);
    for (const entry of readdirSync(skills)) {
      const path = join(skills, entry);
      if (!lstatSync(path).isSymbolicLink()) continue;
      if (wanted.get(entry) === readlinkSync(path)) wanted.delete(entry);
      else unlinkSync(path);
    }
    for (const [name, real] of wanted) {
      try { symlinkSync(real, join(skills, name)); }
      catch { this.deps.log(`agent skill link failed: ${name}`); }
    }
  }

  // Settings are per session row and carry the start generation, so ingest can tell this
  // start's SessionStart from stale replays. Another Mac's hooks run its heya-hook shim.
  private settings(agent: string, session: AgentSession, gen: number, remote?: RemoteHost): string {
    const settingsPath = join(agent, `claude-settings-${session.id}.json`);
    const hook = hookCommand(this.deps.repoRoot, remote ? remoteHookBin(remote) : undefined);
    const syncTimeout = Math.ceil((this.deps.approvalTtlMs + HOOK_GRACE_MS) / 1000) + AGENT_TIMEOUT_MARGIN_S;
    const rtk = this.deps.config.rtkHook === false ? [] : [RTK_HOOK];
    const userConfig = remote ? `${remote.home}/.claude` : dirname(this.deps.userSettingsPath ?? join(homedir(), '.claude', 'settings.json'));
    const settings = this.userSettings();
    // With it Claude reports no status (OSC 7501), and herdr-core reads status from nothing else.
    // Which service and sign-in a session uses is the Agent's the owner picked, decided below (seat
    // endpoint, an API account, else Claude's own login), never whatever the Mac's user settings carry:
    // example-mac-b's ~/.claude/settings.json got a relay's token on 11-14 and every task moved there
    // went to that relay instead of the owner's Claude account, ending in 401. The same keys
    // from a login shell are blanked, which Claude Code takes as unset (api.ts).
    if (settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env)) {
      settings.env = Object.fromEntries(Object.entries(settings.env as Record<string, unknown>)
        .filter(([key]) => key !== 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE' && !USER_SERVICE_ENV.includes(key)));
    }
    const seatName = session.seat ?? (isTaskLogical(session.logical) ? undefined : this.deps.config.seat);
    const seat = seatName ? this.deps.seats?.[seatName] : undefined;
    // The main session rotates at contextRatio of its seat's window (router.ts
    // rotateConfig), so Claude's own compacting goes by that window too and never
    // comes first. Tasks keep the owner's.
    if (seat?.contextWindow && !isTaskLogical(session.logical)) settings.autoCompactWindow = seat.contextWindow;
    if (seat?.endpoint) {
      const env = { ...(settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env : {}) } as Record<string, unknown>;
      for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL']) delete env[key];
      Object.assign(env, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${seat.endpoint.localPort}`, ANTHROPIC_AUTH_TOKEN: 'ollama',
        ANTHROPIC_DEFAULT_OPUS_MODEL: session.model ?? seat.model, ANTHROPIC_DEFAULT_SONNET_MODEL: session.model ?? seat.model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: session.model ?? seat.model, CLAUDE_CODE_SUBAGENT_MODEL: session.model ?? seat.model,
        ANTHROPIC_SMALL_FAST_MODEL: session.model ?? seat.model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
      settings.env = env;
    }
    const api = this.api(session, remote);
    if (!seat?.endpoint && !api && session.kind === 'claude')
      settings.env = { ...settings.env as Record<string, unknown> ?? {}, ...Object.fromEntries(SIGN_IN_ENV.map(key => [key, ''])) };
    if (api) {
      // Aliases (a model the owner picks, the subagents') all stand for the session's model,
      // the one it starts with: its own (/model, the task's) or the configured one.
      const { env, apiKeyHelper } = claudeApiSettings(api, session.model ?? this.deps.config.model, remote ? undefined : this.deps.repoRoot);
      settings.env = { ...(settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env : {}), ...env };
      settings.apiKeyHelper = apiKeyHelper;
    }
    if (isWindows && !remote) bindWindowsClaudeSettings(this.deps.home, settings);
    // Sessions run --dangerously-skip-permissions. Claude Code 2.1.318 shows its warning dialog at every
    // start unless loaded settings skip it, and the owner's user settings are not loaded.
    if (isTaskLogical(session.logical)) settings.permissions = { deny: [...TASK_DENIED_TOOLS, ...this.deps.task?.(session.logical)?.web ? [] : [TASK_WEB_TOOL]] };
    // heya's own status line keeps Claude's weekly limit for the App; not on another Mac.
    if (!remote) settings.statusLine = { type: 'command', command: statusLineCommand(this.deps.repoRoot), padding: 0 };
    writePrivate(agent, settingsPath, JSON.stringify({ ...settings, ...claudeStartSettings(userConfig), hooks: Object.fromEntries([
      ...[...events, ...isTaskLogical(session.logical) ? taskEvents : []].map(event => [event, [{ hooks: [{ type: 'command', command: `${hook} ${event} ${gen}`, timeout: 30 }] }]]),
      ...(isTaskLogical(session.logical) && !remote ? handOverEvents : []).map(event => [event, [{ matcher: '*', hooks: [{ type: 'command', command: `${hook} ${event} ${gen}`, timeout: 30 }] }]]),
      ...syncEvents.map(event => [event, [...(event === 'PreToolUse' ? rtk : []), { matcher: '*', hooks: [{ type: 'command',
        command: `${hook} ${event} ${gen} ${this.deps.approvalTtlMs + HOOK_GRACE_MS}${this.guardFlags(session)}`, timeout: syncTimeout }] }]]),
    ]) }));
    return settingsPath;
  }

  // The USER_SETTINGS keys of the owner's settings; none when the file is missing or invalid.
  private userSettings(): Record<string, unknown> {
    let value: unknown;
    try { value = JSON.parse(readFileSync(this.deps.userSettingsPath ?? join(homedir(), '.claude', 'settings.json'), 'utf8')); }
    catch (error) { return this.skipUserSettings((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return this.skipUserSettings('unreadable');
    const settings = value as Record<string, unknown>;
    return Object.fromEntries(USER_SETTINGS.filter(key => settings[key] !== undefined).map(key => [key, settings[key]]));
  }
  private skipUserSettings(reason: string): Record<string, unknown> {
    if (!this.userSettingsNoticed) this.deps.log(`agent user settings skipped: ${reason}`);
    this.userSettingsNoticed = true;
    return {};
  }
  private locked(session: AgentSession): TaskLock | undefined { return isTaskLogical(session.logical) ? taskLock(this.deps.store.db, taskIdOf(session.logical)) : undefined; }
  private guardFlags(session: AgentSession): string {
    const task = isTaskLogical(session.logical) ? taskIdOf(session.logical) : undefined, store = this.deps.store;
    const triage = task !== undefined && triageTaskEvent(store, task) ? ' --triage' : '';
    return (this.locked(session) ? ' --locked' : task !== undefined && store.hostedForOther(task) ? ' --locked --hosted' : '') + triage;
  }
  // Codex gets the same hooks via `-c`; the directory is trusted for this start only.
  private codexConfig(session: AgentSession, gen: number, remote?: RemoteHost, model?: string): string[] {
    const hook = codexHookCommand(this.deps.repoRoot, remote ? remoteHookBin(remote) : undefined);
    const margin = codexHookMargin(remote !== undefined);
    const syncTimeout = Math.ceil((this.deps.approvalTtlMs + HOOK_GRACE_MS) / 1000) + AGENT_TIMEOUT_MARGIN_S + margin;
    const entry = (command: string, timeout: number) => `[{hooks=[{type="command",command=${toml(command)},timeout=${timeout}}]}]`;
    const settings = [
      ...[...codexEvents, ...(isTaskLogical(session.logical) && !remote ? ['PostToolUse'] : [])].map(event => `hooks.${event}=${entry(`${hook} ${event} ${gen}`, 30 + margin)}`),
      `hooks.PreToolUse=${entry(`${hook} PreToolUse ${gen} ${this.deps.approvalTtlMs + HOOK_GRACE_MS} codex${this.guardFlags(session)}`, syncTimeout)}`,
      `projects.${toml(session.cwd)}.trust_level="trusted"`,
      ...(!remote && !(this.deps.windows ?? isWindows) ? ['allow_login_shell=false'] : []),
      // Its update offer is a dialog that reports no status: the start would sit on it. So are
      // its nudges and warnings at start (the keys read out of codex 0.169, which takes them).
      'check_for_update_on_startup=false', 'notice.hide_rate_limit_model_nudge=true',
      'notice.hide_full_access_warning=true', 'notice.hide_world_writable_warning=true',
    ];
    const api = this.api(session, remote);
    if (api) settings.push(...codexApiConfig(api, remote ? undefined : this.deps.repoRoot, model));
    return settings;
  }
  private account(session: AgentSession, remote?: RemoteHost) {
    return remote ? undefined : launchAccount(session, this.deps.config, this.deps.seats, this.deps.accounts);
  }
  private api(session: AgentSession, remote?: RemoteHost) {
    return accountApi(this.account(session, remote));
  }

  // The hook only holds the token, so the file is named by its hash.
  private context(agent: string, session: AgentSession, tokenHash: string): void {
    if (isTaskLogical(session.logical)) {
      const marker = roundMarker(this.deps.home, tokenHash);
      mkdirSync(dirname(marker), { recursive: true, mode: 0o700 });
      writePrivate(dirname(marker), marker, '');
    }
    const path = join(agent, 'context', `${tokenHash}.md`);
    let text = contextText(this.deps.context(session.logical));
    if (text === undefined) { try { unlinkSync(path); } catch { /* Nothing to remove. */ } return; }
    text = redact(text);
    // Stay under the hook's 64 KiB read limit, cutting on a character boundary.
    while (Buffer.byteLength(text) > 60 * 1024) text = text.slice(0, Math.floor(text.length * 0.9));
    writePrivate(join(agent, 'context'), path, text);
  }

  private recovered(): void { this.offlineAt = undefined; this.offlineNoticed = false; }
  private readonly endpointOverrides = new Map<string, Seat>();

  private async ensureSession(logical: string, first?: FirstPrompt, issued?: { issued: boolean }): Promise<AgentSessionResult> {
    const { store, herdr, config } = this.deps;
    const current = store.currentAgentSession(logical);
    let task = isTaskLogical(logical) ? this.deps.task?.(logical) : undefined;
    const storedTask = isTaskLogical(logical) ? store.agentTask(Number(logical.slice(5))) : undefined;
    if (storedTask?.selection && !storedTask.seat) {
      if (!bindLocalTask(store, storedTask, this.deps.home, this.deps.now())) return { state: 'failed' };
      task = this.deps.task?.(logical) ?? store.agentTask(storedTask.id);
      if (current && current.seat !== task?.seat) return { state: 'failed' };
    }
    const selected = storedTask?.selection ? task?.seat : current?.seat ?? task?.seat ?? store.previousAgentOptions(logical)?.seat ?? config.seat;
    if (storedTask?.selection && !selected) return { state: 'failed' };
    if ((current?.kind ?? task?.kind ?? config.kind) === 'native-api' || this.deps.seats?.[selected ?? '']?.adapter === 'native-api') return { state: 'failed' };
    if (this.offlineAt !== undefined && this.deps.now() - this.offlineAt < 30_000) return { state: 'offline' };
    const { agent: agentDir, cwd, plugin } = this.prepare();
    let command = 'agent get', startIssued = false;
    try {
      let session = store.currentAgentSession(logical);
      const seatName = isTaskLogical(logical) ? session?.seat ?? this.deps.task?.(logical)?.seat : session?.seat ?? store.previousAgentOptions(logical)?.seat ?? config.seat;
      let localSeat = seatName ? this.deps.seats?.[seatName] : undefined;
      const selectedModel = session?.model ?? (isTaskLogical(logical) ? this.deps.task?.(logical)?.model : undefined);
      if (localSeat?.endpoint && selectedModel && selectedModel !== localSeat.model) {
        const key = `${seatName}:${selectedModel}`;
        if (!this.endpointOverrides.has(key)) this.endpointOverrides.set(key, { ...localSeat, model: selectedModel });
        localSeat = this.endpointOverrides.get(key)!;
      }
      const existingAgent = session?.paneId ? await herdr.getAgent(session.agentName) : undefined;
      // A local-to-local switch has already prepared the target before handoff.
      const handingOff = session?.pendingSeat && store.agentRequest(handoffRequestId(session.id));
      if (localSeat?.endpoint && this.deps.endpoints && (!handingOff || !existingAgent || !this.endpointInitialized.has(localSeat))) {
        const batch = `${seatName}:${store.queuedAgentRequests(logical).map(row => row.requestId).join(',')}`;
        if (this.endpointFailedBatch === batch) return { state: 'offline' };
        const result = await this.deps.endpoints.prepare(localSeat);
        if (!result.ok) {
          this.endpointFailedBatch = batch;
          if (isTaskLogical(logical)) return { state: 'failed' };
          const last = this.endpointNotices.get(result.reason);
          if (last === undefined || this.deps.now() - last >= 600_000) {
            this.endpointNotices.set(result.reason, this.deps.now());
            await this.deps.notice('endpoint', say().noticeEndpoint(result.reason, config.seat));
          }
          return { state: 'offline' };
        }
        this.endpointFailedBatch = undefined;
        this.endpointInitialized.add(localSeat);
        this.unloaded.delete(localSeat);
      }
      let paneId: string | undefined, oldGone = false;
      let token: string | undefined;
      if (session?.paneId) {
        const agent = existingAgent;
        if (agent) {
          session = store.currentAgentSession(logical)!;
          if (session.status === 'active') { this.stalled.delete(session.id); this.startingAt.delete(session.id); this.stuckTold.delete(session.id); }
          if (agent.agent_status === 'blocked') {
            command = 'agent read';
            const auto = await this.handleBlocked(session);
            this.recovered();
            return { state: auto ? 'starting' : 'blocked' };
          }
          this.recovered();
          const idle = agent.agent_status === 'idle' || agent.agent_status === 'done';
          const trust = this.popupAttempts.get(session.id);
          const acceptedAt = trust?.gen === session.startGen ? trust.kinds.get('trust')?.sentAt : undefined;
          const windowsClaude = (this.deps.windows ?? isWindows) && logical === 'main' && session.kind === 'claude';
          if (session.status === 'active' && (idle || windowsClaude && agent.agent_status === 'unknown')
            && (!windowsClaude || await this.launchIdle(session))) return this.ready(session);
          if (session.status === 'active' && agent.agent_status === 'working') return { state: 'busy' };
          // Codex starts without a carried prompt become active before their first hook.
          if (session.status === 'starting' && idle && (session.kind === 'codex' || session.kind === 'agy') && !startPromptWaiting(this.deps.store, session.id, session.startGen)) {
            store.setAgentSessionStatus(session.id, 'active', this.deps.now());
            this.stalled.delete(session.id);
            this.startingAt.delete(session.id); this.stuckTold.delete(session.id);
            return this.ready(store.currentAgentSession(logical)!);
          }
          // Inspect startup screens even when herdr misses a popup.
          if (session.status === 'starting' && !idle && this.deps.now() - this.startingSince(session.id) >= STARTING_LOOK_MS) {
            command = 'agent read';
            const looked = await this.startLook(session, agent.agent_status === 'unknown');
            if (looked) return looked;
          }
          if (session.status === 'starting' && idle) {
            if ((this.deps.windows ?? isWindows) && !this.deps.remote?.(logical) && session.kind === 'claude' && session.sessionId === null
              && acceptedAt !== undefined && Number.isFinite(acceptedAt) && this.deps.now() - acceptedAt >= STARTING_STUCK_MS
              && !this.trustRestarted.has(session.id)) {
              await this.deps.ingest();
              const current = store.currentAgentSession(logical);
              if (current?.id === session.id && current.status === 'active') return windowsClaude ? { state: 'starting' } : this.ready(current);
              if (current?.id === session.id && current.status === 'starting' && current.sessionId === null && await this.restart(current)) {
                this.trustRestarted.add(session.id);
                return { state: 'starting' };
              }
            }
            let stalled = this.stalled.get(session.id);
            if (!stalled) {
              stalled = { since: this.deps.now(), noticed: false };
              this.stalled.set(session.id, stalled);
            }
            if (!stalled.noticed && this.deps.now() - stalled.since >= 120_000) {
              const who = isTaskLogical(session.logical) ? `任务 #${taskIdOf(session.logical)} 的会话` : 'heya ';
              await this.deps.notice('stalled', `${who}已经启动，但没收到它的启动事件（hook 可能没接上），消息先排着。`, isTaskLogical(session.logical) ? Number(session.logical.slice(5)) : undefined);
              stalled.noticed = true;
            }
          }
          return { state: 'starting' };
        }
        command = 'pane get';
        const terminalId = await herdr.paneTerminal(session.paneId);
        if (terminalId !== undefined && session.terminalId !== null && session.terminalId === terminalId) paneId = session.paneId;
        else {
          // The terminal this row last used is not there any more, or is another one:
          // whatever batch an earlier generation carried can no longer be submitted.
          oldGone = await oldTerminalGone(herdr, session, terminalId, error => {
            const code = error instanceof HerdrError && /^[a-z_]{1,40}$/.test(error.code) ? redact(error.code) : 'unknown';
            this.deps.log(`herdr workspace close: ${code}`);
          });
        }
      }
      // Flush before revoking the token or advancing a generation whose Stop would be rejected.
      if (session && (!paneId || session.kind === 'agy' || session.kind === 'claude' && (isTaskLogical(logical) || (this.deps.windows ?? isWindows)))) {
        await this.deps.ingest();
        session = store.currentAgentSession(logical)!;
      }
      if (session && !paneId) {
        token = generateAgentToken();
        try { unlinkSync(join(agentDir, 'context', `${session.tokenHash}.md`)); } catch { /* No context for the old token. */ }
        store.rotateAgentSessionToken(session.id, hashAgentToken(token));
      } else if (!session) {
        // A task starts in its own directory with its own options; it has no predecessor.
        const spec = isTaskLogical(logical) ? this.deps.task?.(logical) : undefined;
        if (isTaskLogical(logical) && !spec) return { state: 'starting' };
        token = generateAgentToken();
        const label = logical.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 14);
        // Only owner overrides are stored on the row; the configured model applies otherwise.
        const previous = spec ? { seat: null, model: spec.model, effort: spec.effort } : store.previousAgentOptions(logical);
        const seat = spec ? spec.seat ?? null : previous?.seat ?? config.seat ?? null;
        session = store.createAgentSession({ logical, seat, kind: spec?.kind ?? (seat ? this.deps.seats?.[seat]?.adapter : undefined) ?? config.kind, model: previous?.model ?? null, effort: previous?.effort ?? null,
          agentName: `heya-${label}-${randomBytes(5).toString('hex')}`, cwd: spec?.cwd ?? cwd, tokenHash: hashAgentToken(token) }, this.deps.now());
      }
      if (!isTaskLogical(logical)) {
        const persona = personaText(this.deps.repoRoot, this.deps.config.instructions, this.deps.seats, store.seatRoles(this.deps.seatRoles), this.deps.disabledSeats?.(), this.deps.discord !== false, this.deps.seats?.[session.seat ?? config.seat ?? '']?.cost !== 'free', this.deps.timezone);
        for (const name of ['CLAUDE.md', 'AGENTS.md']) writePrivate(agentDir, join(agentDir, 'home', name), persona);
      }
      if (session && oldGone) closeStartPromptsBefore(store, session.id, session.startGen + 1);
      const gen = store.beginAgentStart(session.id, this.deps.now(), oldGone && (this.deps.windows ?? isWindows) && logical === 'main' && session.kind === 'claude');
      this.stalled.delete(session.id);
      this.startingAt.set(session.id, this.deps.now());
      this.blocked.delete(session.id);
      const remote = isTaskLogical(logical) ? this.deps.remote?.(logical) : undefined;
      // K2: a locked task's session starts on a seat of its lock's makers, on this Mac, or not at all.
      const lockedOut = this.locked(session) && (remote ? '锁定的单只在本机跑' : lockedSeatRefusal(this.locked(session), session.seat, this.deps.seats?.[session.seat ?? '']));
      if (lockedOut) throw new HerdrError('lock', 'task_locked', lockedOut);
      // Never another Mac's sign-in or tunnel for a seat only this one runs (; tasks.ts refuses the move).
      if (remote && boundHere(localSeat)) throw new HerdrError('machine copy', 'machine_unavailable', 'account seat');
      let settingsPath = session.kind === 'claude' ? this.settings(agentDir, session, gen, remote) : undefined;
      this.context(agentDir, session, token === undefined ? session.tokenHash : hashAgentToken(token));
      let pluginDir = plugin;
      if (remote) {
        // The start's own files go over first; the context stays here (the hook reads it here).
        command = 'machine copy';
        if (!this.deps.push) throw new HerdrError(command, 'machine_unavailable', 'no copy');
        const target = `${remoteDir(remote)}/agent`;
        if (settingsPath) { await this.deps.push(remote, settingsPath, `${target}/claude-settings-${session.id}.json`); settingsPath = `${target}/claude-settings-${session.id}.json`; }
        if (session.kind === 'claude') {
          if (!this.deps.remotePlugin) throw new HerdrError(command, 'machine_unavailable', 'no plugin');
          pluginDir = await this.deps.remotePlugin(remote, this.skillNames());
        }
      }
      if (!paneId) {
        // A local model's seat talks to its own endpoint, a relay account to its own (Claude
        // Code and codex read its key themselves, by its command); the rest of Claude goes by the token.
        const api = this.api(session, remote);
        const claudeToken = session.kind === 'claude' && !localSeat?.endpoint && !api ? await this.deps.claudeToken?.() : undefined;
        const tokenEnv: Record<string, string> = claudeToken ? { CLAUDE_CODE_OAUTH_TOKEN: claudeToken } : {};
        command = 'workspace create';
        const workspace = await herdr.createWorkspace({ cwd: session.cwd, label: session.agentName,
          // The login shell may switch node by the project (fnm and.node-version);
          // the hooks run.ts, so they keep the daemon's node.
          // On another Mac only the token matters (its shims hand it back). oh-my-zsh's update
          // question would stop the login shell before the agent starts, here too: a task the
          // other computer handed over starts on this one's own login shell.
          env: remote ? { HEYA_AGENT_TOKEN: token!, DISABLE_AUTO_UPDATE: 'true', ...tokenEnv }
            : { HEYA_HOME: resolve(this.deps.home), HEYA_AGENT_TOKEN: token!, HEYA_NODE: stableNode(process.execPath), DISABLE_AUTO_UPDATE: 'true', ...tokenEnv, ...accountEnv(this.account(session)),
              // A friend's Mac: aiw from Heya's engine on its own Python (src/seats/runtime.ts).
              ...sessionDispatchEnv(this.deps, this.deps.home, this.deps.repoRoot) } });
        paneId = workspace.paneId;
        store.updateAgentSessionIds(session.id, { paneId, workspaceId: workspace.workspaceId, terminalId: workspace.terminalId });
        this.parked.delete(session.id);
      }
      command = 'agent start';
      const { seat, model, effort } = startOptions(session, config, this.deps.seats);
      // A Claude start stopped before its first prompt (a dialog at startup) already
      // reported a session ID but wrote no transcript: --resume of it exits at once,
      // on every start after. Begin a new conversation instead.
      // Each Codex sign-in keeps its sessions in its own home: one begun under another (the
      // seat moved to or off an account) cannot be resumed here. Only with accounts.
      const account = this.account(session, remote), home = this.deps.accounts && !remote && session.kind === 'codex'
        ? codexHome(account?.kind === 'chatgpt' ? account.home : undefined) : undefined;
      const elsewhere = home !== undefined && session.transcriptPath !== null && !within(home, realPath(session.transcriptPath));
      if ((session.kind !== 'codex' || elsewhere) && !remote && session.sessionId !== null && session.transcriptPath !== null
        && (elsewhere || transcriptMissing(session.transcriptPath))) {
        this.deps.log(elsewhere ? 'agent start: session of another account, starting fresh' : 'agent start: transcript missing, starting fresh');
        store.forgetAgentSessionId(session.id);
        // A task's session that already talked starts with nothing of the task: the router tells it.
        if (isTaskLogical(logical) && store.agentSessionUsed(session.id))
          markRebrief(store, taskIdOf(logical), `任务 #${taskIdOf(logical)} 原来会话${elsewhere ? '在另一个账号下' : '的记录文件不在了'}，续不上`, this.deps.now());
        session = { ...session, sessionId: null };
      }
      const common = { name: session.agentName, paneId, timeoutMs: 30_000, ...(model == null ? {} : { model }),
        ...(session.sessionId === null ? {} : { resumeSessionId: session.sessionId }) };
      // Local Windows starts keep their first batch queued until readiness.
      let carried: string | undefined;
      if (first !== undefined && (!(this.deps.windows ?? isWindows) || remote)) {
        try { carried = await first(store.agentSession(session.id) ?? session); }
        catch { this.deps.log('agent first prompt failed'); }
      }
      const prompt = carried === undefined || carried === '' ? {} : { prompt: carried };
      let started;
      const sample = beginWaitSample(store, session.agentName);
      const issuing = () => {
        if (!remote) recordLaunch(store, session.id, gen, this.launchFingerprint(session));
        startIssued = true; if (issued) issued.issued = true;
      };
      if (session.kind === 'agy') {
        if (!herdr.startAgent || remote) throw new HerdrError(command, 'unsupported', 'agy start unavailable on this runtime');
        const heyaHookBin = resolve(this.deps.repoRoot, 'bin', 'heya-hook'), ttlSec = Math.ceil(this.deps.approvalTtlMs / 1000);
        try { await agy().prepare!({ heyaHome: this.deps.home, home: this.deps.agyHome ?? homedir(), heyaHookBin, ttlSec }); }
        catch { throw new HerdrError(command, 'agy_hooks', 'Antigravity 钩子未就绪'); }
        const persona = personaText(this.deps.repoRoot, config.instructions, this.deps.seats, store.seatRoles(this.deps.seatRoles), this.deps.disabledSeats?.(), this.deps.discord !== false, seat?.cost !== 'free', this.deps.timezone);
        writePrivate(agentDir, join(agentDir, `persona-${session.id}.md`), persona);
        issuing(); started = await herdr.startAgent({ ...common, cwd: session.cwd, argv: agy().startArgv({ cwd: session.cwd, model: model ?? undefined, effort, resumeId: session.sessionId ?? undefined, firstPrompt: carried }),
          firstPrompt: carried, env: { HEYA_HOOK_BIN: heyaHookBin, HEYA_HOOK_FLAGS: this.guardFlags(session).trim(), ...agy().hookEnv({ gen, ttlSec, rowId: session.id }) } });
      } else if (session.kind === 'codex') {
        if (!herdr.startCodex) throw new HerdrError('agent start', 'unsupported', 'codex start unavailable');
        const pathPrefix = !remote && !(this.deps.windows ?? isWindows)
          ? [resolve(this.deps.repoRoot, 'bin', 'agent'), resolve(this.deps.repoRoot, 'bin'), sessionDispatchEnv(this.deps, this.deps.home, this.deps.repoRoot, '').PATH].filter(Boolean).join(':')
          : undefined;
        issuing(); started = await herdr.startCodex({ ...common, pathPrefix, config: this.codexConfig(session, gen, remote, model ?? undefined), ...prompt, ...(effort == null ? {} : { effort }) });
      } else {
        // Claude Code stops at max.
        issuing(); started = await herdr.startClaude({ ...common, settingsPath: settingsPath!, pluginDir, ...prompt, ...(effort == null ? {} : { effort: effort === 'ultra' ? 'max' : effort }) });
      }
      const dropped = started.promptDropped ? { firstDropped: true as const } : {};
      if (started.status === 'blocked') {
        command = 'agent read';
        if (!started.quiet) sample?.({ ...started, agent_status: 'blocked' });
        const looked = started.quiet ? await this.startLook(session, true, gen) ?? { state: 'starting' as const } : { state: await this.handleBlocked(session, gen) ? 'starting' as const : 'blocked' as const };
        this.recovered();
        return { ...looked, ...dropped };
      }
      sample?.(started.agent);
      this.recovered();
      // codex fires SessionStart only with its first prompt: a ready start counts as active,
      // unless it carries that prompt  — that prompt's SessionStart marks it instead.
      if ((session.kind === 'codex' && !carried) || (session.kind === 'agy' && (!carried || started.promptDropped))) store.setAgentSessionStatus(session.id, 'active', this.deps.now());
      return { state: 'starting', ...dropped };
    } catch (error) {
      if (error instanceof WindowsCliVersionError) {
        const id = store.currentAgentSession(logical)?.id;
        if (id === undefined || this.stuckTold.get(id)?.screen !== error.message) await this.deps.notice('blocked', error.message);
        if (id !== undefined) this.stuckTold.set(id, { gen: 0, screen: error.message });
        return { state: 'blocked', startFailed: true };
      }
      if (!(error instanceof HerdrError)) {
        // Before the start was issued nothing could carry the batch; after it the process may.
        if (startIssued && error instanceof Error) (error as Error & { ran?: true }).ran = true;
        throw error;
      }
      // Only a start that did not run the process certainly left the offered prompt behind.
      const failed = first !== undefined && !error.ran ? { startFailed: true as const } : {};
      if (error.code === 'unavailable') {
        this.offlineAt = this.deps.now();
        if (!this.offlineNoticed) {
          await this.deps.notice('offline', say().noticeHerdrOffline);
          this.offlineNoticed = true;
        }
        return { state: 'offline', ...failed };
      }
      // Never log the exception message, argv, or CLI output; a start whose terminal ended says how (: hc's exit code).
      const code = /^[a-z_]{1,40}$/.test(error.code) ? redact(error.code) : 'unknown';
      this.deps.log(error.code === 'agent_exited' ? `herdr ${command}: agent_exited exit=${error.exit?.code ?? 'unknown'}` : `herdr ${command}: ${code}`);
      if (error.code === 'agent_exited') {
        return { state: 'exited', ...(error.exit?.code === undefined ? {} : { exitCode: error.exit.code }) };
      }
      // A start that timed out leaves the agent running in the pane, unknown to herdr (later starts there fail with agent_pane_busy); the next ensure builds a new pane.
      const workspaceId = command === 'agent start' && error.code === 'timeout' ? store.currentAgentSession(logical)?.workspaceId : undefined;
      if (workspaceId) {
        try { await herdr.closeWorkspace(workspaceId); }
        catch (closeError) {
          const closeCode = closeError instanceof HerdrError && /^[a-z_]{1,40}$/.test(closeError.code) ? redact(closeError.code) : 'unknown';
          this.deps.log(`herdr workspace close: ${closeCode}`);
        }
      }
      return { state: 'starting', ...failed };
    }
  }
  launchChanged(session: AgentSession): boolean {
    const fingerprint = this.launchFingerprint(session);
    return !!fingerprint && session.startGen > 0 && session.workspaceId !== null && session.launchFingerprint !== fingerprint;
  }
  private async launchIdle(session: AgentSession): Promise<boolean> {
    return (this.deps.windows ?? isWindows) && session.kind === 'claude' && claudeTurnFinished(session)
      && emptyClaudeComposer(await this.deps.herdr.readAgent(session.agentName, 40));
  }
  private launchFingerprint(session: AgentSession) {
    if (this.deps.windows ?? isWindows) return mainLaunchFingerprint(session, this.deps.config, this.deps.seats, this.account(session), this.deps.repoRoot);
  }
  // Closing the workspace lets the next ensure() start again with --resume.
  // With release, also unload a local model that no other session uses.
  async restart(session: AgentSession, options: { release?: boolean } = {}): Promise<boolean> {
    if (this.deps.native?.owns(session)) return this.deps.native.restart(session);
    if (session.workspaceId === null) return false;
    await this.deps.herdr.closeWorkspace(session.workspaceId);
    if (options.release) { this.parked.add(session.id); await this.releaseUnused(session); }
    return true;
  }

  // A session whose process is already gone (asleep before the daemon restarted):
  // nothing to close, but it counts as parked again, so its local model can unload.
  async park(session: AgentSession): Promise<void> {
    if (this.deps.native?.owns(session)) return;
    this.parked.add(session.id);
    await this.releaseUnused(session);
  }

  // Unload the session's local model once no other session on its seat runs.
  private async releaseUnused(session: AgentSession): Promise<void> {
    const name = session.seat ?? (isTaskLogical(session.logical) ? undefined : this.deps.config.seat);
    const configured = name ? this.deps.seats?.[name] : undefined;
    if (!configured?.endpoint) return;
    const users = this.deps.store.db.prepare(
      "SELECT id FROM agent_sessions WHERE status!='ended' AND id!=? AND (seat=? OR (seat IS NULL AND logical='main' AND ?=?))"
    ).all(session.id, name!, name!, this.deps.config.seat ?? null) as { id: number }[];
    if (users.some(user => !this.parked.has(user.id))) return;
    const seat = session.model && session.model !== configured.model ? this.endpointOverrides.get(`${name}:${session.model}`) ?? configured : configured;
    if (this.unloaded.has(seat)) return;
    await this.deps.endpoints?.release?.(seat);
    this.endpointInitialized.delete(seat);
    this.unloaded.add(seat);
  }

  // End the session for good (rotation): the next ensure() creates a new one.
  async end(session: AgentSession): Promise<void> {
    if (this.deps.native?.owns(session)) return this.deps.native.end(session);
    if (session.workspaceId !== null) await this.deps.herdr.closeWorkspace(session.workspaceId);
    else this.deps.log('agent end: no workspace to close');
    this.deps.store.setAgentSessionStatus(session.id, 'ended', this.deps.now());
    this.parked.delete(session.id);
    await this.releaseUnused(session);
    try { unlinkSync(join(resolve(this.deps.home, 'agent'), 'context', `${session.tokenHash}.md`)); } catch { /* No context file. */ }
    this.stalled.delete(session.id);
    this.blocked.delete(session.id);
    this.popupAttempts.delete(session.id); this.trustRestarted.delete(session.id);
  }

  private ready(session: AgentSession): AgentSessionResult {
    this.recovered();
    this.blocked.delete(session.id);
    return { state: 'ready', session, agentName: session.agentName };
  }

  // A session no longer stopped at a popup may be told about the next one.
  unblocked(sessionId: number): void { this.blocked.delete(sessionId); }

  // At start, and from the router while a turn is under way.
  async handleBlocked(session: AgentSession, gen = session.startGen): Promise<boolean> {
    if (this.blocked.has(session.id)) return false;
    const screen = stripVTControlCharacters(await this.deps.herdr.readAgent(session.agentName, 40));
    if (session.kind === 'agy' && agy().classifyScreen(screen).kind === 'notice') return true;
    if (this.deps.herdr.sendKeys && this.quotaMenu(session, screen)) {
      try {
        await this.deps.herdr.sendKeys(session.agentName, ['esc']);
        this.deps.log('agent popup auto: quota');
        await this.notifyBlocked(session, screen);
        return true;
      } catch { /* Told below, as a popup heya could not answer. */ }
    }
    const popup = startPopupKeys(session.kind, screen);
    if (popup && this.deps.herdr.sendKeys) {
      let attempts = this.popupAttempts.get(session.id);
      if (attempts?.gen !== gen) {
        attempts = { gen, kinds: new Map() };
        this.popupAttempts.set(session.id, attempts);
      }
      const previous = attempts.kinds.get(popup.kind);
      // Let every answer settle, including the last, before retrying or notifying.
      if (previous && this.deps.now() - previous.sentAt < POPUP_SETTLE_MS) return true;
      if (!previous || previous.count < 3) {
        attempts.kinds.set(popup.kind, { count: 3, sentAt: -Infinity });
        try {
          await this.deps.herdr.sendKeys(session.agentName, popup.keys);
          attempts.kinds.set(popup.kind, { count: (previous?.count ?? 0) + 1, sentAt: this.deps.now() });
          this.deps.log(`agent popup auto: ${popup.kind}`);
          return true;
        } catch { /* Fall back without logging CLI output or screen content. */ }
      }
    }
    await this.notifyBlocked(session, screen);
    return false;
  }

  // A known popup is answered normally. Other quiet startup screens wait until STARTING_STUCK_MS.
  private async startLook(session: AgentSession, quiet: boolean, gen = session.startGen): Promise<AgentSessionResult | undefined> {
    const told = this.stuckTold.get(session.id), sample = beginWaitSample(this.deps.store, session.agentName);
    const screen = stripVTControlCharacters(await this.deps.herdr.readAgent(session.agentName, 40));
    const login = quiet && session.kind === 'codex' && codexLoginScreen(screen);
    if (gen === session.startGen) sample?.(login ? { agent_status: 'blocked', blockedKind: 'auth' } : undefined, 'screen');
    if (startPopupKeys(session.kind, screen)) return { state: await this.handleBlocked(session, gen) ? 'starting' : 'blocked' };
    if (told?.gen === gen) return { state: 'blocked' };
    if (!login && (!quiet || this.deps.now() - this.startingSince(session.id) < STARTING_STUCK_MS)) return undefined;
    const task = isTaskLogical(session.logical) ? this.deps.store.agentTask(taskIdOf(session.logical)) : undefined;
    const handle = attachHint(this.deps.config.herdrSession, this.deps.config.hcBin, session.agentName, undefined, this.deps.home);
    const notice = login && task ? codexLoginNotice('这个任务的会话') : login ? `heya 的 Codex 没有登录，消息先排着。${handle}`
      : startStuckNotice(screen, this.ownerLines(session), task ? '这个任务的会话' : 'heya ', task ? '' : handle);
    const same = told?.screen === notice.replace(/\d+/g, '');
    this.stuckTold.set(session.id, { gen, screen: notice.replace(/\d+/g, '') });
    if (same) return { state: 'blocked' };
    if (task) this.deps.store.reportAgentTask(`task-blocked:${task.id}:${session.id}:${this.deps.now()}`, [], task.id, taskReportText(task, 'blocked', notice), 'answered', this.deps.now(), 'blocked', login ? 'login' : 'look');
    else await this.deps.notice('blocked', notice);
    return { state: 'blocked' };
  }

  // Whether a blocked session's screen, read by the caller or here, ends in Claude's quota menu (popup.ts).
  // The router asks before a switch: such a session never goes idle, and may end as it is.
  async onQuotaMenu(session: AgentSession): Promise<boolean> {
    return this.quotaMenu(session, stripVTControlCharacters(await this.deps.herdr.readAgent(session.agentName, 40)));
  }
  private quotaMenu(session: AgentSession, screen: string): boolean {
    return session.kind === 'claude' && quotaMenu(screen) !== undefined;
  }

  // TUI scrollback can include even already answered prompts. Walk persisted
  // requests without keeping another history of their content in the manager.
  private ownerLines(session: AgentSession): string[] {
    const prompts: string[] = [];
    for (const request of this.deps.store.db.prepare('SELECT heya_request_content(requestId,content,archivedAt) AS content FROM agent_requests WHERE logical=?').iterate(session.logical)) {
      prompts.push(...stripVTControlCharacters(String(request.content)).split(/\r?\n/).map(line => line.trim()).filter(Boolean));
    }
    return prompts;
  }

  // Once per popup: the main session's goes to the owner; a task's goes the way
  // its reports do, to the main session, which knows the task and tells the owner
  // (`heya task list` still shows it running).
  private async notifyBlocked(session: AgentSession, screen: string): Promise<void> {
    if (this.blocked.has(session.id)) return;
    const prompts = this.ownerLines(session);
    const task = isTaskLogical(session.logical) ? this.deps.store.agentTask(taskIdOf(session.logical)) : undefined;
    const notice = task ? taskPopupNotice(screen, prompts, '这个任务的会话', session.kind)
      : popupNotice(screen, prompts, 'heya ',
        { run: attachCommand(this.deps.config.herdrSession, this.deps.config.hcBin, session.agentName, undefined, this.deps.home), leave: '按 Ctrl+\\ 分离' }, session.kind);
    if (task) this.deps.store.reportAgentTask(`task-blocked:${task.id}:${session.id}:${this.deps.now()}`, [], task.id,
      taskReportText(task, 'blocked', notice), 'answered', this.deps.now(), 'blocked', 'look');
    else await this.deps.notice('blocked', notice);
    this.blocked.add(session.id);
  }
}

const POPUP_SETTLE_MS = 10_000;
const STARTING_LOOK_MS = 15_000, STARTING_STUCK_MS = 60_000;
