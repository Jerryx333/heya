// A relay account: a relay or a model maker's API instead of the agent's sign-in.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, type AgentConfig } from '../src/config/index.ts';
import { claudeApiSettings, codexApiConfig } from '../src/agent/api.ts';
import { claudeProbe } from '../src/agent/claude-auth.ts';
import { onceArgs } from '../src/agent/once.ts';
import { cliProbe } from '../src/agent/cli-watch.ts';
import { shellQuote } from '../src/security/shell.ts';
import type { StartClaudeOptions, StartCodexOptions } from '../src/agent/herdr.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { Store } from '../src/store/index.ts';

const API = { baseUrl: 'https://relay.example.com/api', apiKeyCommand: ['/bin/cat', "/Users/o'neil/.heya/agent-api-key"] };
// What heya handed codex the key in before: no session or probe has it now.
const KEY_ENV = 'HEYA_AGENT_API_KEY';

function tempDir(t: TestContext, name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// The agent's api is its relay account's (accounts.main): written there, as heya init does.
function configWith(t: TestContext, agent: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const home = tempDir(t, 'heya-api-config-');
  const { api, ...rest } = agent;
  const accounts = api === undefined ? {} : { accounts: { main: { kind: 'api', label: '中转站', agent: rest.kind, ...api as object } } };
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 }, ...accounts,
    agent: { runtime: 'hc', hcBin: '/fake/herdr-core', ...rest, ...api === undefined ? {} : { account: 'main' } }, ...extra }));
  return () => readConfig(home);
}

test('a relay account: an http(s) address and a key command', t => {
  const config = configWith(t, { kind: 'claude', model: 'kimi-k3[1m]', api: { ...API, smallModel: 'kimi-k2.7-code' } })();
  assert.deepEqual(config.agent?.api, { ...API, smallModel: 'kimi-k2.7-code' });
  assert.equal(config.agent?.model, 'kimi-k3[1m]');
  for (const [api, why] of [
    [{ ...API, baseUrl: 'https://user:pw@relay.example.com' }, /baseUrl/],
    [{ ...API, baseUrl: 'https://relay.example.com/?key=x' }, /baseUrl/],
    [{ ...API, baseUrl: 'ftp://relay.example.com' }, /baseUrl/],
    [{ ...API, baseUrl: 'relay.example.com' }, /baseUrl/],
    [{ ...API, apiKeyCommand: ['cat', 'key'] }, /apiKeyCommand/],
    [{ baseUrl: API.baseUrl }, /apiKeyCommand/],
    [{ ...API, smallModel: 'two words' }, /smallModel/],
    [{ ...API, key: 'sk-in-the-config' }, /unknown field/],
  ] as const) assert.throws(configWith(t, { kind: 'claude', api }), why);
  assert.throws(configWith(t, { kind: 'claude', api: API, claudeTokenCommand: ['/bin/echo', 'x'] }), /cannot be combined/);
  // Only herdr-core, the runtime Heya sets up, was tried with it.
  assert.throws(configWith(t, { kind: 'codex', api: API, runtime: 'herdr' }), /agent\.runtime 必须写 "hc"/);
});

