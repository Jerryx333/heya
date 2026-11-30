import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { UNJUDGED_DAEMON_UNREACHABLE } from '../src/agent/guard-messages.ts';
import { buildGuard, guardPath, writeGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';

const SECRET = 'SECRET-fake-agent-token-and-reply-392ab';
const cli = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
const limit = 4 * 1024 * 1024;
const contextLimit = 64 * 1024;

function fixture(t: TestContext) {
  // Keep Unix socket paths short on macOS, independently of its long TMPDIR.
  const root = mkdtempSync('/tmp/heya-hook-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const spool = join(home, 'agent', 'spool');
  const socket = join(home, 'agent', 'hook.sock');
  const context = join(home, 'agent', 'context', `${hashAgentToken(SECRET)}.md`);
  function run(event: string, input = '{}', overrides: Record<string, string | undefined> = {}) {
    const result = spawnSync(cli, [event], {
      // Hang guard only. Node startup can take seconds under full-suite load.
      input, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * contextLimit,
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root,
        HEYA_HOME: home, HEYA_AGENT_TOKEN: SECRET, ...overrides },
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0);
    assert.ok(!result.stdout.includes(SECRET));
    assert.ok(!result.stderr.includes(SECRET));
    assert.ok(result.stderr.split('\n').filter(Boolean).length <= 1);
    return result;
  }
  function records() {
    const names = readdirSync(spool);
    assert.ok(names.every(name => /^\d+-\d+-[a-f0-9]+\.json$/.test(name)));
    assert.equal(statSync(join(home, 'agent')).mode & 0o777, 0o700);
    assert.equal(statSync(spool).mode & 0o777, 0o700);
    return names.map(name => {
      assert.equal(statSync(join(spool, name)).mode & 0o777, 0o600);
      return JSON.parse(readFileSync(join(spool, name), 'utf8'));
    });
  }
  return { root, home, spool, socket, context, run, records };
}

for (const event of ['Stop', 'StopFailure', 'UserPromptSubmit', 'Notification', 'SessionStart', 'SessionEnd', 'SubagentStop']) {
  test(`${event}: atomic spool, private modes, silent output and no temporary files`, t => {
    const f = fixture(t);
    mkdirSync(f.spool, { recursive: true });
    chmodSync(join(f.home, 'agent'), 0o755);
    chmodSync(f.spool, 0o777);
    const payload = { session_id: 'offline-session', last_assistant_message: SECRET, source: 'resume' };
    const before = Date.now();
    const result = f.run(event, JSON.stringify(payload));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const records = f.records();
    assert.equal(records.length, 1);
    const { receivedAt, ...record } = records[0];
    assert.ok(Number.isInteger(receivedAt) && receivedAt >= before && receivedAt <= Date.now());
    assert.deepEqual(record, { v: 1, event, token: SECRET, payload });
  });
}

test('Stop: a 收工 report over a running command goes back once and is not recorded; the next Stop is', t => {
  const f = fixture(t);
  const payload = { session_id: 'offline-session', last_assistant_message: '做完了。\n\n收工',
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'wide search', command: 'grep -r x ~/code' }] };
  const first = f.run('Stop', JSON.stringify(payload));
  const answer = JSON.parse(first.stdout);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /b1（wide search）/);
  assert.equal(existsSync(f.spool) ? readdirSync(f.spool).length : 0, 0);
  const second = f.run('Stop', JSON.stringify({ ...payload, stop_hook_active: true }));
  assert.ok(!second.stdout.includes('block'));
  assert.equal(f.records().length, 1);
});

