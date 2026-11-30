import { isWindows, privateFiles } from '../platform/index.ts';
import { connectorAccounts, connectors } from '../agents/connectors.ts';
import { accountReferences, sourceReferences } from '../agents/account-use.ts';
import { assertAccountMigrationComplete } from '../agents/account-migration-guard.ts';
import { NATIVE_LABEL, reconcileAgentAccounts } from '../agents/accounts.ts';
import { activeAccountConfig, activeAgentConfig } from '../agents/config.ts';
import type { Catalog } from '../agents/types.ts';
import { KEY_NOT_THROUGH_AI } from '../agent/owner-labels.ts';
export { KEY_NOT_THROUGH_AI } from '../agent/owner-labels.ts';
import { Store } from '../store/index.ts';
import { initializeTeam } from '../team/service.ts';
import { setPause } from '../team/policy.ts';
import { syncTeam } from '../team/service.ts';
// Accounts (Heya for friends' several AIs): the accounts in config.json
// (config/accounts.ts) — list, add, sign in and out, stop and restart, remove, and which
// one a seat runs as; for `heya account` and for Heya's AI 账号 page (channels/app/accounts.ts).
// Each change is the whole config checked, written beside it and renamed into place, so a
// bad one never lands; the daemon takes it at its next start.
// A ChatGPT account added here signs in under ~/.heya/accounts/<name>/codex (CODEX_HOME):
// local:true instead reuses the Mac's sign-in without creating or copying a home. Claude: one account per Mac.
// A relay's key goes into a file only the owner reads; it is never printed.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { atomicWritePrivate } from '../store/atomic.ts';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, readConfig } from '../config/index.ts';
import { ACCOUNT_NAME, accountAgent, accountEnv, isLocalCodex, type Account } from '../config/accounts.ts';
import { API_KEY_FILE, keyCommand } from './init.ts';
import { WINDOWS_INIT_KEY_FILE } from './init-key.ts';
import { windowsAccountFiles } from './windows-account-files.ts';
import { POOL_BASE, POOL_LABEL, POOL_SMALL_MODEL, poolBaseOk, poolKeyPath, poolModels } from './xhz-pool.ts';
import { say, sayIn, type Say } from '../l10n/index.ts';
export type AccountIo = { out(line: string): void; err(line: string): void; stdin(): string;
  // A task's AI runs this (HEYA_AGENT_TOKEN): a key never comes through it, only from the dialog.
  agent?: boolean;
  // The key typed into a dialog on this Mac's screen, input hidden; undefined when cancelled.
  askKey?(prompt: string): string | undefined;
  // Runs codex or claude for a sign-in, on the terminal; the exit code.
  run(argv: string[], env: Record<string, string>): number;
  // Whether Claude Code says it is signed in (null: it does not say); asked after a Claude account is written, which
  // it does not stop. Not given: not asked.
  claudeSignedIn?(): boolean | null };
