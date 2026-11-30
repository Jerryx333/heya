import { randomBytes } from 'node:crypto';
import { claudeStartArgv, codexStartArgv } from '../src/agent/hc.ts';
import { HerdrError } from '../src/agent/herdr.ts';
import { windowsHcEnv } from '../src/platform/windows-hc.ts';
import { isWindows } from '../src/platform/os.ts';
import { accountsView } from '../src/setup/account.ts';
// Accounts: who a seat's sessions run as, and `heya account` that keeps them.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, type AgentConfig, type SeatTable } from '../src/config/index.ts';
import { accountApi, validateApi, validateAccounts, accountOffSeats, within, type AccountTable } from '../src/config/accounts.ts';
import type { StartClaudeOptions, StartCodexOptions } from '../src/agent/herdr.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { accountCli } from '../src/setup/account.ts';
import { switchTaskSeat } from '../src/agent/tasks.ts';
import { Store } from '../src/store/index.ts';
import { pickOf, prepareCatalog } from './catalog-fixture.ts';
import type { Catalog } from '../src/agents/types.ts';

const KEY = 'sk-account-test-key-0123456789';

function tempDir(t: TestContext, name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const seat = (adapter: string, extra: Record<string, unknown> = {}) => ({ adapter, label: adapter, private: true, cost: 'paid', ...extra });
function base(extra: Record<string, unknown> = {}) {
  return { model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 },
    seats: { cc: seat('claude'), cx: seat('codex'), aw: seat('aiw', { private: false }) },
    seatRoles: { write: [], review: [], draft: [] }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' }, ...extra };
}
function write(t: TestContext, value: Record<string, unknown>) {
  const home = tempDir(t, 'heya-accounts-');
  writeFileSync(join(home, 'config.json'), JSON.stringify(value));
  return home;
}

test('a config without accounts reads as before: no accounts, no seat names one', t => {
  const config = readConfig(write(t, base()));
  assert.equal(config.accounts, undefined);
  assert.ok(Object.values(config.seats!).every(item => item.account === undefined));
  assert.equal(config.agent?.account, undefined);
  assert.equal(config.agent?.api, undefined);
});

test('accounts: one Claude at most, a sign-in each, a seat only on an account of its agent', t => {
  const accounts = { work: { kind: 'chatgpt', label: '工作', home: '/x/work' }, home: { kind: 'chatgpt', label: '个人', home: '/x/home' }, me: { kind: 'claude', label: 'Claude' } };
  const config = readConfig(write(t, base({ accounts, seats: { cc: seat('claude', { account: 'me' }), cx: seat('codex', { account: 'work' }), cy: seat('codex', { account: 'home' }) },
    seatRoles: { write: ['cx', 'cy'], review: [], draft: [] } })));
  assert.equal(config.seats?.cx?.account, 'work');
  assert.equal(config.accounts?.home?.kind, 'chatgpt');
  for (const [value, why] of [
    [base({ accounts: { a: { kind: 'claude', label: 'a' }, b: { kind: 'claude', label: 'b' } } }), /one claude account/],
    [base({ accounts: { a: { kind: 'claude', label: '工作\u2028号' } } }), /one nonempty line/],
    [base({ accounts: { a: { kind: 'chatgpt', label: 'a', home: '/x' }, b: { kind: 'chatgpt', label: 'b', home: '/x' } } }), /must differ/],
    [base({ accounts: { a: { kind: 'chatgpt', label: 'a' }, b: { kind: 'chatgpt', label: 'b' } } }), /must differ/],
    [base({ accounts: { a: { kind: 'chatgpt', label: 'a', home: 'relative' } } }), /absolute/],
    [base({ accounts: { a: { kind: 'chatgpt', label: 'a', token: 'x' } } }), /unknown field/],
    [base({ accounts, seats: { cc: seat('claude', { account: 'work' }) } }), /seats.account/],
    [base({ accounts, seats: { cc: seat('claude'), aw: seat('aiw', { private: false, account: 'work' }) } }), /seats.account/],
    [base({ accounts, seats: { cc: seat('claude', { account: 'nobody' }) } }), /seats.account/],
    [base({ accounts: { me: { kind: 'claude', label: 'c', disabled: true } }, seats: { cc: seat('claude', { account: 'me' }) } }), /must not be disabled/],
    [base({ accounts, agent: { seat: 'cc', account: 'me', runtime: 'hc', hcBin: '/fake/herdr-core' } }), /requires no seats/],
  ] as const) assert.throws(() => readConfig(write(t, value as Record<string, unknown>)), why);
});

test('a relay account on a seat takes herdr-core; a stopped account takes its seats off', t => {
  const relay = { kind: 'api', label: '中转站', agent: 'codex', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] };
  const value = base({ accounts: { relay }, seats: { cc: seat('claude'), cx: seat('codex', { account: 'relay' }) } });
  assert.equal(readConfig(write(t, value)).seats?.cx?.account, 'relay');
  assert.throws(() => readConfig(write(t, { ...value, agent: { seat: 'cc' } })), /agent\.runtime 必须写 "hc"/);
  const seats = { cx: { account: 'relay' }, cy: { account: 'other' }, cz: {} } as unknown as SeatTable;
  assert.deepEqual([...accountOffSeats(seats, { relay: { ...relay, disabled: true }, other: { kind: 'chatgpt', label: 'o' } } as AccountTable)], ['cx']);
});

