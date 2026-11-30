// Accounts (Heya for friends' several AIs, docs/proposals/friend-multi-ai.md):
// who an agent runs as, apart from the seat that says how it works. A seat names one
// (`seats.<name>.account`), the main agent without seats names one (`agent.account`).
// - claude: this Mac's Claude Code sign-in. One at most: Claude Code keeps it in the
//   keychain, and a second sign-in on one Mac is not supported.
// - chatgpt: a Codex sign-in. Without home it is ~/.codex; with home, a sign-in of its
//   own there (CODEX_HOME), so several sit side by side (checked with Codex 0.166).
// - api: a relay, or a model maker's own API, for Claude Code or Codex (agent/api.ts),
//   or for pi, which only takes dispatched work through aiw: its model is smallModel.
//   With `free` it is a free source (src/free): the daemon's bridge, on this Mac,
//   for a desktop app the friend signed in to; its sessions cost nothing.
// Without accounts a config means what it meant before: nothing here applies.
import { isWindows } from '../platform/index.ts';
import { isWindowsKeyReader } from '../platform/windows.ts';
import { PROVIDER_ID } from '../providers/file-keys.ts';
import { keyCommand } from '../providers/keychain-command.ts';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import type { AgentApi, SeatTable } from './index.ts';
import { FREE_SOURCES, isFreeSource, type FreeSourceId } from '../free/sources.ts';
import { fileURLToPath } from 'node:url';
import { isInitKeyCommand } from '../setup/init-key.ts';

export const MAGPIE_ID = PROVIDER_ID;

export const ACCOUNT_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
export type Account = { label: string; disabled?: boolean } & (
  | { kind: 'claude' }
  | { kind: 'chatgpt'; home?: string }
  | ({ kind: 'native-api'; protocol: 'anthropic-messages' } & AgentApi)
  | ({ kind: 'api'; agent: 'claude' | 'codex' | 'pi'; free?: FreeSourceId; magpie?: string; provider?: string } & AgentApi));
export type AccountTable = Record<string, Account>;

function requireValue(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`Invalid config: ${field}`);
}
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= 40 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

// What runs an account's work: Claude Code or Codex, the native runtime, or aiw for pi,
// which runs it only as dispatched work: no main session or seat of heya's is ever pi's.
export const accountAgent = (account: Account): 'claude' | 'codex' | 'native-api' | 'aiw' =>
  account.kind === 'claude' ? 'claude' : account.kind === 'chatgpt' ? 'codex' : account.kind === 'native-api' ? 'native-api' : account.agent === 'pi' ? 'aiw' : account.agent;
export function accountApi(account: Account | undefined): AgentApi | undefined {
  if (account?.kind !== 'api') return undefined;
  const { baseUrl, apiKeyCommand, smallModel, webSearch } = account;
  return { baseUrl, apiKeyCommand, ...(smallModel === undefined ? {} : { smallModel }), ...(webSearch === undefined ? {} : { webSearch }) };
}
// What a session on it gets in its environment: a Codex sign-in of its own is its CODEX_HOME.
export const accountEnv = (account: Account | undefined): Record<string, string> =>
  account?.kind === 'chatgpt' && account.home ? { CODEX_HOME: account.home } : {};
// The seats a stopped account takes with it: they take no work, as a seat switched off.
export function accountOffSeats(seats: SeatTable | undefined, accounts: AccountTable | undefined): Set<string> {
  return new Set(Object.entries(seats ?? {}).filter(([, seat]) => seat.account !== undefined && accounts?.[seat.account]?.disabled === true).map(([name]) => name));
}

