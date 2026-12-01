import { test, type TestContext } from 'node:test';
import { APPROVAL_RESET, DAEMON_UNREACHABLE, MODEL_REVIEWED, ownerApproved } from '../src/agent/guard.ts';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { DELIVERY_WAIT_MS } from '../src/computers/forwarded.ts';
import { Store, taskLogical } from '../src/store/index.ts';
import { homeWithCatalog, homeWithConfig, lines, start, waitFor } from './prelaunch-helpers.ts';

const OWNER = '111', HOME_CHANNEL = 'home-channel', SHARED_CHANNEL = 'shared-channel';
const SECRET = 'SECRET-agent-daemon-private-message';
const input = (id: string, channelId?: string): InboundMessage => ({ id, requestId: `discord:${id}`,
  authorId: OWNER, dm: channelId === undefined, channelId, content: SECRET });

// The real daemon and hook CLI run in the child; only the external herdr service is fake.
const driverSource = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
const home = process.env.HEYA_HOME!;
for (const method of ['log', 'error'] as const) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    appendFileSync(join(home, 'logs', method === 'error' ? 'daemon.err.log' : 'daemon.out.log'), args.join(' ') + '\\n');
    original(...args);
  };
}
let workspaceEnv: Record<string, string> = {}, started = false, failed = false, turns = 0;
// Run heya's hook exactly as Claude would: the command from this start's settings (the last entry
// of an event; rtk's precedes it on PreToolUse), through a shell.
function runHook(event, payload) {
  const { settingsPath } = JSON.parse(readFileSync(join(home, 'start-claude.json'), 'utf8'));
  const command = JSON.parse(readFileSync(settingsPath, 'utf8')).hooks[event].at(-1).hooks[0].command;
  const hook = spawnSync('/bin/sh', ['-c', command], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 5000,
    env: { ...process.env, ...workspaceEnv } });
  if (hook.status !== 0 || hook.error || hook.stderr) throw new Error('Fake hook failed');
  return hook.stdout;
}
// Synchronous hooks block until the owner answers, so they must not block this
// process: the daemon answering them runs here too.
function runHookAsync(event, payload) {
  const { settingsPath } = JSON.parse(readFileSync(join(home, 'start-claude.json'), 'utf8'));
  const command = JSON.parse(readFileSync(settingsPath, 'utf8')).hooks[event].at(-1).hooks[0].command;
  const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, ...workspaceEnv } });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(JSON.stringify(payload));
  return new Promise(resolve => child.on('close', () => resolve(stdout.trim())));
}
const agent = { pane_id: 'pane-1', agent_status: 'idle' as const };
// What the owner and the task see: the batch's words without the transport line and
// marker heya appends. Claude submits them with the prompt, so both ways in —
// typed after the start, or given at the start  — must answer the same length.
function words(text) {
  return text.replace(/\\n（下一行是传输记号，不用回应，也不要复述）\\n\\[heya-delivery:v1:[0-9a-f]{32}\\]$/, '');
}
// A prompt the agent takes, typed or given at its start: the hooks Claude would fire.
function submit(text) {
  const mode = process.env.HEYA_TEST_AGENT_MODE;
  if (mode === 'silent') return;
  const prompt_id = randomUUID();
  if (mode === 'guard' || mode === 'ask' || mode === 'review') {
    runHook('UserPromptSubmit', { session_id: 's1', prompt_id, prompt: text });
    const turn = ++turns;
    const [event, payload] = mode === 'guard' || mode === 'review'
      ? ['PreToolUse', { session_id: 's1', tool_name: 'Bash', tool_use_id: 'toolu_' + turn, tool_input: { command: mode === 'review' ? 'chrome-use click @e1' : 'git push --force origin main' } }]
      : ['PermissionRequest', { session_id: 's1', tool_name: 'AskUserQuestion', tool_input: { questions: [
        { question: '选哪个？', header: '方案', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] } }];
    void runHookAsync(event, payload).then(output => runHook('Stop', { session_id: 's1', prompt_id, last_assistant_message: '结果：' + output }));
    return;
  }
  // The first turn ends without Stop: an API error, or a lost Stop followed by the idle notification.
  const end = ++turns === 1 && (mode === 'stop-failure' || mode === 'transient-failure')
    ? ['StopFailure', { session_id: 's1', prompt_id, error: mode === 'transient-failure' ? 'server_error' : 'invalid_request', last_assistant_message: '请求参数出错了' }]
    : turns === 1 && mode === 'idle-without-stop'
      ? ['Notification', { session_id: 's1', prompt_id, notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }]
      : ['Stop', { session_id: 's1', prompt_id, last_assistant_message: '分身回复：' + words(text).length }];
  for (const [event, payload] of [['UserPromptSubmit', { session_id: 's1', prompt_id, prompt: text }], end]) runHook(event, payload);
}
const clock = join(home, 'clock');
await daemon(home, {
  ...(existsSync(clock) ? { now: () => new Date(Number(readFileSync(clock, 'utf8'))) } : {}),
  herdr(config) {
  writeFileSync(join(home, 'herdr-config.json'), JSON.stringify(config));
  return {
    async sessionRunning() { return true; },
    async createWorkspace(options) {
      workspaceEnv = options.env;
      writeFileSync(join(home, 'workspace-env.json'), JSON.stringify(workspaceEnv), { mode: 0o600 });
      if (process.env.HEYA_TEST_AGENT_MODE === 'pump-failure' && !failed) {
        failed = true;
        // Keep the failure asynchronous while the main loop continues to wake the router.
        await new Promise(resolve => setTimeout(resolve, 150));
        throw new Error('SECRET-agent-daemon-private-message ' + workspaceEnv.HEYA_AGENT_TOKEN);
      }
      return { paneId: 'pane-1', workspaceId: 'workspace-1', terminalId: 'terminal-1' };
    },
    async paneTerminal() { return 'terminal-1'; },
    async closeWorkspace() {},
    async startClaude(options) {
      started = true;
      writeFileSync(join(home, 'start-claude.json'), JSON.stringify(options));
      if (process.env.HEYA_TEST_AGENT_MODE === 'slow-start') await new Promise(resolve => setTimeout(resolve, 4000));
      // A reused pane retains its environment across daemon restarts.
      if (!workspaceEnv.HEYA_AGENT_TOKEN) workspaceEnv = JSON.parse(readFileSync(join(home, 'workspace-env.json'), 'utf8'));
      runHook('SessionStart', { session_id: 's1', source: 'startup' });
      // The first prompt of a new session goes in at the start: Claude submits it itself.
      if (options.prompt !== undefined) {
        appendFileSync(join(home, 'prompts.jsonl'), JSON.stringify({ name: 'agent', length: words(options.prompt).length }) + '\\n');
        submit(options.prompt);
      }
      return { status: 'ready', agent };
    },
    async getAgent() { return started ? agent : undefined; },
    async readAgent() { return ''; },
    async prompt(name, text) {
      appendFileSync(join(home, 'prompts.jsonl'), JSON.stringify({ name, length: words(text).length, continuation: text.includes('上一条回复因网络或服务端中断'), ownerRepeated: text.includes(${JSON.stringify(SECRET)}) }) + '\\n');
      submit(text);
    },
  };
} });
`;

function readRows(home: string, sql: string) {
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true, timeout: 5000 }); // a short wait for the daemon's own writes when the machine is busy
  try { return db.prepare(sql).all(); } finally { db.close(); }
}

function fixture(t: TestContext, agent = true, extra: Record<string, unknown> = {}) {
  const home = agent ? homeWithCatalog(extra) : homeWithConfig(extra);
  const driver = join(home, 'driver.ts');
  mkdirSync(join(home, 'logs'));
  writeFileSync(driver, driverSource);
  const children: ReturnType<typeof start>[] = [];
  const launch = (mode: 'reply' | 'silent' | 'pump-failure' | 'slow-start' | 'stop-failure' | 'transient-failure' | 'idle-without-stop' | 'guard' | 'ask' | 'review') => {
    const previous = process.env.HEYA_TEST_AGENT_MODE;
    process.env.HEYA_TEST_AGENT_MODE = mode;
    try {
      const child = start(home, driver);
      children.push(child);
      return child;
    } finally {
      if (previous === undefined) delete process.env.HEYA_TEST_AGENT_MODE;
      else process.env.HEYA_TEST_AGENT_MODE = previous;
    }
  };
  const assertPrivate = () => {
    const output = children.map(child => child.stderr()).join('\n') + readdirSync(join(home, 'logs'))
      .map(name => readFileSync(join(home, 'logs', name), 'utf8')).join('\n');
    assert.ok(!output.includes(SECRET), 'stderr and logs must omit message bodies');
    if (existsSync(join(home, 'workspace-env.json'))) {
      const env = JSON.parse(readFileSync(join(home, 'workspace-env.json'), 'utf8'));
      assert.equal(env.HEYA_HOME, home);
      assert.match(env.HEYA_AGENT_TOKEN, /^[a-f0-9]{64}$/);
      assert.ok(!output.includes(env.HEYA_AGENT_TOKEN), 'stderr and logs must omit the injected fake-service token');
    }
  };
  t.after(async () => {
    try {
      for (const child of children) { child.child.kill('SIGKILL'); await child.exited; }
      assertPrivate();
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  return { home, launch, assertPrivate,
    send(id: string) { appendFileSync(join(home, 'inbox'), JSON.stringify(input(id)) + '\n'); },
    write(line: Record<string, unknown>) { appendFileSync(join(home, 'inbox'), JSON.stringify(line) + '\n'); },
    outbox: () => lines(join(home, 'outbox')),
    prompts: () => lines(join(home, 'prompts.jsonl')),
    status: (id: string) => readRows(home, `SELECT status FROM agent_requests WHERE requestId='discord:${id}'`)[0]?.status,
  };
}

async function stopDaemon(child: ReturnType<typeof start>) {
  child.child.kill('SIGTERM');
  await waitFor(() => child.child.exitCode !== null || child.child.signalCode !== null, 10_000);
  assert.deepEqual(await child.exited, { code: 0, signal: null });
}

async function socketClosed(home: string) {
  const code = await new Promise<string | undefined>((resolve, reject) => {
    const socket = createConnection(join(home, 'agent', 'hook.sock'));
    socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('Socket check timed out')); });
    socket.once('connect', () => { socket.destroy(); reject(new Error('Hook socket still accepts connections')); });
    socket.once('error', (error: NodeJS.ErrnoException) => { socket.destroy(); resolve(error.code); });
  });
  assert.ok(code === 'ENOENT' || code === 'ECONNREFUSED');
}

test('agent daemon: startup writes the nine default guard rules', { timeout: 25_000 }, async t => {
  const f = fixture(t);
  f.launch('reply');
  await waitFor(() => existsSync(join(f.home, 'agent', 'guard.json')));
  const guardIds = JSON.parse(readFileSync(join(f.home, 'agent', 'guard.json'), 'utf8')).rules.map((rule: { id: string }) => rule.id);
  for (const id of ['mail-send', 'message-send', 'discord-send', 'wechat-send', 'feishu-send',
    'feishu-chat-admin', 'bitwarden-read', 'onepassword-read', 'profile-reveal']) assert.ok(guardIds.includes(id), id);
});

test('agent daemon: owner DM uses hooks and outbox, bypasses core, and releases the socket on shutdown', { timeout: 25_000 }, async t => {
  const f = fixture(t), child = f.launch('reply');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('reply');
  await waitFor(() => f.outbox().length === 1);
  await waitFor(() => f.status('reply') === 'answered');
  assert.deepEqual(f.outbox().map(row => [row.to, row.content, row.replyTo]),
    [[OWNER, `分身回复：${SECRET.length}`, 'reply']]);
  assert.ok(f.outbox().every(row => row.content !== 'done'));
  assert.equal(f.prompts().length, 1);
  assert.deepEqual(readRows(f.home, 'SELECT requestId FROM accepted_requests').map(row => row.requestId), ['discord:reply']);
  assert.equal(readRows(f.home, 'SELECT destination FROM request_destinations')[0]?.destination, OWNER);
  const settings = JSON.parse(readFileSync(join(f.home, 'agent', 'claude-settings-1.json'), 'utf8'));
  // Guard rules and the persona are in place before the agent starts.
  assert.ok(JSON.parse(readFileSync(join(f.home, 'agent', 'guard.json'), 'utf8')).rules.length > 0);
  assert.match(readFileSync(join(f.home, 'agent', 'home', 'CLAUDE.md'), 'utf8'), /你是 Heya，用户的个人助手/);
  assert.ok(settings.hooks.Stop[0].hooks[0].command.includes(join(process.cwd(), 'bin/heya-hook')));
  const config = JSON.parse(readFileSync(join(f.home, 'herdr-config.json'), 'utf8'));
  assert.equal(config.kind, 'claude');
  assert.equal(config.herdrSession, 'heya');
  await stopDaemon(child);
  await socketClosed(f.home);
  f.assertPrivate();
});

test('后台没有外部事件时，空闲任务排队满 5 分钟自动放开并重送', { timeout: 25_000 }, async t => {
  const f = fixture(t), createdAt = Date.now(), dueAt = createdAt + DELIVERY_WAIT_MS;
  const clock = join(f.home, 'clock');
  writeFileSync(clock, String(dueAt - 1));
  const store = new Store(join(f.home, 'heya.db'));
  try {
    const task = store.createAgentTask({ title: '排队任务', cwd: f.home, kind: 'claude', model: null,
      effort: null, outlet: 'app' }, () => SECRET, createdAt);
    store.setAgentTaskStatus(task.id, 'idle', createdAt);
    store.holdAgentQueue(taskLogical(task.id), createdAt);
  } finally { store.close(); }

  const child = f.launch('reply');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  await delay(1200); // Give the daemon a periodic pass just before the deadline.
  assert.equal(readRows(f.home, 'SELECT autoRetryAt FROM agent_requests')[0]?.autoRetryAt, null);
  assert.equal(readRows(f.home, 'SELECT logical FROM agent_queue_holds').length, 1);

  writeFileSync(clock + '.next', String(dueAt));
  renameSync(clock + '.next', clock);
  await waitFor(() => f.prompts().length === 1);
  assert.equal(readRows(f.home, 'SELECT autoRetryAt FROM agent_requests')[0]?.autoRetryAt, dueAt);
  assert.equal(readRows(f.home, 'SELECT logical FROM agent_queue_holds').length, 0);
  await stopDaemon(child);
});

test('agent daemon: restart marks sending uncertain once without resending', { timeout: 30_000 }, async t => {
  const f = fixture(t), first = f.launch('silent');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('uncertain');
  await waitFor(() => f.status('uncertain') === 'sending');
  await waitFor(() => f.prompts().length === 1);
  assert.deepEqual(f.outbox(), []);
  await stopDaemon(first);
  await socketClosed(f.home);
  const second = f.launch('reply');
  await waitFor(() => f.outbox().length === 1);
  await waitFor(() => f.status('uncertain') === 'uncertain');
  assert.equal(f.outbox()[0].to, OWNER);
  assert.match(String(f.outbox()[0].content), /不确定 Heya 收到没有/);
  // A later request confirms that the restarted daemon is live in reply mode.
  f.send('after-restart');
  await waitFor(() => f.outbox().length === 2);
  await waitFor(() => f.status('after-restart') === 'answered');
  assert.equal(f.prompts().length, 2);
  assert.equal(f.outbox().filter(row => String(row.content).includes('不确定 Heya 收到没有')).length, 1);
  assert.equal(f.outbox().filter(row => String(row.content).startsWith('分身回复：')).length, 1);
  await stopDaemon(second);
  await socketClosed(f.home);
  f.assertPrivate();
});

test('agent daemon: slow cold start leaves admission and inbox offsets live', { timeout: 25_000 }, async t => {
  const f = fixture(t), child = f.launch('slow-start');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('first');
  await waitFor(() => existsSync(join(f.home, 'start-claude.json')));
  await delay(1000);
  const sentAt = performance.now();
  f.send('second');
  await waitFor(() => f.status('second') === 'queued', 1500);
  assert.ok(performance.now() - sentAt < 1500, 'second DM must be queued within 1.5 seconds during startClaude');
  // the first batch is handed to the start before its process exists, so it
  // is already sending (its receipt written against this start's generation) while
  // startClaude still runs. The second one has no start to carry it and stays queued.
  assert.equal(f.status('first'), 'sending');
  assert.deepEqual(f.prompts(), []);
  assert.deepEqual(f.outbox(), []);
  await waitFor(() => readRows(f.home, 'SELECT offset FROM inbox_offsets')[0]?.offset === readFileSync(join(f.home, 'inbox')).length, 1500);
  await waitFor(() => f.status('first') === 'answered' && f.status('second') === 'answered');
  await waitFor(() => f.outbox().length === f.prompts().length);
  const batches = readRows(f.home, 'SELECT batchId, count(*) AS count FROM agent_requests GROUP BY batchId ORDER BY min(createdAt)');
  assert.ok(batches.length === 1 || batches.length === 2);
  assert.deepEqual(f.prompts().map(row => row.length), batches.map(row =>
    SECRET.length * Number(row.count) + 2 * (Number(row.count) - 1)));
  assert.deepEqual(f.outbox().map(row => [row.to, row.content, row.replyTo]), batches.length === 1
    ? [[OWNER, `分身回复：${SECRET.length * 2 + 2}`, 'second']]
    : [[OWNER, `分身回复：${SECRET.length}`, 'first'], [OWNER, `分身回复：${SECRET.length}`, 'second']]);
  await stopDaemon(child);
  f.assertPrivate();
});

test('agent daemon: SIGTERM drains a slow start before closing the store', { timeout: 25_000 }, async t => {
  const f = fixture(t), child = f.launch('slow-start');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('shutdown');
  await waitFor(() => existsSync(join(f.home, 'start-claude.json')));
  await delay(1000);
  const stopping = stopDaemon(child);
  await waitFor(() => !existsSync(join(f.home, 'agent', 'hook.sock')));
  await socketClosed(f.home);
  assert.equal(child.child.exitCode, null, 'shutdown must wait while startClaude is still running');
  await stopping;
  // Ingesting SessionStart after the delayed start requires the store to remain open.
  assert.deepEqual(readRows(f.home, 'SELECT sessionId, status FROM agent_sessions').map(row => [row.sessionId, row.status]), [['s1', 'active']]);
  assert.doesNotMatch(child.stderr(), /Daemon cleanup failed|database.*closed|closed.*database|not open|Agent pump failed|"result":"failed"|shutdown deadline exceeded/i);
  f.assertPrivate();
});

for (const [mode, notice] of [
  ['stop-failure', /^Heya 这一轮因为 API 出错中断（请求被拒绝），结果未知，没有自动重试；需要的话请重发。\n请求参数出错了$/],
  ['idle-without-stop', /^Heya 这一轮停下了，但没收到它的回复，结果未知/],
] as const) {
  test(`agent daemon: a turn ending without Stop (${mode}) notifies once and the next DM still gets a reply`, { timeout: 25_000 }, async t => {
    const f = fixture(t), child = f.launch(mode);
    await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
    f.send('first');
    await waitFor(() => f.status('first') === 'uncertain');
    await waitFor(() => f.outbox().length === 1);
    assert.deepEqual([f.outbox()[0].to, f.outbox()[0].replyTo], [OWNER, 'first']);
    assert.match(String(f.outbox()[0].content), notice);
    f.send('second');
    await waitFor(() => f.status('second') === 'answered');
    await waitFor(() => f.outbox().length === 2);
    assert.deepEqual([f.outbox()[1].to, f.outbox()[1].content, f.outbox()[1].replyTo], [OWNER, `分身回复：${SECRET.length}`, 'second']);
    assert.equal(f.prompts().length, 2);
    await stopDaemon(child);
    await socketClosed(f.home);
    f.assertPrivate();
  });
}

test('agent daemon: absent config keeps core delivery and never creates a hook socket', { timeout: 25_000 }, async t => {
  const f = fixture(t, false), child = f.launch('reply');
  f.send('core');
  await waitFor(() => f.outbox().length === 1);
  assert.equal(f.outbox()[0].content, 'done');
  assert.equal(f.outbox()[0].to, OWNER);
  assert.equal(existsSync(join(f.home, 'herdr-config.json')), false);
  assert.equal(existsSync(join(f.home, 'agent', 'hook.sock')), false);
  await stopDaemon(child);
});

test('agent daemon: pump failure logs metadata only and the next iteration can reply', { timeout: 25_000 }, async t => {
  const f = fixture(t), child = f.launch('pump-failure');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('retry');
  await waitFor(() => child.stderr().includes('"event":"poke"'));
  const failures = child.stderr().split('\n').filter(line => line.startsWith('{') && JSON.parse(line).event === 'poke');
  assert.ok(failures.length > 0);
  for (const line of failures) assert.deepEqual(JSON.parse(line),
    { event: 'poke', logical: 'main', count: 0, length: 0, result: 'failed' });
  await waitFor(() => f.outbox().length === 1);
  await waitFor(() => f.status('retry') === 'answered');
  assert.equal(f.outbox()[0].content, `分身回复：${SECRET.length}`);
  assert.equal(f.prompts().length, 1);
  await stopDaemon(child);
  await socketClosed(f.home);
});

for (const channelId of [undefined, HOME_CHANNEL]) {
  test(`agent admission: ${channelId ? 'home channel' : 'DM'} persists destination before awaiting admit and recording request`, async () => {
    const message = input('root', channelId), order: string[] = [], requests = new Set<string>();
    const store = {
      hasRequest: (id: string) => requests.has(id),
      recordDestination(id: string, to: string) {
        assert.equal(id, message.requestId);
        assert.equal(to, channelId ? `channel:${HOME_CHANNEL}` : OWNER);
        order.push('destination');
      },
      recordRequest(id: string) { order.push('request'); requests.add(id); },
    };
    const core = { async submit() { assert.fail('root messages must bypass core'); } };
    const agent = {
      rootBound(m: InboundMessage) { assert.equal(m, message); return true; },
      async admit(m: InboundMessage) {
        assert.equal(m, message);
        assert.deepEqual(order, ['destination']);
        await Promise.resolve();
        assert.equal(requests.size, 0);
        order.push('admit');
      },
    };
    await acceptMessage(message, OWNER, store, core, () => {}, [HOME_CHANNEL], HOME_CHANNEL, agent);
    assert.deepEqual(order, ['destination', 'admit', 'request']);
    await acceptMessage(message, OWNER, store, core, () => {}, [HOME_CHANNEL], HOME_CHANNEL, agent);
    assert.deepEqual(order, ['destination', 'admit', 'request']);
  });
}

for (const withAgent of [true, false]) for (const channelId of [undefined, HOME_CHANNEL, SHARED_CHANNEL]) {
  test(`agent admission: ${withAgent ? 'rootBound false' : 'no agent'} keeps core behavior for ${channelId ?? 'DM'}`, async () => {
    const message = input('core', channelId), order: string[] = [];
    const store = {
      hasRequest: () => false,
      recordDestination(_id: string, to: string) { order.push(to); },
      recordRequest() { order.push('request'); },
    };
    const core = { async submit(m: InboundMessage) { assert.equal(m, message); order.push('submit'); } };
    const agent = { rootBound: () => false, admit() { assert.fail('non-root messages must use core'); } };
    await acceptMessage(message, OWNER, store, core, () => {}, [HOME_CHANNEL, SHARED_CHANNEL], HOME_CHANNEL,
      withAgent ? agent : undefined);
    assert.deepEqual(order, [...(channelId === SHARED_CHANNEL ? [] : [channelId ? `channel:${HOME_CHANNEL}` : OWNER]), 'submit', 'request']);
  });
}

test('agent admission: filtering and failed admission never record accepted requests', async () => {
  const message = input('failure'), order: string[] = [];
  const store = {
    hasRequest: () => false,
    recordDestination() { order.push('destination'); },
    recordRequest() { assert.fail('failed or rejected requests must remain unaccepted'); },
  };
  const core = { async submit() { assert.fail('must bypass core'); } };
  const agent = { rootBound: () => true, async admit() { order.push('admit'); throw new Error('admission failed'); } };
  await assert.rejects(acceptMessage(message, OWNER, store, core, () => {}, [], undefined, agent), /admission failed/);
  assert.deepEqual(order, ['destination', 'admit']);
  order.length = 0;
  for (const rejected of [{ ...message, authorId: 'other' }, { ...message, bot: true }, { ...message, content: ' ' },
    { ...message, dm: false, channelId: HOME_CHANNEL }]) {
    await acceptMessage(rejected, OWNER, store, core, () => {}, [], HOME_CHANNEL, agent);
  }
  assert.deepEqual(order, []);
});

const results = (f: ReturnType<typeof fixture>) => f.outbox().map(row => String(row.content)).filter(content => content.startsWith('结果：'))
  .map(content => JSON.parse(content.slice(3)).hookSpecificOutput);

test('agent daemon: a guarded command waits for owner approval; approve allows, reject denies', { timeout: 30_000 }, async t => {
  const f = fixture(t), child = f.launch('guard');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('g1');
  await waitFor(() => f.outbox().some(row => row.approvalId));
  const first = f.outbox().find(row => row.approvalId)!;
  assert.equal(first.to, OWNER);
  assert.match(String(first.content), /^heya 请求执行（强推）：\n为什么要批：命中「强推」，会用本地分支覆盖远端分支，远端上已有的提交可能被冲掉\n```bash\ngit push --force origin main/);
  f.write({ type: 'approval', approvalId: first.approvalId, decision: 'approve', authorId: OWNER });
  await waitFor(() => results(f).length === 1);
  assert.deepEqual(results(f)[0], { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: ownerApproved('discord') });
  await waitFor(() => f.status('g1') === 'answered');
  f.send('g2');
  await waitFor(() => f.outbox().filter(row => row.approvalId).length === 2);
  const second = f.outbox().filter(row => row.approvalId)[1];
  f.write({ type: 'approval', approvalId: second.approvalId, decision: 'reject', authorId: OWNER });
  await waitFor(() => results(f).length === 2);
  assert.equal(results(f)[1].permissionDecision, 'deny');
  assert.match(results(f)[1].permissionDecisionReason, /^用户拒绝了这个操作，不要换写法或换工具/);
  await stopDaemon(child);
  f.assertPrivate();
});