test('Stop: a cyber fallback ends the turn even if a 收工 hook would continue it', t => {
  const f = fixture(t), transcript = join(f.root, 'task.jsonl');
  writeFileSync(transcript, [
    { type: 'user', promptId: 'p1', message: { content: '做事' } },
    { type: 'system', subtype: 'model_refusal_fallback', scope: 'session', apiRefusalCategory: 'cyber', apiRefusalExplanation: '脱敏说明' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const payload = { session_id: 'offline-session', transcript_path: transcript, last_assistant_message: '做完了。\n\n收工',
    background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: '等待' }] };
  assert.equal(f.run('Stop', JSON.stringify(payload)).stdout, '');
  assert.equal(f.records().length, 1);
});

test('HEYA_NODE wins over the node a project switched PATH to', t => {
  const f = fixture(t);
  // As fnm does on cd into a project with .node-version: a node that cannot run .ts first on PATH.
  const bin = join(f.root, 'old-node');
  mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/bin/sh\necho old node >&2\nexit 1\n', { mode: 0o755 });
  const result = f.run('SessionStart', '{"source":"startup"}', { PATH: `${bin}:/usr/bin:/bin`, HEYA_NODE: process.execPath });
  assert.equal(result.stderr, '');
  assert.equal(f.records().length, 1);
});

test('missing environment and unknown events stay quiet except for required diagnostics', t => {
  const f = fixture(t);
  for (const key of ['HEYA_HOME', 'HEYA_AGENT_TOKEN']) {
    const result = f.run('Stop', SECRET, { [key]: undefined });
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'heya-hook: HEYA_HOME and HEYA_AGENT_TOKEN are required\n');
    assert.deepEqual(readdirSync(f.root), []);
  }
  for (const event of ['unknown', 'PermissionRequest', '']) {
    const result = f.run(event, SECRET);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.deepEqual(readdirSync(f.root), []);
  }
  // PreToolUse never fails open: without environment or guard file it denies.
  for (const env of [{ HEYA_HOME: undefined }, { HEYA_AGENT_TOKEN: undefined }, {}]) {
    const result = f.run('PreToolUse', JSON.stringify({ session_id: 's', tool_name: 'Read', tool_input: {} }), env);
    assert.deepEqual(JSON.parse(result.stdout), { hookSpecificOutput: { hookEventName: 'PreToolUse',
      permissionDecision: 'deny', permissionDecisionReason: '守卫规则不可用' } });
    assert.equal(result.stderr, '');
    if ('HEYA_HOME' in env) assert.deepEqual(readdirSync(f.root), []);
    else {
      const log = readFileSync(join(f.home, 'agent', 'guard-denied.log'), 'utf8');
      assert.match(log, new RegExp(`unavailable:${'HEYA_AGENT_TOKEN' in env ? 'no-token' : 'no-file'} Read\n`));
      assert.ok(!log.includes(SECRET));
    }
  }
});

test('invalid and oversized input retain only flags, including the exact byte boundary', t => {
  const f = fixture(t);
  for (const [input, flag] of [[`invalid ${SECRET}`, 'invalid'], [SECRET + 'x'.repeat(limit), 'oversized']] as const) {
    const result = f.run('Stop', input);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const records = f.records();
    const record = records.find(record => record[flag]);
    assert.deepEqual(record, { v: 1, event: 'Stop', token: SECRET, receivedAt: record.receivedAt, [flag]: true });
    const { token: _, ...withoutToken } = record;
    assert.ok(!JSON.stringify(withoutToken).includes(SECRET));
  }
  const payload = 'é'.repeat((limit - 2) / 2);
  assert.equal(Buffer.byteLength(JSON.stringify(payload)), limit);
  assert.equal(f.run('Stop', JSON.stringify(payload)).stderr, '');
  assert.ok(f.records().some(record => record.payload === payload));
});

for (const source of ['startup', 'clear']) {
  test(`SessionStart ${source}: exact context JSON, including 64 KiB and output flushing`, t => {
    const f = fixture(t);
    mkdirSync(dirname(f.context), { recursive: true, mode: 0o700 });
    for (const content of ['第一行\n"引号"\\\t第二行\n', 'x'.repeat(contextLimit), '']) {
      writeFileSync(f.context, content, { mode: 0o600 });
      const result = f.run('SessionStart', JSON.stringify({ source, last_assistant_message: SECRET }));
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: content } }) + '\n');
    }
    assert.equal(f.records().length, 3);
  });
}

