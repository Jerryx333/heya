import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localCliDetector, MIN_CLI_VERSION } from '../src/setup/local-cli.ts';
import { accountCli, addAccount, accountsView, removeAccount, AccountError } from '../src/setup/account.ts';
import { codexHome } from '../src/config/accounts.ts';

function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-local-cli-')));
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(home, '.codex');
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (before === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = before; });
  const config = join(home, 'config.json');
  const write = (accounts: Record<string, unknown> = {}) => writeFileSync(config, JSON.stringify({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 }, agent: { kind: 'claude', runtime: 'hc', hcBin: '/fake/herdr-core' }, accounts }));
  write();
  return { home, write, config };
}

test('local discovery: missing, signed out, signed in, old or unknown versions and unknown login', async t => {
  const f = fixture(t);
  for (const mode of ['missing', 'out', 'in', 'old', 'unknown-version', 'unknown-login', 'timeout']) {
    const detect = localCliDetector(async (command, args, cwd, ms, env) => {
      assert.equal(cwd, f.home); assert.equal(ms, 10_000);
      if (command === '/usr/bin/which') return { code: mode === 'missing' || args[0] === 'agy' ? 1 : 0, stdout: '/fake/cli' };
      if (command === 'codex') assert.equal(env.CODEX_HOME, codexHome(undefined));
      if (args[0] === '--version') return { code: 0, stdout: mode === 'unknown-version' ? 'unavailable' : mode === 'old' ? '0.1.0' : command === 'claude' ? '2.1.318 (Claude Code)' : 'codex-cli 0.166.0' };
      assert.deepEqual(args, command === 'claude' ? ['auth', 'status'] : ['login', 'status']);
      if (mode === 'timeout') throw new Error('timed out');
      if (mode === 'unknown-login') return { code: 1, stdout: 'unavailable' };
      return command === 'claude' ? { code: mode === 'out' ? 1 : 0, stdout: `\u001b]7;file://localhost/tmp\u001b\\${JSON.stringify({ loggedIn: mode !== 'out' }, null, 2)}\n` }
        : { code: mode === 'out' ? 1 : 0, stdout: '', stderr: mode === 'out' ? 'Not logged in' : 'Logged in using ChatGPT' };
    });
    const rows = await detect(f.home);
    assert.deepEqual(rows.map(row => row.kind), ['claude', 'chatgpt', 'agy']);
    assert.equal(rows[2].found, false);
    for (const row of rows.slice(0, 2)) {
      assert.equal(row.found, mode !== 'missing', mode);
      assert.equal(row.signedIn, ['missing', 'unknown-login', 'timeout'].includes(mode) ? null : mode !== 'out', mode);
      assert.equal(row.tooOld, mode === 'old', mode);
      assert.equal(row.added, false);
      if (mode === 'unknown-version') assert.equal(row.version, undefined);
    }
  }
});

test('local discovery caches for 60 seconds, coalesces concurrent reads and probes all CLIs in parallel', async t => {
  const f = fixture(t);
  let at = 0, calls = 0;
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const detect = localCliDetector(async (command, args) => {
    calls++;
    if (command === '/usr/bin/which') { started.push(args[0]!); await gate; return { code: args[0] === 'agy' ? 1 : 0, stdout: '/fake/cli' }; }
    return { code: 0, stdout: args[0] === '--version' ? '9.0.0' : command === 'claude' ? '{"loggedIn":true}' : 'Logged in using ChatGPT' };
  }, () => at);
  const first = detect(f.home), second = detect(f.home);
  assert.deepEqual(started, ['claude', 'codex', 'agy']);
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 7);
  at = 59_999;
  f.write({ cc: { kind: 'claude', label: 'Claude' }, cx: { kind: 'chatgpt', label: 'Codex' } });
  assert.deepEqual((await detect(f.home)).map(row => row.added), [true, true, false]);
  assert.equal(calls, 7, 'added reflects config without spawning again');
  at = 60_000;
  await detect(f.home);
  assert.equal(calls, 14);
});

test('local Codex: no home written or created, duplicate refused, logout and remove leave CLI files alone', async t => {
  const f = fixture(t), local = codexHome(undefined);
  mkdirSync(local); writeFileSync(join(local, 'auth.json'), 'fake-login-do-not-copy');
  addAccount(f.home, { name: 'mine', kind: 'chatgpt', local: true });
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(f.config, 'utf8')).accounts.mine, 'home'), false);
  assert.equal(existsSync(join(f.home, 'accounts', 'mine')), false);
  assert.throws(() => addAccount(f.home, { name: 'again', kind: 'chatgpt', local: true }), (e: unknown) => e instanceof AccountError && e.code === 'local-taken');
  const output: string[] = [];
  assert.equal(accountCli(f.home, ['logout', 'mine'], { out: s => output.push(s), err: s => output.push(s), stdin: () => '', run: () => { assert.fail('must not log out local CLI'); } }), 1);
  assert.match(output.join(), /这是本机 Codex 自己的登录，登出请在终端里用 codex logout/);
  assert.equal(accountsView(f.home).accounts[0]!.local, true);
  removeAccount(f.home, 'mine');
  assert.equal(readFileSync(join(local, 'auth.json'), 'utf8'), 'fake-login-do-not-copy');
  assert.ok(!output.join().includes('fake-login-do-not-copy'));
  // An explicitly configured alias to the local home is the same sign-in.
  const alias = join(f.home, 'alias'); symlinkSync(local, alias);
  f.write({ alias: { kind: 'chatgpt', label: 'Alias', home: alias } });
  assert.equal((await localCliDetector(async () => ({ code: 127, stdout: '' }))(f.home))[1]!.added, true);
  assert.throws(() => addAccount(f.home, { name: 'again', kind: 'chatgpt', local: true }), (e: unknown) => e instanceof AccountError && e.code === 'local-taken');
  removeAccount(f.home, 'alias');
  assert.equal(readFileSync(join(local, 'auth.json'), 'utf8'), 'fake-login-do-not-copy');
});

test('minimum CLI versions follow the runtime requirement in design/agent.md', () => {
  const design = readFileSync(new URL('../docs/design/agent.md', import.meta.url), 'utf8');
  assert.ok(design.includes(`Claude Code ≥ ${MIN_CLI_VERSION.claude}`));
  assert.ok(design.includes(`codex ≥ ${MIN_CLI_VERSION.codex.replace(/\.0$/, '')}`));
});

test('versions compare numerically at the minimum and signed-out text cannot count as signed in', async t => {
  const f = fixture(t);
  for (const [version, tooOld] of [['0.164.99', true], ['0.165.0', false], ['0.165.0-beta', true], ['0.165.0beta', true], ['0.165.1-rc.1', false], ['0.166.0', false], ['1.0.0', false]] as const) {
    const rows = await localCliDetector(async (command, args) => ({ code: 0,
      stdout: command === '/usr/bin/which' ? '/fake/cli' : args[0] === '--version' ? version : 'Not logged in' }))(f.home);
    assert.equal(rows[1]!.tooOld, tooOld, version);
    assert.equal(rows[1]!.signedIn, false);
  }
});