export function validateAccounts(value: unknown, windows = isWindows): AccountTable | undefined {
  if (value === undefined) return undefined;
  requireValue(isObject(value), 'accounts must be an object');
  const accounts: AccountTable = Object.create(null);
  for (const [name, account] of Object.entries(value)) {
    requireValue(ACCOUNT_NAME.test(name), 'accounts name is invalid');
    requireValue(isObject(account) && ['claude', 'chatgpt', 'api', 'native-api'].includes(account.kind as string), 'accounts.kind is invalid');
    const fields = { claude: [], chatgpt: ['home'], api: ['agent', 'baseUrl', 'apiKeyCommand', 'smallModel', 'webSearch', 'free', 'magpie', 'provider'], 'native-api': ['protocol', 'baseUrl', 'apiKeyCommand'] }[account.kind as Account['kind']];
    requireValue(Object.keys(account).every(key => ['kind', 'label', 'disabled', ...fields].includes(key)), 'accounts.fields contains an unknown field');
    requireValue(label(account.label), 'accounts.label must be one nonempty line of at most 40 characters');
    requireValue(account.disabled === undefined || typeof account.disabled === 'boolean', 'accounts.disabled must be boolean');
    const common = { label: account.label as string, ...(account.disabled === undefined ? {} : { disabled: account.disabled as boolean }) };
    if (account.kind === 'claude') accounts[name] = { kind: 'claude', ...common };
    else if (account.kind === 'chatgpt') {
      const home = account.home;
      requireValue(home === undefined || (typeof home === 'string' && isAbsolute(home) && home.length <= 1024 && !/[\p{Cc}]/u.test(home)), 'accounts.home must be an absolute path');
      accounts[name] = { kind: 'chatgpt', ...common, ...(home === undefined ? {} : { home: home as string }) };
    } else if (account.kind === 'native-api') {
      requireValue(account.protocol === 'anthropic-messages', 'native-api requires anthropic-messages');
      const valid = validateApi({ baseUrl: account.baseUrl, apiKeyCommand: account.apiKeyCommand }, 'accounts', windows);
      requireValue(valid.baseUrl === 'https://api.anthropic.com', 'native-api requires the official Anthropic endpoint');
      accounts[name] = { kind: 'native-api', protocol: 'anthropic-messages', ...common, ...valid };
    } else {
      requireValue(account.agent === 'claude' || account.agent === 'codex' || account.agent === 'pi', 'accounts.agent must be claude, codex or pi');
      const { agent: _, kind: __, label: ___, disabled: ____, free, magpie, provider, ...api } = account;
      // A free source is Claude Code's (its bridge speaks Anthropic Messages) and on this Mac.
      requireValue(free === undefined || (isFreeSource(free) && account.agent === 'claude'), 'accounts.free must be a free source, for claude');
      const valid = validateApi(api, 'accounts', windows);
      requireValue(account.agent === 'codex' || valid.webSearch !== false, 'accounts.webSearch:false requires codex');
      // A magpie-backed account takes its key from magpie at run time (`heya magpie key <id>`),
      // never a file of its own; the id is the magpie provider's.
      // Any heya's bin/heya is taken on reading and today's is what runs: a config written by
      // Heya elsewhere (another checkout, the engine inside Heya.app) still loads, and the
      // command heals to this install's path rather than stopping the daemon.
      requireValue(magpie === undefined || provider === undefined, 'accounts.provider and magpie cannot coexist');
      if (provider !== undefined) {
        requireValue(typeof provider === 'string' && MAGPIE_ID.test(provider), 'accounts.provider must be a provider id');
        requireValue(free === undefined && account.agent !== 'pi' && (windows
          ? isWindowsKeyReader(valid.apiKeyCommand, 'read-secret') && valid.apiKeyCommand[3] === provider
          : JSON.stringify(valid.apiKeyCommand) === JSON.stringify(keyCommand(provider))),
          windows ? 'accounts.apiKeyCommand must be the Windows read-secret command for the same provider id'
            : 'accounts.apiKeyCommand must be the security command for the same provider id');
      }
      if (magpie !== undefined) {
        requireValue(typeof magpie === 'string' && MAGPIE_ID.test(magpie), 'accounts.magpie must be a magpie provider id');
        const [bin, ...rest] = valid.apiKeyCommand;
        requireValue(free === undefined && isAbsolute(bin ?? '') && bin!.endsWith('/bin/heya') && JSON.stringify(rest) === JSON.stringify(['magpie', 'key', magpie]),
          'accounts.apiKeyCommand must be `heya magpie key <id>` for the same id');
        valid.apiKeyCommand = magpieCommand(magpie);
      }
      // pi runs the one model it is given (aiw writes it into pi's provider): it has no default.
      requireValue(account.agent !== 'pi' || valid.smallModel !== undefined, 'accounts.smallModel is required for pi');
      // Its way out is the bridge on this Mac, whose free models are the only ones let
      // through: no address of another, no key but the bridge's own (codex-sol).
      if (free !== undefined) requireValue(freeApi(valid, free as FreeSourceId, windows), 'accounts.free must go through the free bridge on this Mac');
      accounts[name] = { kind: 'api', agent: account.agent, ...common, ...(free === undefined ? {} : { free: free as FreeSourceId }), ...(magpie === undefined ? {} : { magpie: magpie as string }), ...(provider === undefined ? {} : { provider: provider as string }), ...valid };
    }
  }
  const claude = Object.values(accounts).filter(account => account.kind === 'claude').length;
  requireValue(claude <= 1, 'accounts can have one claude account at most');
  // Two names for one directory (no home and ~/.codex, a.. or a link) are one sign-in. Nor
  // is one inside another, or inside the Mac's own: a session's sign-in is then the one its
  // record lies under (session.ts).
  const chatgpt = Object.values(accounts).filter(account => account.kind === 'chatgpt');
  const homes = chatgpt.map(account => codexHome(account.home));
  const all = chatgpt.some(account => !account.home) ? homes : [...homes, codexHome(undefined)];
  requireValue(new Set(homes).size === homes.length, 'accounts.home must differ between chatgpt accounts');
  requireValue(!all.some(a => all.some(b => within(a, b))), 'accounts.home must not be inside another sign-in');
  return accounts;
}