const USAGE = `用法 heya account list | add <名字> chatgpt|claude [--local] [--label <叫法>] | add <名字> api --agent claude|codex|pi --base-url <地址> --small-model <模型> [--label <叫法>] --key-dialog|--key-stdin | add <名字> native-api [--label <叫法>] --key-dialog|--key-stdin|--key-from <已有的官方接口账号> | add <名字> tool --tool ${connectors.map(c => c.id).join('|')} [--label <叫法>] | add <名字> xhz-pool [--base-url <地址>] [--label <叫法>] | login <名字> | logout <名字> | disable <名字> | enable <名字> | remove <名字> | rename <名字> <叫法> | use <座位> <名字>|none`;
export const KINDS: Record<Account['kind'], string> = { claude: 'Claude 订阅', chatgpt: 'ChatGPT 订阅', api: '中转站或国产模型', 'native-api': 'Claude API 直连' };
// code: what Heya tells apart (invalid, exists, claude-taken, not-found, in-use, kind, config).
export class AccountError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
// What these functions say goes to two readers: `heya account …` prints it for an AI to read, always
// in Chinese (the default); Heya's accounts page passes say() and shows it in its own language.
const MODEL = sayIn('zh-Hans');
export type Raw = Record<string, unknown> & { accounts?: Record<string, Record<string, unknown>>; seats?: Record<string, Record<string, unknown>>; agent?: Record<string, unknown> };
export function readRaw(heyaHome: string, words: Say = MODEL): Raw {
  try { return activeAccountConfig(JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8'))) as Raw; }
  catch { throw new AccountError('config', words.accountConfigUnreadable); }
}
// Checked whole first: a config the daemon would not start with is never written.
export function writeRaw(heyaHome: string, raw: Raw, words: Say = MODEL): void {
  assertAccountMigrationComplete(heyaHome);
  raw = reconcileAgentAccounts(raw) as Raw;
  try { parseConfig(activeAgentConfig(raw, heyaHome)); } catch (error) { throw new AccountError('config', words.accountConfigInvalid((error as Error).message.replace(/^Invalid config: /, ''))); }
  atomicWritePrivate(join(heyaHome, 'config.json'), `${JSON.stringify(raw, null, 2)}\n`);
}
// Another setting kept in config.json (the small model): changed, checked whole, written the same way.
export function changeConfig(heyaHome: string, change: (raw: Raw) => Raw): void { writeRaw(heyaHome, change(readRaw(heyaHome))); }
// What heya made for an account, and only that, goes with it.
const ownHome = (heyaHome: string, name: string) => join(heyaHome, 'accounts', name);
export const ownCodexHome = (heyaHome: string, name: string) => join(ownHome(heyaHome, name), 'codex');
const ownKey = (heyaHome: string, file: string | undefined) =>
  file !== undefined && new RegExp(`^${heyaHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${API_KEY_FILE}-[0-9a-f]{12}$`).test(file);
function users(raw: Raw, name: string): string[] {
  if (raw.agentCatalogVersion === 1) return Object.entries(raw.agents as Catalog).flatMap(([agent, def]) => Object.entries(def.accounts).filter(([, a]) => a.credential === name).map(([id]) => `${agent}/${id}`));
  return Object.entries(raw.seats ?? {}).filter(([, seat]) => seat.account === name).map(([seat]) => seat);
}
function account(raw: Raw, name: string, words: Say = MODEL): Account {
  const found = raw.accounts?.[name] as Account | undefined;
  if (!found || !Object.hasOwn(raw.accounts!, name)) throw new AccountError('not-found', words.accountMissing(name));
  return found;
}

// A ChatGPT account's own home, made private before codex signs in there.
export function prepareCodexHome(heyaHome: string, name: string): string {
  const home = ownCodexHome(heyaHome, name);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  privateFiles.protect(ownHome(heyaHome, name), 0o700); privateFiles.protect(home, 0o700);
  return home;
}
// A sign-in that never became an account (cancelled, failed) leaves nothing.
export function discardCodexHome(heyaHome: string, name: string, words: Say = MODEL): void {
  if (!Object.hasOwn(readRaw(heyaHome, words).accounts ?? {}, name)) rmSync(ownHome(heyaHome, name), { recursive: true, force: true });
}
// The first free name for a new account of this kind: chatgpt, chatgpt-2, …
export function freeName(heyaHome: string, kind: Account['kind'], words: Say = MODEL): string {
  const taken = new Set(Object.keys(readRaw(heyaHome, words).accounts ?? {}));
  for (let n = 1; ; n++) {
    const name = n === 1 ? kind : `${kind}-${n}`;
    if (!taken.has(name) && !existsSync(ownHome(heyaHome, name))) return name;
  }
}

export type AddInput = { name: string; kind: string; local?: boolean; label?: string; agent?: string; baseUrl?: string; smallModel?: string; webSearch?: boolean; key?: string; keyFrom?: string };
export const ANTHROPIC_API = 'https://api.anthropic.com';
export function addAccount(heyaHome: string, input: AddInput, words: Say = MODEL): string {
  const raw = readRaw(heyaHome, words), accounts = raw.accounts ?? {}, { name, kind } = input;
  if (!ACCOUNT_NAME.test(name)) throw new AccountError('invalid', words.accountNameInvalid);
  const catalog = raw.agentCatalogVersion === 1 ? raw.agents as Catalog : undefined;
  if (Object.hasOwn(accounts, name) || connectors.some(c => connectorAccounts(catalog, c).some(([id]) => id === name)))
    throw new AccountError('exists', words.accountExists(name));
  if (kind !== 'chatgpt' && kind !== 'claude' && kind !== 'api' && kind !== 'native-api' && kind !== 'xhz-pool') throw new AccountError('invalid', words.accountKindInvalid);
  // The kind's own name is the account's label when none is given: kept in the config as written then.
  const kindName = { claude: words.accountKindClaude, chatgpt: words.accountKindChatgpt, api: words.accountKindApi, 'native-api': KINDS['native-api'], 'xhz-pool': POOL_LABEL }[kind];
  const label = input.label ? checkLabel(input.label, words) : freeLabel(accounts, kindName);
  if (kind === 'claude') {
    if (Object.values(accounts).some(item => item.kind === 'claude')) throw new AccountError('claude-taken', words.accountClaudeTaken);
    writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: { kind, label } } }, words);
    return words.accountAddedClaude(name);
  }
  if (kind === 'chatgpt') {
    if (input.local) {
      if (Object.values(accounts).some(isLocalCodex)) throw new AccountError('local-taken', words.accountLocalTaken);
      writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: { kind, label } } }, words);
      return words.accountAddedLocalChatgpt(name);
    }
    const home = ownCodexHome(heyaHome, name);
    writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: { kind, label, home } } }, words);
    prepareCodexHome(heyaHome, name);
    return words.accountAddedChatgpt(name);
  }
  // Chosen through the Agent catalog only: a config still on the old seat table would keep the key and offer nothing to pick.
  if (kind === 'native-api' && raw.agentCatalogVersion !== 1) throw new AccountError('invalid', words.accountNativeNeedsCatalog);
  // 小浣熊账号池：本机闸门上的账号，Claude Code 直接接；钥匙只认账号池自己的文件。
  if (kind === 'xhz-pool') {
    if (raw.agentCatalogVersion !== 1) throw new AccountError('invalid', words.accountPoolNeedsCatalog);
    const baseUrl = (input.baseUrl ?? POOL_BASE).replace(/\/+$/, '');
    if (!poolBaseOk(baseUrl)) throw new AccountError('invalid', words.accountPoolBase);
    const keyFile = poolKeyPath();
    let keyFileOk = false;
    try { keyFileOk = statSync(keyFile).isFile(); } catch { keyFileOk = false; }
    if (!keyFileOk) throw new AccountError('invalid', words.accountPoolNoKey(keyFile));
    const agents = { ...(raw.agents as Catalog) };
    const def = agents['claude-code'] ?? { label: 'Claude Code', runner: 'claude' as const, accounts: {} };
    if (Object.hasOwn(def.accounts, name)) throw new AccountError('exists', words.accountExists(name));
    const entry = { kind: 'api' as const, label, agent: 'claude' as const, baseUrl, apiKeyCommand: ['/bin/cat', keyFile], smallModel: POOL_SMALL_MODEL };
    agents['claude-code'] = { ...def, accounts: { ...def.accounts,
      [name]: { label, credential: name, cost: 'credits' as const, private: false, modelSource: 'xhz' as const, models: poolModels() } } };
    writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: entry }, agents }, words);
    return words.accountAddedPool(name);
  }
  const { agent, smallModel, webSearch } = input, baseUrl = kind === 'native-api' ? ANTHROPIC_API : input.baseUrl?.replace(/\/+$/, ''), key = input.key?.trim();
  if (kind === 'native-api' && input.keyFrom !== undefined) {
    // The same key reference as an account already on the official endpoint: the command is copied, never the key.
    const from = Object.hasOwn(accounts, input.keyFrom) ? accounts[input.keyFrom] as Account : undefined;
    if (!from || (from.kind !== 'api' && from.kind !== 'native-api') || from.baseUrl !== ANTHROPIC_API) throw new AccountError('invalid', words.accountRelayIncomplete);
    writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: { kind, label, protocol: 'anthropic-messages', baseUrl, apiKeyCommand: [...from.apiKeyCommand] } } }, words);
    return words.accountAddedNative(name);
  }
  if (kind === 'api' && ((agent !== 'claude' && agent !== 'codex' && agent !== 'pi') || !baseUrl)) throw new AccountError('invalid', words.accountRelayIncomplete);
  // pi takes only dispatched work, through the Agent catalog, and runs the one model it is given.
  if (kind === 'api' && agent === 'pi' && raw.agentCatalogVersion !== 1) throw new AccountError('invalid', words.accountPiNeedsCatalog);
  if (kind === 'api' && (!smallModel?.trim() || smallModel.trim() === '@default')) throw new AccountError('invalid', agent === 'pi' ? words.accountPiModel : words.accountRelayModel);
  if (kind === 'api' && agent === 'pi' && webSearch !== undefined) throw new AccountError('invalid', words.accountRelayIncomplete);
  if (!key || key.length > 1000 || /[\s\p{Cc}]/u.test(key)) throw new AccountError('invalid', words.accountKeyInvalid);
  const keyFile = join(heyaHome, `${isWindows ? WINDOWS_INIT_KEY_FILE : API_KEY_FILE}-${randomBytes(6).toString('hex')}`);
  const apiKeyCommand = keyCommand(keyFile);
  if (isWindows) privateFiles.write(keyFile, `${key}\n`);
  else writeFileSync(keyFile, `${key}\n`, { mode: 0o600, flag: 'wx' });
  // The account model seeds the Agent catalog entry.
  const entry = kind === 'native-api' ? { kind, label, protocol: 'anthropic-messages', baseUrl, apiKeyCommand }
    : { kind, label, agent, baseUrl, apiKeyCommand, smallModel: smallModel?.trim(), ...(webSearch === undefined ? {} : { webSearch }) };
  try { writeRaw(heyaHome, { ...raw, accounts: { ...accounts, [name]: entry } }, words); }
  catch (error) { rmSync(keyFile, { force: true }); throw error; }
  return kind === 'native-api' ? words.accountAddedNative(name) : words.accountAddedApi(name);
}

