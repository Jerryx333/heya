import { initializeAgentChoices } from '../src/agents/initialize.ts';
// Heya's AI 账号 page: GET/POST/DELETE /api/accounts on AccountsApi.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountsApi, accountsRoute, type AccountsDeps, type LoginRun } from '../src/channels/app/accounts.ts';
import { starterConfig } from '../src/setup/init.ts';
import { DispatchInstallError } from '../src/seats/runtime.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { localCliDetector } from '../src/setup/local-cli.ts';
import { readConfig } from '../src/config/index.ts';
import { pickOf, prepareCatalog } from './catalog-fixture.ts';
import type { Catalog } from '../src/agents/types.ts';

const KEY = 'sk-app-accounts-test-0123456789';
const seat = (adapter: string, extra: Record<string, unknown> = {}) => ({ adapter, label: `${adapter} 座位`, private: true, cost: 'paid', ...extra });

function fixture(t: TestContext, accounts?: Record<string, unknown>, install?: AccountsDeps['install'], installed?: () => void) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-app-accounts-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 },
    seats: { cc: seat('claude'), cx: seat('codex') }, seatRoles: { write: [], review: [], draft: [] },
    agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' }, ...(accounts ? { accounts } : {}) }));
  const logs: string[] = [];
  let changed = 0, code = 0, signIn = true;
  const logins: Record<string, string>[] = [];
  const login: LoginRun = async env => {
    logins.push(env);
    if (signIn) writeFileSync(join(env.CODEX_HOME!, 'auth.json'), '{}');
    return code;
  };
  const detect = localCliDetector(async () => ({ code: 127, stdout: '' }));
  const api = new AccountsApi({ detect, heyaHome: home, repoRoot: join(home, 'no-engine', 'heya'), changed: () => { changed++; }, restarting: () => changed > 0, log: line => logs.push(line), now: () => 1000, login, ...(install ? { install } : {}), ...(installed ? { installed } : {}) });
  const call = async (method: string, pathname: string, body?: Record<string, unknown>) => {
    let status = 0, value: unknown;
    const response = { json(s: number, v: unknown) { status = s; value = v; }, error(s: number, error: string) { status = s; value = { error }; } } as AppResponse;
    const request = { method, pathname, path: pathname, query: new URLSearchParams(), headers: {}, body: Buffer.from(body ? JSON.stringify(body) : '') } as AppRequest;
    await api.handle(request, body ?? {}, response);
    return { status, value: value as Record<string, unknown> };
  };
  return { home, api, call, logs, logins, changed: () => changed, fail: (next: number, signed = false) => { code = next; signIn = signed; } };
}

test('the routes: the list and adding at /api/accounts, an account\'s own below it', () => {
  assert.equal(accountsRoute('GET', '/api/accounts'), true);
  assert.equal(accountsRoute('POST', '/api/accounts'), true);
  assert.equal(accountsRoute('POST', '/api/accounts/chatgpt-2/login'), true);
  assert.equal(accountsRoute('DELETE', '/api/accounts/chatgpt-2'), true);
  assert.equal(accountsRoute('GET', '/api/accounts/chatgpt-2'), false);
  assert.equal(accountsRoute('POST', '/api/accounts/Bad/login'), false);
});

test('a Mac without accounts: none listed, and nothing changes until one is added', async t => {
  const f = fixture(t);
  const list = await f.call('GET', '/api/accounts');
  assert.equal(list.status, 200);
  assert.deepEqual(list.value, { configured: false, accounts: [], claudeTaken: false, login: null, restarting: false, local: await localCliDetector(async () => ({ code: 127, stdout: '' }))(f.home),
    dispatch: { needed: false, ready: false, state: 'idle', done: 0, total: 0 } });
  assert.equal(f.changed(), 0);
});