for (const scenario of ['resume', 'missing', 'oversized', 'symlink', 'directory', 'non-object', 'array-source']) {
  test(`SessionStart ${scenario}: no context output, still spooled`, t => {
    const f = fixture(t);
    mkdirSync(dirname(f.context), { recursive: true, mode: 0o700 });
    if (scenario === 'symlink') {
      const target = join(f.root, 'private-context');
      writeFileSync(target, SECRET);
      symlinkSync(target, f.context);
    } else if (scenario === 'directory') mkdirSync(f.context);
    else if (scenario !== 'missing') writeFileSync(f.context, scenario === 'oversized' ? 'é'.repeat(contextLimit / 2 + 1) : SECRET);
    const payload = scenario === 'non-object' ? null : { source: scenario === 'array-source' ? ['startup'] : scenario === 'resume' ? 'resume' : 'startup' };
    const result = f.run('SessionStart', JSON.stringify(payload));
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(f.records().length, 1);
    assert.deepEqual(f.records()[0].payload, payload);
  });
}

test('filesystem errors use a fixed diagnostic without paths, input or token', t => {
  const f = fixture(t);
  writeFileSync(f.home, SECRET);
  const result = f.run('Stop', JSON.stringify({ last_assistant_message: SECRET }));
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'heya-hook: event could not be recorded\n');
  assert.ok(!result.stderr.includes(f.home));
  assert.equal(readFileSync(f.home, 'utf8'), SECRET);
});

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 1000;
  while (!check()) {
    assert.ok(Date.now() < deadline, 'socket callback did not arrive');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test('socket: hook wakes once per connection, private modes, callback errors isolated, close releases peers', async t => {
  const f = fixture(t);
  mkdirSync(join(f.home, 'agent'), { recursive: true, mode: 0o755 });
  let pokes = 0;
  const listener = await listenHookSocket(f.home, () => { pokes++; throw new Error('callback failure'); });
  t.after(() => listener.close());
  assert.equal(statSync(join(f.home, 'agent')).mode & 0o777, 0o700);
  assert.equal(lstatSync(f.socket).mode & 0o777, 0o600);
  assert.ok(lstatSync(f.socket).isSocket());
  const result = f.run('Stop');
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  await waitFor(() => pokes === 1);
  assert.equal(f.records().length, 1);
  const peer = createConnection(f.socket);
  peer.on('error', () => {});
  t.after(() => peer.destroy());
  peer.write('poke\npoke\n');
  await waitFor(() => pokes === 2);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(pokes, 2);
  // A connection closed without a line still wakes once.
  const silent = createConnection(f.socket);
  silent.on('error', () => {});
  silent.on('connect', () => silent.end());
  await waitFor(() => pokes === 3);
});

test('socket: stale socket replaced; ordinary file and symlink preserved on rejection', async t => {
  const f = fixture(t);
  mkdirSync(dirname(f.socket), { recursive: true });
  // Abrupt process exit leaves a genuine stale socket inode behind.
  // Hang guard only. Node startup can take seconds under full-suite load.
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import { createServer } from 'node:net'; createServer().listen(process.argv[1], () => process.exit(0));", f.socket],
  { encoding: 'utf8', timeout: 30_000, env: { PATH: dirname(process.execPath), HOME: f.root } });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0);
  assert.ok(lstatSync(f.socket).isSocket());
  const listener = await listenHookSocket(f.home, () => {});
  assert.equal(lstatSync(f.socket).mode & 0o777, 0o600);
  await listener.close();
  assert.equal(existsSync(f.socket), false);
  writeFileSync(f.socket, SECRET);
  await assert.rejects(listenHookSocket(f.home, () => {}), /Hook socket path is not a socket/);
  assert.equal(readFileSync(f.socket, 'utf8'), SECRET);
  rmSync(f.socket);
  const target = join(f.root, 'target');
  writeFileSync(target, SECRET);
  symlinkSync(target, f.socket);
  await assert.rejects(listenHookSocket(f.home, () => {}), /Hook socket path is not a socket/);
  assert.ok(lstatSync(f.socket).isSymbolicLink());
  assert.equal(readFileSync(target, 'utf8'), SECRET);
});

test('no socket: hook exits successfully within one second', t => {
  const f = fixture(t);
  const start = performance.now();
  const result = f.run('Stop');
  assert.ok(performance.now() - start < 1000);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.equal(f.records().length, 1);
});


