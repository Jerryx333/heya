import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiOnce, AiOnceError, type OnceAgent } from '../src/agent/once.ts';
import { AiOnceRoute } from '../src/channels/app/ai-once-routes.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { claudeApiSettings, codexApiConfig } from '../src/agent/api.ts';

const SECRET = 'fake-secret-plugin-674', PROMPT = 'private course text 674';
function fixture(t: TestContext, code?: string) {
  const home = mkdtempSync(join(tmpdir(), 'heya-once-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'bin'));
  // Fake login shell: prints startup noise on stdout like a real profile (a terminal's
  // OSC 7 cwd escape, a banner), then runs heya's -c script with the same argv.
  const shell = join(home, 'shell'); writeFileSync(shell, '#!/bin/sh\nprintf \'\\033]7;file://localhost/x\\033\\\\banner\\n\'\nshift 2\nexec /bin/sh "$@"\n', { mode: 0o700 });
  for (const kind of ['claude', 'codex']) writeFileSync(join(home, 'bin', kind), `#!${process.execPath}
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => prompt += c); process.stdin.on('end', () => {
${code ?? `const text = JSON.stringify({ args: process.argv.slice(2), prompt, home: process.env.CODEX_HOME });
console.log(${JSON.stringify(kind)} === 'claude' ? text : JSON.stringify({type:'item.completed', item:{type:'agent_message', text}}));`}
});\n`, { mode: 0o700 });
  const run = (agent: OnceAgent, timeoutMs = 2000, signal = new AbortController().signal) => aiOnce({ agent, prompt: PROMPT, timeoutMs, signal, cwd: home, shell,
    env: { HOME: home, HEYA_HOME: home, PATH: join(home, 'bin'), CODEX_HOME: join(home, 'codex') } });
  return { run, home };
}
for (const kind of ['claude', 'codex'] as const) for (const relay of [false, true]) test(`${kind} generates via stdin, ${relay ? 'with agent.api' : 'subscription'} arguments`, async t => {
  const { run, home } = fixture(t);
  const keyFile = join(home, 'fake-key'); writeFileSync(keyFile, SECRET, { mode: 0o600 });
  const api = { baseUrl: 'https://relay.invalid/v1', apiKeyCommand: ['/bin/cat', keyFile], smallModel: 'small' };
  const text = await run({ kind, model: 'configured-model', ...(relay ? { api } : {}) });
  assert.ok(!text.includes(SECRET));
  const result = JSON.parse(text);
  assert.equal(result.prompt, PROMPT); assert.equal(result.home, join(home, 'codex'));
  assert.ok(!result.args.includes(PROMPT));
  if (kind === 'claude') {
    for (const flag of ['-p', '--no-session-persistence', '--strict-mcp-config']) assert.ok(result.args.includes(flag));
    assert.equal(result.args[result.args.indexOf('--effort') + 1], 'low');
    assert.equal(result.args[result.args.indexOf('--tools') + 1], '');
    const settings = JSON.parse(result.args[result.args.indexOf('--settings') + 1]);
    assert.deepEqual(settings, { disableAllHooks: true, ...(relay ? claudeApiSettings(api, 'configured-model') : {}) });
  } else {
    assert.deepEqual(result.args.slice(0, 4), ['exec', '--ephemeral', '-s', 'read-only']);
    assert.ok(result.args.includes('model_reasoning_effort="medium"'));
    if (relay) for (const config of codexApiConfig(api)) assert.ok(result.args.includes(config));
    assert.ok(result.args.includes('--json')); assert.equal(result.args.at(-1), '-');
  }
});

test('CLI failures and malformed model output carry only fixed codes, never prompt, stderr or credentials', async t => {
  for (const code of [`console.error(prompt + ${JSON.stringify(SECRET)}); console.log(prompt); process.exit(2);`, 'console.log("not-json");',
    `console.log(JSON.stringify({type:'turn.failed',error:{message:prompt + ${JSON.stringify(SECRET)}}}));`]) {
    const { run } = fixture(t, code);
    await assert.rejects(run({ kind: 'codex' }), (error: Error) => {
      assert.equal(error.message, 'ai-unavailable'); assert.ok(!String(error).includes(PROMPT)); assert.ok(!String(error).includes(SECRET)); return true;
    });
  }
});
test('timeout and cancellation kill CLI; missing executable is unavailable', async t => {
  const { run } = fixture(t, 'setInterval(() => {}, 1000);');
  await assert.rejects(run({ kind: 'claude' }, 50), { message: 'timeout' });
  const controller = new AbortController(), pending = run({ kind: 'codex' }, 2000, controller.signal);
  controller.abort(); await assert.rejects(pending, { message: 'ai-unavailable' });
  await assert.rejects(aiOnce({ agent: { kind: 'claude' }, cwd: tmpdir(), prompt: PROMPT, timeoutMs: 100, signal: new AbortController().signal, shell: '/missing/shell' }), { message: 'ai-unavailable' });
});

function call(route: AiOnceRoute, extra: Partial<AppRequest> = {}) {
  let status = 0, body: unknown;
  const response = { json: (code: number, data: unknown) => { status = code; body = data; }, error: (code: number, error: string) => { status = code; body = { error }; } } as AppResponse;
  return route.handle({ method: 'POST', path: '/internal/ai/once', pathname: '/internal/ai/once', query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1',
    headers: { 'x-heya-plugin-token': SECRET }, body: Buffer.from(JSON.stringify({ prompt: PROMPT })), ...extra }, response, new AbortController().signal).then(() => ({ status, body }));
}
const auth = (token: unknown) => token === SECRET ? 'notes' : token === 'second-plugin' ? 'other' : undefined;
test('wrong token, non-local, mapped IPv6 and relay-forwarded requests are refused', async () => {
  let runs = 0;
  const route = new AiOnceRoute({ authenticate: auth, run: async () => { runs++; return 'private output'; } });
  for (const extra of [{ headers: { 'x-heya-plugin-token': 'wrong' } }, { remoteAddress: '192.168.1.2' }, { remoteAddress: '::ffff:127.0.0.1' },
    { via: 'proxy' as const, headers: { 'x-heya-plugin-token': SECRET, 'x-forwarded-for': 'heya-relay' } }, { via: 'proxy' as const, headers: { 'x-heya-plugin-token': SECRET, forwarded: 'for=127.0.0.1' } }]) {
    assert.deepEqual(await call(route, extra), { status: 403, body: { error: 'ai-unavailable' } });
  }
  // a headerless forwarder on the main port still lacks the token; the relay socket never qualifies; the local socket does.
  for (const extra of [{ headers: {} }, { via: 'relay' as const, remoteAddress: undefined }, { via: 'proxy' as const, remoteAddress: '127.0.0.1', headers: {} }]) {
    assert.deepEqual(await call(route, extra), { status: 403, body: { error: 'ai-unavailable' } });
  }
  assert.equal(runs, 0); assert.deepEqual(await call(route), { status: 200, body: { text: 'private output' } });
  assert.deepEqual(await call(route, { via: 'proxy' as const }), { status: 200, body: { text: 'private output' } }); // after the transition, the token alone still serves the plugin
  assert.deepEqual(await call(route, { localSocket: true, remoteAddress: undefined }), { status: 200, body: { text: 'private output' } });
});
test('one global CLI at a time; hourly limit belongs to plugin identity and expires', async () => {
  let now = 0, release!: (value: string) => void;
  const route = new AiOnceRoute({ authenticate: auth, now: () => now, run: async () => new Promise(resolve => { release = resolve; }) });
  const first = call(route);
  assert.equal((await call(route, { headers: { 'x-heya-plugin-token': 'second-plugin' } })).status, 429);
  release('ok'); await first;
  const quota = new AiOnceRoute({ authenticate: auth, now: () => now, run: async () => 'ok' });
  for (let i = 0; i < 60; i++) assert.equal((await call(quota)).status, 200);
  assert.deepEqual(await call(quota), { status: 429, body: { error: 'rate-limited' } });
  assert.equal((await call(quota, { headers: { 'x-heya-plugin-token': 'second-plugin' } })).status, 200);
  now = 3_600_000; assert.equal((await call(quota)).status, 200);
});
test('bad input, errors, timeout and shutdown use fixed errors without raw data', async () => {
  const route = new AiOnceRoute({ authenticate: auth, run: async () => { throw new Error(PROMPT + SECRET); } });
  for (const body of [null, {}, { prompt: '' }, { prompt: PROMPT, timeoutMs: 180001 }, { prompt: PROMPT, timeoutMs: 0 }, { prompt: PROMPT, timeoutMs: 1.5 }]) {
    assert.equal((await call(route, { body: Buffer.from(JSON.stringify(body)) })).status, 400);
  }
  assert.deepEqual(await call(route), { status: 503, body: { error: 'ai-unavailable' } });
  const timeout = new AiOnceRoute({ authenticate: auth, run: async () => { throw new AiOnceError('timeout'); } });
  assert.deepEqual(await call(timeout), { status: 504, body: { error: 'timeout' } });
  const stopping = new AiOnceRoute({ authenticate: auth, run: async (_p, _t, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error(SECRET)))) });
  const pending = call(stopping); stopping.stop();
  assert.deepEqual(await pending, { status: 503, body: { error: 'ai-unavailable' } });
  assert.equal((await call(stopping)).status, 503);
});