test('agent daemon: an unanswered approval expires to deny and a late click cannot approve', { timeout: 30_000 }, async t => {
  const f = fixture(t, true, { approval: { ttlMs: 1500 } }), first = f.launch('guard');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('late');
  await waitFor(() => results(f).length === 1, 10_000);
  assert.match(results(f)[0].permissionDecisionReason, /^用户没有在期限内批准/);
  const expired = f.outbox().find(row => row.approvalId)!;
  f.write({ type: 'approval', approvalId: expired.approvalId, decision: 'approve', authorId: OWNER });
  await waitFor(() => f.status('late') === 'answered');
  assert.equal(readRows(f.home, `SELECT status FROM approvals WHERE id='${expired.approvalId}'`)[0].status, 'expired');
  await stopDaemon(first);
});

test('agent daemon: questions reach the outlet as buttons; a press or a quoted reply answers', { timeout: 30_000 }, async t => {
  const f = fixture(t), child = f.launch('ask');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('q1');
  await waitFor(() => f.outbox().some(row => Array.isArray(row.actions)));
  const question = f.outbox().find(row => Array.isArray(row.actions))!;
  assert.equal(question.to, OWNER);
  assert.match(String(question.content), /^heya 提问（方案）：选哪个？\n1\. A\n2\. B/);
  const actions = question.actions as { id: string; label: string }[];
  assert.deepEqual(actions.map(action => action.label), ['A', 'B']);
  f.write({ type: 'action', actionId: actions[1].id, authorId: OWNER });
  await waitFor(() => results(f).length === 1);
  assert.deepEqual(results(f)[0].decision.updatedInput.answers, { '选哪个？': 'B' });
  await waitFor(() => f.status('q1') === 'answered');
  f.send('q2');
  await waitFor(() => f.outbox().filter(row => Array.isArray(row.actions)).length === 2);
  const second = f.outbox().filter(row => Array.isArray(row.actions))[1];
  f.write({ id: 'q2-reply', authorId: OWNER, dm: true, content: '都不要', replyToId: second.messageId });
  await waitFor(() => results(f).length === 2);
  assert.deepEqual(results(f)[1].decision.updatedInput.answers, { '选哪个？': '都不要' });
  // The quoted answer is not a new message to the agent.
  await waitFor(() => f.status('q2') === 'answered');
  assert.equal(f.prompts().length, 2);
  assert.equal(readRows(f.home, "SELECT count(*) AS n FROM agent_requests WHERE requestId='discord:q2-reply'")[0].n, 0);
  await stopDaemon(child);
  f.assertPrivate();
});