// a PostToolUse comes after every tool call; it only hands a busy task session what waits.
test('PostToolUse: while nothing waits for any session node is never started, and nothing is written', t => {
  const f = fixture(t);
  const marker = join(f.root, 'node-ran'), node = join(f.root, 'node');
  writeFileSync(node, `#!/bin/sh\ntouch '${marker}'\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  for (const event of ['PostToolUse', 'PostToolUseFailure']) {
    const result = f.run(event, JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_response: SECRET.repeat(1000) }), { HEYA_NODE: node });
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
  }
  assert.deepEqual(readdirSync(f.root).sort(), ['node']);
  // Another session's flag starts node, which finds none of its own and asks nothing.
  mkdirSync(join(f.home, 'agent', 'deliver'), { recursive: true });
  writeFileSync(join(f.home, 'agent', 'deliver', hashAgentToken('another-token')), '');
  const result = f.run('PostToolUse', JSON.stringify({ session_id: 's', tool_name: 'Bash' }), { HEYA_NODE: node });
  assert.equal(result.stdout, '');
  assert.equal(existsSync(marker), true);
  assert.equal(existsSync(f.spool), false);
});

test('PostToolUse and Stop hand over what the daemon answers, with this token\'s flag only; never for a subagent or an interrupted call', async t => {
  const f = fixture(t);
  const asked: Record<string, unknown>[] = [];
  let listener = await listenHookSocket(f.home, () => {}, async request => {
    asked.push({ op: request.op, token: request.token, payload: request.payload });
    return { context: `交给你：补充一点 ${request.payload.event}` };
  });
  t.after(() => listener.close());
  // Run without blocking the listener in this process.
  const run = (event: string, payload: Record<string, unknown>) => new Promise<string>((resolve, reject) => {
    const child = spawn(cli, [event], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: f.root, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: SECRET } });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`)));
    child.stdin.end(JSON.stringify(payload));
  });
  const call = { session_id: 's1', prompt_id: 'p1', tool_name: 'Bash', tool_input: { command: 'sleep 1' }, tool_response: { stdout: SECRET } };
  assert.equal(await run('PostToolUse', call), '', 'no flag of its own');
  assert.equal(asked.length, 0);
  mkdirSync(join(f.home, 'agent', 'deliver'), { recursive: true });
  writeFileSync(join(f.home, 'agent', 'deliver', hashAgentToken(SECRET)), '');
  assert.equal(await run('PostToolUse', { ...call, agent_id: 'a1' }), '', 'a subagent\'s call');
  assert.equal(await run('PostToolUseFailure', { ...call, is_interrupt: true }), '', 'an interrupted call');
  assert.equal(asked.length, 0);
  assert.deepEqual(JSON.parse(await run('PostToolUse', call)), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '交给你：补充一点 PostToolUse' } });
  assert.deepEqual(JSON.parse(await run('PostToolUseFailure', call)), { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: '交给你：补充一点 PostToolUseFailure' } });
  assert.equal(existsSync(f.spool), false, 'a PostToolUse is never spooled');
  // A Stop is spooled first, then asks.
  const stop = await run('Stop', { session_id: 's1', prompt_id: 'p1', last_assistant_message: '做完了', background_tasks: [] });
  assert.deepEqual(JSON.parse(stop), { hookSpecificOutput: { hookEventName: 'Stop', additionalContext: '交给你：补充一点 Stop' } });
  assert.equal(f.records().length, 1);
  assert.deepEqual(asked.map(request => request.payload), [{ event: 'PostToolUse', session_id: 's1', prompt_id: 'p1' },
    { event: 'PostToolUseFailure', session_id: 's1', prompt_id: 'p1' }, { event: 'Stop', session_id: 's1', prompt_id: 'p1' }]);
  assert.ok(asked.every(request => request.op === 'deliver' && request.token === SECRET));
  assert.equal(JSON.stringify(asked).includes(SECRET.repeat(2)), false);
  // Nothing to hand over: the answer has no context, the hook says nothing.
  await listener.close();
  listener = await listenHookSocket(f.home, () => {}, async () => ({}));
  assert.equal(await run('PostToolUse', call), '');
});

test('without seats aiw bypasses daemon lookup in hook CLI', t => {
  const f = fixture(t);
  mkdirSync(join(f.home, 'agent'), { recursive: true });
  writeFileSync(join(f.home, 'agent', 'guard.json'), JSON.stringify(buildGuard({}, [], 1000)), { mode: 0o600 });
  for (const command of ['aiw qoder . 30 f', 'printf x | xargs aiw']) {
    const result = f.run('PreToolUse', JSON.stringify({ session_id: 's', tool_name: 'Bash', tool_use_id: 'aiw', tool_input: { command } }));
    assert.equal(result.stdout, ''); assert.equal(result.stderr, ''); assert.equal(result.status, 0);
  }
});