// What an account is called on Heya and in `heya account list`: one line, at most 40 characters.
export function checkLabel(text: string, words: Say = MODEL): string {
  const label = text.trim();
  if (!label || [...label].length > 40 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(label)) throw new AccountError('invalid', words.accountLabelInvalid);
  return label;
}
// A kind's own name, numbered past the ones taken (ChatGPT 订阅, ChatGPT 订阅 2, …), so two never look alike.
function freeLabel(accounts: Record<string, Record<string, unknown>>, base: string): string {
  const taken = new Set(Object.values(accounts).map(item => item.label));
  for (let n = 1; ; n++) if (!taken.has(n === 1 ? base : `${base} ${n}`)) return n === 1 ? base : `${base} ${n}`;
}
export function renameAccount(heyaHome: string, name: string, label: string, words: Say = MODEL): string {
  const raw = readRaw(heyaHome, words), found = account(raw, name, words), next = checkLabel(label, words);
  writeRaw(heyaHome, { ...raw, accounts: { ...raw.accounts, [name]: { ...found, label: next } } }, words);
  return words.accountRenamed(name, next);
}

export function setAccountDisabled(heyaHome: string, name: string, disabled: boolean, words: Say = MODEL): string {
  const raw = readRaw(heyaHome, words); account(raw, name, words);
  if (raw.agentCatalogVersion !== 1) throw new AccountError('config', words.accountCatalogRequired);
  const store = new Store(join(heyaHome, 'heya.db'));
  try {
    initializeTeam(store, readConfig(heyaHome), Date.now());
    const current = readConfig(heyaHome);
    if (disabled && current.agent?.account === name) throw new AccountError('config', words.accountChatInUse);
    for (const target of users(raw, name)) setPause(store, `account:${target}`, disabled, Date.now());
    syncTeam(store);
  } finally { store.close(); }
  return disabled ? words.accountDisabled(name) : words.accountEnabled(name);
}

