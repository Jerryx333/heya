import { pushScheduleWatches } from './schedule-watch.ts';
import { todayRequest } from './today-routes.ts'; import { personalRequest } from './personal-routes.ts';
import { say, noteDeviceLang } from '../../l10n/index.ts';
import { CircleClient } from '../../cloud/circle.ts';
import { CirclePrefs, circleRequest, registerCircleVersion, notifyCircleMessage } from './circle-routes.ts';
import { CircleInboxState } from './circle-state.ts';
import { Ammo } from './circle-throw.ts';
import type { Thrown, Sent } from '../../cloud/circle.ts';
import { dirname } from 'node:path';
import { initializeTeam } from '../../team/service.ts';
import { hasRoster } from '../../team/context.ts';
import { teamRoute, teamRequest, TEAM_ROUTE_NAMES, teamLocalOnly } from './team-routes.ts';
import { switchesRequest } from './switches-routes.ts';
import { settingsRev } from '../../store/settings-rev.ts';
// The heya App channel (docs/app-api.md): pairing, signed requests, history,
// server-sent events and inbound messages over HTTP on 127.0.0.1. Outbound
// messages need no transport of their own: the core records every message on
// the owner's outlets as a conversation event, and "delivering" one to the App
// means pushing that event to the open streams.
import { API_MAJOR } from './api-version.ts';
import { pipeline } from 'node:stream/promises';
import { receiveUpload } from './upload.ts';
import { readRelayIdentity, relayClientInfo, type RelayClientInfo } from './relay.ts';
import type { CloudLock } from '../../cloud/lock.ts';
import { cloudPendingRequest } from '../../cloud/routes.ts';
import type { TaskStartDeps } from '../../agent/tasks.ts';
import type { AgentEndpointManager } from '../../agent/endpoint.ts';
import { type AppConfig, type SeatTable, type SeatRoles, defaultTimezone } from '../../config/index.ts';
import type { AgentRouter } from '../../agent/router.ts';
import { OwnerSessions, type OwnerSessionsJson, type OwnerSessionsOptions } from './owner-sessions.ts';
import { SessionMessageReader } from './session-messages.ts';
import { taskOptionsRequest } from './task-options-routes.ts';
import { TASK_ROUTES, TASK_ROUTE_NAMES } from './tasks.ts';
import { githubIntros, taskOutputs, toolkitView } from './pages.ts'; import { sendOutputFile } from './output-file.ts';
import { dismissAlert, highlightsView } from './highlights.ts';
import type { SeatStatusJson } from './seat-status.ts';
import { Quota, type QuotaJson, type QuotaRun } from './quota.ts';
import { PLUGIN_PATH, pluginList, pluginProxy, type PluginConfig } from './plugins.ts';
import { Research, type ResearchRun } from './research.ts';
import { CloudUsers, cloudUsersRun, type CloudUsersRun } from '../../cloud/users.ts';
import { ModelCatalog, type ClaudeAliasRun, type CodexModelsRun } from '../../seats/models.ts';
import type { AgentProgress, ProgressState } from '../../agent/progress.ts';
import { localInstance, noteAppLocal } from '../../store/app-local.ts';
import { legacyLocalPolicy } from './legacy-local.ts'; import { PLUGIN_LOCAL_ROUTES } from './origin.ts';
import { pairRequest } from './pair-routes.ts';
import { COMPUTER_BODY_LIMITS } from '../../computers/routes.ts';
import { decide, historyRequest, messageRequest, pendingItems } from './message-routes.ts';
import { memoryRequest, projectDescribe, projectsRequest, researchRequest, reviewInfo, reviewRecent, reviewSearch, searchRequest, suggestRequest, todosRequest } from './page-routes.ts';
import { refreshSessions, SESSION_ROUTES, sessionRequest } from './session-routes.ts';
import { RequestWatch } from './request-watch.ts';
import { newTaskRequest, queueJson, queueRequest, forwardedRequest, taskRequest, tasksJson } from './task-routes.ts';
import { offSeats, SEAT_ROUTES, seatRequest, seatStatusJson } from './seat-routes.ts';
import { eventFrame, outletName, shownInApp } from './event-json.ts'; import { doctorRequest, type DoctorRunner } from './doctor-routes.ts';
import { EVENT_ID, jsonObject } from './input.ts';
export { eventJson, replyExcerpt } from './event-json.ts';
import { randomBytes } from 'node:crypto';
import { createReadStream, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { redactValue } from '../../security/redact.ts';
import { AttachmentError, AttachmentQuotaError, type Store } from '../../store/index.ts';
import type { Channel, InboundMessage, OutboundMessage, SentMessage } from '../types.ts';
import { PairLimiter, RequestVerifier, type DeviceLookup } from './auth.ts';
import { createAppServer, type AppHandler, type AppRequest, type AppResponse, type AppServer } from './http.ts';
import { AppDigest, digestRequest } from './digest.ts';
import { autopilotReportRequest, startAutopilotReporter } from './autopilot-routes.ts';
import { SseHub, type SseConnection } from './sse.ts';
import { LiveTerminal, liveRoute, type LiveProvider } from './live-terminal.ts'; import { Terminal, terminalSession, type TerminalProvider } from './terminal.ts';
import { Suggester } from './suggest.ts'; import { feedbackRequest, feedbackRoute } from './feedback.ts'; import { accountsLocalOnly, accountsRoute, type AccountsApi } from './accounts.ts'; import { PROVIDER_ROUTE_NAMES, providerRequest, providerRoute } from './provider-routes.ts'; import type { ApiProviders } from '../../providers/service.ts'; import { SKILL_ROUTE_NAMES, skillsLocalOnly, skillsRequest, skillsRoute, type SkillsApi } from './skill-routes.ts'; import { bumpSettings } from '../../store/settings-rev.ts';
import type { ReviewModel } from '../../core/review.ts';
export type AppChannelOptions = {
  starting?: () => boolean;
  callNameManaged?: boolean;
  store: Store;
  seats?: SeatTable;
  seatRoles?: SeatRoles; recommendedRoles?: SeatRoles; // recommended: a friend's planned order, for the roles the friend did not change
  mainSeat?: string;
  endpoints?: Pick<AgentEndpointManager, 'status'>;
  localStatus?: (seat: import('../../config/index.ts').Seat) => ReturnType<AgentEndpointManager['status']>;
  // aiw's state directory, for which seats are dispatched to, paused or failing.
  aiwState?: string; todayAiwState?: string; // today-only resolved ledger path, including the bundled runtime
  // quotaRun starts a quota refresh command (config.app.quota; tests pass a fake); claudeLimits is bin/heya-statusline's file.
  quotaRun?: QuotaRun; claudeLimits?: string;
  // The owner's dispatch switch writes aiw's dispatch.json there; seats.log goes under this home.
  dispatchLogHome?: string;
  ownerSessions?: OwnerSessionsOptions;
  timezone?: string;
  // aiw's local override, for the owner's seat switch; seats.log goes under home.
  aiwConfig?: { path: string; home: string }; accountOff?: ReadonlySet<string>; accounts?: AccountsApi; providers?: ApiProviders; /* 设置 → AI, provider-routes.ts */ skills?: SkillsApi; /* the skills page */ // and the seats whose account is stopped; the AI 账号 page
  // Reads Codex's model list for the seats' model menus; without it only Claude's are offered.
  codexModels?: CodexModelsRun;
  // What Claude Code's model names stand for now; without it the Claude list is heya's own.
  claudeModels?: ClaudeAliasRun;
  // `<HEYA_HOME>/review` when `review` is configured, for GET /api/review/search.
  reviewDir?: string;
  // The Macs whose work records are collected and when, for GET /api/review.
  reviewInfo?: { machines: string[]; at: string };
  topicRouting?: import('../../agent/task-topic-routing.ts').TaskTopicRouting;
  taskStart?: Omit<TaskStartDeps, 'store' | 'now' | 'seats' | 'seatRoles'>;
  // The research-use repository (config.app.researchHome), for the Research page; tests pass a fake run.
  researchHome?: string;
  // The heya-relay repository (config.app.cloudUsers) for the 所有用户 page; tests pass a fake run.
  cloudUsers?: string; cloudUsersRun?: CloudUsersRun; cloudUsersFile?: string;
  researchRun?: ResearchRun;
  courses?: AppHandler; aiOnce?: import('./ai-once-routes.ts').AiOnceRoute; doctor?: DoctorRunner; // POST /api/doctor, the same checks as `heya doctor --heya`
  // The owner's other computers: their signed /api/computer/* and the Computers page.
  computers?: { retryDelivery?: () => void; resolveForwarded?: import('../../computers/handoff.ts').Handoff['resolveForwarded']; localToday?: import('../../computers/today-local.ts').LocalToday; directory?: Pick<import('../../computers/directory.ts').Directory, 'list' | 'session'>; undo?: import('../../computers/task-undo.ts').ComputerUndo; routes: import('../../computers/routes.ts').ComputerRoutes; list: () => unknown; name?: () => string; status?: () => import('../../computers/types.ts').ComputerStatus; select?: (task: import('../../store/index.ts').AgentTask, selection: import('../../models/types.ts').Selection, meteredOk?: boolean) => void };
  plugins?: PluginConfig[]; // config.app.plugins: the feature modules' services on this Mac (plugins.ts)
  // Where the github_daily job leaves each day's longer intros (`<date>.json`), for GET /api/github-daily, set only with the
  // job (the GitHub page is there then); heya home, whose toolkit.json (the daily check of `use` on each Mac) GET /api/toolkit gives.
  githubIntros?: string; toolkitHome?: string;
  // The small model behind POST /api/suggest (config.app.suggest); without it the route answers 503.
  suggest?: ReviewModel;
  suggestTimeoutMs?: number;
  terminal?: TerminalProvider;
  uploadIdleMs?: number;
  freeSpace?: (directory: string) => Promise<number>;
  terminalIntervalMs?: number;
  terminalTimeoutMs?: number;
  statusData?: () => unknown;
  taskData?: () => unknown[];
  // What stops heya now: Claude logged out, out of quota, its token about to expire;
  // Heya shows them as a bar over the window until they are gone (the `alerts` frame). `feedback`: the drafts for Heya for friends' card (feedback.ts).
  alerts?: () => unknown[]; recheckClaude?: () => void; feedback?: () => unknown[];
  // Told when a minute's requests are refused, too many or slow in bulk (request-watch.ts).
  requestAlert?: (title: string, body: string) => void;
  watchAlert?: (title: string, body: string) => void;
  taskAction?: AgentRouter['taskAction'];
  taskUndo?: AgentRouter['taskUndo'];
  queueNow?: AgentRouter['queueNow'];
  cardDecided?: () => void;
  taskProgress?: Pick<AgentProgress, 'taskStep'> & Partial<Pick<AgentProgress, 'taskTurnAt'>>;
  progress?: Pick<AgentProgress, 'current' | 'subscribe'>;
  // The App listener and optional NotifyHub destination (tests use port 0).
  config: Pick<AppConfig, 'plugins' | 'port' | 'notify' | 'ownerSessions' | 'publicUrl' | 'access' | 'quota' | 'relay' | 'highlights' | 'places' | 'legacyLocalTcp' | 'autopilot'>;
  // $HEYA_HOME/relay.json: this heya's identity on the Heya relay (config.relay).
  relayPath?: string; relaySocket?: string; localSocket?: string;
  // $HEYA_HOME/cloud.json: this heya on the Heya cloud account (src/cloud/); absent, off.
  cloudPath?: string;
  // Heya for friends without its account (cloud/lock.ts): requests but `me` are refused.
  cloudLock?: () => CloudLock | undefined;
  now?: () => number;
  // One fixed line per event: endpoints, device IDs and results, never a body,
  // signature, nonce, pairing code or key.
  log?: (line: string) => void;
  // The startup guard counts from here; start() time by default.
  startedAt?: number;
  // Where a clean stop leaves the nonces it accepted, so the next start needs
  // no startup wait (docs/design.md「重启后不再等 60 秒」); read and removed
  // at start, so a crash later leaves none behind.
  noncesPath?: string;
  heartbeatMs?: number;
  // How often open event streams look for new events.
  pushMs?: number;
  // How often devices with open streams are checked for revocation.
  statusMs?: number;
  // How often the sessions and seat-status frames are read again while a
  // device that gets them has a stream open.
  sessionsMs?: number;
  // How long POST /api/messages waits for the daemon to take a message.
  acceptTimeoutMs?: number;
  // At most one lastUsedAt write per device in this long.
  touchMs?: number;
  headersTimeoutMs?: number;
  bodyTimeoutMs?: number;
  maxConnections?: number;
};
export type Route = 'task-order-runs' | 'task-autopilot' | 'autopilot-report' | 'outbox-resolve' | 'today' | 'doctor' | 'task-options' | 'switches' | 'personal' | 'skills' | 'circle' | 'circle-profile' | 'circle-prefs' | 'circle-throw' | 'circle-seen' | 'circle-earn' | 'team' | 'live' | 'highlights' | 'highlight-dismiss' | 'highlight-recheck' | 'plugins' | 'plugin' | 'suggest' | 'github-daily' | 'toolkit' | 'outputs' | 'output-file' | 'research' | 'research-start' | 'research-report' | 'research-action' | 'digest' | 'seat-model' | 'dispatch-switch' | 'queue-withdraw' | 'queue-now' | 'task-dirs' | 'task-lock' | 'sessions' | 'session-detail' | 'session-messages' | 'session-image' | 'session-seen' | 'task-seen' | 'task-pin' | 'task-later' | 'seats' | 'seat-local' | 'seat-status' | 'seat-roles' | 'seat-switch' | 'task-start' | 'terminal' | 'memory' | 'memory-card' | 'pair' | 'me' | 'history' | 'events' | 'messages' | 'approval' | 'question' | 'pending' | 'status' | 'tasks' | 'upload' | 'download' | 'task-detail' | 'task-terminal' | 'task-message' | 'task-stop' | 'task-close' | 'task-reopen' | 'task-interrupt' | 'task-go' | 'task-undo' | 'task-warm' | 'task-seat' | 'task-cwd' | 'todos' | 'todo-close' | 'review' | 'review-search' | 'review-recent' | 'search' | 'projects' | 'project-describe' | 'relay' | 'cloud-pending' | 'cloud-users' | 'feedback' | 'accounts' | 'providers' | 'presence' | 'computers';
const ROUTES = new Map<string, Route>([['GET /api/autopilot/report', 'autopilot-report'], ['POST /api/autopilot/report', 'autopilot-report'], ['POST /api/outbox/resolve', 'outbox-resolve'], ['GET /app/today', 'today'], ['POST /api/doctor', 'doctor'], ['GET /api/task-options', 'task-options'], ['GET /api/settings/switches', 'switches'], ['POST /api/settings/switches', 'switches'], ['GET /api/settings/habits', 'personal'], ['PUT /api/settings/habits', 'personal'], ['GET /api/settings/call-name', 'personal'], ['PUT /api/settings/call-name', 'personal'], ['GET /api/circle', 'circle'], ['POST /api/circle/profile', 'circle-profile'], ['POST /api/circle/prefs', 'circle-prefs'], ['POST /api/circle/throw', 'circle-throw'], ['POST /api/circle/seen', 'circle-seen'], ['POST /api/circle/earn', 'circle-earn'], ['GET /api/highlights', 'highlights'], ['POST /api/highlights/dismiss', 'highlight-dismiss'], ['POST /api/highlights/recheck-claude', 'highlight-recheck'], ['GET /api/github-daily', 'github-daily'], ['GET /api/toolkit', 'toolkit'], ['GET /api/outputs', 'outputs'], ['GET /api/outputs/file', 'output-file'], ['GET /api/research', 'research'], ['POST /api/research', 'research-start'],  ['GET /api/sessions', 'sessions'], ['GET /api/seats', 'seats'], ['GET /api/seats/local-status', 'seat-local'], ['GET /api/seats/status', 'seat-status'], ['GET /api/digest', 'digest'], ['PUT /api/seats/roles', 'seat-roles'], ['PUT /api/seats/disabled', 'seat-switch'], ['PUT /api/seats/model', 'seat-model'], ['PUT /api/dispatch', 'dispatch-switch'], ['POST /api/tasks', 'task-start'], ['GET /api/tasks/dirs', 'task-dirs'], ['GET /api/tasks/lock', 'task-lock'], ['GET /api/terminal', 'terminal'], ['GET /api/memory', 'memory'], ['GET /api/todos', 'todos'], ['GET /api/review', 'review'], ['GET /api/review/search', 'review-search'], ['GET /api/review/recent', 'review-recent'], ['GET /api/search', 'search'], ['GET /api/projects', 'projects'], ['PUT /api/projects', 'projects'], ['DELETE /api/projects', 'projects'], ['POST /api/projects/describe', 'project-describe'], ['POST /api/attachments', 'upload'], ['POST /api/pair', 'pair'], ['GET /api/me', 'me'], ['GET /api/history', 'history'],
  ['GET /api/pending', 'pending'], ['GET /api/status', 'status'], ['GET /api/tasks', 'tasks'], ['GET /api/events', 'events'], ['POST /api/messages', 'messages'], ['POST /api/suggest', 'suggest'], ['GET /api/relay', 'relay'], ['GET /api/cloud/pending', 'cloud-pending'], ['GET /api/cloud/users', 'cloud-users'], ['POST /api/cloud/pending', 'cloud-pending'], ['GET /api/plugins', 'plugins'], ['POST /api/presence', 'presence'], ['GET /api/computers', 'computers']]);
// Every route the App server answers, for its log names and for scripts/settings-check.ts.
export const APP_ROUTE_NAMES: readonly string[] = [...ROUTES.keys(),
      ...TEAM_ROUTE_NAMES, ...SKILL_ROUTE_NAMES, 'POST /api/approvals/:id', 'POST /api/questions/:id', 'GET /api/attachments/:id',
      'GET /api/sessions/:id', 'GET /api/sessions/:id/messages', 'GET /api/sessions/:id/images/:ref/:n', 'POST /api/sessions/:id/seen', ...TASK_ROUTE_NAMES,
      'PATCH /api/memory/:id', 'DELETE /api/memory/:id', 'POST /api/memory/:id/restore', 'POST /api/todos/:id/close',
      'GET /api/circle', 'POST /api/circle/profile', 'POST /api/circle/prefs', 'POST /api/circle/throw', 'POST /api/circle/seen', 'POST /api/circle/earn', 'GET /api/plugins/:name/*', 'POST /api/plugins/:name/*', 'GET /api/research/:slug', 'PUT /api/research/:slug', 'DELETE /api/research/:slug', 'POST /api/research/:slug/publish', 'POST /api/research/:slug/unpublish',
  'GET /api/accounts', 'POST /api/accounts', 'POST /api/accounts/:name/:action', 'DELETE /api/accounts/:name', 'POST /api/dispatch/install', ...PROVIDER_ROUTE_NAMES,
  'GET /api/feedback', 'POST /api/feedback/:id', 'DELETE /api/queue/:id', 'POST /api/queue/:id/now',
  'GET /api/tasks/:id/live', 'POST /api/tasks/:id/live/input', 'POST /api/tasks/:id/live/resize', 'POST /api/tasks/:id/live/paste', 'POST /api/tasks/:id/keys'];
// Only the Mac App on this machine (docs/design.md「Mac App 的复盘页」): what the local listener classification accepts. A session's conversation is the owner's private text: this Mac only, like the review page.
// 2026-11-02: the to-dos (read, close) and reading the reports reach the iPhone too; then「补齐操作」: starting, changing, publishing and deleting reports as well. Searching the work records and the projects stay here.
export const LOCAL_ROUTES = new Set<Route>(['pair', 'cloud-users', 'outputs', 'output-file', 'review', 'review-search', 'review-recent', 'projects', 'project-describe', 'session-messages', 'session-image', 'providers']), localOnly = (route: Route) => LOCAL_ROUTES.has(route);
// A report's body can run to tens of kilobytes, past the other routes' 64 KiB.
const RESEARCH_BODY_BYTES = 1024 * 1024;
// The owner's config job whose replies the GitHub page shows, and how many days back.
const GITHUB_DAILY_JOB = 'github_daily';
const GITHUB_DAILY_DAYS = 60;
// A reconnect further behind than this starts over from a reset.
const BACKLOG_LIMIT = 500;
// Each stream reads this many events at a time from its own cursor.
const PUSH_PAGE = 50;
// The tasks and queue frames are read again once heya.db or the waiting tasks
// change, and at least this often for what the store does not hold (a task's
// step, its background commands, the clock).
const FRAMES_STALE_MS = 2_000;
// accepted: in the store after admission; rejected: admission turned it away;
// failed: admission did not finish (the daemon is stopping or failed).
type Outcome = 'accepted' | 'rejected' | 'failed' | 'attachment';
type Waiting = { message: InboundMessage; done: Promise<Outcome>; settle(outcome: Outcome): void };
// desktop: Heya Mac, which shows its own notifications; it never holds back Bark.
type Stream = { connection: SseConnection; cursor: number; live: Map<string, string>; reset: boolean; desktop: boolean };

export class AppChannel implements Channel {
  // Members without `private` are also used by the route files in this directory; what they
  // call on one another goes through these one-line delegates, so a test double on the channel applies.
  offSeats(): Set<string> { return offSeats(this); }
  seatStatusJson(): SeatStatusJson & { quota: QuotaJson[] } { return seatStatusJson(this); }
  tasksJson(pending?: ReturnType<Store['appPending']>): { tasks: unknown[] } { return tasksJson(this, pending); }
  queueJson(): ReturnType<typeof queueJson> { return queueJson(this); }
  refreshSessions(): Promise<void> { return refreshSessions(this); }
  readonly options: AppChannelOptions;
  readonly store: Store; readonly now: () => number;
  readonly log: (line: string) => void;
  verifier: RequestVerifier | undefined; limiter: PairLimiter | undefined;
  private hub: SseHub | undefined;
  private server: AppServer | undefined;
  terminal: Terminal | undefined; private liveTerminal: LiveTerminal | undefined;
  // The daemon's Mac, so a Mac App can tell a terminal here from one it cannot attach to.
  readonly hostName = hostname().replace(/\.local$/, '');
  readonly quota: Quota | undefined;
  readonly models: ModelCatalog;
  private timers: ReturnType<typeof setInterval>[] = [];
  // Messages not yet handed to the daemon, oldest first; `waiting` also holds
  // the one being admitted, so a retry with its client ID waits for it.
  readonly queue: Waiting[] = [];
  readonly waiting = new Map<string, Waiting>();
  private readonly streams = new Set<Stream>();
  private readonly touched = new Map<string, number>();
  private readonly failureLoggedAt = new Map<string, number>();
  private unsubscribe: (() => void) | undefined;
  // Reports already sent, so a rolled-back write retried in the same tick sends once.
  private progressState: Record<string, unknown> = {};
  private frames: { key: string; at: number; tasks: { tasks: unknown[] }; queue: unknown } | undefined;
  private sessionState: Record<string, unknown> = { state: 'ready' };
  stopped = false;
  private closing: Promise<void> | undefined;
  // The port listened on, once started.
  port: number | undefined;

  readonly circle?: CircleClient;
  readonly circlePrefs?: CirclePrefs;
  readonly circleAmmo?: Ammo;
  readonly circleState?: CircleInboxState;
  readonly circleVersions = new Map<string, Set<string>>();
  circleV2(app: string) { return this.hub?.streams().filter(c => this.circleVersions.get(app)?.has(c.deviceId)) ?? []; }
  circleSeen(app: string, items: Sent[]): void { this.hub?.broadcast({ event: 'circle-seen', data: { app, items } }); }
  notifyCircle(title: string, body: string): void { notifyCircleMessage(this, title, body, () => this.hub?.broadcast({ event: 'notice', data: { title, body } })); }
  // A companion came online: every Heya shows it over its window for seconds, then lets it go.
  toastCircleOnline(name: string, title: string, seconds: number): void {
    this.hub?.broadcast({ event: 'circle-online', data: { name, title, seconds } });
  }
  // Things thrown at me: every Heya shows them hitting its window; late is a batch that waited while none was open.
  circleThrown(app: string, items: Thrown[], late: boolean): void { this.hub?.broadcast({ event: 'circle-throw', data: { app, items, late } }); }
  circleClients(): number { return this.hub?.size() ?? 0; }

  constructor(options: AppChannelOptions) {
    options.plugins ??= options.config.plugins;
    this.options = options;
    this.store = options.store;
    this.now = options.now ?? Date.now;
    if (options.cloudPath) { const home = dirname(options.cloudPath); this.circle = new CircleClient(home); this.circlePrefs = new CirclePrefs(home); this.circleAmmo = new Ammo(home); this.circleState = new CircleInboxState(home, this.now); }
    if (!hasRoster(this.store) && options.seats) initializeTeam(this.store, { seats: options.seats, seatRoles: options.seatRoles, aiwConfig: options.aiwConfig?.path }, this.now());
    if (options.config.quota) this.quota = new Quota(options.config.quota, options.quotaRun, options.claudeLimits);
    if (options.researchHome) this.research = new Research(options.researchHome, options.researchRun);
    if (options.cloudUsers || options.cloudUsersRun) this.cloudUsers = new CloudUsers(options.cloudUsersRun ?? cloudUsersRun(options.cloudUsers!), this.now, options.cloudUsersFile);
    // An active catalog follows models through its sole catalog writer; no seat-model callback.
    this.models = new ModelCatalog({ ...(options.codexModels ? { codex: options.codexModels } : {}), ...(options.claudeModels ? { claude: options.claudeModels } : {}) });
    if (options.suggest) this.suggester = new Suggester(options.suggest, options.suggestTimeoutMs);
    if (options.terminal) this.setTerminalProvider(options.terminal);
    this.log = options.log ?? (() => {});
  }

  // The relay a paired device may switch to (GET /api/relay, the pairing string);
  // undefined while the relay is not configured or relay.json is missing.
  relayInfo(): RelayClientInfo | undefined {
    const config = this.options.config.relay;
    if (!config || !this.options.relayPath) return undefined;
    try {
      const identity = readRelayIdentity(this.options.relayPath);
      return identity && relayClientInfo(identity, config.url);
    } catch { return undefined; }
  }

  // Listens on 127.0.0.1 only; resolves to the port.
  async start(): Promise<number> {
    if (this.server || this.stopped) throw new Error('App channel cannot start again');
    const { options, now, log } = this;
    this.verifier = new RequestVerifier({ startedAt: options.startedAt ?? now(), now, restored: this.takeNonces() });
    this.limiter = new PairLimiter({ now });
    this.hub = new SseHub({ heartbeatMs: options.heartbeatMs ?? 25_000, log });
    this.progressState = this.progressJson(options.progress?.current());
    this.unsubscribe = options.progress?.subscribe(state => this.publishProgress(state));
    const watch = options.requestAlert ? new RequestWatch({ now, alert: options.requestAlert }) : undefined;
    if (options.localSocket) localInstance(this.store); const legacy = legacyLocalPolicy(options.config.legacyLocalTcp, log);
    const server = createAppServer({ now, localSocket: options.localSocket, legacyLocal: () => legacy.enabled(this.store.db, now(), true), relaySocket: options.relaySocket, receiveUpload: req => receiveUpload(req, this.store.inboxDir, { idleMs: options.uploadIdleMs, freeSpace: options.freeSpace }),
      precheckUpload: req => this.options.starting?.() ? { status: 503, error: 'starting', retryAfter: 1 } : !this.verifier ? { status: 503, error: 'busy' } : this.options.cloudLock?.() ? { status: 403, error: 'account-locked' } : this.verifier.precheck(req.headers, this.lookup), port: options.config.port, host: '127.0.0.1', handler: this.handle, log, ...(watch ? { onRequest: (route, status, ms) => watch.note(route, status, ms) } : {}), routes: ['GET /api/local/instance', ...APP_ROUTE_NAMES, ...(options.aiOnce ? [PLUGIN_LOCAL_ROUTES.aiOnce] : []), ...(options.courses ? [PLUGIN_LOCAL_ROUTES.courses] : []), ...(options.computers?.routes.names() ?? [])], bodyLimits: { 'PUT /api/research/:slug': RESEARCH_BODY_BYTES, ...COMPUTER_BODY_LIMITS },
      ...(options.headersTimeoutMs === undefined ? {} : { headersTimeoutMs: options.headersTimeoutMs }),
      ...(options.bodyTimeoutMs === undefined ? {} : { bodyTimeoutMs: options.bodyTimeoutMs }),
      ...(options.maxConnections === undefined ? {} : { maxConnections: options.maxConnections }) });
    this.server = server;
    try { this.port = await server.listen(); }
    catch (error) { await server.close().catch(() => {}); throw error; }
    const every = (ms: number, work: () => void) => {
      const timer = setInterval(work, ms);
      timer.unref();
      this.timers.push(timer);
    };
    every(options.pushMs ?? 500, () => {
      if (this.progressState.endedAt !== undefined) this.progressState = {};
      this.push();
    });
    every(options.statusMs ?? 1000, () => this.checkDevices());
    every(options.sessionsMs ?? 15_000, () => { this.refreshSeatStatus(); void this.refreshSessions(); });
    if (options.config.notify?.digest) {
      this.ownerReader ??= new OwnerSessions({ ...options.ownerSessions, now, remotes: options.config.ownerSessions?.remotes ?? options.ownerSessions?.remotes });
      this.digest = new AppDigest({ store: this.store, config: options.config.notify, timezone: options.timezone ?? defaultTimezone(), now,
        reader: this.ownerReader, connected: () => [...this.streams].some(stream => !stream.connection.closed
          && this.store.appDevice(stream.connection.deviceId)?.status === 'active'), stopped: () => this.stopped, log });
      void this.digest.check(true);
      every(30_000, () => { void this.digest?.check(); });
    }
    startAutopilotReporter(this, every);
    log(`app: listening on 127.0.0.1:${this.port}`);
    return this.port;
  }

  // Hands over the messages waiting now, one at a time, and returns; whether
  // each was taken is read from the store afterwards.
  async receive(accept: (message: InboundMessage, offset: number) => Promise<void>): Promise<void> {
    for (let count = this.queue.length; count > 0 && !this.stopped; count--) {
      const item = this.queue.shift();
      if (!item) break;
      let outcome: Outcome = 'failed';
      try {
        await accept(item.message, 0);
        outcome = this.store.hasRequest(item.message.requestId) ? 'accepted' : 'rejected';

      } catch (error) {
        if (error instanceof AttachmentError) outcome = 'attachment';
        else throw error;
      } finally {
        this.waiting.delete(item.message.requestId);
        item.settle(outcome);
        this.push();
      }
    }
  }

  // An outbox row for the App: the core recorded its event with the row, so
  // all that is left is to push it now rather than at the next poll.
  async send(_message: OutboundMessage): Promise<SentMessage> {
    this.push();
    return { messageId: `app:${randomBytes(12).toString('base64url')}` };
  }

  // No new requests or messages; event streams close, waiting senders get 503.
  stop(): void {
    this.circle?.stop();
    if (this.stopped) return;
    this.stopped = true;
    this.unsubscribe?.();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.streams.clear();
    this.terminal?.close(); this.liveTerminal?.close();
    this.hub?.closeAll();
    for (const item of this.queue.splice(0)) {
      this.waiting.delete(item.message.requestId);
      item.settle('failed');
    }
  }

  close(): Promise<void> {
    this.stop();
    // Saved once no request can come: every nonce accepted is in it.
    return this.closing ??= (this.server?.close() ?? Promise.resolve()).then(() => this.saveNonces());
  }

  private takeNonces(): unknown {
    const path = this.options.noncesPath;
    if (!path) return;
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { return; }
    try { unlinkSync(path); } catch { return; }
    try { return JSON.parse(text); } catch { return; }
  }

  private saveNonces() {
    const path = this.options.noncesPath;
    if (!path || !this.verifier) return;
    try {
      try { unlinkSync(`${path}.tmp`); } catch { /* None left from before. */ }
      writeFileSync(`${path}.tmp`, JSON.stringify(this.verifier.save()), { mode: 0o600, flag: 'wx' });
      renameSync(`${path}.tmp`, path);
    } catch { this.log('app: could not save nonces; the next start waits a minute'); }
  }

  setTerminalProvider(provider: TerminalProvider): void {
    this.terminal?.close();
    this.terminal = new Terminal({ provider, heartbeatMs: this.options.heartbeatMs, intervalMs: this.options.terminalIntervalMs, timeoutMs: this.options.terminalTimeoutMs, now: this.now, log: this.options.log });
  }
  setLiveProvider(provider: LiveProvider): void { this.liveTerminal?.close(); this.liveTerminal = new LiveTerminal({ provider, heartbeatMs: this.options.heartbeatMs, now: this.now, log: this.options.log, deviceActive: id => !this.stopped && this.store.appDevice(id)?.status === 'active' }); }

  private readonly lookup: DeviceLookup = id => {
    const device = this.store.appDevice(id);
    return device && { publicKey: device.publicKey, status: device.status };
  };
  private readonly handle: AppHandler = async (request, response, signal) => {
    if (this.stopped) { response.error(503, 'busy'); return; }
    if (request.pathname === '/api/local/instance') {
      if (request.method === 'GET' && request.path === request.pathname && request.localSocket) response.json(200, { instance: localInstance(this.store) });
      else response.error(404, 'not-found'); return;
    }
    if (this.options.starting?.()) { response.error(503, 'starting', 1); return; }
    if (`${request.method} ${request.pathname}`.startsWith(PLUGIN_LOCAL_ROUTES.courses.slice(0, -1)) && this.options.courses) { await this.options.courses(request, response, signal); return; }
    if (`${request.method} ${request.pathname}` === PLUGIN_LOCAL_ROUTES.aiOnce && this.options.aiOnce) { await this.options.aiOnce.handle(request, response, signal); return; }
    if (this.options.computers?.routes.matches(request.pathname)) { await this.options.computers.routes.handle(request, response, signal); return; }
    const card = request.method === 'POST' ? /^\/api\/(approvals|questions)\/([a-f0-9]{32})$/.exec(request.pathname) : null;
    const download = request.method === 'GET' ? /^\/api\/attachments\/([a-f0-9]{32})$/.exec(request.pathname) : null;
    const memory = /^(?:PATCH|DELETE)$/.test(request.method) ? /^\/api\/memory\/([1-9][0-9]*)$/.exec(request.pathname)
      : request.method === 'POST' ? /^\/api\/memory\/([1-9][0-9]*)\/restore$/.exec(request.pathname) : null;
    const todoClose = request.method === 'POST' ? /^\/api\/todos\/([1-9][0-9]{0,15})\/close$/.exec(request.pathname) : null;
    const researchSlug = ['GET', 'PUT', 'DELETE'].includes(request.method) ? /^\/api\/research\/([^/]+)$/.exec(request.pathname) : null;
    const researchAction = request.method === 'POST' ? /^\/api\/research\/([^/]+)\/(publish|unpublish)$/.exec(request.pathname) : null;
    const sessionDetail = request.method === 'GET' ? /^\/api\/sessions\/([^/]+)$/.exec(request.pathname) : null;
    const sessionSeen = request.method === 'POST' ? /^\/api\/sessions\/([^/]+)\/seen$/.exec(request.pathname) : null;
    const sessionMessages = request.method === 'GET' ? /^\/api\/sessions\/([^/]+)\/messages$/.exec(request.pathname) : null;
    const sessionImage = request.method === 'GET' ? /^\/api\/sessions\/([a-f0-9]{16})\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(0|[1-9][0-9]?)$/.exec(request.pathname) : null;
    const task = /^\/api\/tasks\/([1-9][0-9]{0,15})(?:\/([a-z]{1,32}))?$/.exec(request.pathname);
    // A queued request by its `id` in the queue frame (the row, never the request ID).
    const queued = /^\/api\/queue\/([1-9][0-9]{0,15})(\/now)?$/.exec(request.pathname);
    const queueRoute: Route | undefined = queued ? queued[2] ? request.method === 'POST' ? 'queue-now' : undefined
      : request.method === 'DELETE' ? 'queue-withdraw' : undefined : undefined;
    const taskRoute: Route | undefined = task && Number.isSafeInteger(Number(task[1])) ? TASK_ROUTES.get(`${request.method} ${task[2] ?? ''}`) : undefined;
    const live = liveRoute(request.method, request.pathname), route = live ? 'live' : (sessionSeen ? 'session-seen' : sessionDetail ? 'session-detail' : sessionMessages ? 'session-messages' : sessionImage ? 'session-image' : undefined) ?? taskRoute ?? queueRoute ?? ROUTES.get(`${request.method} ${request.pathname}`) ?? (memory ? 'memory-card' : undefined) ?? (download ? 'download' : undefined) ?? (todoClose ? 'todo-close' : undefined) ?? (researchSlug ? 'research-report' : researchAction ? 'research-action' : undefined) ?? (['GET', 'POST'].includes(request.method) && PLUGIN_PATH.test(request.pathname) ? 'plugin' : undefined) ?? (card ? card[1] === 'approvals' ? 'approval' : 'question' : undefined) ?? (feedbackRoute(request.method, request.pathname) ? 'feedback' : undefined) ?? (accountsRoute(request.method, request.pathname) ? 'accounts' : undefined) ?? (providerRoute(request.method, request.pathname) ? 'providers' : undefined) ?? (teamRoute(request.method, request.pathname) ? 'team' : undefined) ?? (skillsRoute(request.method, request.pathname) ? 'skills' : undefined);
    const restricted = accountsLocalOnly(request) || teamLocalOnly(request) || !!route && localOnly(route);
    if (restricted && request.via !== 'local') { response.error(403, 'local-only'); return; }
    if (!route) { response.error(404, 'not-found'); return; }
    if (route === 'pair') { pairRequest(this, request, response); return; }
    const auth = this.verifier!.verify(request, this.lookup);
    // Locked because the account dropped this Mac: its roster revoked Heya's own pairing too,
    // and Heya should show why (the sign-in page), not "re-pair".
    if (!auth.ok) { const locked = auth.error === 'revoked' ? this.options.cloudLock?.() : undefined; response.error(auth.status, locked ? `account-${locked}` : auth.error, auth.retryAfter); return; }
    if (auth.status === 'active') {
      if (request.localSocket) noteAppLocal(this.store, auth.deviceId, 'socket', this.now());
      else if (request.legacyLocal && (restricted || route === 'skills' && skillsLocalOnly(request))) noteAppLocal(this.store, auth.deviceId, 'tcp', this.now());
    }
    this.touch(auth.deviceId, request.headers['x-heya-network']);
    noteDeviceLang(this.store, auth.deviceId, request.headers['x-heya-lang']); // the language Heya shows there
    // A device the owner has not confirmed yet may only ask about itself.
    if (auth.status === 'pending' && route !== 'me') { response.error(403, 'pending'); return; }
    const locked = this.options.cloudLock?.();
    if (locked && route !== 'me') { response.error(403, `account-${locked}`); return; }
    // History, memory lists, both searches, a task's detail and terminal, projects (but PUT) and the terminal take query strings; an upload takes one optional name.
    if (route === 'upload' ? [...request.query.keys()].some(key => key !== 'name') || request.query.getAll('name').length > 1
      : route === 'cloud-users' ? [...request.query].length > 1 || [...request.query].some(([key, value]) => key !== 'fresh' && key !== 'last' || value !== '1') // 所有用户's 刷新  or its last list, one at most, =1
      : !['task-options', 'circle', 'history', 'memory', 'terminal', 'live', 'review-search', 'review-recent', 'search', 'task-detail', 'task-terminal', 'task-order-runs', 'plugin', 'output-file'].includes(route) && !(route === 'projects' && request.method !== 'PUT')
        && request.path !== request.pathname) { response.error(400, 'invalid'); return; }
    if (route === 'switches') { switchesRequest(this, request, response); return; }
    if (route === 'personal') { personalRequest(this, request, response); return; }
    if (route === 'circle' || route === 'circle-profile' || route === 'circle-prefs' || route === 'circle-throw' || route === 'circle-earn' || route === 'circle-seen') { await circleRequest(this, request, response, auth.deviceId); return; }
    if (live) { if (!this.liveTerminal) response.error(404, 'not-found'); else if (this.store.appDevice(auth.deviceId)?.status !== 'active') response.error(403, 'revoked'); else await this.liveTerminal.handle(live.route, live.task, request, response, auth.deviceId, signal); return; }
    if (taskRoute) { await taskRequest(this, taskRoute, Number(task![1]), request, response, auth.deviceId, signal); return; }
    if (route === 'outbox-resolve') { forwardedRequest(this, request, response, auth.deviceId); return; }
    if (queueRoute) { await queueRequest(this, queueRoute, Number(queued![1]), request, response, auth.deviceId); return; }
    if (SESSION_ROUTES.has(route)) { await sessionRequest(this, route, { sessionDetail, sessionImage, sessionMessages, sessionSeen }, request, response, auth.deviceId, signal); return; }
    if (route === 'team') { await teamRequest(this, request, response); return; } if (route === 'skills') { await skillsRequest(this.options.skills, request, response, request.via === 'local', () => bumpSettings(this.store.db, this.now())); return; }
    if (SEAT_ROUTES.has(route)) { await seatRequest(this, route, request, response, auth.deviceId); return; }
    if (route === 'task-options') { await taskOptionsRequest(this, request, response); return; }
    if (route === 'task-dirs' || route === 'task-lock' || route === 'task-start') { await newTaskRequest(this, route, request, response, auth.deviceId); return; }
    if (route === 'autopilot-report') { await autopilotReportRequest(this, request, response); return; }
    if (route === 'digest') { await digestRequest(this.digest, request, response); return; }
    if (route === 'memory' || route === 'memory-card') memoryRequest(this, request, response, memory ? Number(memory[1]) : undefined);
    else if (route === 'todos' || route === 'todo-close') todosRequest(this, request, response, todoClose ? Number(todoClose[1]) : undefined);
    else if (route === 'review') reviewInfo(this, response);
    else if (route === 'review-search') reviewSearch(this, request, response);
    else if (route === 'review-recent') reviewRecent(this, request, response);
    else if (route === 'search') searchRequest(this, request, response);
    else if (route === 'projects') projectsRequest(this, request, response);
    else if (route === 'project-describe') await projectDescribe(this, request, response, auth.deviceId);
    else if (route === 'github-daily') /* The GitHub page shows the daily picks as heya sent them. */ response.json(200, redactValue({ days: this.store.scheduleReplies(GITHUB_DAILY_JOB, GITHUB_DAILY_DAYS)
      .map(day => { const intros = githubIntros(this.options.githubIntros, day.date); return Object.keys(intros).length ? { ...day, intros } : day; }) }));
    else if (route === 'toolkit' || route === 'outputs') response.json(200, route === 'toolkit' ? redactValue(toolkitView(this.options.toolkitHome)) : { outputs: taskOutputs(this.store) }); /* Outputs: local list and file download. */ else if (route === 'output-file') await sendOutputFile(this.store, request.query, response, signal);
    // The 要事 page: what stands, today's digests, the routine records; the owner can mark an alert seen.
    else if (route === 'today') await todayRequest(this, response); else if (route === 'highlights') response.json(200, highlightsView(this.store, { now: this.now(), timezone: this.options.timezone ?? defaultTimezone(), cards: pendingItems(this), live: this.alerts(), names: this.options.config.highlights?.names }));
    else if (route === 'highlight-dismiss') { const done = dismissAlert(this.store, jsonObject(request.body), this.now());
      if (done !== 'ok') response.error(done === 'invalid' ? 400 : 404, done); else { response.raw.writeHead(204); response.raw.end(); this.push(); } }
    else if (route === 'highlight-recheck') { if (!this.options.recheckClaude) response.error(404, 'not-found'); else { this.options.recheckClaude(); response.raw.writeHead(204); response.raw.end(); } } else if (route === 'suggest') await suggestRequest(this, request, response, signal, auth.deviceId); else if (route === 'doctor') await doctorRequest(this, request, response, signal);
    else if (route === 'feedback') { if (feedbackRequest(this.store, this.options.feedback, request, jsonObject(request.body), response, this.now())) this.push(); }
    else if (route === 'providers') await providerRequest(this, request, response); else if (route === 'accounts') { if (this.options.accounts) await this.options.accounts.handle(request, request.body.length ? jsonObject(request.body) : {}, response); else response.error(404, 'not-found'); }
    else if (route === 'plugins' || route === 'plugin') await (route === 'plugins' ? pluginList(this.options.plugins, response) : pluginProxy(this.options.plugins, request, response, signal, (name, signal) => this.circle?.report(name, signal)));
    else if (route === 'research' || route === 'research-start' || route === 'research-report' || route === 'research-action')
      await researchRequest(this, route, (researchSlug ?? researchAction)?.[1], researchAction?.[2], request, response, auth.deviceId);
    else if (route === 'terminal') {
      const session = terminalSession(request.query);
      if (!session) { response.error(400, 'invalid'); return; }
      const terminal = this.terminal;
      let agent: string | undefined;
      try { agent = await terminal?.resolve(session, signal); }
      catch { this.log('app terminal: read failed'); response.error(503, 'busy'); return; }
      if (signal.aborted) return;
      if (this.stopped) { response.error(503, 'busy'); return; }
      if (this.store.appDevice(auth.deviceId)?.status !== 'active') { response.error(403, 'revoked'); return; }
      if (!agent || !terminal) { response.error(404, 'not-found'); return; }
      terminal.open(session, agent, auth.deviceId, response.raw);
    } else if (route === 'upload') {
      try {
        const a = this.store.saveAppUpload(auth.deviceId, request.upload!, request.query.get('name') ?? '', this.now());
        response.json(201, { id: a.id, mime: a.mime, size: a.size, ...(a.kind === 'file' ? { name: a.name, kind: a.kind } : {}) });
      } catch (error) {
        if (error instanceof AttachmentQuotaError) response.error(429, 'attachment-limit');
        else if (error instanceof Error && /^(Invalid image|Not a)/.test(error.message)) response.error(400, 'invalid');
        else throw error;
      }
    } else if (route === 'download') {
      const found = this.store.openAppAttachment(download![1], this.now());
      if (!found) { response.error(404, 'not-found'); return; }
      response.raw.writeHead(200, { 'Content-Type': found.attachment.kind === 'file' ? 'application/octet-stream' : found.attachment.mime, 'Content-Length': found.attachment.size,
        ...(found.attachment.kind === 'file' ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(found.attachment.name ?? '').replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}` } : {}),
        'Cache-Control': 'private, max-age=86400', ETag: `"${found.attachment.sha256}"`, 'X-Content-Type-Options': 'nosniff' });
      await pipeline(createReadStream(found.attachment.path, { fd: found.fd, autoClose: true, start: 0 }), response.raw);
    } else if (route === 'relay') {
      const info = this.relayInfo();
      if (info) response.json(200, info); else response.error(404, 'not-found');
    } else if (route === 'cloud-users') {
      if (!this.cloudUsers) response.error(404, 'not-found');
      else {
        try { response.json(200, request.query.get('last') === '1' ? this.cloudUsers.last() : await this.cloudUsers.get(request.query.get('fresh') === '1')); } catch (error) { this.log(`所有用户读取失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`); response.error(502, 'unavailable'); }
      }
    } else if (route === 'cloud-pending') cloudPendingRequest(this.store, this.options.cloudPath, request, response, this.now());
    else if (route === 'me') {
      const device = this.store.appDevice(auth.deviceId)!;
      response.json(200, { deviceId: device.id, name: device.name, fingerprint: device.fingerprint, status: auth.status, ...(request.via === 'local' && this.server?.localListening() ? { localSocket: this.options.localSocket, localInstance: localInstance(this.store) } : {}), probes: auth.status === 'active' ? this.store.placeProbes(this.options.config.places) : [], ...(locked ? { locked } : {}) });
    } else if (route === 'history') historyRequest(this, request, response); else if (route === 'presence') { if (this.store.noteFence(auth.deviceId, jsonObject(request.body), this.now())) response.json(200, {}); else response.error(400, 'invalid'); }
    else if (route === 'computers') response.json(200, { computers: ((this.options.computers?.list() ?? []) as import('../../computers/directory.ts').ComputerRow[]).map(({ offers: _offers, offerRev: _rev, ...row }) => row), ...withSelf(this.options.computers?.name?.()) }); // self: New task's 电脑
    else if (route === 'events') this.events(request, response, auth.deviceId);
    else if (route === 'approval' || route === 'question') decide(this, route, card![2], request, response, auth.deviceId);
    else if (route === 'pending') response.json(200, { items: pendingItems(this) });
    else if (route === 'status' || route === 'tasks') {
      const provider = route === 'status' ? this.options.statusData : this.options.taskData;
      if (!provider) response.error(503, 'busy');
      else response.json(200, route === 'tasks' ? this.tasksJson() : { ...provider() as Record<string, unknown>, apiMajor: API_MAJOR });
    } else await messageRequest(this, request, response, signal, auth.deviceId);
  };

  // The Research page's reports (page-routes.ts) and the grey-text suggestion.
  readonly research?: Research;
  readonly cloudUsers?: CloudUsers;
  readonly suggester?: Suggester;

  ownerReader?: OwnerSessions;
  sessionMessages = new SessionMessageReader();
  // The sessions and seat-status frames  go to the devices that asked
  // for that list once (the Mac App; the iPhone reads neither); they are
  // read, every sessionsMs, only while one of them has a stream open. The
  // list as last read and the frames are kept only as long, so a stream
  // opened later never gets a stale one first.
  readonly wantsSessions = new Set<string>();
  readonly wantsSeats = new Set<string>();
  ownerValue?: OwnerSessionsJson;
  sessionsFrame?: unknown;
  seatFrame?: unknown;
  anyStream(): boolean { return [...this.streams].some(stream => !stream.connection.closed); }
  // Whether Heya is open on some paired device now (an event stream is up): a
  // Heya task's approval shows in the task, otherwise it goes to Discord.
  online(): boolean {
    return [...this.streams].some(stream => !stream.connection.closed && this.store.appDevice(stream.connection.deviceId)?.status === 'active');
  }
  // Forgets the devices with no stream open; whether one is left.
  wanted(devices: Set<string>): boolean {
    const open = new Set([...this.streams].filter(stream => !stream.connection.closed).map(stream => stream.connection.deviceId));
    for (const device of devices) if (!open.has(device)) devices.delete(device);
    return devices.size > 0;
  }
  private refreshSeatStatus(): void {
    if (this.stopped) return;
    if (!this.wanted(this.wantsSeats)) { this.seatFrame = undefined; return; }
    try { this.seatFrame = this.seatStatusJson(); this.push(); } catch { this.failed('seat status read'); }
  }
  private digest?: AppDigest;
  localCache?: { at: number; value: { seats: { name: string; state: 'loaded' | 'not-loaded' | 'unreachable' }[] } };
  localPending?: Promise<{ seats: { name: string; state: 'loaded' | 'not-loaded' | 'unreachable' }[] }>;

  private progressJson(state: ProgressState | undefined): Record<string, unknown> {
    if (!state) return {};
    const { batchId, outlet, ...data } = state;
    return redactValue({ ...data, outlet: outletName(outlet) });
  }
  subscribeProgress(progress: Pick<AgentProgress, 'current' | 'subscribe'>): void {
    this.unsubscribe?.();
    this.progressState = this.progressJson(progress.current());
    this.unsubscribe = progress.subscribe(state => this.publishProgress(state));
  }
  publishProgress(state: ProgressState): void {
    this.progressState = this.progressJson(state);
    this.push();
  }
  private alerts(): unknown[] {
    try { return redactValue(this.options.alerts?.() ?? []) as unknown[]; } catch { return []; }
  }
  publishSession(state: { state: 'rotating'; reason: 'new' | 'context' | 'idle' } | { state: 'ready' }): void {
    this.sessionState = { ...state };
    this.push();
  }
  // None until a setting first changed, so a fresh heya's stream is as before.
  private settingsFrame(): { settings?: { rev: number } } { const { rev } = settingsRev(this.store.db); return rev ? { settings: { rev } } : {}; }
  // Only what the stream does not have yet goes out, after a drain too: a frame
  // written into a pause was still written (sse.ts), and one that was refused
  // is not in stream.live. Sending every snapshot again on each drain filled
  // the socket buffer again, which paused and drained again without end: a Mac
  // on localhost got hundreds of tasks and pending frames a second, read
  // /api/pending and /api/todos after each, and used up the nonces every
  // device shares, so every App's reads got 503 busy.
  private live(stream: Stream, count: number, tasks: { tasks: unknown[] }, queue: unknown): boolean {
    const device = stream.connection.deviceId;
    const snapshots = { progress: this.progressState, pending: { count }, session: this.sessionState, tasks, queue,
      ...(this.options.alerts ? { alerts: { alerts: this.alerts() } } : {}), ...(this.options.feedback ? { feedback: { drafts: this.options.feedback() } } : {}),
      // Until the first read there is none to send.
      ...(this.sessionsFrame === undefined || !this.wantsSessions.has(device) ? {} : { sessions: this.sessionsFrame }),
      ...(this.seatFrame === undefined || !this.wantsSeats.has(device) ? {} : { 'seat-status': this.seatFrame }),
      // A settings change from anywhere, `heya team` in a task included: the App reads its settings again.
      ...this.settingsFrame() };
    for (const [event, data] of Object.entries(snapshots)) {
      const json = JSON.stringify(data);
      if (stream.live.get(event) === json) continue;
      if (!stream.connection.send({ event, data })) return false;
      stream.live.set(event, json);
    }
    return true;
  }

  // Whether a phone has an open event stream, so Bark would only repeat what it shows.
  private phoneWatching(): boolean {
    return [...this.streams].some(stream => !stream.desktop && !stream.connection.closed && this.store.appDevice(stream.connection.deviceId)?.status === 'active');
  }

  // hello, then a reset or the backlog after Last-Event-ID, then new events as
  // they come. hello and reset go out in the same synchronous run as open();
  // the backlog and everything after it are pumped from the stream's cursor.
  private events(request: AppRequest, response: AppResponse, deviceId: string): void {
    const header = request.headers['last-event-id'];
    if (header !== undefined && (typeof header !== 'string' || !EVENT_ID.test(header) || !Number.isSafeInteger(Number(header)))) {
      response.error(400, 'invalid');
      return;
    }
    let stream: Stream | undefined;
    const connection = this.hub!.open(deviceId, response.raw, () => { if (stream) this.pump(stream); });
    if (connection.closed) return;
    if (request.headers['x-heya-circle-version'] === '2') registerCircleVersion(this, deviceId, (this.options.plugins ?? []).map(p => p.name));
    const { oldest, watermark } = this.store.eventBounds();
    let cursor = watermark, reset = false;
    if (header !== undefined) {
      const after = Number(header);
      // Expired: events after the cursor were cleaned (with none left, the next
      // ID is watermark + 1), or the cursor is past every ID this store has used.
      reset = after > watermark || after < (oldest || watermark + 1) - 1 || this.backlogOver(after, watermark);
      if (!reset) cursor = after;
    }
    if (!connection.send({ event: 'hello', data: { watermark, oldest, serverTime: this.now() } })) {
      connection.close(); return;
    }
    stream = { connection, cursor, reset, live: new Map(), desktop: request.headers['x-heya-client'] === 'mac' };
    this.streams.add(stream);
    this.log(`app: device ${deviceId} opened an event stream`);
    if (this.seatFrame === undefined && this.wantsSeats.has(deviceId)) this.refreshSeatStatus();
    this.pump(stream);
    if (this.sessionsFrame === undefined && this.wantsSessions.has(deviceId)) void this.refreshSessions();
  }

  // Whether more than BACKLOG_LIMIT events follow `after`, read a page at a time.
  private backlogOver(after: number, watermark: number): boolean {
    // IDs are unique, so there are at most watermark - after of them.
    if (watermark - after <= BACKLOG_LIMIT) return false;
    for (let cursor = after, seen = 0; ;) {
      const page = this.store.eventsAfter(cursor, PUSH_PAGE);
      seen += page.length;
      if (seen > BACKLOG_LIMIT) return true;
      if (page.length < PUSH_PAGE) return false;
      cursor = page.at(-1)!.id;
    }
  }

  enqueue(message: InboundMessage): Waiting {
    let settle!: (outcome: Outcome) => void;
    const done = new Promise<Outcome>(resolve => { settle = resolve; });
    const item: Waiting = { message, done, settle };
    this.queue.push(item);
    this.waiting.set(message.requestId, item);
    return item;
  }

  // The message stays queued after a timeout or a disconnect: the daemon may
  // still take it, and a retry with the same client ID finds it either way.
  async wait(item: Waiting, signal: AbortSignal): Promise<Outcome | 'timeout' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined;
    try {
      return await Promise.race([item.done,
        new Promise<'timeout'>(resolve => { timer = setTimeout(resolve, this.options.acceptTimeoutMs ?? 10_000, 'timeout'); }),
        new Promise<'aborted'>(resolve => { onAbort = () => resolve('aborted'); signal.addEventListener('abort', onAbort, { once: true }); })]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  tasksChanged(): void { // Offers live outside the store; resend tasks to refresh the open detail.
    for (const stream of this.streams) stream.live.delete('tasks');
    this.push();
  }
  // Every open stream gets each event after its own cursor once, in ID order.
  push(): void {
    if (this.stopped) return;
    try {
      const pending = this.streams.size ? this.store.appPending(this.now()) : [];
      const count = pending.filter(item => !item.answered).length;
      const { tasks, queue } = this.streams.size ? this.pushFrames(pending) : { tasks: { tasks: [] }, queue: undefined };
      for (const stream of this.streams) {
        if (stream.connection.closed) this.streams.delete(stream);
        else this.pump(stream, count, tasks, queue);
      }
    } catch { this.failed('event push'); }
  }

  // Every push compares the frames with what each stream has; reading them
  // costs far more than that, so an unchanged store gives the last ones.
  private pushFrames(pending: ReturnType<Store['appPending']>): { tasks: { tasks: unknown[] }; queue: unknown } {
    const at = performance.now();
    const key = `${this.store.changeToken()} ${pending.filter(item => !item.answered).map(item => item.task).join()}`;
    if (!this.frames || this.frames.key !== key || at - this.frames.at >= FRAMES_STALE_MS)
      this.frames = { key, at, tasks: this.tasksJson(pending), queue: this.queueJson() };
    return this.frames;
  }

  // A page at a time from the stream's own cursor, while it takes frames: a
  // paused stream waits for its drain, and other streams do not wait for it.
  // A drain or a new stream takes the shared frames too: a slow link drains
  // many times a second, and reading the list each time held the daemon.
  private pump(stream: Stream, count?: number, tasks?: { tasks: unknown[] }, queue?: unknown): void {
    if (this.stopped) return;
    try {
      if (tasks === undefined) {
        const pending = this.store.appPending(this.now());
        count = pending.filter(item => !item.answered).length;
        ({ tasks, queue } = this.pushFrames(pending));
      }
      if (!this.live(stream, count ?? 0, tasks, queue)) return;
      if (stream.reset) {
        if (!stream.connection.send({ event: 'reset', data: {} })) return;
        stream.reset = false;
      }
      while (stream.connection.writable) {
        const page = this.store.eventsAfter(stream.cursor, PUSH_PAGE);
        for (const event of page) {
          if (shownInApp(event) && !stream.connection.send(eventFrame(event))) return;
          stream.cursor = event.id;
        }
        if (page.length < PUSH_PAGE) return;
      }
    } catch { this.failed('event push'); }
  }

  // A revoked (or removed) device loses its streams within one check.
  private checkDevices(): void {
    if (this.stopped || !this.hub) return;
    try {
      pushScheduleWatches(this.store, this.options.config.notify, this.phoneWatching(), this.log, this.now(), this.options.watchAlert);
      const locked = this.options.cloudLock?.() !== undefined;
      for (const each of [this.terminal, this.liveTerminal]) each?.checkDevice(id => !locked && this.store.appDevice(id)?.status === 'active');
      for (const deviceId of this.hub.devices()) {
        if (!locked && this.store.appDevice(deviceId)?.status === 'active') continue;
        this.hub.closeDevice(deviceId);
        this.log(`app: device ${deviceId} is no longer active; closed its event streams`);
      }
    } catch { this.failed('device check'); }
  }

  private touch(deviceId: string, network?: string | string[]): void {
    const now = this.now(), last = this.touched.get(deviceId); this.store.notePlace(deviceId, network, this.options.config.places, now);
    if (last !== undefined && now >= last && now - last < (this.options.touchMs ?? 60_000)) return;
    this.touched.set(deviceId, now);
    try { this.store.touchAppDevice(deviceId, now); } catch { this.failed('device touch'); }
  }

  // At most one line a minute per kind of background failure.
  failed(what: string): void {
    const now = Date.now(), last = this.failureLoggedAt.get(what);
    if (last !== undefined && now - last < 60_000) return;
    this.failureLoggedAt.set(what, now);
    this.log(`app: ${what} failed`);
  }
}

// This computer's own name on GET /api/computers, for New task's 电脑; none without the account's computers.
const withSelf = (name: string | undefined) => name ? { self: { name } } : {};
