import { notificationSource } from '../platform/legacy-brand.ts';
import { absoluteCommandPath, commands, isWindows, heyaStateHome } from '../platform/index.ts';
import { validateProviders, type ProviderTable } from './providers.ts';
import { validateTriage, type TriageConfig } from '../triage/config.ts';
import { personalConfig } from './personal.ts';
import { configurePersonal } from '../agent/personal.ts';
import { validateCatalog } from '../agents/catalog.ts';
import { activeAgentConfig } from '../agents/config.ts';
import { withSmallModel } from './small-model.ts';
import { validateFeishu, type FeishuConfig } from '../feishu/config.ts';
import { PLUGIN_NAME, pluginUrl, type PluginConfig } from '../channels/app/plugins.ts';
import { validPlaces, type PlaceConfig } from '../store/device-place.ts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import type { GuardPackOptions } from '../agent/guard-pack.ts';
import { validateAgentGuard } from './guard-rules.ts';
import { APP_OUTLET } from '../channels/outlet.ts';
import { PLANNED_SEATS, withPlannedSeats } from '../seats/plan.ts';
import { dispatchPaths, dispatchReady } from '../seats/runtime.ts';
import { accountAgent, accountApi, validateAccounts, type AccountTable } from './accounts.ts';
export type FauxResponse = string | { toolCall: { name: string; arguments: Record<string, unknown> } };
export type ToolConfig = {
  description: string; argv: string[];
  parameters: Record<string, { type: 'string'; description?: string; allowDash?: boolean }>;
  required: string[]; level: 'read' | 'write' | 'danger'; timeoutMs: number; maxOutputChars: number;
};
// app.suggest without a model: { account } names whose small model, { off } none; no app.suggest is automatic.
export type SmallModelChoice = { account: string } | { off: true };
export type ModelConfig =
  | { provider: 'faux'; responses: FauxResponse[]; tokensPerSecond: number }
  | { provider: 'openai-responses' | 'openai-completions' | 'anthropic'; modelId: string; baseUrl: string;
      apiKeyEnv?: string; apiKeyCommand?: string[]; contextWindow: number; maxTokens: number; reasoning: boolean;
      reasoningEffort?: 'low' | 'medium' | 'high' };
export type FileConfig = { transport: 'file'; ownerUserId: string; inbox: string; outbox: string; failSends: number; crashAfterSends?: number; sendDelayMs?: number };
// No `discord` in config.json: the App is the owner's only way in, and the owner's
// outlet is the App's (docs/design.md「通用内核与私有配置」).
export type AppOnlyConfig = { transport: 'none'; ownerUserId: typeof APP_OUTLET };
export type DiscordConfig = { transport: 'discord'; ownerUserId: string; allowedChannelIds?: string[]; homeChannelId?: string; tokenEnv?: string; tokenCommand?: string[]; tokenFallbackCommand?: string[] };
export type AgentGuardRule = { id?: string; label: string; tool: string; command?: string; input?: string; why?: string };
// The heya App's HTTP service on 127.0.0.1:<port>; publicUrl is the address in the pairing string.
export type AppAccessConfig = { clientIdCommand: string[]; clientSecretCommand: string[] };
export type NotifyConfig = { url: string; recipients: string[]; source: 'knowledge' | 'heya'; digest?: string[] };
// aiwState: aiw's state directory, read for the home page's seat states.
// quota: the caches holding Claude Code's and Codex's subscription quota, and the
// command that refreshes each (src/channels/app/quota.ts).
export type QuotaSource = { file: string; refresh?: string[] };
export type QuotaConfig = { claude?: QuotaSource; codex?: QuotaSource };
// researchHome: the research-use repository, whose reports the Mac App's Research page lists and edits.
// cloudUsers: the heya-relay repository; its deploy/accounts.sh feeds the Mac App's 所有用户 page.
// plugins: the feature modules' services on this Mac, [{name, url: "http://127.0.0.1:<port>"}] (docs/design/app.md「功能模块」).
// highlights.records: scheduled jobs whose results are routine records on the 要事 page, not digests:
// a config schedule's id or the title of a schedule heya set; highlights.names: the page's name for such a job.
// suggest: the small model that continues a half-typed prompt as grey text (POST /api/suggest).
// places: the owner's Wi-Fi networks by subnet, [{name: "家", cidr: "192.168.1.0/24"}], for where the phone is.
// relay: the Heya relay this heya dials out to (heya-relay); the identity is $HEYA_HOME/relay.json.
export type AppRelayConfig = { url: string; name?: string };
export type AppConfig = { autopilot?: { reportAt: string }; port: number; legacyLocalTcp?: string; taskTopicRouting?: { enabled: boolean }; publicUrl?: string; access?: AppAccessConfig; relay?: AppRelayConfig; notify?: NotifyConfig; aiwState?: string; quota?: QuotaConfig; ownerSessions?: { remotes: string[] }; researchHome?: string; cloudUsers?: string; plugins?: PluginConfig[]; places?: PlaceConfig[]; suggest?: { model: ModelConfig }; smallModel?: SmallModelChoice; highlights?: { records: string[]; names?: Record<string, string> } };
export const SEAT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export type Seat = {
  adapter: 'claude' | 'codex' | 'agy' | 'aiw' | 'native-api'; label: string; short?: string; model?: string; effort?: AgentConfig['effort'];
  // A local model: on this computer (localPort only, Ollama's own port), or on another reached through an SSH tunnel
  // (sshHost, its remotePort, this one's localPort).: each computer lists the ones it can reach.
  endpoint?: { sshHost?: string; remotePort?: number; localPort: number };
  // Explicit, verified models for dispatch/local seats. No arbitrary model entry.
  // efforts: the tiers the model takes, as its maker lists them (DeepSeek's /models:
  // low high max); none means it takes no tier.
  models?: { id: string; label: string; efforts?: Effort[]; defaultEffort?: Effort }[];
  // Synchronizes the actual runner before acknowledging a selection; JSON on stdin.
  modelSyncCommand?: string[];
  contextWindow?: number; private: boolean; cost: 'free' | 'paid'; canMain: boolean; canLead: boolean;
  // The account it runs as (config/accounts.ts); without it, the Mac's own sign-in.
  account?: string;
  // The catalog pick this seat is, aliases already read through (agents/compat.ts activeSeats, the one place that
  // reads them): what its login is worked out from.
  source?: string;
  // Who serves its model ('deepseek', 'openai', …): what a locked task's lock names (  // agent/task-lock.ts). A seat without one never works on a locked task.
  maker?: string;
};
export type SeatTable = Record<string, Seat>;
export type SeatRoles = { write: string[]; review: string[]; draft: string[] };
export const emptySeatRoles = (): SeatRoles => ({ write: [], review: [], draft: [] });
export function validateSeatRoles(value: unknown, seats?: SeatTable): SeatRoles {
  requireValue(isObject(value) && Object.keys(value).length === 3 && Object.keys(value).every(key => ['write', 'review', 'draft'].includes(key)), 'seatRoles is invalid');
  for (const role of ['write', 'review', 'draft']) {
    const names = (value as Record<string, unknown>)[role];
    requireValue(Array.isArray(names) && names.every(name => typeof name === 'string' && seats !== undefined && Object.hasOwn(seats, name)), 'seatRoles seat is invalid');
  }
  return value as SeatRoles;
}
// Thinking tiers. Codex goes up to ultra on some models; Claude Code stops at max
// and gets max for ultra (src/agent/session.ts).
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type Effort = typeof EFFORTS[number];
// A model the seat lists with its tiers runs on one of them; any tier otherwise.
export const listedTier = (seat: Seat, model: string | undefined, tier: string): boolean => {
  if ((seat.adapter === 'native-api' || seat.adapter === 'agy')) return false;
  const efforts = seat.models?.find(m => m.id === model)?.efforts;
  return !efforts || (efforts as string[]).includes(tier);
};
// A relay, or a model maker's own API, the agent uses instead of its sign-in (// agent/api.ts); the key comes from a command (heya init: cat of a file only the owner reads).
export type AgentApi = { baseUrl: string; apiKeyCommand: string[]; smallModel?: string; webSearch?: boolean };
export type AgentConfig = {
  seat?: string;
  kind: 'claude' | 'codex' | 'agy' | 'native-api'; model?: string; effort?: Effort;
  // Without seats, the account the agent runs as (config/accounts.ts); api is that
  // account's relay, when it is one (it is not written in config.json).
  account?: string; api?: AgentApi;
  herdrSession: string;
  // herdr-core, the only runtime (herdr before it was removed); hcBin is its binary, for its LaunchAgent.
  runtime: 'hc'; hcBin: string;
  guard: GuardPackOptions & { rules: AgentGuardRule[]; githubLogin?: string };
  review?: { model?: ModelConfig; timeoutMs: number };
  // Appended to the persona in the agent's working directory.
  instructions?: string;
  callName?: string; personal?: string;
  // Context rotation: before the next message once the context exceeds
  // contextRatio × windowTokens, or after idleHours when the local date changed.
  rotate: { contextRatio: number; windowTokens: number; idleHours: number };
  // heya's copies of ended main-session transcripts: sessions ended within
  // keepDays, at most maxMiB in all; the oldest go first.
  transcripts: { keepDays: number; maxMiB: number };
  // Sessions do not load the owner's user-level Claude settings; these are
  // the skills of ~/.claude/skills they get back (docs/design.md「分身模式」).
  skills?: string[];
  // Claude Code's long-lived token: the command prints it (a keychain read); sessions get it as CLAUDE_CODE_OAUTH_TOKEN.
  claudeTokenCommand?: string[];
  // A private codex seat that answers while Claude is logged out or out of quota.
  fallbackSeat?: string;
  // The Bark when an upgraded Claude Code / codex fails its first turn: the
  // command (NotifyHub's admin message-send) gets the message as one JSON argument,
  // sent to these recipients alone. Without it the alert goes by app.notify, if any.
  cliAlert?: { command: string[]; recipients: string[] };
  // Keep rtk's PreToolUse Bash hook (default on).
  rtkHook?: boolean;
};
export type ReviewSource = { name: string; kind: 'local' } | { name: string; kind: 'ssh'; host: string }
  | { name: string; kind: 'chatgpt'; chromeUseBin: string };