function sessions(t: TestContext, seats: SeatTable, accounts: AccountTable, home = tempDir(t, 'heya-accounts-session-')) {
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const starts: (StartClaudeOptions | StartCodexOptions)[] = [], envs: Record<string, string>[] = [];
  let agent: { pane_id: string; agent_status: string } | undefined;
  let taskSeat = 'cx', startError: HerdrError | undefined;
  const logs: string[] = [];
  const config: AgentConfig = { seat: 'cc', kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
    rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
  writeFileSync(join(home, 'user-settings.json'), '{}');
  const ready = (options: { paneId: string }) => { agent = { pane_id: options.paneId, agent_status: 'idle' }; return { status: 'ready' as const, agent: agent as never }; };
  const manager = new AgentSessionManager({ home, store, config, seats, accounts, repoRoot: resolve(fileURLToPath(new URL('..', import.meta.url))),
    approvalTtlMs: 3_600_000, userSettingsPath: join(home, 'user-settings.json'), now: () => 1000, log: line => logs.push(line), ingest: () => {}, notice: () => {}, context: () => ({}),
    task: () => ({ cwd: home, seat: taskSeat, kind: seats[taskSeat]!.adapter as 'claude' | 'codex', model: null, effort: null }),
    claudeToken: async () => 'oauth-token',
    herdr: {
      async createWorkspace(options) { envs.push(options.env ?? {}); return { paneId: `w${envs.length}:p1`, workspaceId: `w${envs.length}`, terminalId: `t${envs.length}` }; },
      async paneTerminal() { return 't1'; }, async closeWorkspace() { agent = undefined; },
      async startClaude(options) { starts.push(options); return ready(options); },
      async startCodex(options) { starts.push(options); if (startError) throw startError; return ready(options); },
      async getAgent() { return agent as never; }, async readAgent() { return ''; },
    } });
  return { manager, store, starts, envs, logs, failStart: (error: HerdrError) => { startError = error; }, task: (name: string) => { taskSeat = name; }, drop: () => { agent = undefined; } };
}

test('each seat\'s sessions run as its account: a Codex sign-in of its own, a relay, or the Mac\'s own', async t => {
  const seats = { cc: { ...seat('claude'), canMain: true, canLead: true }, cx: { ...seat('codex', { account: 'work' }), canMain: true, canLead: true },
    cy: { ...seat('codex', { account: 'home' }), canMain: true, canLead: true }, cz: { ...seat('codex'), canMain: true, canLead: true },
    cr: { ...seat('claude', { account: 'relay' }), canMain: true, canLead: true } } as SeatTable;
  const accounts: AccountTable = { work: { kind: 'chatgpt', label: '工作', home: '/x/work' }, home: { kind: 'chatgpt', label: '个人', home: '/x/home' },
    relay: { kind: 'api', label: '中转站', agent: 'claude', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] } };
  const f = sessions(t, seats, accounts);
  const homes: (string | undefined)[] = [];
  for (const [id, name] of [[1, 'cx'], [2, 'cy'], [3, 'cz']] as const) {
    f.task(name);
    assert.equal((await f.manager.ensure(`task:${id}`)).state, 'starting');
    homes.push(f.envs.at(-1)!.CODEX_HOME);
    assert.ok(!(f.starts.at(-1) as StartCodexOptions).config.some(value => value.startsWith('model_provider')));
  }
  assert.deepEqual(homes, ['/x/work', '/x/home', undefined]);
  // The main session on its seat without an account: the Mac's Claude sign-in and the owner's token.
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.envs.at(-1)!.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-token');
  assert.equal(JSON.parse(readFileSync((f.starts.at(-1) as StartClaudeOptions).settingsPath, 'utf8')).apiKeyHelper, undefined);
  // A Claude seat on a relay: its address and key command, never the Claude token.
  f.task('cr');
  assert.equal((await f.manager.ensure('task:4')).state, 'starting');
  const settings = JSON.parse(readFileSync((f.starts.at(-1) as StartClaudeOptions).settingsPath, 'utf8'));
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'https://relay.example.com');
  assert.equal(settings.apiKeyHelper, `'/bin/cat' '/x/key'`);
  assert.equal(f.envs.at(-1)!.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(f.envs.at(-1)!.CODEX_HOME, undefined);
});