test('a ChatGPT account comes only once codex signed in; a sign-in that fails leaves nothing', async t => {
  const f = fixture(t, {});
  f.fail(1);
  const started = await f.call('POST', '/api/accounts', { kind: 'chatgpt', label: '工作' });
  assert.deepEqual(started, { status: 202, value: { name: 'chatgpt' } });
  await f.api.pending;
  assert.equal(f.logins[0]!.CODEX_HOME, join(f.home, 'accounts', 'chatgpt', 'codex'));
  assert.equal(existsSync(join(f.home, 'accounts', 'chatgpt')), false);
  assert.equal(Object.keys(readConfig(f.home).accounts!).length, 0);
  assert.equal(((await f.call('GET', '/api/accounts')).value.login as { state: string }).state, 'failed');
  assert.equal(f.changed(), 0);
  f.fail(0, true);
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'chatgpt', label: '工作' })).status, 202);
  await f.api.pending;
  const list = (await f.call('GET', '/api/accounts')).value;
  assert.deepEqual((list.accounts as unknown[])[0], { name: 'chatgpt', kind: 'chatgpt', label: '工作', disabled: false, signedIn: true, seats: [], main: false });
  assert.equal(f.changed(), 1);
  assert.equal(list.restarting, true);
  // Signing in again: the same home, no new account.
  assert.equal((await f.call('POST', '/api/accounts/chatgpt/login')).status, 202);
  await f.api.pending;
  assert.equal(f.logins.at(-1)!.CODEX_HOME, join(f.home, 'accounts', 'chatgpt', 'codex'));
  assert.equal(Object.keys(readConfig(f.home).accounts!).length, 1);
});

test('one sign-in at a time; one Claude; a relay\'s key into its file, never sent back or logged', async t => {
  const f = fixture(t, {});
  let finish!: (code: number) => void;
  (f.api as unknown as { deps: { login: LoginRun } }).deps.login = () => new Promise(resolve => { finish = resolve; });
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'chatgpt' })).status, 202);
  assert.deepEqual((await f.call('POST', '/api/accounts', { kind: 'chatgpt' })).value.error, 'busy');
  finish(1);
  await f.api.pending;
  // Claude only as this Mac's own sign-in (local: true, below); a bare Claude config is refused, nothing written.
  const bare = await f.call('POST', '/api/accounts', { kind: 'claude' });
  assert.deepEqual(bare, { status: 400, value: { error: 'claude-local-only', message: '先在终端登录 Claude Code，再到设置里加入' } });
  assert.equal(Object.values(readConfig(f.home).accounts ?? {}).some(account => account.kind === 'claude'), false);
  assert.deepEqual((await f.call('POST', '/api/accounts', { kind: 'claude', label: 'x' })).value.error, 'claude-local-only');
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://relay.example.com/', smallModel: 'gpt-test', key: 'sk a b' })).status, 400);
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'api', agent: 'codex', baseUrl: 'https://relay.example.com/', key: KEY, extra: 'x' })).status, 400);
  const relay = await f.call('POST', '/api/accounts', { kind: 'api', label: 'Kimi', agent: 'codex', baseUrl: 'https://relay.example.com/', smallModel: 'kimi-test', key: KEY });
  assert.deepEqual(relay.value.name, 'api');
  const account = readConfig(f.home).accounts!.api!;
  assert.equal(account.kind === 'api' && readFileSync(account.apiKeyCommand[1]!, 'utf8'), `${KEY}\n`);
  const list = JSON.stringify((await f.call('GET', '/api/accounts')).value);
  assert.ok(list.includes('"baseUrl":"https://relay.example.com"'));
  for (const text of [list, JSON.stringify(relay), f.logs.join('\n')]) assert.ok(!text.includes(KEY) && !text.includes('agent-api-key'));
});