test('agent daemon: a restart while a hook waits denies it and voids the approval', { timeout: 30_000 }, async t => {
  const f = fixture(t), first = f.launch('guard');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('restart');
  await waitFor(() => f.outbox().some(row => row.approvalId));
  const waiting = f.outbox().find(row => row.approvalId)!;
  await stopDaemon(first);
  const second = f.launch('reply');
  await waitFor(() => results(f).length === 1);
  const { permissionDecision, permissionDecisionReason: reason } = results(f)[0];
  assert.equal(permissionDecision, 'deny');
  assert.ok(reason === APPROVAL_RESET || reason === DAEMON_UNREACHABLE, `unexpected restart reason: ${reason}`);
  f.write({ type: 'approval', approvalId: waiting.approvalId, decision: 'approve', authorId: OWNER });
  f.send('after');
  await waitFor(() => f.status('after') === 'answered');
  assert.equal(readRows(f.home, `SELECT status FROM approvals WHERE id='${waiting.approvalId}'`)[0].status, 'expired');
  await stopDaemon(second);
  f.assertPrivate();
});

test('agent daemon: heya schedules tick only with agent router and stay deduplicated after restart', { timeout: 30_000 }, async t => {
  // The zone named, so the time below is the daemon's: without one it takes the Mac's, and on a +0700 Mac
  // a minute ago in Shanghai was an hour ahead, never due.
  const f = fixture(t, true, { timezone: 'Asia/Shanghai' });
  const { Store } = await import('../src/store/index.ts');
  const { localTime } = await import('../src/schedule/index.ts');
  const store = new Store(join(f.home, 'heya.db'));
  const local = localTime(new Date(Date.now() - 60_000), 'Asia/Shanghai');
  store.createAgentSchedule({ title: '查一下', rule: { at: `${local.date} ${local.time.slice(0, 5)}` }, prompt: '查一下再回复' }, null, OWNER, Date.now());
  store.close();
  const first = f.launch('reply');
  await waitFor(() => readRows(f.home, "SELECT status FROM agent_requests WHERE requestId LIKE 'later:%'")[0]?.status === 'answered');
  assert.equal(readRows(f.home, 'SELECT * FROM agent_schedule_runs').length, 1);
  await waitFor(() => f.outbox().length === 1);
  await stopDaemon(first);
  const second = f.launch('reply');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  // SIGTERM waits for any tick already in progress, including the initial tick.
  await stopDaemon(second);
  assert.equal(readRows(f.home, "SELECT * FROM agent_requests WHERE requestId LIKE 'later:%'").length, 1);
  assert.equal(readRows(f.home, 'SELECT * FROM agent_schedule_runs').length, 1);
  assert.equal(f.outbox().length, 1);

  const light = fixture(t, false), lightStore = new Store(join(light.home, 'heya.db'));
  lightStore.createAgentSchedule({ title: '保留的', rule: { daily: '00:00' }, prompt: 'P' }, null, OWNER, Date.now());
  lightStore.close();
  const child = light.launch('reply');
  // Not the lock file: the daemon takes it before it handles SIGTERM, and a stop in between killed it
  // outright (code null, signal SIGTERM; #1250). Its pid goes into the store after the handler is on.
  const started = (): boolean => { try { return Number(readRows(light.home, "SELECT value FROM metadata WHERE key='pid'")[0]?.value) === child.child.pid; } catch { return false; } };
  await waitFor(started);
  await stopDaemon(child);
  assert.equal(readRows(light.home, 'SELECT * FROM agent_schedule_runs').length, 0);
});