export type ReviewConfig = { at: string; sources: ReviewSource[]; mirror?: { host: string; path: string }; staleDays: number; backfillDays: number };
export type Config = {
  model: ModelConfig;
  agent?: AgentConfig;
  accounts?: AccountTable;
  providers?: ProviderTable;
  seats?: SeatTable; agents?: import('../agents/types.ts').Catalog; agentCatalogVersion?: 1;
  // Set only by withPlannedSeats, never read from config.json.
  plannedSeats?: true;
  seatRoles?: SeatRoles;
  // aiw's local override, where the owner's seat switch lives (`heya seat`, docs/design.md「座位开关」).
  aiwConfig?: string;
  // The owner's private repo (machine.json and the like, for `heya doctor` / `heya setup`); HEYA_PRIVATE wins.
  private?: string;
  instructions?: string;
  discord: FileConfig | DiscordConfig | AppOnlyConfig;
  outbox: { retryBaseMs: number };
  tools?: Record<string, ToolConfig>;
  approval?: { ttlMs: number };
  timezone?: string;
  schedules?: ScheduleConfig[];
  backup?: { at: string; everyDays?: number; keep: number; keepManual?: number };
  launchd?: { path: string; node?: string };
  memory?: { digestChars: number; aliases?: Record<string, string[]> };
  app?: AppConfig;
  review?: ReviewConfig;
  // Dispatches to seats that may not take private content: the owner's words
  // to look for, and values let through whoever finds them (docs/design.md「派单前检查」).
  privacy?: PrivacyConfig;
  // The Feishu group heya answers in for the owner (docs/design/core.md「飞书群自动回复」).
  feishu?: FeishuConfig;
  triage?: TriageConfig;
};
export type PrivacyConfig = { words: string[]; allow: string[]; localOnly?: string[] };
// agentPrompt: with `agent` configured, the job goes to the agent main session with this prompt.
export type ScheduleConfig = { id: string; at: string; days: 'daily' | 'weekdays' | { every: number; from: string }; prompt: string; agentPrompt?: string; quiet?: boolean };
export const DEFAULT_LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin';
export const heyaHome = () => heyaStateHome();
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
function requireValue(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`Invalid config: ${field}`);
}
export function readConfig(home: string): Config {
  let value: unknown;
  try { value = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')); }
  catch { throw new Error('Cannot read valid config.json'); }
  // A friend's seats come from the accounts once dispatch can run (src/seats/plan.ts).
  const paths = dispatchPaths(home), ready = dispatchReady(home, join(import.meta.dirname, '..', '..'));
  const raw = object(value);
  const config = parseConfig(raw.agentCatalogVersion === 1 ? activeAgentConfig(raw, home)
    : withPlannedSeats(raw, ready && { aiwConfig: paths.aiwConfig, aiwState: paths.state, aiwCommand: join(paths.bin, 'aiw') }));
  configurePersonal(config.agent, home); return config;
}
// A config.json's content, checked: what readConfig gives, for one not yet written (heya account).
export function parseConfig(value: unknown): Config {
  const c = object(value), m = object(c.model), d = object(c.discord), o = object(c.outbox);
  const model = validateModel(m);
  const instructions = c.instructions;
  requireValue(instructions === undefined || (typeof instructions === 'string' && instructions.trim().length > 0
    && instructions.length <= 20_000 && !instructions.includes('\0')), 'instructions must be a nonempty string of at most 20000 characters without NUL');
  const instructionConfig = instructions === undefined ? {} : { instructions };
  const accounts = validateAccounts(c.accounts), providers = validateProviders(c.providers);
  for (const account of Object.values(accounts ?? {})) if (account.kind === 'api' && account.provider !== undefined)
    requireValue(providers !== undefined && Object.hasOwn(providers, account.provider), 'accounts.provider must reference providers');
  requireValue(c.agentCatalogVersion === undefined || c.agentCatalogVersion === 1 && c.agents !== undefined && c.seats === undefined && c.seatRoles === undefined, 'agentCatalogVersion is invalid');
  const accountConfig = { ...(providers === undefined ? {} : { providers }), ...(c.agents === undefined ? {} : { agents: validateCatalog(c.agents, accounts) }), ...(accounts === undefined ? {} : { accounts }),
    ...(c.agentCatalogVersion === 1 ? { agentCatalogVersion: 1 as const, ...(typeof c.aiwConfig === 'string' ? { aiwConfig: c.aiwConfig } : {}) } : {}),
    ...((c as { [PLANNED_SEATS]?: unknown })[PLANNED_SEATS] === true ? { plannedSeats: true as const } : {}) };
  const seats = validateSeats(c.seats, accounts);
  const seatRoles = c.seatRoles === undefined ? emptySeatRoles() : validateSeatRoles(c.seatRoles, seats);
  const aiwConfig = c.aiwConfig;
  requireValue(aiwConfig === undefined || ((seats !== undefined || c.agentCatalogVersion === 1) && typeof aiwConfig === 'string' && isAbsolute(aiwConfig) && !aiwConfig.includes('\0')),
    'aiwConfig must be an absolute path and requires seats');
  const own = c.private;
  requireValue(own === undefined || (typeof own === 'string' && (isAbsolute(own) || own.startsWith('~/')) && own.length <= 1024 && !own.includes('\0')),
    'private must be an absolute path or start with ~/');
  const privateConfig = own === undefined ? {} : { private: own as string };
  const agent = validateAgent(c.agent, seats, accounts);
  const app = withSmallModel(validateApp(c.app), accounts, agent);
  // Only the agent main session takes App messages; the lightweight core cannot route them.
  requireValue(app === undefined || agent !== undefined, 'app requires agent mode');
  const appConfig = app === undefined ? {} : { app };
  const tools = validateTools(c.tools);
  const timezone = c.timezone === undefined ? defaultTimezone() : c.timezone;
  requireValue(typeof timezone === 'string' && timezone.length > 0, 'timezone must be a timezone name');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }); }
  catch { throw new Error('Invalid config: timezone is invalid'); }
  const schedules = validateSchedules(c.schedules);
  requireValue(c.backup === undefined || isObject(c.backup), 'backup must be an object');
  const b = object(c.backup);
  const at = b.at === undefined ? '04:00' : b.at, keep = b.keep === undefined ? 14 : b.keep;
  const everyDays = b.everyDays === undefined ? 1 : b.everyDays;
  requireValue(typeof everyDays === 'number' && Number.isInteger(everyDays) && everyDays >= 1 && everyDays <= 30,
    'backup.everyDays must be an integer from 1 to 30');
  const keepManual = b.keepManual === undefined ? 3 : b.keepManual;
  requireValue(typeof keepManual === 'number' && Number.isInteger(keepManual) && keepManual >= 1 && keepManual <= 100,
    'backup.keepManual must be an integer from 1 to 100');
  requireValue(validTime(at), 'backup.at must be HH:MM or HH:MM:SS');
  requireValue(typeof keep === 'number' && Number.isSafeInteger(keep) && keep > 0, 'backup.keep must be a positive integer');
  let launchd: Config['launchd'];
  if (!isWindows) {
    requireValue(c.launchd === undefined || isObject(c.launchd), 'launchd must be an object');
    const path = object(c.launchd).path === undefined ? DEFAULT_LAUNCHD_PATH : object(c.launchd).path;
    requireValue(typeof path === 'string' && path.length <= 4096 && !/[\0-\x1f\x7f]/.test(path)
      && path.split(':').every(entry => entry.startsWith('/')), 'launchd.path must be colon-separated absolute paths without empty entries');
    const node = object(c.launchd).node;
    requireValue(node === undefined || (typeof node === 'string' && node.startsWith('/') && !/[\0-\x1f\x7f]/.test(node)),
      'launchd.node must be an absolute path');
    launchd = { path, ...(typeof node === 'string' ? { node } : {}) };
  }
  requireValue(c.memory === undefined || isObject(c.memory), 'memory must be an object');
  const digestChars = object(c.memory).digestChars === undefined ? 4000 : object(c.memory).digestChars;
  requireValue(typeof digestChars === 'number' && Number.isInteger(digestChars) && digestChars >= 0 && digestChars <= 8000,
    'memory.digestChars must be an integer from 0 to 8000');
  const aliases = validateMemoryAliases(object(c.memory).aliases);
  const review = validateReview(c.review);
  const privacy = validatePrivacy(c.privacy);
  const feishu = validateFeishu(c.feishu);
  // Its judging turn and its cards are the agent mode's.
  requireValue(feishu === undefined || agent !== undefined, 'feishu requires agent mode');
  const triage = validateTriage(c.triage);
  const scheduled = { ...(triage === undefined ? {} : { triage }), ...(review === undefined ? {} : { review }), ...(privacy === undefined ? {} : { privacy }), ...(feishu === undefined ? {} : { feishu }), timezone, schedules, backup: { at, everyDays, keep, keepManual }, ...(launchd === undefined ? {} : { launchd }), memory: { digestChars, ...(aliases === undefined ? {} : { aliases }) } };
  requireValue(c.approval === undefined || isObject(c.approval), 'approval must be an object');
  const ttlMs = object(c.approval).ttlMs ?? 3_600_000;
  requireValue(typeof ttlMs === 'number' && Number.isSafeInteger(ttlMs) && ttlMs > 0, 'approval.ttlMs must be a positive integer');
  const approval = { ttlMs };
  const failures = d.failSends ?? 0, retry = o.retryBaseMs ?? 1000;
  requireValue(typeof retry === 'number' && Number.isFinite(retry) && retry > 0, 'outbox.retryBaseMs must be positive');
  if (c.discord === undefined) {
    requireValue(app !== undefined, 'discord or app must be configured');
    return { model, ...(seats === undefined ? {} : { seats, seatRoles, ...(aiwConfig === undefined ? {} : { aiwConfig: aiwConfig as string }) }), ...privateConfig, ...accountConfig, ...instructionConfig, ...(agent === undefined ? {} : { agent }), ...appConfig, tools, approval, ...scheduled,
      discord: { transport: 'none', ownerUserId: APP_OUTLET }, outbox: { retryBaseMs: retry } };
  }
  requireValue(d.transport === 'file' || d.transport === 'discord', 'discord.transport must be file or discord');
  requireValue(typeof d.ownerUserId === 'string' && d.ownerUserId.length > 0, 'discord.ownerUserId must be a nonempty string');
  // The owner DM's outlet is the owner ID itself, so it must not read as the App's.
  requireValue(d.ownerUserId !== APP_OUTLET, `discord.ownerUserId must not be ${APP_OUTLET} (reserved for the App outlet)`);
  if (d.transport === 'discord') {
    validateSecretSource(d, 'discord', 'tokenEnv', 'tokenCommand');
    validateSecretArgv(d.tokenFallbackCommand, 'discord.tokenFallbackCommand');
    const allowedChannelIds = d.allowedChannelIds ?? [];
    requireValue(Array.isArray(allowedChannelIds) && allowedChannelIds.every(id => typeof id === 'string'
      && /^[1-9]\d{16,19}$/.test(id) && id !== d.ownerUserId)
      && new Set(allowedChannelIds).size === allowedChannelIds.length, 'discord.allowedChannelIds must contain distinct channel snowflakes');
    const homeChannelId = d.homeChannelId;
    requireValue(homeChannelId === undefined || (typeof homeChannelId === 'string' && /^[1-9]\d{16,19}$/.test(homeChannelId)
      && allowedChannelIds.includes(homeChannelId)), 'discord.homeChannelId must be one of discord.allowedChannelIds');
    return { model, ...(seats === undefined ? {} : { seats, seatRoles, ...(aiwConfig === undefined ? {} : { aiwConfig: aiwConfig as string }) }), ...privateConfig, ...accountConfig, ...instructionConfig, ...(agent === undefined ? {} : { agent }), ...appConfig, tools, approval, ...scheduled, discord: { transport: 'discord', ownerUserId: d.ownerUserId, allowedChannelIds,
      ...(homeChannelId === undefined ? {} : { homeChannelId }),
      ...(d.tokenFallbackCommand === undefined ? {} : { tokenFallbackCommand: d.tokenFallbackCommand as string[] }),
      ...(d.tokenEnv === undefined ? { tokenCommand: d.tokenCommand as string[] } : { tokenEnv: d.tokenEnv as string }) }, outbox: { retryBaseMs: retry } };
  }
  for (const key of ['inbox', 'outbox']) requireValue(typeof d[key] === 'string' && isAbsolute(d[key] as string), `discord.${key} must be an absolute path`);
  requireValue(typeof failures === 'number' && Number.isSafeInteger(failures) && failures >= 0, 'discord.failSends must be a nonnegative integer');
  const crash = d.crashAfterSends;
  const sendDelay = d.sendDelayMs;
  requireValue(sendDelay === undefined || (typeof sendDelay === 'number' && Number.isSafeInteger(sendDelay) && sendDelay >= 0 && sendDelay <= 2_147_483_647), 'discord.sendDelayMs must be a nonnegative timer integer');
  requireValue(crash === undefined || (typeof crash === 'number' && Number.isSafeInteger(crash) && crash > 0), 'discord.crashAfterSends must be a positive integer');
  return { model, ...(seats === undefined ? {} : { seats, seatRoles, ...(aiwConfig === undefined ? {} : { aiwConfig: aiwConfig as string }) }), ...privateConfig, ...accountConfig, ...instructionConfig, ...(agent === undefined ? {} : { agent }), ...appConfig, tools, approval, ...scheduled, discord: { transport: 'file', ownerUserId: d.ownerUserId as string, inbox: d.inbox as string, outbox: d.outbox as string, failSends: failures as number,
    ...(crash === undefined ? {} : { crashAfterSends: crash as number }),
    ...(sendDelay === undefined ? {} : { sendDelayMs: sendDelay as number }) }, outbox: { retryBaseMs: retry as number } };
}
// The words themselves are private: an error names the field, never a value.
function validatePrivacy(value: unknown): PrivacyConfig | undefined {
  if (value === undefined) return;
  requireValue(isObject(value) && Object.keys(value).every(key => ['words', 'allow', 'localOnly'].includes(key)), 'privacy must be an object with words, allow and localOnly');
  const list = (field: 'words' | 'allow') => {
    const items = value[field] ?? [];
    requireValue(Array.isArray(items) && items.length <= 500 && items.every(item => typeof item === 'string' && item.trim().length > 0
      && item.length <= 200 && !/[\0-\x1f\x7f]/.test(item)), `privacy.${field} must be at most 500 nonempty strings of at most 200 characters`);
    return items as string[];
  };
  const paths = value.localOnly;
  requireValue(paths === undefined || Array.isArray(paths) && paths.length <= 500 && paths.every(p => typeof p === 'string' && p.startsWith('/') && !/[\0-\x1f]/.test(p)), 'privacy.localOnly must contain absolute directory paths');
  return { words: list('words'), allow: list('allow'), ...(paths === undefined ? {} : { localOnly: paths as string[] }) };
}
function validateSeats(value: unknown, accounts?: AccountTable): SeatTable | undefined {
  if (value === undefined) return;
  requireValue(isObject(value), 'seats must be an object');
  const seats: SeatTable = Object.create(null);
  for (const [name, seat] of Object.entries(value)) {
    requireValue(SEAT_NAME.test(name), 'seats name is invalid');
    requireValue(isObject(seat) && Object.keys(seat).every(key => ['adapter', 'label', 'short', 'model', 'effort', 'endpoint', 'contextWindow', 'private', 'cost', 'models', 'modelSyncCommand', 'account', 'maker'].includes(key)), 'seats.fields contains an unknown field');
    requireValue(seat.maker === undefined || (typeof seat.maker === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(seat.maker)), 'seats.maker is invalid');
    requireValue(seat.adapter === 'claude' || seat.adapter === 'codex' || seat.adapter === 'agy' || seat.adapter === 'aiw' || seat.adapter === 'native-api', 'seats.adapter is invalid');
    requireValue(typeof seat.label === 'string' && seat.label.trim().length > 0 && [...seat.label].length <= 40 && !/[\p{Cc}]/u.test(seat.label), 'seats.label must be nonempty and at most 40 characters');
    // The App's seat cards and avatars use it so names stay on one line.
    requireValue(seat.short === undefined || (typeof seat.short === 'string' && seat.short.trim().length > 0 && [...seat.short].length <= 12 && !/[\p{Cc}]/u.test(seat.short)), 'seats.short must be nonempty and at most 12 characters');
    requireValue(seat.model === undefined || (typeof seat.model === 'string' && seat.model.length > 0 && seat.model.length <= 100 && !/[\s\p{Cc}]/u.test(seat.model)), 'seats.model is invalid');
    requireValue(seat.effort === undefined || (EFFORTS as readonly unknown[]).includes(seat.effort), 'seats.effort is invalid');
    if (seat.models !== undefined) {
      requireValue(Array.isArray(seat.models) && seat.models.length > 0 && seat.models.length <= 50 && seat.models.every(m => isObject(m)
        && Object.keys(m).every(k => ['id', 'label', 'efforts', 'defaultEffort'].includes(k)) && typeof m.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(m.id)
        && typeof m.label === 'string' && m.label.trim().length > 0 && [...m.label].length <= 60 && !/[\p{Cc}]/u.test(m.label)
        && (m.efforts === undefined || (Array.isArray(m.efforts) && m.efforts.length > 0 && new Set(m.efforts).size === m.efforts.length
          && m.efforts.every(e => (EFFORTS as readonly unknown[]).includes(e))))
        && (m.defaultEffort === undefined || (Array.isArray(m.efforts) && m.efforts.includes(m.defaultEffort)))), 'seats.models is invalid');
      requireValue(new Set(seat.models.map(m => (m as { id: string }).id)).size === seat.models.length, 'seats.models contains duplicates');
    }
    if (seat.modelSyncCommand !== undefined) {
      requireValue(seat.adapter === 'aiw' && Array.isArray(seat.models), 'seats.modelSyncCommand requires aiw and models');
      // The sync is told the model only, so a tier picked there would not reach the runner (codex-sol 评审).
      requireValue(seat.models.every(m => (m as { efforts?: unknown }).efforts === undefined), 'seats.modelSyncCommand takes no model tiers');
      validateSecretArgv(seat.modelSyncCommand, 'seats.modelSyncCommand');
    }
    requireValue(typeof seat.private === 'boolean', 'seats.private must be boolean');
    requireValue(seat.cost === 'free' || seat.cost === 'paid', 'seats.cost must be free or paid');
    requireValue(!(seat.cost === 'free' && seat.private && seat.endpoint === undefined), 'seats.cost free with private=true requires endpoint');
    requireValue(seat.contextWindow === undefined || (Number.isInteger(seat.contextWindow) && (seat.contextWindow as number) >= 10000 && (seat.contextWindow as number) <= 10000000), 'seats.contextWindow is invalid');
    if (seat.endpoint !== undefined) {
      const e = seat.endpoint;
      requireValue(seat.adapter === 'claude' && isObject(e) && Object.keys(e).every(key => ['sshHost', 'remotePort', 'localPort'].includes(key)), 'seats.endpoint requires claude and only sshHost/remotePort/localPort');
      // On this computer: its port only; through a tunnel: the host and the port there too.
      requireValue(e.sshHost === undefined ? e.remotePort === undefined : typeof e.sshHost === 'string' && e.sshHost.trim().length > 0 && !/[\s\p{Cc}]/u.test(e.sshHost), 'seats.endpoint.sshHost is invalid');
      for (const port of [...e.sshHost === undefined ? [] : [e.remotePort], e.localPort]) requireValue(Number.isInteger(port) && (port as number) >= 1 && (port as number) <= 65535, 'seats.endpoint port is invalid');
    }
    if (seat.account !== undefined) {
      // aiw runs its seats on its own sign-ins until it takes an account's (another job).
      const account = typeof seat.account === 'string' ? accounts?.[seat.account] : undefined;
      requireValue(account !== undefined && seat.adapter !== 'aiw' && seat.endpoint === undefined && accountAgent(account) === seat.adapter,
        'seats.account must reference an account of the seat\'s agent (not on aiw or endpoint seats)');
    }
    if (seat.adapter === 'native-api') requireValue(typeof seat.account === 'string' && typeof seat.model === 'string' && seat.effort === undefined, 'native-api requires account/model and no effort');
    const canLead = seat.adapter === 'claude' || seat.adapter === 'codex' || seat.adapter === 'agy' || seat.adapter === 'native-api';
    seats[name] = { ...seat, canLead, canMain: canLead && seat.private } as Seat;
  }
  return seats;
}
function validateAgent(value: unknown, seats?: SeatTable, accounts?: AccountTable): AgentConfig | undefined {
  if (value === undefined) { requireValue(seats === undefined, 'agent.seat is required with seats'); return undefined; }
  requireValue(isObject(value), 'agent.config must be an object');
  // Named before the unknown-field check, so an old config says what to do.
  requireValue(value.herdrBin === undefined, 'agent.herdrBin 已不用：旧的 herdr 托管方式已移除，删掉这一项');
  requireValue(Object.keys(value).every(key => ['seat', 'kind', 'model', 'effort', 'herdrSession', 'runtime', 'hcBin', 'guard', 'review', 'instructions', 'callName', 'personal', 'rotate', 'tasks', 'transcripts', 'skills', 'rtkHook', 'claudeTokenCommand', 'fallbackSeat', 'cliAlert', 'account'].includes(key)),
    'agent.fields contains an unknown field');
  if (seats !== undefined) {
    requireValue(typeof value.seat === 'string' && SEAT_NAME.test(value.seat) && seats[value.seat]?.canMain === true,
      'agent.seat must reference a private claude or codex seat');
    requireValue(!['kind', 'model', 'effort'].some(key => key in value), 'agent.seat cannot be combined with agent.kind/model/effort');
  } else {
    requireValue(value.seat === undefined, 'agent.seat requires seats');
    requireValue(value.kind === 'claude' || value.kind === 'codex' || value.kind === 'agy' || value.kind === 'native-api', 'agent.kind is invalid');
  }
  const kind = (seats === undefined ? value.kind : seats[value.seat as string]!.adapter) as AgentConfig['kind'];
  const review = validateAgentReview(value.review);
  const { model, effort } = value;
  requireValue(model === undefined || (typeof model === 'string' && model.length > 0 && model.length <= 100
    && !/[\s\p{Cc}]/u.test(model)), 'agent.model must be a nonempty string of at most 100 characters without whitespace or control characters');
  requireValue(effort === undefined || (EFFORTS as readonly unknown[]).includes(effort), `agent.effort must be ${EFFORTS.join(', ')}`);
  // The main agent's kind only: no seats to pick another, no Claude token of its own; in
  // herdr-core, the runtime Heya for friends sets up and the one tried with it (codex-sol).
  // agent.account goes without seats (a seat names its own); the main seat's account, or
  // this one, is never a stopped one. A relay's sessions run in herdr-core only,
  // and not with the owner's Claude token (that is the Claude sign-in's).
  const accountName = value.account;
  requireValue(accountName === undefined || (seats === undefined && typeof accountName === 'string' && accounts?.[accountName] !== undefined
    && accountAgent(accounts[accountName]!) === kind), 'agent.account must reference an account of agent.kind and requires no seats');
  const mainAccount = accounts?.[(seats === undefined ? accountName : seats[value.seat as string]!.account) as string ?? ''];
  requireValue(kind !== 'native-api' || mainAccount?.kind === 'native-api' && value.claudeTokenCommand === undefined, 'native-api requires a native account and no subscription token');
  requireValue(kind !== 'native-api' || effort === undefined, 'native-api does not support effort');
  requireValue(mainAccount?.disabled !== true, 'the main agent\'s account must not be disabled');
  const api = accountApi(mainAccount);
  requireValue(api === undefined || value.claudeTokenCommand === undefined, 'a relay account for the main agent cannot be combined with agent.claudeTokenCommand');
  const herdrSession = value.herdrSession === undefined ? 'heya' : value.herdrSession;
  requireValue(typeof herdrSession === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(herdrSession),
    'agent.herdrSession must be a lowercase agent name of at most 32 characters');
  // Another heya of the same user on this Mac keeps its own (example-mac-b's beside its cold standby).
  const runtime = 'hc' as const;
  const hcBin = value.hcBin === undefined ? (isWindows ? commands.findExecutable('herdr-core') ?? commands.findExecutable('hc') ?? 'herdr-core.exe' : join(homedir(), '.local', 'bin', 'herdr-core')) : value.hcBin;
  requireValue(typeof hcBin === 'string' && absoluteCommandPath(hcBin) && !hcBin.includes('\0'),
    'agent.hcBin must be an absolute path without NUL');
  const guard = validateAgentGuard(value.guard);
  const instructions = value.instructions;
  requireValue(instructions === undefined || (typeof instructions === 'string' && instructions.trim().length > 0
    && instructions.length <= 20_000 && !instructions.includes('\0')), 'agent.instructions must be a nonempty string of at most 20000 characters without NUL');
  const rotate = value.rotate === undefined ? {} : value.rotate;
  requireValue(isObject(rotate) && Object.keys(rotate).every(key => ['contextRatio', 'windowTokens', 'idleHours'].includes(key)),
    'agent.rotate must be an object with contextRatio, windowTokens and idleHours');
  const contextRatio = rotate.contextRatio ?? 0.6, windowTokens = rotate.windowTokens ?? 200_000, idleHours = rotate.idleHours ?? 6;
  requireValue(typeof contextRatio === 'number' && contextRatio > 0 && contextRatio <= 1, 'agent.rotate.contextRatio must be a number above 0 and at most 1');
  requireValue(typeof windowTokens === 'number' && Number.isInteger(windowTokens) && windowTokens >= 10_000 && windowTokens <= 10_000_000,
    'agent.rotate.windowTokens must be an integer from 10000 to 10000000');
  requireValue(typeof idleHours === 'number' && idleHours >= 1 && idleHours <= 168, 'agent.rotate.idleHours must be a number from 1 to 168');
  // agent.tasks.idleHours closed idle tasks once; idle tasks now stay open, and an old config that still sets it loads with the value ignored.
  const tasks = value.tasks === undefined ? {} : value.tasks;
  requireValue(isObject(tasks) && Object.keys(tasks).every(key => key === 'idleHours'), 'agent.tasks must be an object (its old idleHours is ignored)');
  const transcripts = value.transcripts === undefined ? {} : value.transcripts;
  requireValue(isObject(transcripts) && Object.keys(transcripts).every(key => key === 'keepDays' || key === 'maxMiB'),
    'agent.transcripts must be an object with keepDays and maxMiB');
  const keepDays = transcripts.keepDays ?? 365, maxMiB = transcripts.maxMiB ?? 1024;
  requireValue(typeof keepDays === 'number' && Number.isInteger(keepDays) && keepDays >= 7 && keepDays <= 3650,
    'agent.transcripts.keepDays must be an integer from 7 to 3650');
  requireValue(typeof maxMiB === 'number' && Number.isInteger(maxMiB) && maxMiB >= 16 && maxMiB <= 102_400,
    'agent.transcripts.maxMiB must be an integer from 16 to 102400');
  const { skills, rtkHook } = value;
  // A skill name becomes a directory entry: no separators, no leading dot.
  requireValue(skills === undefined || (Array.isArray(skills) && skills.length <= 100 && skills.every(name =>
    typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) && new Set(skills).size === skills.length),
    'agent.skills must be an array of at most 100 distinct skill names');
  requireValue(rtkHook === undefined || typeof rtkHook === 'boolean', 'agent.rtkHook must be a boolean');
  // Claude Code's long-lived token (claude setup-token), read when a session starts.
  const { claudeTokenCommand, fallbackSeat } = value;
  requireValue(claudeTokenCommand === undefined || (Array.isArray(claudeTokenCommand) && claudeTokenCommand.length > 0 && claudeTokenCommand.length <= 20
    && claudeTokenCommand.every(part => typeof part === 'string' && part.length > 0 && !part.includes('\0')) && isAbsolute(claudeTokenCommand[0] as string)),
    'agent.claudeTokenCommand must be a nonempty argv array starting with an absolute path');
  // The seat a turn goes to while Claude is logged out or out of quota.
  requireValue(fallbackSeat === undefined || (typeof fallbackSeat === 'string' && seats !== undefined && seats[fallbackSeat]?.canMain === true
    && seats[fallbackSeat]!.adapter === 'codex'), 'agent.fallbackSeat must reference a private codex seat');
  const cliAlert = value.cliAlert;
  requireValue(cliAlert === undefined || (isObject(cliAlert) && Object.keys(cliAlert).every(key => key === 'command' || key === 'recipients')
    && Array.isArray(cliAlert.command) && cliAlert.command.length > 0 && cliAlert.command.length <= 20
    && cliAlert.command.every(part => typeof part === 'string' && part.length > 0 && !part.includes('\0')) && isAbsolute(cliAlert.command[0] as string)
    && Array.isArray(cliAlert.recipients) && cliAlert.recipients.length > 0 && cliAlert.recipients.length <= 20
    && cliAlert.recipients.every(key => typeof key === 'string' && /^[\w:.-]{1,100}$/.test(key))),
  'agent.cliAlert must have a command (argv starting with an absolute path) and 1–20 recipient keys');
  // Last, so every other field's own error still comes first; required, so an old config is told and never switched silently.
  requireValue(value.runtime === 'hc', 'agent.runtime 必须写 "hc"：旧的 herdr 托管方式已移除，heya 不会替你悄悄换。先装 herdr-core 和它的启动项（docs/deploy.md），再在 agent 里写 "runtime": "hc"');
  return { kind, ...(seats === undefined ? {} : { seat: value.seat as string }), ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort: effort as Effort }),
    ...(accountName === undefined ? {} : { account: accountName as string }), ...(api === undefined ? {} : { api }), herdrSession, runtime, hcBin,
    ...personalConfig(value),
    guard, ...(review === undefined ? {} : { review }), ...(instructions === undefined ? {} : { instructions }), rotate: { contextRatio, windowTokens, idleHours },
    transcripts: { keepDays, maxMiB }, ...(skills === undefined ? {} : { skills: skills as string[] }),
    ...(rtkHook === undefined ? {} : { rtkHook }), ...(claudeTokenCommand === undefined ? {} : { claudeTokenCommand: claudeTokenCommand as string[] }),
    ...(fallbackSeat === undefined ? {} : { fallbackSeat: fallbackSeat as string }),
    ...(cliAlert === undefined ? {} : { cliAlert: { command: cliAlert.command as string[], recipients: cliAlert.recipients as string[] } }) };
}
function validateAgentReview(value: unknown): AgentConfig['review'] {
  if (value === undefined) return;
  requireValue(isObject(value) && Object.keys(value).every(key => key === 'model' || key === 'timeoutMs'),
    'agent.review must be an object with model and timeoutMs');
  const timeoutMs = value.timeoutMs === undefined ? 8000 : value.timeoutMs;
  requireValue(typeof timeoutMs === 'number' && Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 30000,
    'agent.review.timeoutMs must be an integer from 1000 to 30000');
  if (value.model === undefined) return { timeoutMs };
  requireValue(isObject(value.model), 'agent.review.model must be an object');
  try { return { timeoutMs, model: validateModel(value.model) }; }
  catch { throw new Error('Invalid config: agent.review.model is invalid'); }
}

