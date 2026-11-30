import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Duplex } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { FRAME, frame } from '../src/agent/hc-attach.ts';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HerdrError } from '../src/agent/herdr.ts';
import { RoutedRuntime } from '../src/agent/remote-session.ts';
import { Hc, hcSocketPath, socketCall, START_LINE_LIMIT } from '../src/agent/hc.ts';
import { shellQuote } from '../src/security/shell.ts';

const SECRET = 'fake-hc-token-5e1f';
const PROMPT = '; $(rm -rf ~) `id` "引号" 换行\n第二行';
type Call = { method: string; params: Record<string, unknown>; timeoutMs: number };
type Reply = unknown | ((call: Call) => unknown);
const ok = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result });
const refused = (kind: string, message = `no terminal "${SECRET}" ${PROMPT}`) => ({ jsonrpc: '2.0', id: 1, error: { code: -32000, message, data: { kind, hint: 'x' } } });
const live = (status: unknown, turn?: number) => ok({ name: 'heya-main-1', state: 'live', status, turn });

function fixture(replies: Record<string, Reply | Reply[]> = {}) {
  const calls: Call[] = [];
  const queues = new Map(Object.entries(replies).map(([method, value]) => [method, Array.isArray(value) ? [...value] : [value]]));
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh', pollMs: 1 }, async (method, params, timeoutMs) => {
    const call = { method, params, timeoutMs };
    calls.push(call);
    const queue = queues.get(method);
    const reply = queue === undefined ? ok({}) : queue.length > 1 ? queue.shift() : queue[0];
    return typeof reply === 'function' ? (reply as (call: Call) => unknown)(call) : reply;
  });
  return { hc, calls, methods: () => calls.map(call => call.method) };
}
function errorCode(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof HerdrError);
    assert.equal(error.code, code);
    for (const value of [SECRET, PROMPT]) assert.ok(!String(error).includes(value));
    return true;
  };
}

test('start: reserved environment goes through the socket, the agent through a login shell', async () => {
  const f = fixture({ 'terminal.get': [live(null), live({ state: 'idle', app: 'claude-code' })] });
  assert.deepEqual(await f.hc.createWorkspace({ cwd: '/tmp/a b', label: 'heya-main-1', env: { HEYA_AGENT_TOKEN: SECRET } }),
    { paneId: 'heya-main-1', workspaceId: 'heya-main-1', terminalId: 'heya-main-1' });
  assert.equal(f.calls.length, 0);
  const started = await f.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/tmp/s.json', model: 'opus',
    effort: 'max', resumeSessionId: 'session-id', pluginDir: '/tmp/plugin', timeoutMs: 1000 });
  assert.deepEqual(started, { status: 'ready', agent: { name: 'heya-main-1', agent_status: 'idle', pane_id: 'heya-main-1' } });
  assert.deepEqual(f.methods(), ['terminal.rm', 'terminal.run', 'terminal.get', 'terminal.get']);
  const claudeArgs = ['claude', '--dangerously-skip-permissions', '--setting-sources', 'project,local',
    '--settings', '/tmp/s.json', '--plugin-dir', '/tmp/plugin', '--model', 'opus', '--effort', 'max', '--resume', 'session-id'];
  const claudeScript = `exec ${claudeArgs.map(shellQuote).join(' ')}`;
  assert.deepEqual(f.calls[1].params, { name: 'heya-main-1', cwd: '/tmp/a b', env: { HEYA_AGENT_TOKEN: SECRET }, no_parent: true, labels: { heya: 'agent' },
    argv: ['/bin/zsh', '-l', '-i', '-c', claudeScript, 'heya-agent'] });
  // The program and its arguments are quoted into the -c line, not passed as positional
  // parameters: a user's zsh startup may `set --` and leave `exec "$@"` empty.
  assert.ok(claudeScript.includes(`'claude' '--dangerously-skip-permissions'`));
  assert.ok(claudeScript.includes(`'/tmp/s.json'`));
  assert.ok(!claudeScript.includes('"$@"'));
  assert.ok(!(f.calls[1].params.argv as string[]).includes('--dangerously-skip-permissions'));
  // A reservation is used once: the next start needs a new workspace (and token).
  await assert.rejects(f.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/tmp/s.json' }), errorCode('pane_not_found'));
});