test('AppChannel dispatches internal AI before device auth, without logging prompt or output', async t => {
  const { Store } = await import('../src/store/index.ts');
  const { AppChannel } = await import('../src/channels/app/index.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-once-route-'));
  const store = new Store(join(home, 'heya.db')), logs: string[] = [];
  const route = new AiOnceRoute({ authenticate: auth, run: async () => 'private model output' });
  const app = new AppChannel({ store, config: { port: 0 }, aiOnce: route, log: line => logs.push(line) });
  t.after(async () => { await app.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const handle = (app as unknown as { handle: AiOnceRoute['handle'] }).handle;
  const dispatch = { handle } as AiOnceRoute;
  assert.deepEqual(await call(dispatch), { status: 200, body: { text: 'private model output' } });
  assert.equal((await call(dispatch, { headers: {} })).status, 403);
  assert.equal((await call(dispatch, { remoteAddress: '10.0.0.1' })).status, 403);
  for (const privateText of [SECRET, PROMPT, 'private model output']) assert.ok(!logs.join('\n').includes(privateText));
});

// the program is quoted into the -c line, so a startup file that clears the
// positional parameters (`set --`) leaves it running instead of exec'ing nothing.
test('once runs the CLI when a zsh startup file clears the positional parameters', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-once-zdot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, '.zshrc'), 'set --\n');
  // A login zsh runs /etc/zprofile's path_helper, which puts /etc/paths.d (Homebrew's /opt/homebrew/bin, where a real
  // claude may be) before this PATH: the test's own bin goes first again, as a ~/.zprofile does (待办 #6, #1270).
  writeFileSync(join(home, '.zprofile'), `export PATH=${join(home, 'bin')}:$PATH\n`);
  const cli = join(home, 'bin', 'claude');
  writeFileSync(cli, `#!${process.execPath}
let prompt = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => prompt += c);
process.stdin.on('end', () => { console.log(JSON.stringify({ args: process.argv.slice(2), prompt })); });
`, { mode: 0o700 });
  const text = await aiOnce({ agent: { kind: 'claude' }, prompt: PROMPT, timeoutMs: 5000, signal: new AbortController().signal, cwd: home,
    shell: '/bin/zsh', env: { HOME: home, PATH: join(home, 'bin'), ZDOTDIR: home, TERM: 'dumb' } });
  const result = JSON.parse(text);
  assert.equal(result.prompt, PROMPT);
  assert.ok(result.args.includes('--no-session-persistence'));
});