test('stop, start, remove: the main seat\'s account stays, one in use is not removed, the rest go with what heya made', async t => {
  const f = fixture(t);
  // Stopping an account needs the Agent catalog, so this Mac is a switched one: the chat runs on
  // Claude Code's account `me`, and 改东西 goes to Codex on `work`, which is what keeps `work` in use.
  const accounts = { me: { kind: 'claude' as const, label: 'Claude' }, work: { kind: 'chatgpt' as const, label: '工作', home: '/x/work' } };
  const model = [{ id: '@default', label: '工具默认' }];
  const catalog: Catalog = {
    'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { me: { label: 'Claude', credential: 'me', cost: 'subscription', private: true, models: model } } },
    codex: { label: 'Codex', runner: 'codex', accounts: { work: { label: '工作', credential: 'work', cost: 'subscription', private: true, models: model } } },
  };
  prepareCatalog(f.home, { catalog, accounts, main: pickOf('claude-code', 'me', '@default'), configExtra: { app: { port: 18790 } },
    lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'work', '@default') }, backups: [] } } }).store.close();
  const list = (await f.call('GET', '/api/accounts')).value.accounts as { name: string; seats: unknown[]; main: boolean; signedIn: unknown }[];
  // Since #1235 the catalog view lists what actually blocks removal (docs/app-api.md): the chat shows as
  // `main`, 改东西 as `lane:change`; belonging to a tool alone is not use.
  assert.deepEqual(list.map(item => [item.name, item.seats, item.main, item.signedIn]), [['me', [], true, null], ['work', [{ name: 'lane:change', label: 'lane:change' }], false, false]]);
  const before = readFileSync(join(f.home, 'config.json'), 'utf8');
  assert.equal((await f.call('POST', '/api/accounts/me/disable')).status, 400);
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before);
  assert.equal((await f.call('POST', '/api/accounts/work/disable')).status, 200);
  assert.equal(((await f.call('GET', '/api/accounts')).value.accounts as { name: string; disabled: boolean }[]).find(row => row.name === 'work')!.disabled, true);
  assert.equal((await f.call('POST', '/api/accounts/work/enable')).status, 200);
  const removing = await f.call('DELETE', '/api/accounts/work');
  assert.deepEqual([removing.status, removing.value.error], [409, 'in-use']);
  assert.equal((await f.call('DELETE', '/api/accounts/nobody')).status, 404);
  assert.equal((await f.call('POST', '/api/accounts/me/login')).status, 400, 'Claude signs in at its own terminal');
  assert.equal(f.changed(), 0, 'pause changes take effect without restart');
});

test('signing in again uses its own home; local Codex requires terminal login', async t => {
  const f = fixture(t, { work: { kind: 'chatgpt', label: '工作', home: '/x/work' }, mine: { kind: 'chatgpt', label: '本机' } });
  let finish!: (code: number) => void;
  (f.api as unknown as { deps: { login: LoginRun } }).deps.login = env => { f.logins.push(env); return new Promise(resolve => { finish = resolve; }); };
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(f.home, 'default-codex');
  t.after(() => { if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before; });
  assert.equal((await f.call('POST', '/api/accounts/work/login')).status, 202);
  assert.equal(f.logins.at(-1)!.CODEX_HOME, '/x/work');
  assert.equal(f.api.signingIn(), true);
  const removing = await f.call('DELETE', '/api/accounts/work');
  assert.deepEqual([removing.status, removing.value.error], [409, 'busy']);
  finish(0);
  await f.api.pending;
  assert.equal(f.api.signingIn(), false);
  assert.deepEqual(await f.call('POST', '/api/accounts/mine/login'), { status: 400, value: { error: 'local-login', message: '这是本机 Codex 自己的登录，请在终端里用 codex login' } });
  assert.equal(f.logins.length, 1);
  assert.equal(existsSync(join(f.home, 'accounts', 'work')), false);
  assert.equal(existsSync(join(f.home, 'accounts', 'mine')), false);
});

test('the daemon stopping ends a sign-in, and one that would have added an account leaves nothing', async t => {
  const f = fixture(t, {});
  let aborted = false, finish!: (code: number) => void;
  (f.api as unknown as { deps: { login: LoginRun } }).deps.login = (env, _ms, signal) => {
    signal.addEventListener('abort', () => { aborted = true; writeFileSync(join(env.CODEX_HOME!, 'auth.json'), '{}'); finish(0); });
    return new Promise(resolve => { finish = resolve; });
  };
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'chatgpt' })).status, 202);
  assert.equal(existsSync(join(f.home, 'accounts', 'chatgpt', 'codex')), true);
  f.api.stop();
  await f.api.pending;
  assert.equal(aborted, true);
  assert.equal(f.api.signingIn(), false);
  assert.equal(Object.keys(readConfig(f.home).accounts!).length, 0, 'no account from a sign-in cut off');
  assert.equal(existsSync(join(f.home, 'accounts', 'chatgpt')), false);
  assert.equal(f.changed(), 0);
  // Nothing more once stopped: no new sign-in, no change; the list still reads.
  for (const [method, path, body] of [['POST', '/api/accounts', { kind: 'chatgpt' }], ['POST', '/api/accounts', { kind: 'claude' }], ['POST', '/api/accounts/x/login', undefined], ['POST', '/api/accounts/x/disable', undefined], ['POST', '/api/accounts/x/enable', undefined], ['DELETE', '/api/accounts/x', undefined]] as const) {
    const refused = await f.call(method, path, body);
    assert.deepEqual([refused.status, refused.value.error], [409, 'busy']);
  }
  assert.equal(f.api.signingIn(), false);
  assert.equal((await f.call('GET', '/api/accounts')).status, 200);
  assert.equal(existsSync(join(f.home, 'accounts', 'chatgpt')), false);
});