test('Claude Code gets the address, its key by a helper, and blanks for what a shell may export', () => {
  const { env, apiKeyHelper } = claudeApiSettings({ ...API, smallModel: 'small-1' }, 'model-1');
  assert.equal(apiKeyHelper, `'/bin/cat' '/Users/o'\\''neil/.heya/agent-api-key'`);
  assert.deepEqual(env, { ANTHROPIC_BASE_URL: API.baseUrl, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '', ANTHROPIC_MODEL: 'model-1',
    CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'model-1', ANTHROPIC_DEFAULT_SONNET_MODEL: 'model-1', ANTHROPIC_DEFAULT_FABLE_MODEL: 'model-1',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-1', ANTHROPIC_SMALL_FAST_MODEL: 'small-1', CLAUDE_CODE_SUBAGENT_MODEL: 'model-1' });
  // A relay that serves Claude's own models: Claude Code keeps its names, whatever another relay set.
  const relay = claudeApiSettings(API, undefined).env;
  for (const name of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'])
    assert.equal(relay[name], '', name);
  // codex runs the key command itself, as Claude Code its helper.
  assert.deepEqual(codexApiConfig(API), ['model_provider="heya"', 'model_providers.heya.name="heya"', 'model_providers.heya.base_url="https://relay.example.com/api"',
    'model_providers.heya.wire_api="responses"', 'model_providers.heya.auth.command="/bin/cat"', `model_providers.heya.auth.args=["/Users/o'neil/.heya/agent-api-key"]`]);
  // TOML wants DEL escaped, which JSON leaves as it is (codex-sol #359).
  assert.ok(codexApiConfig({ ...API, apiKeyCommand: ['/bin/cat', '/tmp/a\u007fb', 'c"\\d'] }).includes('model_providers.heya.auth.args=["/tmp/a\\u007Fb","c\\"\\\\d"]'));
});

function sessions(t: TestContext, kind: 'claude' | 'codex', api = true, task = { kind: kind === 'claude' ? 'codex' : 'claude', model: null as string | null }, baseUrl = API.baseUrl, model: string | null = 'model-1') {
  const home = tempDir(t, 'heya-api-session-');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const starts: (StartClaudeOptions | StartCodexOptions)[] = [], envs: Record<string, string>[] = [];
  let agent: { pane_id: string; agent_status: string } | undefined;
  const config: AgentConfig = { kind, model: model ?? undefined, herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
    rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 }, ...(api ? { account: 'relay' } : {}) };
  const accounts = { relay: { kind: 'api' as const, label: '中转站', agent: kind, ...API, baseUrl, smallModel: 'small-1' } };
  // A friend who set Claude Code up for another relay in their own settings.
  writeFileSync(join(home, 'user-settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://other.example.com', ANTHROPIC_API_KEY: 'sk-other-secret', KEEP: 'yes' } }));
  const ready = (options: { paneId: string }) => {
    agent = { pane_id: options.paneId, agent_status: 'idle' };
    return { status: 'ready' as const, agent: agent as never };
  };
  const manager = new AgentSessionManager({ home, store, config, accounts, repoRoot: resolve(fileURLToPath(new URL('..', import.meta.url))),
    approvalTtlMs: 3_600_000, userSettingsPath: join(home, 'user-settings.json'), now: () => 1000, log: () => {}, ingest: () => {}, notice: () => {}, context: () => ({}),
    task: () => ({ cwd: home, ...task, effort: null }),
    claudeToken: async () => 'oauth-token',
    herdr: {
      async createWorkspace(options) { envs.push(options.env ?? {}); return { paneId: `w${envs.length}:p1`, workspaceId: `w${envs.length}`, terminalId: `t${envs.length}` }; },
      async paneTerminal() { return 't1'; }, async closeWorkspace() { agent = undefined; },
      async startClaude(options) { starts.push(options); return ready(options); },
      async startCodex(options) { starts.push(options); return ready(options); },
      async getAgent() { return agent as never; }, async readAgent() { return ''; },
    } });
  return { manager, starts, envs };
}