export function removeAccount(heyaHome: string, name: string, words: Say = MODEL): string {
  const raw = readRaw(heyaHome, words);
  const catalog = raw.agentCatalogVersion === 1 ? raw.agents as Catalog : undefined;
  const connector = connectors.find(c => connectorAccounts(catalog, c).some(([id]) => id === name));
  if (!Object.hasOwn(raw.accounts ?? {}, name) && catalog && connector) {
    const store = new Store(join(heyaHome, 'heya.db'));
    try {
      const refs = sourceReferences(store, catalog, new Set([`${connector.id}/${name}`]));
      if (refs.length) throw new AccountError('in-use', words.accountInUse(name, refs, refs.includes('main')));
      delete catalog[connector.id].accounts[name];
      writeRaw(heyaHome, raw, words);
      return words.accountRemoved(name);
    } finally { store.close(); }
  }
  const found = account(raw, name, words);
  let seats = users(raw, name), main = raw.agent?.account === name;
  if (raw.agentCatalogVersion === 1) {
    const store = new Store(join(heyaHome, 'heya.db'));
    try { seats = accountReferences(store, raw.agents as Catalog, name); main = seats.includes('main'); }
    finally { store.close(); }
  }
  if (seats.length || main) throw new AccountError('in-use', words.accountInUse(name, seats, main));
  const { [name]: _, ...left } = raw.accounts!;
  const cleanup = isWindows ? windowsAccountFiles(heyaHome, found, Object.values(left)) : undefined;
  writeRaw(heyaHome, { ...raw, accounts: left }, words);
  if (cleanup) {
    if (cleanup.codexParent) rmSync(cleanup.codexParent, { recursive: true, force: true });
    if (cleanup.key) rmSync(cleanup.key, { force: true });
  } else {
    if (found.kind === 'chatgpt' && !isLocalCodex(found) && found.home === ownCodexHome(heyaHome, name)) rmSync(ownHome(heyaHome, name), { recursive: true, force: true });
    // Native accounts can share the official account's key through --key-from.
    if (found.kind === 'api' || found.kind === 'native-api') {
      const argv = found.apiKeyCommand;
      const file = argv[0] === '/bin/cat' && ownKey(heyaHome, argv[1]) ? argv[1] : undefined;
      if (file && !Object.values(left).some(other => Array.isArray(other.apiKeyCommand) && other.apiKeyCommand[1] === file)) rmSync(file, { force: true });
    }
  }
  return words.accountRemoved(name);
}