test('start: codex argv; blocked, silent and exited starts', async () => {
  const f = fixture({ 'terminal.get': live({ state: 'idle', app: 'codex' }) });
  await f.hc.createWorkspace({ cwd: '/tmp', label: 'heya-task-2', env: {} });
  await f.hc.startCodex({ name: 'heya-task-2', paneId: 'heya-task-2', config: ['hooks.Stop=[]'], model: 'gpt-x', effort: 'ultra', resumeSessionId: 'thread-1' });
  const codexArgs = ['codex', 'resume', 'thread-1', '--dangerously-bypass-hook-trust',
    '--ask-for-approval', 'never', '--sandbox', 'danger-full-access', '-m', 'gpt-x', '-c', 'model_reasoning_effort="ultra"', '-c', 'hooks.Stop=[]'];
  assert.equal((f.calls[1].params.argv as string[])[4], `exec ${codexArgs.map(shellQuote).join(' ')}`);
  assert.deepEqual((f.calls[1].params.argv as string[]).slice(5), ['heya-agent']);
  await assert.rejects(f.hc.startCodex({ name: 'heya-task-2', paneId: 'heya-task-2', config: [], resumeSessionId: '-x' }), errorCode('usage'));

  for (const [status, expected, quiet] of [[{ state: 'blocked', kind: 'auth' }, 'blocked', { blockedKind: 'auth' }], [null, 'blocked', { quiet: true }]] as const) {
    const g = fixture({ 'terminal.get': live(status) });
    await g.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
    // Claude reports nothing on its trust popup: after the timeout the screen decides. No status at all is marked `quiet`.
    assert.deepEqual(await g.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s', timeoutMs: 20 }), { status: expected, code: 'agent_not_ready', ...quiet });
  }
  // A finished terminal's record says how the process ended: carried on the error.
  const g = fixture({ 'terminal.get': ok({ name: 'heya-main-1', state: 'finished', status: null,
    exit_code: 127, signal: 'SIGTERM', reason: 'process_exited' }) });
  await g.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  const exited = await g.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s' }).then(() => undefined, (error: unknown) => error);
  assert.ok(exited instanceof HerdrError);
  assert.deepEqual(exited.exit, { code: 127, signal: 'SIGTERM', reason: 'process_exited' });
  assert.equal(exited.code, 'agent_exited');
  // A record with a signal but no code keeps no made-up code.
  const noCode = fixture({ 'terminal.get': ok({ state: 'finished', signal: 'SIGKILL' }) });
  await noCode.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-2', env: {} });
  const killed = await noCode.hc.startClaude({ name: 'heya-main-2', paneId: 'heya-main-2', settingsPath: '/s' }).then(() => undefined, (error: unknown) => error);
  assert.ok(killed instanceof HerdrError);
  assert.deepEqual(killed.exit, { signal: 'SIGKILL' });
  const h = fixture({ 'terminal.run': refused('name_taken') });
  await h.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  await assert.rejects(h.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s' }), errorCode('name_taken'));
});

// a new session's first prompt goes in at the start, after `--`, as the
// program's last argument. A leading `-` would otherwise be read as an option.
test('start: the first prompt follows -- at the end of the argv, quoted exactly', async () => {
  const prompt = '-开头 ; $(rm -rf ~) `id` "引号" 换行\n第二行';
  for (const kind of ['claude', 'codex'] as const) {
    const f = fixture({ 'terminal.get': live({ state: 'idle' }) });
    await f.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
    const started = kind === 'claude'
      ? await f.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s', prompt })
      : await f.hc.startCodex({ name: 'heya-main-1', paneId: 'heya-main-1', config: [], prompt });
    assert.deepEqual(started, { status: 'ready', agent: { name: 'heya-main-1', agent_status: 'idle', pane_id: 'heya-main-1' } });
    const argv = f.calls[1].params.argv as string[];
    assert.deepEqual(argv.slice(0, 5), ['/bin/zsh', '-l', '-i', '-c', argv[4]!]);
    // One login-shell line, the prompt at its very end after `--`, nothing after it.
    assert.ok(argv[4]!.endsWith(` '--' ${shellQuote(prompt)}`), argv[4]);
    assert.equal(argv.at(-1), 'heya-agent');
    assert.equal(argv.includes(prompt), false, 'the prompt is inside the -c line, not a positional argument of the shell');
  }
});

// 256 KiB is the most the -c line may carry; a longer first prompt is dropped
// and the batch waits to be typed into the session. A NUL cannot cross argv at all, so
// it takes the same way rather than failing the start every second.
test('start: an over-long or NUL first prompt is not carried, and the start still runs', async () => {
  const f = fixture({ 'terminal.get': live({ state: 'idle' }) });
  await f.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  const long = 'x'.repeat(START_LINE_LIMIT);
  const started = await f.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s', prompt: long });
  assert.deepEqual(started, { status: 'ready', agent: { name: 'heya-main-1', agent_status: 'idle', pane_id: 'heya-main-1' }, promptDropped: true });
  assert.equal((f.calls[1].params.argv as string[])[4]!.includes(long), false);
  assert.ok(!(f.calls[1].params.argv as string[])[4]!.includes("'--'"));

  const g = fixture({ 'terminal.get': live({ state: 'idle' }) });
  await g.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  const nul = await g.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s', prompt: 'a\0b' });
  assert.deepEqual(nul, { status: 'ready', agent: { name: 'heya-main-1', agent_status: 'idle', pane_id: 'heya-main-1' }, promptDropped: true });
  assert.equal((g.calls[1].params.argv as string[])[4]!.includes('\0'), false);
  assert.ok(!(g.calls[1].params.argv as string[])[4]!.includes("'--'"));
  assert.deepEqual(g.methods(), ['terminal.rm', 'terminal.run', 'terminal.get'], 'the start still ran');
});

// a fault after terminal.run may have left a process carrying the first prompt;
// only the core's own refusal of run (or a step before it) proves it did not. The router
// keeps a carried batch sending unless the error says the start never ran it.
test('start: run refused or run never issued is certain; a fault after run is not', async () => {
  const refusedRun = fixture({ 'terminal.run': refused('name_taken') });
  await refusedRun.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  const refusedError = await refusedRun.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s' }).then(() => undefined, (error: unknown) => error);
  assert.ok(refusedError instanceof HerdrError);
  assert.equal(refusedError.refused, true);
  assert.equal(refusedError.ran, undefined, 'a core refusal proves the process never ran');
  assert.equal((await refusedRun.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s' }).then(() => undefined, (error: unknown) => error) as HerdrError).code, 'pane_not_found');

  // The run went in and the poll could not read the terminal: the process may be up.
  const lostGet = fixture({ 'terminal.get': refused('unavailable') });
  await lostGet.hc.createWorkspace({ cwd: '/tmp', label: 'heya-main-1', env: {} });
  const afterRun = await lostGet.hc.startClaude({ name: 'heya-main-1', paneId: 'heya-main-1', settingsPath: '/s' }).then(() => undefined, (error: unknown) => error);
  assert.ok(afterRun instanceof HerdrError);
  assert.equal(afterRun.code, 'unavailable');
  assert.equal(afterRun.ran, true);
  assert.equal(lostGet.methods().includes('terminal.run'), true);
});

// a start the checkup could not finish still ends its terminal, and a
// refused terminal.run leaves no reservation behind.
test('doctor start: a socket fault or a refused run still kills and removes, and frees the reservation', async () => {
  const f = fixture({ 'terminal.run': refused('unavailable') });
  await assert.rejects(f.hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp' }), errorCode('unavailable'));
  assert.ok(f.methods().includes('terminal.kill'));
  assert.ok(f.methods().includes('terminal.rm'));
  // The failed start reserved nothing: the next start of that name has no workspace.
  await assert.rejects(f.hc.startClaude({ name: 'heya-doctor-abcd1234', paneId: 'heya-doctor-abcd1234', settingsPath: '/s' }), errorCode('pane_not_found'));

  const g = fixture({ 'terminal.get': refused('unavailable') });
  await assert.rejects(g.hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp' }), errorCode('unavailable'));
  assert.ok(g.methods().includes('terminal.kill'));
  assert.ok(g.methods().includes('terminal.rm'));
});

test('doctor terminals: the sweep kills and removes heya-doctor-* and leaves the rest', async () => {
  let listed = ['heya-doctor-a', 'heya-main-1', 'heya-doctor-b'];
  const f = fixture({
    'terminal.list': () => ok({ terminals: listed.map(name => ({ name, state: 'live' })) }),
    'terminal.kill': () => ok({}),
    'terminal.rm': (call: Call) => { listed = listed.filter(name => name !== call.params.terminal); return ok({}); },
    'terminal.get': (call: Call) => listed.includes(String(call.params.terminal)) ? live({ state: 'idle' }) : refused('not_found'),
  });
  assert.deepEqual(await f.hc.doctorTerminals(), ['heya-doctor-a', 'heya-doctor-b']);
  assert.deepEqual(await f.hc.sweepDoctorTerminals(), []);
  assert.deepEqual(listed, ['heya-main-1']);
  assert.ok(!f.methods().includes('terminal.rm') || f.calls.filter(call => call.method === 'terminal.rm').every(call => String(call.params.terminal).startsWith('heya-doctor-')));
});

test('agent status, prompt, keys, read and close map onto herdr codes', async () => {
  const f = fixture({ 'terminal.get': [live({ state: 'working' }), live({ state: 'error' }), live(null), live({ state: 'clear' }),
    ok({ state: 'finished' }), refused('not_found')] });
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await f.hc.getAgent('heya-main-1'))?.agent_status);
  assert.deepEqual(statuses, ['working', 'done', 'unknown', 'unknown', undefined, undefined]);
  // The agent's process goes with its status (router.ts looks for shells under it before a task sleeps).
  const p = fixture({ 'terminal.get': [ok({ name: 'heya-task-1', state: 'live', status: { state: 'idle' }, pid: 68530, foreground: { pid: 68530 } }),
    ...[0, 1, -5, 1.5, '68530', 2 ** 60, null].map(pid => ok({ name: 'heya-task-1', state: 'live', status: { state: 'idle' }, pid }))] });
  assert.deepEqual(await p.hc.getAgent('heya-task-1'), { name: 'heya-task-1', agent_status: 'idle', pane_id: 'heya-task-1', pid: 68530 });
  for (let i = 0; i < 7; i++) assert.equal('pid' in (await p.hc.getAgent('heya-task-1'))!, false);

  const g = fixture({ 'terminal.send': [ok({ started: true }), refused('blocked'), refused('not_found'), refused('finished'), refused('unavailable')],
    'terminal.read': ok({ text: 'screen', how: 'history' }) });
  await g.hc.prompt('heya-main-1', PROMPT);
  assert.deepEqual(g.calls[0], { method: 'terminal.send', params: { terminal: 'heya-main-1', text: PROMPT }, timeoutMs: 10_000 });
  for (const code of ['agent_blocked', 'agent_not_found', 'agent_not_found', 'unavailable']) await assert.rejects(g.hc.prompt('heya-main-1', PROMPT), errorCode(code));
  await g.hc.sendKeys('heya-main-1', ['down', 'enter']);
  assert.deepEqual(g.calls.at(-1)?.params, { terminal: 'heya-main-1', keys: ['down', 'enter'] });
  assert.equal(await g.hc.readAgent('heya-main-1', 40), 'screen');
  assert.deepEqual(g.calls.at(-1)?.params, { terminal: 'heya-main-1', lines: 40 });
  await assert.rejects(g.hc.sendKeys('heya-main-1', []), errorCode('usage'));
  // A name shaped like an address would reach another terminal.
  await assert.rejects(g.hc.prompt('t7', 'x'), errorCode('usage'));

  const h = fixture({ 'terminal.kill': refused('not_found'), 'terminal.rm': refused('live') });
  await h.hc.closeWorkspace('heya-main-1');
  assert.deepEqual(h.methods(), ['terminal.kill', 'terminal.rm']);
  const k = fixture({ 'terminal.kill': refused('unavailable') });
  await assert.rejects(k.hc.closeWorkspace('heya-main-1'), errorCode('unavailable'));

  const m = fixture({ 'terminal.get': [live(null), ok({ state: 'finished' }), refused('not_found')] });
  assert.equal(await m.hc.paneTerminal('heya-main-1'), 'heya-main-1');
  assert.equal(await m.hc.paneTerminal('heya-main-1'), undefined);
  assert.equal(await m.hc.paneTerminal('heya-main-1'), undefined);
  const n = fixture({ 'server.status': [ok({ version: '0.1.14' }), refused('unavailable')] });
  assert.equal(await n.hc.sessionRunning(), true);
  assert.equal(await n.hc.sessionRunning(), false);
});

test('socket transport: one JSON line each way, typed failures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-hc-'));
  const path = join(dir, 's.sock');
  const seen: unknown[] = [];
  const server = createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      if (!buffer.includes('\n')) return;
      const request = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))) as { method: string; params: unknown };
      seen.push(request);
      if (request.method === 'slow') return;
      // A notification first, then the answer split across writes.
      socket.write('{"jsonrpc":"2.0","method":"heartbeat","params":{}}\n{"jsonrpc":"2.0","id":1,');
      setTimeout(() => socket.end('"result":{"text":"ok"}}\n'), 5);
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  try {
    const call = socketCall(path);
    assert.deepEqual(await call('terminal.read', { terminal: 'heya-main-1', lines: 1 }, 1000), { jsonrpc: '2.0', id: 1, result: { text: 'ok' } });
    assert.deepEqual(seen[0], { jsonrpc: '2.0', id: 1, method: 'terminal.read', params: { terminal: 'heya-main-1', lines: 1 } });
    await assert.rejects(call('slow', {}, 30), errorCode('timeout'));
    const controller = new AbortController();
    const pending = call('slow', {}, 1000, controller.signal);
    controller.abort();
    await assert.rejects(pending, errorCode('aborted'));
    await assert.rejects(socketCall(join(dir, 'missing.sock'))('server.status', {}, 1000), errorCode('unavailable'));
    assert.equal(await new Hc({ socketPath: join(dir, 'missing.sock') }).sessionRunning(), false);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(hcSocketPath('heya', '/Users/x'), '/Users/x/.local/state/herdr-core/heya/heya.sock');
});