// Where a Codex sign-in really is: its home (or Codex's own default), through links,
// even before the directory is made (the nearest one there, and the rest as written).
export function codexHome(home: string | undefined): string {
  return realPath(resolve(home ?? process.env.CODEX_HOME ?? join(homedir(), '.codex')));
}
export const isLocalCodex = (account: { kind?: unknown; home?: unknown }): boolean =>
  account.kind === 'chatgpt' && (account.home === undefined || typeof account.home === 'string' && codexHome(account.home) === codexHome(undefined));
// The account a seat runs as. A Claude Code or Codex seat that names none uses this Mac's
// own sign-in, which is the one Claude account, or the one ChatGPT account without a home
// of its own, when the accounts list has it (: the AI page showed「Claude 订阅」
// empty and the same models again under a tool). Not a local or free model run through
// the tool (an endpoint, a model of another maker): that is not the subscription's.
export function seatAccount(seat: { adapter?: unknown; account?: unknown; model?: unknown; cost?: unknown; endpoint?: unknown },
  accounts: Record<string, { kind?: unknown; home?: unknown }> | undefined): string | undefined {
  if (typeof seat.account === 'string') return seat.account;
  if (!accounts || seat.endpoint !== undefined || seat.cost === 'free') return undefined;
  const model = typeof seat.model === 'string' ? seat.model.toLowerCase().split('/').at(-1)! : undefined;
  const own = seat.adapter === 'claude' && (model === undefined || model.startsWith('claude-')) ? (account: { kind?: unknown }) => account.kind === 'claude'
    : seat.adapter === 'codex' && (model === undefined || /^(gpt-|o[134](?:-|$)|codex)/.test(model)) ? isLocalCodex : undefined;
  if (!own) return undefined;
  const names = Object.entries(accounts).filter(([, account]) => own(account)).map(([name]) => name);
  return names.length === 1 ? names[0] : undefined;
}
// path is somewhere under dir (not dir itself); the root holds everything else.
export const within = (dir: string, path: string) => path !== dir && path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
export function realPath(path: string): string {
  try { return realpathSync(path); } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

// The one way a magpie-backed account reads its key: the heya binary asks magpie for it
// (Claude Code's apiKeyHelper and Codex's auth.command both run this), so no key is stored
// in Heya's own config.
const HEYA_BIN = fileURLToPath(new URL('../../bin/heya', import.meta.url));
export function magpieCommand(id: string): string[] {
  return [HEYA_BIN, 'magpie', 'key', id];
}

function freeApi(api: AgentApi, free: FreeSourceId, windows: boolean): boolean {
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/free\/([a-z0-9-]+)$/.exec(api.baseUrl);
  const [command, file, ...rest] = api.apiKeyCommand;
  const validKey = windows ? isInitKeyCommand(api.apiKeyCommand, true)
    : command === '/bin/cat' && rest.length === 0 && typeof file === 'string' && file.endsWith('/free/bridge-key');
  return !!match && match[2] === free && Number(match[1]) > 0 && Number(match[1]) < 65536
    && validKey
    && (api.smallModel === undefined || FREE_SOURCES[free].models.includes(api.smallModel));
}

// 小浣熊账号池：小浣熊要能当任务主导，Claude Code 直接接本机账号池的闸门，不走
// src/free 的桥。名录卡片是 claude-code 下 cost credits、modelSource xhz 的那种（isPoolAccount），
// 地址只许本机 http，钥匙只许账号池自己写的 cpa/client-key（运行时现读，heya 不看内容）；
// 写法在 src/setup/xhz-pool.ts，入口是 `heya account add <名字> xhz-pool`。
export const POOL_BASE = 'http://127.0.0.1:8329';
export const POOL_MAKER = 'xhz';
export const POOL_SMALL_MODEL = 'sn-sensenova-6-8-flash';
export function poolBaseOk(baseUrl: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1(?::([0-9]{1,5}))?$/.exec(baseUrl);
  if (!match) return false;
  const port = match[1] === undefined ? undefined : Number(match[1]);
  return port === undefined || port > 0 && port < 65536;
}
// ['/bin/cat', <HEYA_DSH_HOME 或 ~/.config/heya/xhz-pool>/cpa/client-key]，就这一种。
export function poolCommandOk(command: readonly string[]): boolean {
  const [reader, file, ...rest] = command;
  return command.length === 2 && reader === '/bin/cat' && rest.length === 0
    && typeof file === 'string' && isAbsolute(file) && file.endsWith('/cpa/client-key');
}
export const isPoolAccount = (account: { modelSource?: unknown; cost?: unknown }): boolean =>
  account.modelSource === 'xhz' && account.cost === 'credits';

export function validateApi(value: unknown, field: string, windows = isWindows): AgentApi {
  requireValue(isObject(value) && Object.keys(value).every(key => ['baseUrl', 'apiKeyCommand', 'smallModel', 'webSearch'].includes(key)), `${field} api must have only baseUrl, apiKeyCommand, smallModel and webSearch`);
  const { baseUrl, apiKeyCommand: argv, smallModel, webSearch } = value;
  requireValue(typeof baseUrl === 'string' && apiBase(baseUrl), `${field}.baseUrl must be an http or https URL without credentials, query or fragment`);
  requireValue(Array.isArray(argv) && argv.length > 0 && argv.length <= 20 && argv.every(part => typeof part === 'string' && part.length > 0 && !part.includes('\0'))
    && (windows ? win32.isAbsolute : isAbsolute)(argv[0] as string), `${field}.apiKeyCommand must be a nonempty argv array starting with an absolute path`);
  if (windows && argv[2] === 'read-key-file') {
    requireValue(isInitKeyCommand(argv, false) || isInitKeyCommand(argv, true), `${field}.apiKeyCommand must be the Windows read-key-file command for a local API or bridge key file`);
  }
  requireValue(smallModel === undefined || (typeof smallModel === 'string' && smallModel.length > 0 && smallModel.length <= 100 && !/[\s\p{Cc}]/u.test(smallModel)),
    `${field}.smallModel must be a nonempty string of at most 100 characters without whitespace or control characters`);
  requireValue(webSearch === undefined || typeof webSearch === 'boolean', `${field}.webSearch must be boolean`);
  return { baseUrl, apiKeyCommand: argv as string[], ...(smallModel === undefined ? {} : { smallModel: smallModel as string }), ...(webSearch === undefined ? {} : { webSearch: webSearch as boolean }) };
}
function apiBase(text: string): boolean {
  if (text.length > 300 || /[\s\p{Cc}]/u.test(text)) return false;
  try {
    const url = new URL(text);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !text.includes('?') && !text.includes('#');
  } catch { return false; }
}