test('agent daemon: on start, an ended main session whose transcript is still there gets a 0600 gzip copy', { timeout: 25_000 }, async t => {
  const f = fixture(t);
  const { Store } = await import('../src/store/index.ts');
  const transcript = join(f.home, 'old-session.jsonl');
  writeFileSync(transcript, JSON.stringify({ type: 'user', message: { content: '旧会话' } }) + '\n');
  const store = new Store(join(f.home, 'heya.db'));
  const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-old', cwd: f.home, tokenHash: 'a'.repeat(64) }, Date.now() - 60_000);
  store.setAgentTranscript(row.id, transcript);
  store.setAgentSessionStatus(row.id, 'ended', Date.now() - 1000);
  store.close();
  const child = f.launch('reply');
  const copy = join(f.home, 'agent', 'transcripts', `${row.id}.jsonl.gz`);
  await waitFor(() => readRows(f.home, 'SELECT sessionRow FROM agent_transcript_archives').length === 1);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(join(f.home, 'agent', 'transcripts')).mode & 0o777, 0o700);
  await stopDaemon(child);
});

for (const override of [false, true]) {
  test(`agent daemon: browser review uses ${override ? 'explicit review model' : 'config.model by default'} and writes enabled guard`, { timeout: 25000 }, async t => {
    const approved = { provider: 'faux', responses: ['{"risk":"low","decision":"allow"}'] };
    const f = fixture(t, true, { agent: { kind: 'claude', runtime: 'hc', review: override ? { model: approved } : {} },
      model: override ? { provider: 'faux', responses: ['not a review result'] } : approved });
    const child = f.launch('review');
    await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
    assert.deepEqual(JSON.parse(readFileSync(join(f.home, 'agent', 'guard.json'), 'utf8')).review, { enabled: true });
    f.send('review');
    await waitFor(() => results(f).length === 1);
    assert.deepEqual(results(f)[0], { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: MODEL_REVIEWED });
    assert.equal(readRows(f.home, 'SELECT * FROM approvals').length, 0);
    const logs = child.stderr().split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      .filter(row => row.event === 'browser-review');
    assert.equal(logs.length, 1); assert.equal(logs[0].risk, 'low'); assert.equal(logs[0].decision, 'allow');
    await stopDaemon(child); f.assertPrivate();
  });
}


test('agent daemon: server_error automatically continues in the same session without replaying owner words', { timeout: 50_000 }, async t => {
  const f = fixture(t), child = f.launch('transient-failure');
  await waitFor(() => existsSync(join(f.home, 'agent', 'hook.sock')));
  f.send('first');
  await waitFor(() => f.status('first') === 'queued');
  assert.equal(f.outbox().length, 0);
  await waitFor(() => f.status('first') === 'answered', 40_000);
  await waitFor(() => f.outbox().length === 1);
  assert.equal(f.prompts().length, 2);
  assert.equal(f.prompts()[1].continuation, true);
  assert.equal(f.prompts()[1].ownerRepeated, false);
  assert.equal(readRows(f.home, 'SELECT * FROM agent_sessions').length, 1);
  await stopDaemon(child); await socketClosed(f.home); f.assertPrivate();
});