// the -c line hc builds is run by a real zsh, and still gets every argument unchanged.
test('quoted program and arguments survive a real zsh -f -c, including quotes, spaces and $', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-hc-quote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const show = join(dir, 'show');
  writeFileSync(show, '#!/bin/sh\nprintf "%s\\0" "$@"\n', { mode: 0o700 });
  const args = ["it's", 'a b', '$HOME', '`id`', '"quoted"', 'back\\slash', 'line\nbreak', ''];
  const script = `exec ${[show, ...args].map(shellQuote).join(' ')}`;
  const out = execFileSync('/bin/zsh', ['-f', '-c', script, 'heya-agent'], { encoding: 'utf8' });
  assert.deepEqual(out.split('\0').slice(0, -1), args);
  assert.ok(!script.includes('"$@"'));
});

test('hc: Windows Claude sends a folded body and its visible marker as separate pastes before Enter', async () => {
  const calls: string[] = [];
  let pastedAt = 0;
  const long = '长🙂'.repeat(40_000);
  const marker = '[heya-delivery:v1:example]';
  let flushed = false;
  const stream = new Duplex({
    read() {},
    final(done) { done(new Error('pipe shutdown failed after both frames were written')); },
    write(chunk: Buffer, _encoding, done) {
      if (chunk[0] === 123) {
        calls.push('hello');
        this.push(Buffer.from('{"result":{"framed":true}}\n'));
      } else if (chunk.readUInt32LE(0) === 0) {
        const request = JSON.parse(chunk.subarray(9).toString());
        calls.push(request.method);
        assert.deepEqual(request.params, { terminal: 't7', cols: 100, rows: 40, observe: false });
        this.push(frame(0, FRAME.data, Buffer.from('{"id":2,"result":{"channel":1}}')));
      } else if (chunk[4] === FRAME.data) {
        calls.push('paste');
        assert.equal(chunk.subarray(9).toString(), `\x1b[200~${long}\x1b[201~\x1b[200~\n${marker}\x1b[201~`);
        // Hold the write beyond the old forced-disconnect deadline.
        setTimeout(() => {
          assert.equal(this.destroyed, false);
          flushed = true;
          pastedAt = performance.now();
          done();
        }, 250);
        return;
      } else calls.push('detach');
      done();
    },
  });
  const hc = new Hc({ socketPath: '/unused', openStream: () => stream }, async (method, params) => {
    calls.push(method);
    if (method === 'terminal.get') return ok({ state: 'live', status: { state: 'idle' }, address: 't7', cols: 100, rows: 40 });
    assert.equal(flushed, true);
    assert.deepEqual(params, { terminal: 't7', keys: ['enter'] });
    assert.ok(performance.now() - pastedAt >= 1990);
    return ok({});
  });
  const reports: string[][] = [];
  const runtime = new RoutedRuntime(hc, () => undefined, () => undefined);
  await runtime.prompt('heya-main-1', `${long}\n${marker}`, () => true, (stage, result) => reports.push([stage, result]),
    async () => { calls.push('check-empty'); return true; });
  assert.deepEqual(reports, [['paste', 'written'], ['enter', 'attempt'], ['enter', 'rpc-ok']]);
  assert.deepEqual(calls, ['terminal.get', 'hello', 'terminal.attach', 'check-empty', 'paste', 'detach', 'terminal.get', 'terminal.keys']);
});