test('a Claude session on a relay account: the relay in its settings, never the key or the Claude token; a codex task keeps its own sign-in', async t => {
  const f = sessions(t, 'claude');
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  const raw = readFileSync((f.starts[0] as StartClaudeOptions).settingsPath, 'utf8'), settings = JSON.parse(raw);
  assert.equal(settings.apiKeyHelper, `'/bin/cat' '/Users/o'\\''neil/.heya/agent-api-key'`);
  assert.equal(settings.env.ANTHROPIC_BASE_URL, API.baseUrl);
  assert.equal(settings.env.ANTHROPIC_API_KEY, '');
  assert.equal(settings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'small-1');
  assert.equal(settings.env.KEEP, 'yes', 'the rest of the friend\'s env stays');
  assert.doesNotMatch(raw, /sk-test-key|sk-other-secret|other\.example/);
  assert.equal(f.starts[0]!.model, 'model-1');
  assert.equal(f.envs[0]!.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.equal(f.envs[0]![KEY_ENV], undefined, 'Claude Code reads the key itself');
  assert.equal((await f.manager.ensure('task:1')).state, 'starting');
  const task = f.starts.at(-1) as StartCodexOptions;
  assert.ok(!task.config.some(value => value.startsWith('model_provider')));
  assert.equal(f.envs.at(-1)![KEY_ENV], undefined);
});

test('a Claude task with a model of its own on a relay account: the aliases and the subagents go to it too', async t => {
  const f = sessions(t, 'claude', true, { kind: 'claude', model: 'model-2' });
  assert.equal((await f.manager.ensure('task:1')).state, 'starting');
  const start = f.starts.at(-1) as StartClaudeOptions;
  assert.equal(start.model, 'model-2');
  const env = JSON.parse(readFileSync(start.settingsPath, 'utf8')).env;
  for (const name of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL']) assert.equal(env[name], 'model-2', name);
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'small-1');
});

// codex wrote the key of its terminal's environment into its shell snapshots, readable
// by others and kept after the session (0.167, on a test Mac): it reads the key by its command.
test('a codex session on a relay account: heya\'s provider as overrides, the key by its command, in no environment', async t => {
  const f = sessions(t, 'codex');
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  const start = f.starts[0] as StartCodexOptions;
  for (const value of codexApiConfig({ ...API, smallModel: 'small-1' })) assert.ok(start.config.includes(value), value);
  assert.ok(start.config.includes('model_providers.heya.auth.command="/bin/cat"'));
  assert.ok(!start.config.some(value => value.includes('env_key')));
  assert.equal(f.envs[0]![KEY_ENV], undefined);
  // A Claude task runs on the friend's own Claude sign-in, as it would without a relay account.
  assert.equal((await f.manager.ensure('task:1')).state, 'starting');
  const raw = readFileSync((f.starts.at(-1) as StartClaudeOptions).settingsPath, 'utf8');
  assert.equal(JSON.parse(raw).apiKeyHelper, undefined);
  assert.equal(f.envs.at(-1)![KEY_ENV], undefined);
  assert.equal(f.envs.at(-1)!.CLAUDE_CODE_OAUTH_TOKEN, 'oauth-token');
});

test('without a relay account nothing changes', async t => {
  const f = sessions(t, 'codex', false);
  await f.manager.ensure('main');
  assert.ok(!(f.starts[0] as StartCodexOptions).config.some(value => value.startsWith('model_provider')));
  assert.equal(f.envs[0]![KEY_ENV], undefined);
});

// A shell that writes down what it was asked to run, and answers as the agent would.
function fakeShell(t: TestContext) {
  const dir = tempDir(t, 'heya-api-shell-'), shell = join(dir, 'zsh');
  writeFileSync(shell, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${dir}/args'\nprintf '%s' "$${KEY_ENV}" > '${dir}/key'\necho OK\necho '{"is_error":false,"result":"OK"}'\n`);
  chmodSync(shell, 0o755);
  return { dir, shell, args: () => readFileSync(join(dir, 'args'), 'utf8').trim().split('\n'), key: () => readFileSync(join(dir, 'key'), 'utf8') };
}

test('the probes go to the relay account as the sessions do', async t => {
  const fake = fakeShell(t), cwd = join(fake.dir, 'probe');
  mkdirSync(cwd);
  const settings = JSON.stringify(claudeApiSettings(API, 'model-1'));
  assert.equal(await claudeProbe(cwd, { HOME: fake.dir, PATH: '/usr/bin:/bin', SHELL: fake.shell }, settings)(undefined), 'ok');
  // The program and its arguments are quoted into the -c line, not positional parameters.
  const args = fake.args();
  const probeArgs = ['claude', '-p', 'Reply with the single word OK.', '--model', 'haiku', '--output-format', 'json', '--setting-sources', '',
    '--settings', settings, '--no-session-persistence', '--strict-mcp-config'];
  assert.deepEqual(args, ['-l', '-c', `exec ${probeArgs.map(shellQuote).join(' ')}`, 'heya-probe']);
  const saved = process.env.SHELL;
  try {
    process.env.SHELL = fake.shell;
    const codex = cliProbe(cwd, async () => 'unknown', async () => undefined, { args: ['-c', 'model_provider="heya"', '-m', 'model-1'] });
    assert.equal(await codex('codex'), 'ok');
    const codexArgs = ['codex', 'exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--color', 'never',
      '-c', 'model_provider="heya"', '-m', 'model-1', 'Reply with the single word OK.'];
    assert.deepEqual(fake.args(), ['-l', '-i', '-c', `exec ${codexArgs.map(shellQuote).join(' ')}`, 'heya-cli-watch']);
    assert.equal(fake.key(), '', 'codex runs the key command itself');
  } finally { if (saved === undefined) delete process.env.SHELL; else process.env.SHELL = saved; }
});

test('Codex web search is disabled only by explicit false, including one-shot calls', t => {
  const defaults = codexApiConfig(API);
  assert.ok(!defaults.some(value => value.startsWith('web_search=')));
  assert.deepEqual(codexApiConfig({ ...API, webSearch: true }), defaults);
  assert.deepEqual(codexApiConfig({ ...API, webSearch: false }), [...defaults, 'web_search="disabled"']);
  const config = configWith(t, { kind: 'codex', api: { ...API, webSearch: false } })();
  assert.equal(config.agent?.api?.webSearch, false);
  const args = onceArgs(config.agent!);
  const index = args.indexOf('web_search="disabled"');
  assert.ok(index > 0);
  assert.equal(args[index - 1], '-c');
});

test('Codex DeepSeek 工具默认使用预设模型，显式模型仍随启动参数传入', async t => {
  for (const model of [null, 'deepseek-v4-pro']) {
    const f = sessions(t, 'codex', true, undefined, 'https://api.deepseek.com/v1/', model);
    assert.equal((await f.manager.ensure()).state, 'starting');
    const start = f.starts[0] as StartCodexOptions;
    assert.equal(start.config.includes('model="deepseek-flash"'), model === null);
    assert.equal(start.model, model ?? undefined);
  }
  assert.ok(!codexApiConfig({ ...API, baseUrl: 'https://api.deepseek.com.example.test/v1' })
    .some(value => value.startsWith('model=')));
});