test('names: a second ChatGPT account is numbered, not alike; one can be renamed without a restart', async t => {
  const f = fixture(t, {});
  for (const label of [undefined, undefined, '工作号']) {
    assert.equal((await f.call('POST', '/api/accounts', { kind: 'chatgpt', ...(label ? { label } : {}) })).status, 202);
    await f.api.pending;
  }
  const labels = () => ((async () => ((await f.call('GET', '/api/accounts')).value.accounts as { name: string; label: string }[]).map(item => `${item.name}=${item.label}`))());
  assert.deepEqual(await labels(), ['chatgpt=ChatGPT 订阅', 'chatgpt-2=ChatGPT 订阅 2', 'chatgpt-3=工作号']);
  const changed = f.changed();
  assert.equal((await f.call('POST', '/api/accounts/chatgpt-2/rename', { label: '  个人号 ' })).status, 200);
  assert.equal(f.changed(), changed, 'a name needs no restart');
  for (const body of [{ label: '' }, { label: 'a\nb' }, { label: '工作\u2028号' }, { label: '工作\u2029号' }, { label: 'x'.repeat(41) }, { label: 'ok', extra: 1 }, {}]) {
    assert.equal((await f.call('POST', '/api/accounts/chatgpt-2/rename', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await f.call('POST', '/api/accounts/nobody/rename', { label: 'x' })).status, 404);
  assert.deepEqual(await labels(), ['chatgpt=ChatGPT 订阅', 'chatgpt-2=个人号', 'chatgpt-3=工作号']);
  // A ChatGPT name it cannot take: refused at once, no sign-in begun.
  const logins = f.logins.length;
  const refused = await f.call('POST', '/api/accounts', { kind: 'chatgpt', label: 'x'.repeat(41) });
  assert.deepEqual([refused.status, refused.value.error], [400, 'invalid']);
  assert.equal(f.logins.length, logins);
  assert.equal(f.api.signingIn(), false);
});

test('two seats from one Claude subscription ask for the dispatch component; installing it restarts heya (decisions #478/#479)', async t => {
  let finish!: () => void, fail!: (error: Error) => void, restarted = 0;
  const runs: number[] = [];
  const f = fixture(t, undefined, async deps => {
    runs.push(1);
    deps.progress?.(5, 10);
    await new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
  }, () => { restarted++; });
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(starterConfig({ agent: 'claude', home: f.home })));
  initializeAgentChoices(f.home, starterConfig({ agent: 'claude', home: f.home }));
  const before = await f.call('GET', '/api/accounts');
  assert.deepEqual(before.value.dispatch, { needed: true, ready: false, state: 'idle', done: 0, total: 0 });
  assert.deepEqual(await f.call('POST', '/api/dispatch/install'), { status: 202, value: {} });
  assert.deepEqual((await f.call('GET', '/api/accounts')).value.dispatch, { needed: true, ready: false, state: 'running', done: 5, total: 10 });
  assert.equal(f.api.signingIn(), true, 'heya waits for it before restarting');
  assert.equal((await f.call('POST', '/api/dispatch/install')).status, 409);
  // Changing an account meanwhile is not cut short by the download (codex-sol #490).
  assert.equal((await f.call('POST', '/api/accounts/main/disable')).status, 400);
  fail(new DispatchInstallError('offline', '下载派单组件失败，检查网络后重试'));
  await f.api.pending;
  assert.deepEqual((await f.call('GET', '/api/accounts')).value.dispatch, { needed: true, ready: false, state: 'failed', done: 5, total: 10, error: '下载派单组件失败，检查网络后重试' });
  assert.equal(f.changed(), 0);
  await f.call('POST', '/api/dispatch/install');
  finish();
  await f.api.pending;
  assert.equal(runs.length, 2, 'it can be tried again');
  assert.equal(f.changed(), 1);
  assert.equal(restarted, 1, 'the open main session starts again, with dispatch');
  assert.equal(accountsRoute('POST', '/api/dispatch/install'), true);
  assert.equal(accountsRoute('GET', '/api/dispatch/install'), false);
});

test('one seat asks for nothing', async t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(starterConfig({ agent: 'codex', home: f.home })));
  initializeAgentChoices(f.home, starterConfig({ agent: 'codex', home: f.home }));
  assert.equal(((await f.call('GET', '/api/accounts')).value.dispatch as { needed: boolean }).needed, false);
});