function cli(t: TestContext, value: Record<string, unknown> = base()) {
  const home = write(t, value), out: string[] = [], err: string[] = [], runs: { argv: string[]; env: Record<string, string> }[] = [];
  let code = 0;
  const run = (args: string[], stdin = '') => accountCli(home, args, { out: line => out.push(line), err: line => err.push(line), stdin: () => stdin,
    run: (argv, env) => { runs.push({ argv, env }); return code; } });
  return { home, out, err, runs, run, fail: (next: number) => { code = next; }, raw: () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) };
}

test('heya account: a ChatGPT sign-in of its own under heya\'s home, one Claude, a seat put on it', t => {
  const f = cli(t);
  assert.equal(f.run(['add', 'work', 'chatgpt', '--label', '工作']), 0);
  const home = join(f.home, 'accounts', 'work', 'codex');
  assert.deepEqual(f.raw().accounts.work, { kind: 'chatgpt', label: '工作', home });
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.equal(statSync(join(f.home, 'accounts', 'work')).mode & 0o777, 0o700);
  assert.equal(f.run(['login', 'work']), 0);
  assert.deepEqual(f.runs.at(-1), { argv: ['codex', 'login'], env: { CODEX_HOME: home } });
  f.fail(1);
  assert.equal(f.run(['logout', 'work']), 1);
  f.fail(0);
  assert.equal(f.run(['add', 'me', 'claude']), 0);
  assert.equal(f.run(['add', 'me2', 'claude']), 1);
  assert.match(f.err.at(-1)!, /只能接一个 Claude 账号/);
  assert.equal(f.run(['login', 'me']), 0);
  assert.deepEqual(f.runs.at(-1), { argv: ['claude', 'auth', 'login'], env: {} });
  assert.equal(f.run(['use', 'cx', 'me']), 1, 'a Claude account on a Codex seat');
  assert.equal(f.run(['use', 'cx', 'work']), 0);
  assert.equal(readConfig(f.home).seats?.cx?.account, 'work');
  assert.equal(f.run(['use', 'aw', 'work']), 1, 'aiw seats keep their own sign-ins for now');
  // In use: neither removed nor, for the main seat's, stopped.
  assert.equal(f.run(['remove', 'work']), 1);
  assert.match(f.err.at(-1)!, /座位 cx/);
  assert.equal(f.run(['use', 'cc', 'me']), 0);
  const before = readFileSync(join(f.home, 'config.json'), 'utf8');
  // Stopping an account is kept with the Agent catalog. This config is still on the old seat
  // table, so stop and start are refused in words and nothing is written; the switched case is the next test.
  for (const args of [['disable', 'me'], ['disable', 'work'], ['enable', 'work']]) {
    assert.equal(f.run(args), 1, args.join(' '));
    assert.match(f.err.at(-1)!, /Agent 设置还没切换完，先让 heya 后台完成升级再改账号/);
  }
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before, 'a refused change is never written');
  assert.equal(accountsView(f.home).accounts.find(row => row.name === 'work')!.disabled, false);
  assert.equal(readConfig(f.home).accounts?.work?.disabled, undefined);
  assert.equal(f.run(['use', 'cx', 'none']), 0);
  assert.equal(f.run(['rename', 'work', '工作号']), 0);
  assert.equal(readConfig(f.home).accounts?.work?.label, '工作号');
  assert.equal(f.run(['rename', 'work']), 1);
  assert.equal(f.run(['rename', 'work', '']), 1);
  assert.equal(f.run(['remove', 'work']), 0);
  assert.equal(existsSync(join(f.home, 'accounts', 'work')), false);
  assert.equal(readConfig(f.home).accounts?.work, undefined);
  assert.match(f.out.join('\n'), /heya daemon restart --if-idle/);
});