test('hc refuses before writing a paste frame when the composer changed after attach', async () => {
  const calls: number[] = [];
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      if (chunk[0] === 123) this.push(Buffer.from('{"result":{"framed":true}}\n'));
      else if (chunk.readUInt32LE(0) === 0) this.push(frame(0, FRAME.data, Buffer.from('{"id":2,"result":{"channel":1}}')));
      else calls.push(chunk[4]!);
      done();
    },
  });
  const hc = new Hc({ socketPath: '/unused', openStream: () => stream }, async method => {
    assert.equal(method, 'terminal.get');
    return ok({ state: 'live', status: { state: 'idle' }, address: 't7', cols: 100, rows: 40 });
  });
  const runtime = new RoutedRuntime(hc, () => undefined, () => undefined);
  await assert.rejects(runtime.prompt('heya-main-1', 'queued message', () => assert.fail('no Enter'), undefined, async () => false),
    (error: unknown) => error instanceof HerdrError && error.code === 'agent_blocked');
  assert.deepEqual(calls, [FRAME.close]);
});

test('hc reads native turn and only whitelisted blocked kinds', async () => {
  const { hc } = fixture({ 'terminal.get': [
    live({ state: 'blocked', kind: 'permission' }, 14),
    live({ state: 'blocked', kind: 'question' }, 15),
    live({ state: 'working', kind: 'auth' }, 15),
    live({ state: 'blocked', kind: 'future' }, -1),
  ] });
  for (const expected of [['permission', 14], ['question', 15], [undefined, 15], [undefined, undefined]]) {
    const agent = await hc.getAgent('heya-main-1');
    assert.deepEqual([agent?.blockedKind, agent?.turn], expected);
  }
});