// The API uses the same fake runner as detection; no real CLI or login files.
test('local additions validate discovery, skip browser login, and reject duplicates', async t => {
  const f = fixture(t, {});
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(f.home, 'default-codex');
  t.after(() => { if (old === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = old; });
  const deps = (f.api as unknown as { deps: AccountsDeps }).deps;
  const set = (found: boolean, version: string, signed: boolean | null) => {
    deps.detect = localCliDetector(async (command, args) => {
      if (command === '/usr/bin/which') return { code: found ? 0 : 1, stdout: found ? '/fake/cli' : '' };
      if (args[0] === '--version') return { code: 0, stdout: version };
      return { code: signed ? 0 : 1, stdout: command === 'claude' ? JSON.stringify({ loggedIn: signed }) : signed === null ? 'unavailable' : signed ? 'Logged in using ChatGPT' : 'Not logged in' };
    });
  };
  for (const kind of ['chatgpt', 'claude']) {
    const count = Object.keys(readConfig(f.home).accounts!).length;
    for (const [found, version, signed, code] of [
      [false, '', null, 'cli-missing'], [true, '', true, 'version-unknown'],
      [true, '0.1.0', true, 'too-old'], [true, '9.0.0', false, 'signed-out'], [true, '9.0.0', null, 'signed-out'],
    ] as const) {
      set(found, version, signed);
      const reply = await f.call('POST', '/api/accounts', { kind, local: true });
      assert.deepEqual([reply.status, reply.value.error], [400, code]);
      assert.equal(Object.keys(readConfig(f.home).accounts!).length, count);
    }
    set(true, '9.0.0', true);
    assert.equal((await f.call('POST', '/api/accounts', { kind, local: true })).status, 200);
  }
  assert.equal(f.logins.length, 0);
  const account = readConfig(f.home).accounts!.chatgpt!;
  assert.equal(Object.hasOwn(account, 'home'), false);
  assert.equal(existsSync(join(f.home, 'accounts')), false);
  const list = (await f.call('GET', '/api/accounts')).value;
  // Only the two added here; this Mac's other CLIs (Antigravity, #1368) are listed but not added.
  assert.deepEqual((list.local as { kind: string; added: boolean }[]).filter(row => row.kind === 'chatgpt' || row.kind === 'claude').map(row => [row.kind, row.added]).sort(), [['chatgpt', true], ['claude', true]]);
  assert.equal((list.accounts as { local?: boolean }[])[0]!.local, true);
  assert.deepEqual(await f.call('POST', '/api/accounts', { kind: 'chatgpt', local: true }),
    { status: 409, value: { error: 'local-taken', message: '这台的 Codex 已经加过了' } });
  // One Claude a Mac: a second one, this Mac's sign-in again, is refused.
  const second = await f.call('POST', '/api/accounts', { kind: 'claude', local: true });
  assert.deepEqual([second.status, second.value.error], [409, 'claude-taken']);
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'api', local: true })).status, 400);
  assert.equal((await f.call('POST', '/api/accounts', { kind: 'chatgpt', local: 'true' })).status, 400);
});

test('API account requests preserve webSearch and reject invalid values', async t => {
  const f = fixture(t);
  const body = { kind: 'api', agent: 'codex', baseUrl: 'https://relay.example.com', smallModel: 'gpt-test', key: KEY, webSearch: false };
  const added = await f.call('POST', '/api/accounts', body);
  assert.equal(added.status, 200);
  const name = added.value.name as string;
  const account = readConfig(f.home).accounts![name];
  assert.equal(account.kind === 'api' && account.webSearch, false);
  const list = await f.call('GET', '/api/accounts');
  assert.equal((list.value.accounts as { name: string; webSearch?: boolean }[]).find(row => row.name === name)?.webSearch, false);
  for (const webSearch of ['false', 0, null]) assert.equal((await f.call('POST', '/api/accounts', { ...body, webSearch })).status, 400);
  assert.equal((await f.call('POST', '/api/accounts', { ...body, agent: 'claude' })).status, 400);
  assert.ok(!JSON.stringify([added, list, f.logs]).includes(KEY));
});