test('heya account disable/enable on a switched Agent catalog: the chat\'s account is never stopped, another stops and starts', t => {
  const f = cli(t);
  const accounts = { me: { kind: 'claude' as const, label: 'Claude' }, work: { kind: 'chatgpt' as const, label: '工作', home: '/x/work' } };
  const models = [{ id: '@default', label: '工具默认' }];
  const catalog: Catalog = {
    'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { me: { label: 'Claude', credential: 'me', cost: 'subscription', private: true, models } } },
    codex: { label: 'Codex', runner: 'codex', accounts: { work: { label: '工作', credential: 'work', cost: 'subscription', private: true, models } } },
  };
  prepareCatalog(f.home, { catalog, accounts, main: pickOf('claude-code', 'me', '@default') }).store.close();
  const disabled = (name: string) => accountsView(f.home).accounts.find(row => row.name === name)!.disabled;
  const before = readFileSync(join(f.home, 'config.json'), 'utf8');
  // The account the chat runs on is never stopped.
  assert.equal(f.run(['disable', 'me']), 1);
  assert.equal(disabled('me'), false);
  assert.equal(f.run(['disable', 'work']), 0);
  assert.equal(disabled('work'), true);
  assert.equal(f.run(['enable', 'work']), 0);
  assert.equal(disabled('work'), false);
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before, 'a pause is kept beside the choices, not in config.json');
  assert.equal(readConfig(f.home).accounts?.work?.disabled, undefined);
});

test('heya account: a relay\'s key on stdin into a file only the owner reads, never printed, gone with it', t => {
  const f = cli(t);
  assert.equal(f.run(['add', 'relay', 'api', '--agent', 'codex', '--base-url', 'https://relay.example.com/v1/', '--small-model', 'mini'], KEY), 1, 'no --key-stdin');
  assert.equal(f.run(['add', 'relay', 'api', '--agent', 'codex', '--base-url', 'https://relay.example.com/v1/', '--small-model', 'gpt-test', '--key-stdin'], 'sk a b'), 1);
  assert.equal(f.run(['add', 'relay', 'api', '--agent', 'codex', '--base-url', 'relay.example.com', '--key-stdin'], KEY), 1, 'an address the config would not take');
  assert.deepEqual(readdirKeys(f.home), [], 'nothing left from a refused one');
  assert.equal(f.run(['add', 'relay', 'api', '--agent', 'codex', '--base-url', 'https://relay.example.com/v1/', '--small-model', 'gpt-test', '--key-stdin'], `${KEY}\n`), 0);
  const account = f.raw().accounts.relay;
  assert.equal(account.baseUrl, 'https://relay.example.com/v1');
  const keyFile = account.apiKeyCommand[1];
  assert.deepEqual(account.apiKeyCommand, ['/bin/cat', keyFile]);
  assert.equal(readFileSync(keyFile, 'utf8'), `${KEY}\n`);
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  assert.equal(f.run(['login', 'relay']), 1);
  assert.equal(f.run(['list']), 0);
  for (const text of [readFileSync(join(f.home, 'config.json'), 'utf8'), f.out.join('\n'), f.err.join('\n')]) assert.ok(!text.includes(KEY));
  assert.equal(f.run(['remove', 'relay']), 0);
  assert.equal(existsSync(keyFile), false);
});