// A seat's account: which sign-in it runs as; none is the Mac's own.
export function useAccount(heyaHome: string, seat: string, name: string): string {
  const raw = readRaw(heyaHome), current = raw.seats?.[seat];
  if (!current || !Object.hasOwn(raw.seats!, seat)) throw new AccountError('not-found', `没有叫 ${seat} 的座位`);
  const target = name === 'none' ? undefined : account(raw, name);
  if (target && accountAgent(target) !== current.adapter) throw new AccountError('kind', `${name} 给 ${({ claude: 'Claude Code', codex: 'Codex', aiw: 'pi', 'native-api': NATIVE_LABEL } as const)[accountAgent(target)]} 用，${seat} 不是`);
  const { account: _, ...rest } = current;
  writeRaw(heyaHome, { ...raw, seats: { ...raw.seats, [seat]: target ? { ...rest, account: name } : rest } });
  return target ? `${seat} 改用 ${name}` : `${seat} 改回用这台的登录`;
}

// What Heya's AI 账号 page shows. signedIn: whether a Codex sign-in is there (its auth
// file, never read); null where heya cannot tell (Claude's is in the keychain, a relay has a key).
export type AccountView = { name: string; kind: Account['kind']; label: string; disabled: boolean; agent?: 'claude' | 'codex' | 'pi'; baseUrl?: string; webSearch?: boolean;
  signedIn: boolean | null; local?: boolean; seats: { name: string; label: string }[]; main: boolean };