function validateReview(value: unknown): ReviewConfig | undefined {
  if (value === undefined) return undefined;
  requireValue(isObject(value), 'review must be an object');
  const at = value.at === undefined ? '04:30' : value.at;
  requireValue(validTime(at), 'review.at must be HH:MM or HH:MM:SS');
  requireValue(Array.isArray(value.sources) && value.sources.length > 0, 'review.sources must be a nonempty array');
  const names = new Set<string>(), kinds = new Set<string>();
  const validHost = (host: unknown): host is string => typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(host);
  const sources: ReviewSource[] = value.sources.map(raw => {
    requireValue(isObject(raw), 'review.sources entry must be an object');
    requireValue(typeof raw.name === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(raw.name) && !names.has(raw.name),
      'review.sources.name must be valid and unique');
    names.add(raw.name);
    requireValue(raw.kind === 'local' || raw.kind === 'ssh' || raw.kind === 'chatgpt', 'review.sources.kind must be local, ssh or chatgpt');
    requireValue(raw.kind === 'ssh' || !kinds.has(raw.kind), 'review.sources.kind allows at most one local and one chatgpt source');
    kinds.add(raw.kind);
    if (raw.kind === 'ssh') {
      requireValue(validHost(raw.host), 'review.sources.host must be a valid SSH host');
      return { name: raw.name, kind: raw.kind, host: raw.host };
    }
    requireValue(raw.host === undefined, 'review.sources.host is only allowed for ssh');
    if (raw.kind === 'local') return { name: raw.name, kind: raw.kind };
    const chromeUseBin = raw.chromeUseBin === undefined ? '/usr/local/bin/chrome-use' : raw.chromeUseBin;
    requireValue(typeof chromeUseBin === 'string' && isAbsolute(chromeUseBin) && !/[\0\r\n]/.test(chromeUseBin),
      'review.sources.chromeUseBin must be an absolute path without NUL or newlines');
    return { name: raw.name, kind: raw.kind, chromeUseBin };
  });
  let mirror: ReviewConfig['mirror'];
  if (value.mirror !== undefined) {
    requireValue(isObject(value.mirror), 'review.mirror must be an object');
    requireValue(validHost(value.mirror.host), 'review.mirror.host must be a valid SSH host');
    const path = value.mirror.path;
    requireValue(typeof path === 'string' && /^[A-Za-z0-9._/-]+$/.test(path) && !/^[/-]/.test(path) && !path.includes('..'),
      'review.mirror.path must be a relative path without parent traversal');
    mirror = { host: value.mirror.host, path };
  }
  const staleDays = value.staleDays === undefined ? 7 : value.staleDays;
  const backfillDays = value.backfillDays === undefined ? 30 : value.backfillDays;
  for (const [field, days] of [['staleDays', staleDays], ['backfillDays', backfillDays]] as const)
    requireValue(typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 30, `review.${field} must be an integer from 1 to 30`);
  return { at, sources, ...(mirror === undefined ? {} : { mirror }), staleDays: staleDays as number, backfillDays: backfillDays as number };
}