test('account key plaintext stays in key files across Claude and Codex argv, environment, hooks and logs', async t => {
  const secret = `heya-plaintext-scan-${randomBytes(20).toString('hex')}`;
  const seats = { cc: { ...seat('claude', { account: 'relay-cc' }), canMain: true, canLead: true },
    cx: { ...seat('codex', { account: 'relay-cx' }), canMain: true, canLead: true } } as SeatTable;
  const f = cli(t, base({ agent: { seat: 'cc', runtime: 'hc', hcBin: isWindows ? 'C:\\tools\\hc.exe' : '/fake/hc' } }));
  for (const [name, kind] of [['relay-cc', 'claude'], ['relay-cx', 'codex']]) {
    assert.equal(f.run(['add', name!, 'api', '--agent', kind!, '--base-url', 'https://relay.example.com', '--small-model', 'relay-test', '--key-stdin'], secret), 0);
  }
  const accounts = readConfig(f.home).accounts!;
  const expected = Object.values(accounts).map(account => accountApi(account)!.apiKeyCommand.at(-1)!);
  const runtime = sessions(t, seats, accounts, f.home);
  assert.equal((await runtime.manager.ensure('main')).state, 'starting');
  runtime.task('cx');
  runtime.failStart(new HerdrError('terminal.run', 'agent_exited', secret));
  assert.equal((await runtime.manager.ensure('task:1')).state, 'exited');

  const claude = runtime.starts[0] as StartClaudeOptions;
  const codex = runtime.starts[1] as StartCodexOptions;
  const settings = JSON.parse(readFileSync(claude.settingsPath, 'utf8'));
  assert.ok(settings.apiKeyHelper && Object.keys(settings.hooks).length);
  assert.ok(codex.config.some(value => value.startsWith('model_providers.heya.auth.command=')));
  assert.ok(codex.config.some(value => value.startsWith('hooks.PreToolUse=')));
  const argv = [claudeStartArgv(claude), codexStartArgv(codex)];
  const envs = runtime.envs.map(env => windowsHcEnv({ HEYA_INHERITED_TEST_SECRET: secret }, env));
  assert.ok(runtime.logs.some(line => line.includes('agent_exited')));
  assert.ok(!JSON.stringify({ argv, envs, settings, logs: runtime.logs, out: f.out, err: f.err }).includes(secret));

  const hits: string[] = [];
  const scan = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (entry.isFile() && readFileSync(file).includes(secret)) hits.push(realpathSync(file));
    }
  };
  scan(f.home);
  assert.deepEqual(hits.sort(), expected.map(path => realpathSync(path)).sort());
});

const readdirKeys = (home: string) => readdirSync(home).filter(name => name.startsWith('agent-api-key'));

test('a Codex session begun under another account starts afresh on its seat\'s, one under it resumes', async t => {
  const seats = { cc: { ...seat('claude'), canMain: true, canLead: true }, cx: { ...seat('codex', { account: 'work' }), canMain: true, canLead: true },
    cz: { ...seat('codex'), canMain: true, canLead: true } } as SeatTable;
  const f = sessions(t, seats, { work: { kind: 'chatgpt', label: '工作', home: '/x/work' } });
  assert.equal((await f.manager.ensure('task:1')).state, 'starting');
  const row = f.store.currentAgentSession('task:1')!;
  const restart = async (path: string) => {
    f.store.updateAgentSessionIds(row.id, { sessionId: 'codex-session-id' });
    f.store.setAgentTranscript(row.id, path);
    f.drop();
    assert.equal((await f.manager.ensure('task:1')).state, 'starting');
    return (f.starts.at(-1) as StartCodexOptions).resumeSessionId;
  };
  assert.equal(await restart('/x/work/sessions/2026/11/07/rollout.jsonl'), 'codex-session-id');
  assert.equal(await restart('/Users/someone/.codex/sessions/2026/11/07/rollout.jsonl'), undefined);
  assert.equal(f.store.currentAgentSession('task:1')!.sessionId, null);
  // And back: a seat on the Mac's own sign-in does not resume one of the account's (codex-sol).
  f.task('cz');
  assert.equal((await f.manager.ensure('task:2')).state, 'starting');
  const own = f.store.currentAgentSession('task:2')!;
  f.store.updateAgentSessionIds(own.id, { sessionId: 'codex-session-2' });
  f.store.setAgentTranscript(own.id, '/x/work/sessions/2026/11/07/rollout.jsonl');
  f.drop();
  assert.equal((await f.manager.ensure('task:2')).state, 'starting');
  assert.equal((f.starts.at(-1) as StartCodexOptions).resumeSessionId, undefined);
});