// re-review: an older Heya's Claude button sends { kind: 'claude' } with no `local`. It is taken as this Mac's
// sign-in, checked the same way: signed in → written; not (or not known) → 400 claude-local-only, nothing written.
test('an older Heya adding Claude without local: written only when Claude Code is signed in', async t => {
  for (const signed of [false, null, true] as const) {
    const f = fixture(t, {});
    (f.api as unknown as { deps: AccountsDeps }).deps.detect = localCliDetector(async (command, args) =>
      command === '/usr/bin/which' ? { code: 0, stdout: '/fake/cli' } : args[0] === '--version' ? { code: 0, stdout: '9.0.0' }
      : { code: signed ? 0 : 1, stdout: command === 'claude' ? JSON.stringify({ loggedIn: signed }) : 'Not logged in' });
    const reply = await f.call('POST', '/api/accounts', { kind: 'claude' });
    const claude = Object.values(readConfig(f.home).accounts ?? {}).filter(account => account.kind === 'claude');
    if (signed) assert.deepEqual([reply.status, claude.length], [200, 1]);
    else assert.deepEqual([reply.status, reply.value.error, reply.value.message, claude.length], [400, 'claude-local-only', '先在终端登录 Claude Code，再到设置里加入', 0]);
  }
  const f = fixture(t, {});
  assert.deepEqual((await f.call('POST', '/api/accounts', { kind: 'claude', local: false })).value.error, 'claude-local-only');
});

// re-review: adding Claude asks only Claude Code (not Codex), within a budget (20 s; Heya waits 30): past it the
// sign-in is not known — 400, nothing written — and the probe's answer, cached, serves the next try.
test('adding Claude asks only Claude Code, and gives up past its budget without writing', async t => {
  for (const body of [{ kind: 'claude' }, { kind: 'claude', local: true }]) {
    const f = fixture(t, {});
    const deps = (f.api as unknown as { deps: AccountsDeps }).deps;
    const asked: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    deps.detectBudgetMs = 30;
    deps.detect = localCliDetector(async (command, args) => {
      asked.push(command === '/usr/bin/which' ? `which ${args[0]}` : command);
      if (command === '/usr/bin/which') return { code: 0, stdout: '/fake/cli' };
      if (args[0] === '--version') return { code: 0, stdout: '9.0.0' };
      await held; // Claude Code takes its time to say
      return { code: 0, stdout: JSON.stringify({ loggedIn: true }) };
    });
    const late = await f.call('POST', '/api/accounts', body);
    assert.deepEqual([late.status, late.value.error], [400, 'local' in body ? 'signed-out' : 'claude-local-only']);
    assert.equal(Object.values(readConfig(f.home).accounts ?? {}).some(account => account.kind === 'claude'), false, 'nothing written');
    assert.ok(asked.every(line => !line.includes('codex')), `only Claude Code asked: ${asked}`);
    release();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await f.call('POST', '/api/accounts', body)).status, 200, 'the answer, cached, serves the next try');
  }
});

test('HTTP rejects missing or blank models on all new API accounts and still reads existing model-less accounts', async t => {
  const f = fixture(t, { old: { kind: 'api', agent: 'codex', label: 'Old relay', baseUrl: 'https://old.example.test',
    apiKeyCommand: ['/bin/cat', '/example/old-key'] } });
  const file = join(f.home, 'config.json'), before = readFileSync(file, 'utf8');
  for (const agent of ['claude', 'codex', 'pi']) for (const fields of [{}, { smallModel: '  ' }]) {
    const result = await f.call('POST', '/api/accounts', { kind: 'api', agent, baseUrl: 'https://example.test', key: KEY, ...fields });
    assert.equal(result.status, 400);
    assert.equal(result.value.error, 'invalid');
    assert.match(String(result.value.message), /模型/);
    assert.ok(!JSON.stringify(result).includes(KEY));
  }
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(f.changed(), 0);
  assert.ok(!f.logs.join('\n').includes(KEY));
  const old = readConfig(f.home).accounts?.old;
  assert.equal(old?.kind, 'api');
  assert.equal(old?.kind === 'api' && old.smallModel, undefined);
  assert.equal((await f.call('GET', '/api/accounts')).status, 200);
});