// Values never appear in errors: publicUrl is a private host name.
function validateApp(value: unknown): AppConfig | undefined {
  if (value === undefined) return undefined;
  requireValue(isObject(value), 'app must be an object');
  const { port, publicUrl, access, aiwState, quota, ownerSessions, researchHome, cloudUsers, plugins, places, suggest, relay, highlights, taskTopicRouting, legacyLocalTcp } = value;
  requireValue(legacyLocalTcp === undefined || legacyLocalTcp === 'off' || typeof legacyLocalTcp === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(legacyLocalTcp)
    && Number.isFinite(Date.parse(legacyLocalTcp)) && new Date(legacyLocalTcp).toISOString().slice(0, 10) === legacyLocalTcp,
  'app.legacyLocalTcp must be off or a date (YYYY-MM-DD)');
  requireValue(taskTopicRouting === undefined || (isObject(taskTopicRouting) && Object.keys(taskTopicRouting).length === 1 && typeof taskTopicRouting.enabled === 'boolean'),
    'app.taskTopicRouting must be an object with boolean enabled');
  requireValue(places === undefined || validPlaces(places), 'app.places must list at most 16 {name, cidr, probe?} with names of 1 to 12 characters, IPv4 subnets and distinct host:port probes');
  const jobName = (name: unknown, max: number) => typeof name === 'string' && name.trim().length > 0 && [...name].length <= max && !/[\p{Cc}]/u.test(name);
  requireValue(highlights === undefined || (isObject(highlights) && Object.keys(highlights).every(key => key === 'records' || key === 'names') && Array.isArray(highlights.records)
    && highlights.records.length <= 64 && highlights.records.every(name => jobName(name, 100)) && (highlights.names === undefined || (isObject(highlights.names)
    && Object.keys(highlights.names).length <= 64 && Object.entries(highlights.names).every(([job, name]) => jobName(job, 100) && jobName(name, 24))))),
  'app.highlights must contain records (at most 64 schedule ids or titles) and optional names (up to 24 characters each)');
  requireValue(ownerSessions === undefined || (isObject(ownerSessions)
    && Object.keys(ownerSessions).every(key => key === 'remotes') && Array.isArray(ownerSessions.remotes)
    && ownerSessions.remotes.length <= 4 && ownerSessions.remotes.every(host => typeof host === 'string' && /^[A-Za-z0-9._-]+$/.test(host))),
  'app.ownerSessions must contain remotes (at most 4 host names)');
  requireValue(aiwState === undefined || (typeof aiwState === 'string' && isAbsolute(aiwState) && !aiwState.includes('\0')),
    'app.aiwState must be an absolute path');
  requireValue(researchHome === undefined || (typeof researchHome === 'string' && isAbsolute(researchHome) && !researchHome.includes('\0')),
    'app.researchHome must be an absolute path');
  requireValue(cloudUsers === undefined || (typeof cloudUsers === 'string' && isAbsolute(cloudUsers) && !cloudUsers.includes('\0')),
    'app.cloudUsers must be an absolute path');
  requireValue(plugins === undefined || (Array.isArray(plugins) && plugins.length <= 16 && plugins.every(item => isObject(item) && Object.keys(item).every(key => key === 'name' || key === 'url' || key === 'title')
    && (item.title === undefined || (typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 100 && !/[\p{Cc}]/u.test(item.title)))
    && typeof item.name === 'string' && PLUGIN_NAME.test(item.name) && pluginUrl(item.url)) && new Set(plugins.map(item => item.name)).size === plugins.length),
  'app.plugins must list {name, url} with distinct names and http://127.0.0.1:<port> addresses');
  let accessConfig: AppAccessConfig | undefined;
  if (access !== undefined) {
    requireValue(isObject(access), 'app.access must be an object');
    for (const field of ['clientIdCommand', 'clientSecretCommand']) {
      const argv = access[field];
      requireValue(Array.isArray(argv) && argv.length > 0 && argv.every(x => typeof x === 'string' && x.trim().length > 0 && !x.includes('\0')),
        `app.access.${field} must be a nonempty string argv array`);
      requireValue(isAbsolute(argv[0] as string), `app.access.${field} must start with an absolute path`);
    }
    accessConfig = { clientIdCommand: access.clientIdCommand as string[], clientSecretCommand: access.clientSecretCommand as string[] };
  }
  const quotaConfig = validateQuota(quota);
  let relayConfig: AppRelayConfig | undefined;
  if (relay !== undefined) {
    requireValue(isObject(relay) && Object.keys(relay).every(key => key === 'url' || key === 'name'), 'app.relay must be an object with url and optional name');
    let relayUrl: URL | undefined;
    try { relayUrl = typeof relay.url === 'string' ? new URL(relay.url) : undefined; } catch { relayUrl = undefined; }
    requireValue(typeof relay.url === 'string' && relayUrl !== undefined && /^wss?:\/\//.test(relay.url) && !relay.url.endsWith('/') && !relayUrl.search && !relayUrl.hash && !relayUrl.username && !relayUrl.password,
      'app.relay.url must be a ws:// or wss:// address without credentials, a trailing slash, a query or a fragment');
    requireValue(relay.name === undefined || (typeof relay.name === 'string' && relay.name.trim().length > 0 && [...relay.name].length <= 40 && !/[\p{Cc}]/u.test(relay.name)),
      'app.relay.name must be 1 to 40 characters');
    relayConfig = { url: relay.url as string, ...(relay.name === undefined ? {} : { name: relay.name as string }) };
  }
  let suggestConfig: AppConfig['suggest'];
  if (suggest !== undefined) {
    requireValue(isObject(suggest) && Object.keys(suggest).length === 1 && (isObject(suggest.model) || suggest.off === true || typeof suggest.account === 'string'),
      'app.suggest must be an object with model, account or off: true');
    if (isObject(suggest.model)) {
      try { suggestConfig = { model: validateModel(suggest.model as Record<string, unknown>) }; }
      catch { throw new Error('Invalid config: app.suggest.model is invalid'); }
    }
  }
  // { account } / { off: true }: which account's small model, resolved in parseConfig once the accounts are read.
  const choice: SmallModelChoice | undefined = isObject(suggest) && suggest.off === true ? { off: true } : isObject(suggest) && typeof suggest.account === 'string' ? { account: suggest.account } : undefined;
  const extra = { ...(legacyLocalTcp === undefined ? {} : { legacyLocalTcp }), ...(taskTopicRouting === undefined ? {} : { taskTopicRouting: taskTopicRouting as { enabled: boolean } }), ...(relayConfig === undefined ? {} : { relay: relayConfig }), ...(suggestConfig === undefined ? {} : { suggest: suggestConfig }), ...(choice === undefined ? {} : { smallModel: choice }), ...(ownerSessions === undefined ? {} : { ownerSessions: ownerSessions as { remotes: string[] } }), ...(accessConfig === undefined ? {} : { access: accessConfig }), ...(aiwState === undefined ? {} : { aiwState: aiwState as string }), ...(researchHome === undefined ? {} : { researchHome: researchHome as string }), ...(cloudUsers === undefined ? {} : { cloudUsers: cloudUsers as string }), ...(plugins === undefined ? {} : { plugins: plugins as PluginConfig[] }), ...(places === undefined ? {} : { places: (places as PlaceConfig[]).map(item => ({ name: item.name, cidr: item.cidr, ...(item.probe ? { probe: item.probe } : {}) })) }), ...(quotaConfig === undefined ? {} : { quota: quotaConfig }), ...(highlights === undefined ? {} : { highlights: { records: [...(highlights as { records: string[] }).records], ...(highlights.names === undefined ? {} : { names: { ...highlights.names as Record<string, string> } }) } }) };
  const notify = validateNotify(value.notify);
  const autopilot = value.autopilot;
  requireValue(autopilot === undefined || isObject(autopilot) && Object.keys(autopilot).length === 1
    && typeof autopilot.reportAt === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(autopilot.reportAt), 'app.autopilot.reportAt must be HH:MM');
  const reporting = autopilot === undefined ? {} : { autopilot: autopilot as { reportAt: string } };

  requireValue(typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535, 'app.port must be an integer from 1024 to 65535');
  if (publicUrl === undefined) return { port, ...extra, ...notify, ...reporting };
  let url: URL | undefined;
  try { url = typeof publicUrl === 'string' ? new URL(publicUrl) : undefined; } catch { url = undefined; }
  requireValue(typeof publicUrl === 'string' && /^https?:\/\//.test(publicUrl) && url !== undefined && !/[\s\p{Cc}]/u.test(publicUrl)
    && !publicUrl.endsWith('/') && !publicUrl.includes('?') && !publicUrl.includes('#') && !url.username && !url.password,
  'app.publicUrl must be an http:// or https:// address without credentials, a trailing slash, a query or a fragment');
  return { port, publicUrl, ...extra, ...notify, ...reporting };
}