test('two names for one Codex sign-in are one: a .., a link, or no home beside ~/.codex', t => {
  const dir = tempDir(t, 'heya-accounts-home-');
  symlinkSync(dir, `${dir}-link`);
  t.after(() => rmSync(`${dir}-link`, { force: true }));
  const pair = (a: unknown, b: unknown) => base({ accounts: { a: { kind: 'chatgpt', label: 'a', ...a as object }, b: { kind: 'chatgpt', label: 'b', ...b as object } } });
  for (const [a, b] of [[{ home: dir }, { home: `${dir}/../${basename(dir)}` }], [{ home: dir }, { home: `${dir}-link` }],
    [{ home: join(dir, 'not-yet', 'codex') }, { home: join(`${dir}-link`, 'not-yet', 'codex') }], [{}, { home: join(process.env.CODEX_HOME ?? join(homedir(), '.codex')) }]])
    assert.throws(() => readConfig(write(t, pair(a, b))), /must differ/);
  assert.equal(Object.keys(readConfig(write(t, pair({ home: join(dir, 'a') }, { home: join(dir, 'b') }))).accounts!).length, 2);
  // One inside another, or inside the Mac's own: a record's sign-in would be two (codex-sol).
  const own = process.env.CODEX_HOME ?? join(homedir(), '.codex');
  for (const [a, b] of [[{ home: dir }, { home: join(dir, 'work') }], [{}, { home: join(own, 'work') }], [{ home: join(dir, 'a') }, { home: join(own, 'b') }], [{ home: '/' }, { home: join(dir, 'work') }], [{ home: '/' }, {}]])
    assert.throws(() => readConfig(write(t, pair(a, b))), /must not be inside/);
});

test('a task on another Mac does not move to a seat on an account of this one; a move between accounts starts afresh', t => {
  const dbStore = new Store(join(tempDir(t, 'heya-account-switch-'), 'heya.db')); t.after(() => dbStore.close());
  const seats = { cx: { ...seat('codex', { account: 'work' }), canMain: true, canLead: true }, cy: { ...seat('codex', { account: 'home' }), canMain: true, canLead: true },
    cz: { ...seat('codex'), canMain: true, canLead: true },
    lq: { ...seat('claude'), model: 'q', canMain: true, canLead: true, endpoint: { sshHost: 'mac-b', remotePort: 11434, localPort: 11435 } } } as SeatTable;
  const writes: unknown[] = [];
  let task = { id: 1, status: 'running', seat: 'cz', kind: 'codex', model: null, effort: null, cwd: '/w', machine: 'mac-b' as string | null };
  const store = { db: dbStore.db, transaction: dbStore.transaction.bind(dbStore), agentTask: () => task, currentAgentSession: () => ({ id: 9, kind: 'codex', seat: task.seat, cwd: '/w' }),
    setAgentTaskOptions: (...args: unknown[]) => { writes.push(args); }, setAgentSessionOptions: (...args: unknown[]) => { writes.push(args); } } as never;
  assert.deepEqual(switchTaskSeat(store, 1, { seat: 'cx' }, seats), { error: 'machine-account' });
  // Nor to one behind this Mac's tunnel.
  assert.deepEqual(switchTaskSeat(store, 1, { seat: 'lq' }, seats), { error: 'machine-account' });
  assert.deepEqual(writes, []);
  task = { ...task, machine: null, seat: 'cx' };
  assert.equal((switchTaskSeat(store, 1, { seat: 'cy' }, seats) as { resume: boolean }).resume, false);
  task = { ...task, seat: 'cz' };
  assert.equal((switchTaskSeat(store, 1, { seat: 'cz', effort: 'high' }, seats) as { resume: boolean }).resume, true);
});