export function accountsView(heyaHome: string, words: Say = MODEL): { configured: boolean; accounts: AccountView[]; claudeTaken: boolean } {
  const raw = readRaw(heyaHome, words), accounts = raw.accounts ?? {};
  const db = new Store(join(heyaHome, 'heya.db'));
  const active = raw.agentCatalogVersion === 1;
  try {
    const pauses = new Set(db.db.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
    const views = Object.entries(accounts).map(([name, item]) => {
      const found = item as Account;
      // Membership is not use: show the exact blockers removeAccount checks.
      const references = active ? accountReferences(db, raw.agents as Catalog, name) : users(raw, name);
      const home = found.kind === 'chatgpt' ? found.home ?? process.env.CODEX_HOME ?? join(homedir(), '.codex') : undefined;
      return { name, kind: found.kind, label: found.label, disabled: active ? users(raw, name).some(id => pauses.has(`account:${id}`) || pauses.has(`agent:${id.split('/')[0]}`)) : found.disabled === true,
        ...(found.kind === 'api' ? { agent: found.agent, baseUrl: found.baseUrl, ...(found.webSearch === undefined ? {} : { webSearch: found.webSearch }) } : {}),
        ...(isLocalCodex(found) ? { local: true } : {}),
        signedIn: home ? existsSync(join(home, 'auth.json')) : null,
        seats: references.filter(ref => !active || ref !== 'main').map(seat => ({ name: seat, label: String(raw.seats?.[seat]?.label ?? seat) })),
        main: active ? references.includes('main') : raw.agent?.account === name || (typeof raw.agent?.seat === 'string' && raw.seats?.[raw.agent.seat]?.account === name) };
    });
    return { configured: raw.accounts !== undefined, accounts: views, claudeTaken: views.some(view => view.kind === 'claude') };
  } finally { db.close(); }
}

function flags(args: string[], allowed: string[]): Map<string, string> | undefined {
  const map = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (['--key-stdin', '--key-dialog', '--local'].includes(flag) && allowed.includes(flag)) { if (map.has(flag)) return undefined; map.set(flag, ''); continue; }
    if (!allowed.includes(flag) || args[i + 1] === undefined || map.has(flag)) return undefined;
    map.set(flag, args[++i]!);
  }
  return map;
}