// Return a spreadable section so validateApp needs no notify-specific branches.
function validateQuota(value: unknown): QuotaConfig | undefined {
  if (value === undefined) return undefined;
  requireValue(isObject(value) && Object.keys(value).every(key => key === 'claude' || key === 'codex'), 'app.quota may only contain claude and codex');
  const out: QuotaConfig = {};
  for (const name of ['claude', 'codex'] as const) {
    const source = value[name];
    if (source === undefined) continue;
    requireValue(isObject(source) && Object.keys(source).every(key => key === 'file' || key === 'refresh'), `app.quota.${name} must contain file and optionally refresh`);
    const { file, refresh } = source;
    requireValue(typeof file === 'string' && isAbsolute(file) && !file.includes('\0'), `app.quota.${name}.file must be an absolute path`);
    requireValue(refresh === undefined || (Array.isArray(refresh) && refresh.length > 0 && refresh.every(x => typeof x === 'string' && x.trim().length > 0 && !x.includes('\0'))
      && isAbsolute(refresh[0] as string)), `app.quota.${name}.refresh must be a nonempty string argv array starting with an absolute path`);
    out[name] = { file: file as string, ...(refresh === undefined ? {} : { refresh: refresh as string[] }) };
  }
  return out;
}

function validateNotify(value: unknown): { notify?: NotifyConfig } {
  if (value === undefined) return {};
  requireValue(isObject(value) && Object.keys(value).every(key => ['url', 'recipients', 'source', 'digest'].includes(key)), 'app.notify must contain only url, recipients, source and digest');
  const { url, recipients, digest } = value;
  const source = notificationSource(value.source);
  let parsed: URL | undefined;
  try { parsed = typeof url === 'string' ? new URL(url) : undefined; } catch { /* Fixed errors only. */ }
  requireValue(typeof url === 'string' && /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/.test(url)
    && !/[\s\p{Cc}]/u.test(url) && parsed?.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(parsed.hostname)
    && !parsed.username && !parsed.password && !parsed.search && !parsed.hash,
  'app.notify.url must be a loopback http URL (127.0.0.1 or ::1) without credentials, query or fragment');
  requireValue(Array.isArray(recipients) && recipients.length >= 1 && recipients.length <= 5 && new Set(recipients).size === recipients.length
    && recipients.every(recipient => typeof recipient === 'string' && recipient.trim().length > 0 && recipient === recipient.trim() && !/[\p{Cc}]/u.test(recipient)),
    'app.notify.recipients must contain 1–5 unique nonempty keys without surrounding whitespace or control characters');
  requireValue(source === 'knowledge' || source === 'heya', 'app.notify.source must be knowledge or heya');
  requireValue(digest === undefined || (Array.isArray(digest) && digest.length >= 1 && digest.length <= 4
    && new Set(digest).size === digest.length && digest.every(at => typeof at === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(at))),
    'app.notify.digest must contain 1–4 unique HH:MM times');
  return { notify: { url, recipients, source, ...(digest === undefined ? {} : { digest: digest as string[] }) } };
}