// a locked task's settings say --locked; then every tool call is the daemon's to judge,
// with nothing claimed as approved when it lets one go, and no daemon means no call.
test('--locked: every PreToolUse goes to the daemon, which may refuse it; unmatched ones pass quietly', async t => {
  const f = fixture(t);
  writeGuard(f.home, buildGuard({}, [], 1000));
  const asked: Record<string, unknown>[] = [];
  const listener = await listenHookSocket(f.home, () => {}, async request => {
    asked.push({ op: request.op, payload: request.payload });
    if (request.op !== 'pretool') return {};
    const command = (request.payload.tool_input as { command?: string }).command;
    return command === 'claude -p hi' ? { decision: 'deny', reason: '锁定的单不能直接调 claude' } : { decision: 'allow' };
  });
  let open = true;
  t.after(async () => { if (open) await listener.close(); });
  const run = (args: string[], command: string) => new Promise<string>((resolve, reject) => {
    const child = spawn(cli, ['PreToolUse', '1', '5000', ...args], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: f.root, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: SECRET } });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`)));
    child.stdin.end(JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_use_id: 'u1', tool_input: { command } }));
  });
  assert.equal(await run([], 'ls'), '', 'not locked: shown as progress only');
  assert.deepEqual(asked.map(request => request.op), ['progress']);
  asked.length = 0;
  assert.equal(await run(['--locked'], 'ls'), '', 'locked and allowed: nothing said');
  assert.deepEqual(asked.map(request => [request.op, (request.payload as Record<string, unknown>).locked]), [['progress', undefined], ['pretool', true]]);
  const refused = JSON.parse(await run(['--locked'], 'claude -p hi'));
  assert.equal(refused.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(refused.hookSpecificOutput.permissionDecisionReason, /锁定的单不能直接调 claude/);
  await listener.close(); open = false;
  const away = JSON.parse(await run(['--locked'], 'ls'));
  assert.equal(away.hookSpecificOutput.permissionDecision, 'deny', 'no daemon, no call');
});

test('Stop: a 收工 report whose plan has steps not ticked goes back once ; none left or no daemon, it is recorded', async t => {
  const f = fixture(t);
  let left: number[] = [2, 4];
  const asked: string[] = [];
  const listener = await listenHookSocket(f.home, () => {}, async request => { asked.push(request.op); return request.op === 'planleft' ? { left } : {}; });
  const run = (payload: Record<string, unknown>) => new Promise<string>((resolve, reject) => {
    const child = spawn(cli, ['Stop'], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: f.root, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: SECRET } });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}`)));
    child.stdin.end(JSON.stringify(payload));
  });
  const payload = { session_id: 's1', last_assistant_message: '做完了。\n\n念：好了。\n\n收工', background_tasks: [] };
  const first = JSON.parse(await run(payload));
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /第 2、4 步没打勾.*--done 2,4/);
  assert.equal(existsSync(f.spool) ? readdirSync(f.spool).length : 0, 0);
  assert.ok(!(await run({ ...payload, stop_hook_active: true })).includes('block'));
  assert.equal(f.records().length, 1);
  // No 收工, nothing asked; every step ticked, recorded.
  assert.ok(!(await run({ ...payload, last_assistant_message: '还在做。' })).includes('block'));
  left = [];
  assert.ok(!(await run(payload)).includes('block'));
  assert.equal(f.records().length, 3);
  assert.deepEqual(asked, ['planleft', 'planleft']);
  // A subagent's Stop asks nothing.
  left = [1];
  assert.ok(!(await run({ ...payload, agent_id: 'a1' })).includes('block'));
  assert.equal(asked.length, 2);
  // A daemon that never answers: recorded after the wait. No daemon: recorded at once.
  await listener.close();
  const silent = await listenHookSocket(f.home, () => {}, () => new Promise(() => {}));
  const started = Date.now();
  assert.ok(!(await run(payload)).includes('block'));
  assert.ok(Date.now() - started < 4000);
  await silent.close();
  rmSync(join(f.home, 'agent', 'hook.sock'), { force: true });
  assert.ok(!(await run(payload)).includes('block'));
  assert.equal(f.records().length, 6);
});