test('within: under a directory, not the directory itself nor a sibling that shares its name\'s start; the root holds all', () => {
  assert.equal(within('/', '/x/sessions/a.jsonl'), true);
  assert.equal(within('/x/work', '/x/work/sessions/a.jsonl'), true);
  assert.equal(within('/x/work', '/x/work'), false);
  assert.equal(within('/x/work', '/x/workshop/a.jsonl'), false);
});

test('webSearch survives account validation, extraction, App views and Codex session startup', async t => {
  const api = { baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', '/x/key'] };
  for (const webSearch of [undefined, true, false]) {
    const extra = webSearch === undefined ? {} : { webSearch };
    const input = { kind: 'api' as const, agent: 'codex' as const, label: '中转站', ...api, ...extra };
    const accounts = validateAccounts({ relay: input })!;
    assert.deepEqual(accounts.relay, input);
    assert.deepEqual(accountApi(accounts.relay), { ...api, ...extra });
    const home = write(t, base({ accounts }));
    const view = accountsView(home).accounts.find(row => row.name === 'relay')!;
    assert.equal(view.webSearch, webSearch);
    assert.equal(Object.hasOwn(view, 'webSearch'), webSearch !== undefined);
    const f = sessions(t, { cc: { ...seat('claude'), canMain: true, canLead: true }, cx: { ...seat('codex', { account: 'relay' }), canMain: true, canLead: true } } as SeatTable, accounts);
    assert.equal((await f.manager.ensure('task:1')).state, 'starting');
    assert.equal((f.starts.at(-1) as StartCodexOptions).config.includes('web_search="disabled"'), webSearch === false);
  }
  for (const webSearch of ['false', 0, null, {}, []]) {
    assert.throws(() => validateApi({ ...api, webSearch }, 'accounts'), /webSearch must be boolean/);
    assert.throws(() => validateAccounts({ relay: { kind: 'api', agent: 'codex', label: '中转站', ...api, webSearch } }), /webSearch must be boolean/);
  }
  assert.throws(() => validateAccounts({ relay: { kind: 'api', agent: 'claude', label: '中转站', ...api, webSearch: false } }), /webSearch:false requires codex/);
  assert.doesNotThrow(() => validateAccounts({ relay: { kind: 'api', agent: 'claude', label: '中转站', ...api, webSearch: true } }));
});

// `heya account add <名字> claude` writes the account as before (not stopped), then asks Claude Code once whether
// it is signed in; signed out, one line says to sign in. Signed in or not saying: nothing more; other kinds: not asked.
test('heya account add claude says to sign in when Claude Code is not', t => {
  for (const [signedIn, said] of [[false, ['还没登录 Claude Code：先跑 claude auth login']], [true, []], [null, []]] as const) {
    const home = write(t, base()), err: string[] = [];
    let asked = 0;
    const io = { out() {}, err: (line: string) => { err.push(line); }, stdin: () => '', run: () => 0, claudeSignedIn: () => { asked++; return signedIn; } };
    assert.equal(accountCli(home, ['add', 'me', 'claude'], io), 0);
    assert.equal(readConfig(home).accounts?.me?.kind, 'claude');
    assert.deepEqual([asked, err], [1, [...said]]);
    assert.equal(accountCli(home, ['add', 'work', 'chatgpt'], io), 0);
    assert.equal(asked, 1, 'a ChatGPT account does not ask Claude Code');
  }
});

test('heya account add api requires a nonblank --small-model before accepting key input', t => {
  const f = cli(t);
  for (const agent of ['claude', 'codex', 'pi']) for (const option of [[], ['--small-model', '  '], ['--small-model', '@default']]) {
    assert.equal(f.run(['add', 'relay', 'api', '--agent', agent, '--base-url', 'https://example.test', '--key-stdin', ...option], KEY), 1);
    assert.match(f.err.at(-1)!, /--small-model.*模型/);
  }
  assert.deepEqual(readdirKeys(f.home), []);
  assert.ok(![...f.out, ...f.err].join('\n').includes(KEY));
});