// Search aliases for memory cards: the owner approves each group (the nightly
// tidy-up only suggests them), so heya never writes this itself.
export function validateMemoryAliases(value: unknown): Record<string, string[]> | undefined {
  if (value === undefined) return undefined;
  const word = (v: unknown) => typeof v === 'string' && v.trim() === v && v.length > 0 && [...v].length <= 40 && !/[\0-\x1f\x7f\s]/.test(v);
  requireValue(isObject(value) && Object.keys(value).length <= 200
    && Object.entries(value).every(([name, words]) => word(name) && Array.isArray(words) && words.length >= 1 && words.length <= 10 && words.every(word)),
    'memory.aliases must map at most 200 words to 1-10 words each (no spaces, at most 40 characters)');
  return structuredClone(value as Record<string, string[]>);
}
// Without config.timezone, the Mac's own (TZ when set); UTC if it names none.
export function defaultTimezone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
// `memory search` and `history` read only these, so they work without the rest of the config.
export function readSearchSettings(home: string): { aliases: Record<string, string[]>; timezone: string } {
  let value: unknown;
  try { value = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')); } catch { return { aliases: {}, timezone: defaultTimezone() }; }
  const timezone = object(value).timezone;
  let zone = defaultTimezone();
  if (typeof timezone === 'string' && timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); zone = timezone; } catch { throw new Error('Invalid config: timezone is invalid'); }
  }
  return { aliases: validateMemoryAliases(object(object(value).memory).aliases) ?? {}, timezone: zone };
}
export function validTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
}
function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function validateSchedules(value: unknown): ScheduleConfig[] {
  if (value === undefined) return [];
  requireValue(Array.isArray(value), 'schedules must be an array');
  const ids = new Set<string>();
  return value.map(raw => {
    requireValue(isObject(raw), 'schedules entry must be an object');
    requireValue(typeof raw.id === 'string' && raw.id.trim().length > 0 && !raw.id.includes('\0') && !ids.has(raw.id), 'schedules.id must be nonempty and unique');
    requireValue(validTime(raw.at), 'schedules.at must be HH:MM or HH:MM:SS');
    const suppliedDays = raw.days === undefined ? 'daily' : raw.days;
    let days: ScheduleConfig['days'];
    if (isObject(suppliedDays)) {
      requireValue(typeof suppliedDays.every === 'number' && Number.isInteger(suppliedDays.every)
        && suppliedDays.every >= 2 && suppliedDays.every <= 30, 'schedules.days.every must be an integer from 2 to 30');
      requireValue(validDate(suppliedDays.from), 'schedules.days.from must be a valid YYYY-MM-DD date');
      days = { every: suppliedDays.every, from: suppliedDays.from };
    } else {
      requireValue(suppliedDays === 'daily' || suppliedDays === 'weekdays', 'schedules.days must be daily, weekdays or an every/from object');
      days = suppliedDays;
    }
    requireValue(typeof raw.prompt === 'string' && raw.prompt.trim().length > 0, 'schedules.prompt must be nonempty');
    requireValue(raw.agentPrompt === undefined || (typeof raw.agentPrompt === 'string' && raw.agentPrompt.trim().length > 0),
      'schedules.agentPrompt must be nonempty');
    requireValue(raw.quiet === undefined || typeof raw.quiet === 'boolean', 'schedules.quiet must be a boolean');
    ids.add(raw.id);
    return { id: raw.id, at: raw.at, days, prompt: raw.prompt, ...(raw.quiet === undefined ? {} : { quiet: raw.quiet as boolean }), ...(raw.agentPrompt === undefined ? {} : { agentPrompt: raw.agentPrompt as string }) };
  });
}