export function accountCli(heyaHome: string, args: string[], io: AccountIo): number {
  const [sub, name, ...rest] = args;
  const fail = (text: string) => { io.err(`account: ${text}`); return 1; };
  const done = (text: string) => { io.out(`${text}。改好了，heya 重启后生效：heya daemon restart --if-idle`); return 0; };
  try {
    if (sub === 'list' && name === undefined) {
      const { accounts } = accountsView(heyaHome);
      if (!accounts.length) io.out('还没有账号：会话用这台 Mac 上 Claude Code、Codex 自己的登录');
      for (const item of accounts) {
        const where = item.kind === 'api' ? `，${item.agent === 'claude' ? 'Claude Code' : 'Codex'} 经 ${item.baseUrl}` : item.signedIn === false ? '，还没登录' : '';
        io.out(`${item.name}  ${item.label}（${KINDS[item.kind]}${where}）${item.disabled ? '  已停用' : ''}${item.seats.length ? `  用在：${item.seats.map(seat => seat.name).join('、')}` : ''}${item.main ? '  主会话' : ''}`);
      }
      return 0;
    }
    if (sub === 'add' && name !== undefined) {
      const [kind, ...more] = rest;
      const options = flags(more, kind === 'api' ? ['--label', '--agent', '--base-url', '--small-model', '--key-stdin', '--key-dialog']
        : kind === 'native-api' ? ['--label', '--key-stdin', '--key-dialog', '--key-from']
        : kind === 'xhz-pool' ? ['--label', '--base-url'] : ['--label', '--local']);
      if (!options || (kind === 'api' && options.has('--key-stdin') === options.has('--key-dialog'))
        || (kind === 'native-api' && ['--key-stdin', '--key-dialog', '--key-from'].filter(flag => options.has(flag)).length !== 1)) return fail(USAGE);
      if (options.has('--key-stdin') && io.agent) return fail(KEY_NOT_THROUGH_AI);
      const label = options.get('--label'), agent = options.get('--agent'), baseUrl = options.get('--base-url'), smallModel = options.get('--small-model'), keyFrom = options.get('--key-from');
      let key: string | undefined;
      if (kind === 'api') {
        // Everything else checked before the person is asked for the key.
        if (!ACCOUNT_NAME.test(name) || Object.hasOwn(readRaw(heyaHome).accounts ?? {}, name)) return fail(`${name}：名字只用小写字母、数字和连字符，最多 32 个字，也不能和已有的重名`);
        if ((agent !== 'claude' && agent !== 'codex' && agent !== 'pi') || !baseUrl || !/^https?:\/\/[^\s@/?#]+(?:\/[^\s?#]*)?$/.test(baseUrl)) return fail('中转站要写 --agent claude|codex|pi 和它的地址（http(s)://…，不带账号和参数）');
        if (!smallModel?.trim() || smallModel.trim() === '@default') return fail('--small-model <模型>：' + (agent === 'pi' ? say().accountPiModel : say().accountRelayModel));
        key = options.has('--key-dialog') ? io.askKey?.(`给「${label ?? name}」（${baseUrl}）填 API 密钥。输入不会显示，只存在这台 Mac 上。`) : io.stdin();
        if (key === undefined) return fail('没有填密钥，没加');
      }
      if (kind === 'native-api' && keyFrom === undefined) {
        if (!ACCOUNT_NAME.test(name) || Object.hasOwn(readRaw(heyaHome).accounts ?? {}, name)) return fail(`${name}：名字只用小写字母、数字和连字符，最多 32 个字，也不能和已有的重名`);
        key = options.has('--key-dialog') ? io.askKey?.(`给「${label ?? name}」（${ANTHROPIC_API}）填 Anthropic 官方 API 密钥。输入不会显示，只存在这台 Mac 上。`) : io.stdin();
        if (key === undefined) return fail('没有填密钥，没加');
      }
      const text = addAccount(heyaHome, { name, kind: kind ?? '', ...(label ? { label } : {}), ...(agent ? { agent } : {}), ...(baseUrl ? { baseUrl } : {}),
        ...(smallModel ? { smallModel } : {}), ...(options.has('--local') ? { local: true } : {}), ...(key === undefined ? {} : { key }), ...(keyFrom ? { keyFrom } : {}) });
      if (kind === 'claude' && io.claudeSignedIn?.() === false) io.err('还没登录 Claude Code：先跑 claude auth login');
      return done(kind === 'chatgpt' ? `${text}，下一步登录：heya account login ${name}` : kind === 'api' ? `${text}，让座位用它：heya account use <座位> ${name}` : kind === 'native-api' ? `${text}，Heya 的 Agent 里多了「${NATIVE_LABEL}」，聊天和新任务都能选` : kind === 'xhz-pool' ? `${text}，Heya 的 Agent 里多了「${POOL_LABEL}」，聊天和新任务都能选` : text);
    }
    if (sub === 'rename') {
      if (name === undefined || rest.length !== 1) return fail(USAGE);
      io.out(`${renameAccount(heyaHome, name, rest[0]!)}（只是叫法，不用重启）`);
      return 0;
    }
    if (sub === 'use') return name !== undefined && rest.length === 1 ? done(useAccount(heyaHome, name, rest[0]!)) : fail(USAGE);
    if (!['login', 'logout', 'disable', 'enable', 'remove'].includes(sub ?? '') || name === undefined || rest.length) return fail(USAGE);
    if (sub === 'disable' || sub === 'enable') return done(setAccountDisabled(heyaHome, name, sub === 'disable'));
    if (sub === 'remove') return done(removeAccount(heyaHome, name));
    const found = account(readRaw(heyaHome), name);
    if (found.kind === 'api' || found.kind === 'native-api') return fail(`${name} 是${KINDS[found.kind]}，用密钥，不用登录`);
    if (found.kind === 'claude') {
      if (sub === 'logout') return fail('Claude 账号是这台 Claude Code 自己的登录，登出请在终端里用 claude 自己的命令');
      return io.run(['claude', 'auth', 'login'], {}) === 0 ? 0 : fail('Claude 登录没有完成');
    }
    if (isLocalCodex(found) && sub === 'logout') return fail('这是本机 Codex 自己的登录，登出请在终端里用 codex logout');
    if (found.home) mkdirSync(found.home, { recursive: true, mode: 0o700 });
    if (io.run(['codex', sub!], accountEnv(found)) !== 0) return fail(`${name} ${sub === 'login' ? '登录' : '登出'}没有完成`);
    io.out(sub === 'login' ? `${name} 登录好了` : `${name} 已登出`);
    return 0;
  } catch (error) {
    if (error instanceof AccountError) return fail(error.message);
    throw error;
  }
}