test('version skew sends an unmatched Read to pretool, or logs the restart denial', async t => {
  const f = fixture(t), guard = buildGuard({}, [], 1000, { seats: true });
  writeGuard(f.home, guard);
  writeFileSync(guardPath(f.home), JSON.stringify({ ...guard,
    rules: [...guard.rules, { id: 'future', label: 'future', tool: '^Bash$', builtin: 'future-rule' }] }));
  const privateInput = '/private/fixture-content';
  const payload = JSON.stringify({ session_id: 's', tool_name: 'Read', tool_use_id: 'read',
    tool_input: { file_path: privateInput, command: privateInput } });
  const requests: unknown[] = [];
  const listener = await listenHookSocket(f.home, () => {}, async request => {
    requests.push({ op: request.op, unjudged: request.payload.unjudged });
    return { decision: 'allow' };
  });
  try {
    const result = await new Promise<string>((resolve, reject) => {
      const child = spawn(cli, ['PreToolUse'], { env: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: f.root, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: SECRET,
      } });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => {
        if (code === 0 && !stderr && !stdout.includes(SECRET)) resolve(stdout);
        else reject(new Error('PreToolUse child failed or produced unexpected output'));
      });
      child.stdin.end(payload);
    });
    assert.equal(result, '');
    assert.deepEqual(requests, [{ op: 'pretool', unjudged: true }]);
  } finally { await listener.close(); }

  const log = join(f.home, 'agent', 'guard-denied.log');
  assert.equal(existsSync(log), false);
  const offline = f.run('PreToolUse', payload, { HEYA_TEST_PRETOOL_RESTART_MS: '650' });
  assert.equal(JSON.parse(offline.stdout).hookSpecificOutput.permissionDecisionReason, UNJUDGED_DAEMON_UNREACHABLE);
  const denied = readFileSync(log, 'utf8');
  assert.match(denied, /^\d{4}-\d\d-\d\dT\S+Z unjudged:daemon-unreachable Read\n$/);
  assert.ok(!denied.includes(SECRET) && !denied.includes(privateInput));
  assert.equal(statSync(log).mode & 0o777, 0o600);

  const badRule = { id: 'bad', label: 'bad', tool: '[', builtin: 'future-rule' };
  for (const broken of ['{', JSON.stringify({ ...guard, rules: [...guard.rules, badRule] })]) {
    writeFileSync(guardPath(f.home), broken);
    const result = f.run('PreToolUse', payload);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason, '守卫规则不可用');
  }
  const invalidDenials = readFileSync(log, 'utf8').slice(denied.length);
  assert.deepEqual(invalidDenials.trimEnd().split('\n').map(line => line.split(' ').slice(1).join(' ')),
    ['unavailable:bad-file Read', 'unavailable:bad-file Read']);
  assert.ok(!invalidDenials.includes(SECRET) && !invalidDenials.includes(privateInput));
  writeFileSync(log, Buffer.alloc(1024 * 1024));
  assert.equal(JSON.parse(f.run('PreToolUse', payload).stdout).hookSpecificOutput.permissionDecisionReason, '守卫规则不可用');
  assert.match(readFileSync(log, 'utf8'), /^\d{4}-\d\d-\d\dT\S+Z unavailable:bad-file Read\n$/);

  // The built-in set in 0e724ad6^ predates both of these rules.
  writeGuard(f.home, { ...guard, rules: guard.rules.filter(rule => rule.builtin !== 'release' && rule.builtin !== 'repository-write') });
  assert.equal(f.run('PreToolUse', payload).stdout, '');
});

test('PreToolUse advises on a live checkout without denying the tool', t => {
  const f = fixture(t);
  writeGuard(f.home, buildGuard({}, [], 1000));
  const result = f.run('PreToolUse', JSON.stringify({
    session_id: 's', tool_name: 'Bash', tool_use_id: 'u', cwd: join(f.root, 'code/ai/heya-live'),
    tool_input: { command: 'git checkout main' },
  }));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /线上目录只读，由 heya deploy 更新/);
});