function validateSecretSource(value: Record<string, unknown>, section: string, env: string, command: string) {
  requireValue((value[env] !== undefined) !== (value[command] !== undefined), `${section}.${env} and ${section}.${command} require exactly one`);
  if (value[env] !== undefined) requireValue(typeof value[env] === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value[env]), `${section}.${env} must be a variable name`);
  validateSecretArgv(value[command], `${section}.${command}`);
}

function validateSecretArgv(argv: unknown, field: string) {
  if (argv !== undefined) requireValue(Array.isArray(argv) && argv.length > 0 && argv.every(x => typeof x === 'string' && !x.includes('\0')) && Boolean(argv[0]), `${field} must be a nonempty argv array`);
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const validName = (v: string) => /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(v);
export function validateTools(value: unknown): Record<string, ToolConfig> {
  if (value === undefined) return {};
  requireValue(isObject(value), 'tools must be an object');
  const tools: Record<string, ToolConfig> = Object.create(null);
  for (const [name, raw] of Object.entries(value)) {
    // Do not echo untrusted names or values in startup errors.
    requireValue(validName(name), 'tools name is invalid');
    requireValue(isObject(raw), 'tools entry must be an object');
    requireValue(typeof raw.description === 'string' && raw.description.trim().length > 0, 'tools.description must be nonempty');
    const argv = raw.argv;
    requireValue(Array.isArray(argv) && argv.length > 0 && argv.every(x => typeof x === 'string' && !x.includes('\0')) && Boolean(argv[0]?.trim()), 'tools.argv must be a nonempty argv array');
    requireValue(!/[{}]/.test(argv[0]), 'tools.argv[0] must not contain placeholders');
    requireValue(isObject(raw.parameters), 'tools.parameters must be an object');
    const parameters: ToolConfig['parameters'] = Object.create(null);
    for (const [key, param] of Object.entries(raw.parameters)) {
      requireValue(validName(key) && isObject(param) && param.type === 'string', 'tools.parameters must contain named string parameters');
      requireValue(param.description === undefined || typeof param.description === 'string', 'tools.parameters.description must be a string');
      requireValue(param.allowDash === undefined || typeof param.allowDash === 'boolean', 'tools.parameters.allowDash must be a boolean');
      parameters[key] = { type: 'string', ...(param.description === undefined ? {} : { description: param.description }), ...(param.allowDash === undefined ? {} : { allowDash: param.allowDash }) };
    }
    const required = raw.required ?? [];
    requireValue(Array.isArray(required) && required.every(x => typeof x === 'string' && Object.hasOwn(parameters, x)) && new Set(required).size === required.length, 'tools.required must list distinct declared parameters');
    for (const arg of argv) {
      const match = /^\{([^{}]+)\}$/.exec(arg);
      if (!match) continue;
      requireValue(validName(match[1]), `tools.${name}.argv placeholder must name a valid parameter`);
      requireValue(Object.hasOwn(parameters, match[1]), `tools.${name}.parameters must declare ${match[1]}`);
      requireValue(required.includes(match[1]), `tools.${name}.required must include ${match[1]}`);
    }
    requireValue(['read', 'write', 'danger'].includes(String(raw.level)), 'tools.level must be read, write or danger');
    const timeoutMs = raw.timeoutMs ?? 60_000, maxOutputChars = raw.maxOutputChars ?? 20_000;
    requireValue(typeof timeoutMs === 'number' && Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647, 'tools.timeoutMs must be a positive timer integer');
    requireValue(typeof maxOutputChars === 'number' && Number.isSafeInteger(maxOutputChars) && maxOutputChars > 0, 'tools.maxOutputChars must be a positive integer');
    tools[name] = { description: raw.description, argv, parameters, required, level: raw.level as ToolConfig['level'], timeoutMs, maxOutputChars };
  }
  return tools;
}

export function validateModel(m: Record<string, unknown>): ModelConfig {
  requireValue(['faux', 'openai-responses', 'openai-completions', 'anthropic'].includes(String(m.provider)), 'model.provider is unsupported');
  const reasoningEffort = m.reasoningEffort;
  if (reasoningEffort !== undefined) {
    requireValue(reasoningEffort === 'low' || reasoningEffort === 'medium' || reasoningEffort === 'high', 'model.reasoningEffort must be low, medium or high');
    requireValue((m.provider === 'openai-responses' || m.provider === 'openai-completions') && m.reasoning === true, 'model.reasoningEffort requires an OpenAI API and reasoning: true');
  }
  if (m.provider === 'faux') {
    requireValue(Array.isArray(m.responses) && m.responses.every(x => {
      if (typeof x === 'string') return true;
      const call = object(object(x).toolCall);
      return typeof call.name === 'string' && /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(call.name)
        && isObject(call.arguments);
    }), 'model.responses must be strings or tool calls');
    const speed = m.tokensPerSecond ?? 0;
    requireValue(typeof speed === 'number' && Number.isFinite(speed) && speed >= 0, 'model.tokensPerSecond must be nonnegative');
    return { provider: 'faux', responses: m.responses as FauxResponse[], tokensPerSecond: speed };
  }
  requireValue(typeof m.modelId === 'string' && m.modelId.trim().length > 0, 'model.modelId must be nonempty');
  validateSecretSource(m, 'model', 'apiKeyEnv', 'apiKeyCommand');
  const baseUrl = m.baseUrl ?? (m.provider === 'anthropic' ? 'https://api.anthropic.com' : undefined);
  requireValue(typeof baseUrl === 'string', 'model.baseUrl is required');
  try { const url = new URL(baseUrl); requireValue(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'model.baseUrl must be an HTTP URL without credentials'); }
  catch { throw new Error('Invalid config: model.baseUrl must be an HTTP URL without credentials'); }
  const contextWindow = m.contextWindow ?? 128000, maxTokens = m.maxTokens ?? 4096, reasoning = m.reasoning ?? false;
  for (const [key, value] of Object.entries({ contextWindow, maxTokens })) requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, `model.${key} must be a positive integer`);
  requireValue((maxTokens as number) <= (contextWindow as number), 'model.maxTokens must not exceed contextWindow');
  requireValue(typeof reasoning === 'boolean', 'model.reasoning must be boolean');
  return { provider: m.provider as 'openai-responses' | 'openai-completions' | 'anthropic', modelId: m.modelId,
    baseUrl, ...(m.apiKeyEnv === undefined ? { apiKeyCommand: m.apiKeyCommand as string[] } : { apiKeyEnv: m.apiKeyEnv as string }),
    contextWindow: contextWindow as number, maxTokens: maxTokens as number, reasoning,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}
