import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { CreateWorkspaceOptions, HerdrAgent, StartClaudeOptions, StartCodexOptions } from '../src/agent/herdr.ts';
import { localProcesses } from '../src/platform/index.ts';
import { privacyDir } from '../src/setup/privacy.ts';
import { MemoryKeychain } from '../src/providers/keychain.ts';
import { daemon, type DaemonOptions } from '../src/daemon/index.ts';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import { FileChannel } from '../src/channels/file/index.ts';
import { Store } from '../src/store/index.ts';
import { ChannelFatalError, type Channel, type InboundMessage, type OutboundMessage } from '../src/channels/types.ts';
import { doctor, EMPTY_MANIFEST, type Run } from '../src/setup/index.ts';
import { waitFor } from './prelaunch-helpers.ts';

const OWNER = '111';
const reply = (to: string, replyTo: string, content = `reply ${replyTo}`): OutboundMessage => ({ to, content, replyTo, chunk: 0, chunks: 1 });
// What the App channel hands over: a request it has verified, from no Discord account.
const appMessage = (id: string): InboundMessage => ({ id, requestId: `app:${id}`, authorId: 'app-device', dm: false, via: 'app', content: 'hello' });
const ownerDm = (id: string): InboundMessage => ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content: 'hello' });

// A channel that records what reaches it; its sends or receives can be held
// open, and an inbox item's `before` holds the receive just before it hands
// that message over. Without display it has no edit or typing.
function fakeChannel(name: string, events: string[], display = true) {
  const sent: OutboundMessage[] = [], typing: string[] = [], edits: { to: string; id: string; content: string }[] = [];
  const inbox: { message: InboundMessage; offset: number; before?: Promise<void> }[] = [];
  let sendGate: Promise<void> | undefined, receiveGate: Promise<void> | undefined, receives = 0, receiveError: unknown;
  const releases: (() => void)[] = [];
  const hold = (set: (gate: Promise<void> | undefined) => void) => {
    let open!: () => void;
    set(new Promise<void>(resolve => { open = resolve; }));
    const release = () => { set(undefined); open(); };
    releases.push(release);
    return release;
  };
  const channel: Channel = {
    async receive(accept) {
      receives++;
      if (receiveError !== undefined) {
        events.push(`${name}:receive-failed`);
        throw receiveError;
      }
      await receiveGate;
      for (let item = inbox.shift(); item; item = inbox.shift()) {
        await item.before;
        await accept(item.message, item.offset);
      }
    },
    async send(message) {
      events.push(`${name}:send`);
      await sendGate;
      sent.push(message);
      events.push(`${name}:sent`);
      return { messageId: `${name}-${sent.length}` };
    },
    stop() { events.push(`${name}:stop`); },
    async close() { events.push(`${name}:close`); },
    async edit(to, id, content) { edits.push({ to, id, content }); },
    async typing(to) { typing.push(to); },
  };
  if (!display) { delete channel.edit; delete channel.typing; }
  return { channel, sent, typing, edits, inbox, receives: () => receives,
    // Each returns the function that lets the held calls go on.
    holdSends: () => hold(gate => { sendGate = gate; }),
    holdReceives: () => hold(gate => { receiveGate = gate; }),
    failReceives: (error: unknown) => { receiveError = error; },
    releaseAll: () => { for (const release of releases) release(); } };
}

// The real daemon in this process, with a fake Discord channel (or the one
// `channel` makes) and, unless app is false, a fake App channel. stop() calls
// the daemon's own SIGTERM handler. Given a home, it starts there again; the
// fixture removes its own home or the supplied cleanup root.
async function start(t: TestContext, options: { home?: string; cleanupRoot?: string; app?: boolean; display?: boolean; config?: Record<string, unknown>;
  channel?: DaemonOptions['channel']; daemon?: DaemonOptions } = {}) {
  const home = options.home ?? mkdtempSync(join(tmpdir(), 'heya-channels-'));
  const cleanupRoot = options.cleanupRoot ?? (options.home ? undefined : home);
  if (!options.home) writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') }, ...options.config }));
  const events: string[] = [], logs: string[] = [];
  const discord = fakeChannel('discord', events, options.display), app = fakeChannel('app', events);
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args.join(' ')); });
  // The shutdown deadline must fail the test, not end this process.
  t.mock.method(process, 'exit', () => { throw new Error('Daemon shutdown deadline exceeded in test'); });
  // Detached macOS privacy probes can still rename a record after daemon() returns.
  // Track the probes this fixture's daemon starts for its own temporary home.
  const probes: { child: ReturnType<typeof spawn>; closed: Promise<void> }[] = [];
  if (cleanupRoot) {
    const spawnDetached = localProcesses.spawnDetached.bind(localProcesses);
    t.mock.method(localProcesses, 'spawnDetached', (...args: Parameters<typeof spawnDetached>) => {
      const child = spawnDetached(...args);
      if (args[1].at(-1) === privacyDir(home)) {
        probes.push({ child, closed: new Promise<void>(resolve => child.once('close', resolve)) });
      }
      return child;
    });
  }
  const before = new Set(process.listeners('SIGTERM'));
  let store: Store | undefined, ended = false;
  const running = daemon(home, { ...options.daemon,
    channel: (config, daemonStore) => { store = daemonStore; return options.channel?.(config, daemonStore) ?? discord.channel; },
    // With no Discord configured the daemon never asks for that channel; the App's hands over the store.
    ...(options.app === false ? {} : { extraChannels: daemonStore => { store = daemonStore; return { app: app.channel }; } }) });
  void running.then(() => { ended = true; }, () => { ended = true; });
  const findStop = () => process.listeners('SIGTERM').find(listener => !before.has(listener));
  let handler: ReturnType<typeof findStop>;
  const stop = () => (handler ?? findStop())?.('SIGTERM');
  t.after(async () => {
    discord.releaseAll(); app.releaseAll();
    // Once the daemon has ended its handler must not run again: it would arm a new deadline.
    if (!ended) stop();
    await running.catch(() => {});
    if (cleanupRoot) {
      for (const { child } of probes) child.ref();
      // A probe is a short script; bound the wait so a stuck one cannot hang the hook.
      const limit = new AbortController();
      await Promise.all(probes.map(({ child, closed }) => Promise.race([closed,
        delay(10_000, undefined, { signal: limit.signal }).then(() => { child.kill('SIGKILL'); return closed; }, () => {})])));
      limit.abort();
      rmSync(cleanupRoot, { recursive: true, force: true });
    }
  });
  await waitFor(() => store || ended);
  if (ended) await running;
  if (!store || ended) throw new Error('daemon did not start');
  const daemonStore: Store = store;
  handler = findStop();
  const row = (source: string) => ({ ...daemonStore.db.prepare('SELECT status,attempts,nextRetry,lastError FROM outbox WHERE sourceReplyId=?').get(source) });
  return { home, store: daemonStore, events, logs, discord, app, running, stop, ended: () => ended, row };
}

test('daemon channels: each row goes to its outlet\'s channel; a hung Discord send does not hold up App rows', { timeout: 20_000 }, async t => {
  const d = await start(t);
  const releaseDiscord = d.discord.holdSends();
  d.store.enqueue('owner', reply(OWNER, 'm1'));
  d.store.enqueue('app-1', reply('app', 'a1', 'x'.repeat(4500)));
  d.store.enqueue('channel', reply('channel:123', 'm2'));
  d.store.enqueue('app-2', reply('app', 'a2'));
  await waitFor(() => d.app.sent.length === 2 && d.events.includes('discord:send'));
  assert.deepEqual(d.app.sent.map(message => [message.to, message.replyTo, message.content.length, message.chunks]),
    [['app', 'a1', 4500, 1], ['app', 'a2', 8, 1]]);
  // The Discord send is still hanging on the first row.
  assert.equal(d.discord.sent.length, 0);
  assert.deepEqual(d.events.filter(event => event.startsWith('discord:')), ['discord:send']);
  assert.deepEqual([d.row('owner').status, d.row('channel').status], ['sending', 'pending']);
  assert.deepEqual([d.row('app-1').status, d.row('app-2').status], ['sent', 'sent']);
  releaseDiscord();
  await waitFor(() => d.discord.sent.length === 2);
  assert.deepEqual(d.discord.sent.map(message => [message.to, message.replyTo]), [[OWNER, 'm1'], ['channel:123', 'm2']]);
  await waitFor(() => d.row('channel').status === 'sent');
  assert.equal(d.app.sent.length, 2);
  assert.ok(!d.logs.some(line => line.includes('not running')));
});

test('daemon CLI clears a stale standby yield marker before daemon initialization', t => {
  if (process.platform === 'win32') return t.skip('冷备只用于 macOS');
  const home = mkdtempSync(join(tmpdir(), 'heya-standby-return-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const marker = join(home, 'standby.yielded');
  writeFileSync(join(home, 'handback'), '');
  writeFileSync(join(home, 'standby.json'), JSON.stringify({ host: 'standby', marker: '.heya-standby/ACTIVE', unless: 'handback' }));
  writeFileSync(join(home, 'config.json'), 'invalid JSON');
  for (const mode of ['cold start', 'clean restart']) {
    writeFileSync(marker, '');
    if (mode === 'clean restart') writeFileSync(join(home, 'daemon-stopped-at'), String(Date.now()));
    const result = spawnSync(process.execPath, ['src/cli.ts', 'daemon'], {
      cwd: join(import.meta.dirname, '..'), encoding: 'utf8', timeout: 5000,
      env: { ...process.env, HOME: home, HEYA_HOME: home, HEYA_WATCHDOG: 'off' },
    });
    assert.equal(result.status, 1, result.error?.message ?? result.stderr);
    assert.match(result.stderr, /Cannot read valid config.json/);
    assert.ok(!existsSync(marker), mode);
  }
});

test('daemon channels: checkout diagnostics stay out of offline test startup', { timeout: 20_000 }, async t => {
  const d = await start(t);
  d.store.enqueue('first-app-frame', reply('app', 'a1', 'first frame'));
  await waitFor(() => d.row('first-app-frame').status === 'sent');
  assert.deepEqual(d.app.sent.map(message => message.content), ['first frame']);
  const alerts = d.store.db.prepare("SELECT name FROM sqlite_master WHERE name='local_alerts'").get();
  if (alerts) assert.equal(d.store.db.prepare("SELECT key FROM local_alerts WHERE key='heya-daemon-checkout'").get(), undefined);
  assert.ok(d.logs.every(line => !line.includes('代码目录有改动')));
});

test('daemon channels: without an App channel, App rows stay pending and untouched, logged once', { timeout: 20_000 }, async t => {
  const d = await start(t, { app: false });
  d.store.enqueue('app', reply('app', 'a1'));
  d.store.enqueue('owner', reply(OWNER, 'm1'));
  await waitFor(() => d.discord.sent.length === 1);
  const passes = d.discord.receives();
  // Let the loop deliver many more times.
  await waitFor(() => d.discord.receives() >= passes + 5);
  d.store.enqueue('owner-2', reply(OWNER, 'm2'));
  await waitFor(() => d.discord.sent.length === 2);
  assert.deepEqual(d.discord.sent.map(message => [message.to, message.replyTo]), [[OWNER, 'm1'], [OWNER, 'm2']]);
  assert.deepEqual(d.row('app'), { status: 'pending', attempts: 0, nextRetry: 0, lastError: null });
  assert.deepEqual(d.logs.filter(line => line.includes('app channel')), ['Outbox rows for the app channel wait; that channel is not running']);
  assert.ok(!d.logs.some(line => line.includes('reply a1')));
});

// An agent that answers each prompt as the agent daemon tests' fake does: heya's
// own hook command records the turn, so the reply takes the normal path to the
// outbox. The hooks run after the prompt is delivered, as a real agent's do;
// their failures land in `failures`.
function replyingHerdr(failures: unknown[]) {
  let env: Record<string, string> = {}, settingsPath: string | undefined, codexHooks: Record<string, string> | undefined, codexStarted = false;
  const agent: HerdrAgent = { pane_id: 'pane-1', agent_status: 'idle' };
  const hook = (event: string, payload: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
    const command = codexHooks?.[event] ?? JSON.parse(readFileSync(settingsPath!, 'utf8')).hooks[event].at(-1).hooks[0].command as string;
    const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => { if (code === 0 && !stderr) resolve(); else reject(new Error(`Fake ${event} hook failed`)); });
    child.stdin.end(JSON.stringify(payload));
  });
  // A prompt the agent takes, typed or given at its start: the hooks Claude/codex would fire.
  // Resolves once the prompt was submitted (SessionStart and UserPromptSubmit in); the
  // turn's Stop follows on its own, as a real agent's reply does.
  const submit = (text: string) => {
    const prompt_id = randomUUID();
    // codex fires SessionStart only with its first prompt.
    const started = codexHooks && !codexStarted ? (codexStarted = true, hook('SessionStart', { session_id: 's1', source: 'startup' })) : Promise.resolve();
    const submitted = started.then(() => hook('UserPromptSubmit', { session_id: 's1', prompt_id, prompt: text }));
    void submitted.then(() => hook('Stop', { session_id: 's1', prompt_id, last_assistant_message: 'agent reply' }))
      .catch((error: unknown) => { failures.push(error); });
    return submitted;
  };
  return () => ({
    async createWorkspace(options: CreateWorkspaceOptions) {
      env = options.env;
      return { paneId: 'pane-1', workspaceId: 'workspace-1', terminalId: 'terminal-1' };
    },
    paneTerminal: async () => 'terminal-1',
    closeWorkspace: async () => {},
    async startClaude(options: StartClaudeOptions) {
      settingsPath = options.settingsPath;
      await hook('SessionStart', { session_id: 's1', source: 'startup' });
      if (options.prompt !== undefined) submit(options.prompt);
      return { status: 'ready' as const, agent };
    },
    // codex takes its hooks as `-c hooks.<Event>=[{hooks=[{type="command",command="…",…}]}]`.
    async startCodex(options: StartCodexOptions) {
      codexHooks = Object.fromEntries(options.config.filter(value => value.startsWith('hooks.')).map(value =>
        [value.slice(6, value.indexOf('=')), JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(value)![1]) as string]));
      // codex fires SessionStart with its first prompt: that report and the submission
      // are in before a start carrying one returns, as the real prompt is part
      // of the process's start. Otherwise the start would count as up before it reported.
      if (options.prompt !== undefined) await submit(options.prompt).catch((error: unknown) => { failures.push(error); });
      return { status: 'ready' as const, agent };
    },
    getAgent: async () => settingsPath === undefined && codexHooks === undefined ? undefined : agent,
    readAgent: async () => '',
    async prompt(_name: string, text: string) { submit(text); },
  });
}

for (const stuck of ['discord', 'app'] as const) {
  test(`daemon channels: a stuck ${stuck} receive does not hold up the other channel's inbound and delivery`, { timeout: 30_000 }, async t => {
    const failures: unknown[] = [];
    const d = await start(t, { config: { agent: { kind: 'claude', runtime: 'hc' } }, daemon: { herdr: replyingHerdr(failures) } });
    const [held, live] = stuck === 'discord' ? [d.discord, d.app] : [d.app, d.discord];
    const [message, destination] = stuck === 'discord' ? [appMessage('in-1'), 'app'] : [ownerDm('in-1'), OWNER];
    const release = held.holdReceives(), calls = held.receives();
    // The next receive on that channel never returns while held.
    await waitFor(() => held.receives() === calls + 1);
    live.inbox.push({ message, offset: 42 });
    // The main session takes it, to answer where it came from.
    await waitFor(() => d.store.hasRequest(message.requestId));
    assert.deepEqual({ ...d.store.db.prepare('SELECT logical,destination FROM agent_requests WHERE requestId=?').get(message.requestId) },
      { logical: 'main', destination });
    // The agent's reply goes back out through the same channel.
    const replies = () => live.sent.filter(sent => sent.content === 'agent reply');
    await waitFor(() => failures.length > 0 || replies().length > 0);
    assert.deepEqual(failures, []);
    assert.deepEqual(replies().map(sent => sent.to), [destination]);
    assert.equal(held.receives(), calls + 1, 'the stuck receive is not started again');
    assert.ok(live.receives() > 1);
    // Only the file transport (the Discord channel here) keeps an inbox offset.
    assert.equal(d.store.offset(join(d.home, 'inbox')), stuck === 'discord' ? 0 : 42);
    release();
  });
}

// deploy/config.app-only.example.json has no Discord at all: Heya is the only way
// in. doctor passes it (but for what `heya setup --start` and herdr-core bring), the
// daemon starts on it, and an App message and a scheduled job both answer in the App.
// The example says Claude Code; codex works the same way in its place.
for (const kind of ['claude', 'codex'] as const)
test(`daemon channels: the app-only example config runs with no Discord channel, everything answers in the App (${kind})`, { timeout: 30_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-app-only-')), heyaHome = join(root, '.heya');
  mkdirSync(heyaHome);
  const example = JSON.parse(readFileSync(new URL('../deploy/config.app-only.example.json', import.meta.url), 'utf8'));
  assert.equal(example.discord, undefined);
  writeFileSync(join(heyaHome, 'config.json'), JSON.stringify({ ...example, agent: { ...example.agent, kind },
    // A new Mac's launchd PATH: not this machine's /opt/homebrew/bin, where claude or codex may be (待办 #6, #1270).
    launchd: { ...example.launchd, path: '/usr/bin:/bin:/usr/sbin:/sbin' },
    // A faux model and a schedule a minute from now; agent mode as the example has it.
    model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 },
    schedules: [{ id: 'hello', at: '00:01', days: 'daily', prompt: '打个招呼', agentPrompt: '打个招呼' }] }));
  const failures: unknown[] = [];
  // The clock moves a second each time the test looks, so batching and the schedule both come due.
  let clock = new Date(2026, 10, 3, 0, 0, 30).getTime();
  const tick = () => { clock += 1000; return false; };
  const d = await start(t, { home: heyaHome, cleanupRoot: root, channel: () => { throw new Error('no Discord channel in app-only mode'); },
    daemon: { herdr: replyingHerdr(failures), now: () => new Date(clock) } });
  d.app.inbox.push({ message: appMessage('in-1'), offset: 0 });
  // The App message and the scheduled job (where heya speaks on its own: with no
  // Discord, the App) both reach the main session and are answered in the App.
  const requests = () => d.store.db.prepare('SELECT requestId,logical,destination,status FROM agent_requests ORDER BY requestId').all().map(row => ({ ...row }));
  // A slow machine polls more, so this clock can pass 30 s before the answer and the App gets a progress line
  // too: that is the App as well, but not an answer.
  const answers = () => d.app.sent.filter(sent => sent.replyTo !== 'agent-progress');
  await waitFor(() => tick() || failures.length > 0 || (requests().length === 2 && requests().every(row => row.status === 'answered') && answers().length > 0));
  assert.deepEqual(failures, []);
  assert.deepEqual(requests(), [
    { requestId: 'app:in-1', logical: 'main', destination: 'app', status: 'answered' },
    { requestId: 'cron:hello:2026-11-03', logical: 'main', destination: 'app', status: 'answered' }]);
  assert.ok(d.app.sent.every(sent => sent.to === 'app'), JSON.stringify(d.app.sent));
  assert.ok(answers().every(sent => sent.content === 'agent reply'), JSON.stringify(d.app.sent));
  assert.equal(d.store.currentAgentSession('main')?.kind, kind);
  assert.deepEqual(d.discord.sent, []);
  assert.ok(!d.logs.some(line => line.includes('not running')));

  // doctor: everything passes but the LaunchAgents (the relay service too, docs/design/relay-service.md), herdr-core and the agent's own CLI, which setup and the owner install.
  const run: Run = argv => ({ status: argv[0] === 'launchctl' ? 113 : 0, stdout: '' });
  const checks = doctor({ home: root, heyaHome, manifest: EMPTY_MANIFEST, run, uid: 501, user: 'me', launchAgents: join(root, 'LaunchAgents'), nodeVersion: '26.0.0', env: {} });
  assert.deepEqual(checks.filter(check => !check.ok).map(check => check.name), [kind === 'codex' ? 'Codex（codex）' : 'Claude Code（claude）', '配置用到 ~/.local/bin/herdr-core', 'LaunchAgent ai.heya.daemon', 'LaunchAgent ai.heya.relay', 'LaunchAgent ai.heya.hc']);
});

// Agent mode on an injected clock, with an agent that is always working: a
// main-session turn begun here stays in flight until end() answers it.
async function agentMode(t: TestContext, { app = true, display = true } = {}) {
  const clock = { now: Date.parse('2026-10-23T02:00:00Z') };
  const unexpected = async () => { throw new Error('unexpected herdr call'); };
  const herdr = () => ({ getAgent: async () => ({ pane_id: 'pane-1', agent_status: 'working' as const }),
    prompt: unexpected, createWorkspace: unexpected, paneTerminal: unexpected, closeWorkspace: unexpected, startClaude: unexpected, readAgent: unexpected });
  const d = await start(t, { app, display, config: { agent: { kind: 'claude', runtime: 'hc' } }, daemon: { herdr, now: () => new Date(clock.now) } });
  const session = d.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-test', cwd: d.home, tokenHash: 'a'.repeat(64) }, clock.now);
  const begin = (id: string, destination: string) => {
    d.store.enqueueAgentRequest({ requestId: id, logical: 'main', destination, replyTo: id, content: 'do it' }, clock.now);
    d.store.transitionAgentRequests([id], 'sending', { batchId: `batch-${id}`, sessionRow: session.id }, clock.now);
    d.store.transitionAgentRequests([id], 'sent', undefined, clock.now);
  };
  const end = (id: string) => { d.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(id); };
  // Progress looks at most once a second of this clock.
  const advance = (ms: number) => { clock.now += ms; };
  return { ...d, begin, end, advance };
}

test('daemon channels: progress display goes to the channel of the turn\'s outlet', { timeout: 20_000 }, async t => {
  const d = await agentMode(t);
  const progress = (fake: typeof d.app) => fake.sent.filter(message => message.replyTo === 'agent-progress');
  d.begin('r1', 'app');
  d.advance(1_000);
  await waitFor(() => d.app.typing.length > 0);
  d.advance(31_000);
  await waitFor(() => progress(d.app).length === 1);
  assert.equal(progress(d.app)[0].content, '⏳ 还在做（已 32 秒）');
  assert.equal(progress(d.app)[0].to, 'app');
  d.end('r1');
  d.advance(1_000);
  await waitFor(() => d.app.edits.some(edit => edit.content.startsWith('✅ 完成')));
  assert.deepEqual(d.app.edits.map(edit => [edit.to, edit.id]), [['app', 'app-1']]);
  assert.deepEqual([d.discord.typing, d.discord.edits, d.discord.sent], [[], [], []]);
  d.begin('r2', OWNER);
  d.advance(1_000);
  await waitFor(() => d.discord.typing.length > 0);
  assert.deepEqual(d.discord.typing, [OWNER]);
  assert.ok(d.app.typing.every(to => to === 'app'));
});

test('daemon channels: progress for an outlet without a channel shows nothing', { timeout: 20_000 }, async t => {
  const d = await agentMode(t, { app: false });
  d.begin('r1', 'app');
  // Typing, the status message after 30 s, then an edit.
  for (const step of [1_000, 31_000, 11_000]) {
    d.advance(step);
    const passes = d.discord.receives();
    await waitFor(() => d.discord.receives() >= passes + 3);
  }
  assert.deepEqual([d.discord.typing, d.discord.edits, d.discord.sent], [[], [], []]);
  assert.ok(!d.logs.includes('agent progress failed'));
});

test('daemon channels: with one channel and no edit or typing, progress sends only its first message', { timeout: 20_000 }, async t => {
  const d = await agentMode(t, { app: false, display: false });
  const progress = () => d.discord.sent.filter(message => message.replyTo === 'agent-progress');
  const loops = async () => {
    const passes = d.discord.receives();
    await waitFor(() => d.discord.receives() >= passes + 3);
  };
  d.begin('r1', OWNER);
  d.advance(1_000);
  await loops();
  d.advance(31_000);
  await waitFor(() => progress().length === 1);
  // Two edits' worth of time, then the end of the turn: nothing more is shown.
  for (const step of [11_000, 11_000]) {
    d.advance(step);
    await loops();
  }
  d.end('r1');
  d.advance(1_000);
  await loops();
  assert.deepEqual(progress().map(message => [message.to, message.content]), [[OWNER, '⏳ 还在做（已 32 秒）']]);
  assert.ok(!d.logs.includes('agent progress failed'));
});

test('daemon channels: after one channel fails, the rest of another channel\'s receive batch is not admitted', { timeout: 20_000 }, async t => {
  const d = await start(t);
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  // The Discord channel hands over d1, then waits before d2 until the App channel has failed.
  d.discord.inbox.push({ message: ownerDm('d1'), offset: 0 }, { message: ownerDm('d2'), offset: 0, before: held },
    { message: ownerDm('d3'), offset: 0 });
  await waitFor(() => d.store.hasRequest('discord:d1'));
  const failed = new Error('App receive failed');
  d.app.failReceives(failed);
  await waitFor(() => d.events.includes('app:receive-failed'));
  resume();
  await assert.rejects(d.running, error => error === failed);
  // d2 reached the daemon after the failure and was refused, which ended that
  // receive at once: d3 was never handed over.
  assert.deepEqual(d.discord.inbox.map(item => item.message.id), ['d3']);
  assert.ok(!d.logs.some(line => line.includes('wind-down')));
  const store = new Store(join(d.home, 'heya.db'));
  try {
    assert.deepEqual(['d1', 'd2', 'd3'].map(id => store.hasRequest(`discord:${id}`)), [true, false, false]);
    assert.equal(store.readMetadata('lastError'), 'Daemon operation failed');
  } finally { store.close(); }
});

test('daemon channels: file inbox lines not admitted before a failure keep the offset and are read on the next start', { timeout: 30_000 }, async t => {
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  const handed: string[] = [];
  // The file transport itself; with hold it waits before handing f2 over.
  const fileChannel = (hold: boolean): NonNullable<DaemonOptions['channel']> => (config, store) => {
    if (config.transport !== 'file') throw new Error('file transport expected');
    const file = new FileChannel(config, store);
    return {
      receive: accept => file.receive(async (message, offset) => {
        handed.push(message.id);
        if (hold && message.id === 'f2') await held;
        await accept(message, offset);
      }),
      send: message => file.send(message),
      stop: () => file.stop(),
    };
  };
  const model = { provider: 'faux', responses: ['done', 'done', 'done', 'done', 'done'], tokensPerSecond: 0 };
  const d = await start(t, { config: { model }, channel: fileChannel(true) });
  const lines = ['f1', 'f2', 'f3'].map(id => JSON.stringify({ id, authorId: OWNER, dm: true, content: 'hello' }) + '\n');
  writeFileSync(join(d.home, 'inbox'), lines.join(''));
  await waitFor(() => d.store.hasRequest('discord:f1'));
  const failed = new Error('App receive failed');
  d.app.failReceives(failed);
  await waitFor(() => d.events.includes('app:receive-failed'));
  resume();
  await assert.rejects(d.running, error => error === failed);
  assert.deepEqual(handed, ['f1', 'f2']);
  const store = new Store(join(d.home, 'heya.db'));
  try {
    assert.equal(store.offset(join(d.home, 'inbox')), Buffer.byteLength(lines[0]));
    assert.deepEqual(['f1', 'f2', 'f3'].map(id => store.hasRequest(`discord:${id}`)), [true, false, false]);
  } finally { store.close(); }
  // The next start reads on from there.
  handed.length = 0;
  const next = await start(t, { home: d.home, channel: fileChannel(false) });
  await waitFor(() => next.store.hasRequest('discord:f2') && next.store.hasRequest('discord:f3'));
  assert.deepEqual(handed, ['f2', 'f3']);
  assert.equal(next.store.offset(join(d.home, 'inbox')), Buffer.byteLength(lines.join('')));
  next.stop();
  await next.running;
});

test('daemon channels: shutdown lets an in-flight delivery finish before closing channels and the store', { timeout: 20_000 }, async t => {
  const d = await start(t);
  const release = d.app.holdSends();
  d.store.enqueue('app', reply('app', 'a1'));
  d.store.enqueue('app-later', reply('app', 'a2'));
  await waitFor(() => d.events.includes('app:send'));
  d.stop();
  await delay(300);
  assert.equal(d.ended(), false, 'shutdown waits for the send in flight');
  assert.ok(!d.events.some(event => event.endsWith(':close')));
  release();
  await d.running;
  const sentAt = d.events.indexOf('app:sent');
  assert.ok(sentAt >= 0);
  assert.deepEqual(d.events.slice(sentAt + 1).filter(event => event.endsWith(':close')).sort(), ['app:close', 'discord:close']);
  assert.ok(d.events.slice(0, sentAt).every(event => !event.endsWith(':close')));
  // The finished send was recorded before the store closed; the next row was left for later.
  const db = new DatabaseSync(join(d.home, 'heya.db'), { readOnly: true });
  try {
    assert.deepEqual(db.prepare('SELECT sourceReplyId,status,attempts FROM outbox ORDER BY id').all().map(row => ({ ...row })),
      [{ sourceReplyId: 'app', status: 'sent', attempts: 1 }, { sourceReplyId: 'app-later', status: 'pending', attempts: 0 }]);
  } finally { db.close(); }
  assert.equal(d.app.sent.length, 1);
});

test('daemon channels: after a fatal receive error a hung send holds up the exit for at most the shutdown deadline', { timeout: 20_000 }, async t => {
  const deadline = 300;
  const d = await start(t, { daemon: { shutdownTimeoutMs: deadline } });
  d.discord.holdSends();
  d.store.enqueue('owner', reply(OWNER, 'm1'));
  await waitFor(() => d.events.includes('discord:send'));
  const fatal = new ChannelFatalError('Discord connection lost; restarting');
  const failedAt = performance.now();
  d.discord.failReceives(fatal);
  await assert.rejects(d.running, error => error === fatal);
  const elapsed = performance.now() - failedAt;
  assert.ok(elapsed >= deadline && elapsed < deadline + 2_500, `daemon ended after ${Math.round(elapsed)} ms`);
  // One wait, not one per wind-down call; then channels and the store closed as usual.
  assert.deepEqual(d.logs.filter(line => line.includes('wind-down')), ['Daemon wind-down deadline exceeded; in-flight sends uncertain']);
  assert.ok(d.events.includes('discord:close') && d.events.includes('app:close'));
  const store = new Store(join(d.home, 'heya.db'));
  try {
    assert.equal(store.readMetadata('lastError'), 'Discord connection lost; restarting');
    assert.equal(store.list()[0].status, 'sending', 'the hung send is left for startup recovery');
  } finally { store.close(); }
});

test('daemon channels: owner catalog starts with external dispatch and no bundled engine', { timeout: 20_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-catalog-'));
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const bin = join(home, 'component/bin/aiw');
  mkdirSync(join(home, 'component/bin'), { recursive: true });
  writeFileSync(bin, '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n');
  chmodSync(bin, 0o700);
  writeFileSync(join(home, 'component/tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'],
    tools: { codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['exec'], argv_ro: ['exec'] } } }));
  const previous = process.env.HEYA_AIW_BIN;
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = previous;
  });
  const config = { ...starterConfig({ agent: 'codex', home }), app: undefined,
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    aiwConfig: join(home, 'runtime/aiw-seats.json') };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  initializeAgentChoices(home, config);
  mkdirSync(join(home, 'runtime'));
  writeFileSync(config.aiwConfig, JSON.stringify({ seats: {} }));
  writeFileSync(join(home, 'runtime/seats.json'), JSON.stringify({ seats: {} }));
  const d = await start(t, { home, cleanupRoot: home, daemon: { herdr: replyingHerdr([]) } });
  await Promise.race([waitFor(() => d.discord.receives() > 1), d.running.then(() => { throw new Error('daemon stopped during startup'); })]);
  assert.equal(d.ended(), false);
  assert.equal(existsSync(join(home, 'runtime/bin/aiw')), false, 'owner uses the installed consumer, not a missing engine wrapper');
  d.stop();
  await d.running;
});

// what crashed the start on 11-13 and its neighbours leave dispatch waiting, never the daemon down.
async function catalogHome(t: TestContext, aiw: 'missing' | 'old' | 'ok', table: boolean, templates: unknown = { version: 1, capabilities: ['tool-templates-v1'],
    tools: { codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['exec'], argv_ro: ['exec'] } } }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-catalog-'));
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const bin = join(home, 'component/bin/aiw');
  mkdirSync(join(home, 'component/bin'), { recursive: true });
  if (aiw !== 'missing') {
    writeFileSync(bin, aiw === 'ok' ? '#!/bin/sh\nprintf \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\\n\'\n' : '#!/bin/sh\necho usage >&2\nexit 2\n');
    chmodSync(bin, 0o700);
  }
  writeFileSync(join(home, 'component/tools.json'), JSON.stringify(templates));
  const previous = process.env.HEYA_AIW_BIN;
  process.env.HEYA_AIW_BIN = bin;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = previous;
  });
  const config = { ...starterConfig({ agent: 'codex', home }), app: undefined,
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    aiwConfig: join(home, 'runtime/aiw-seats.json') };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  initializeAgentChoices(home, config);
  mkdirSync(join(home, 'runtime'));
  writeFileSync(join(home, 'runtime/seats.json'), JSON.stringify({ seats: {} }));
  if (table) writeFileSync(config.aiwConfig, JSON.stringify({ seats: {} }));
  return { home, table: config.aiwConfig };
}
async function startsAndStops(t: TestContext, home: string) {
  const d = await start(t, { home, cleanupRoot: home, daemon: { herdr: replyingHerdr([]) } });
  await Promise.race([waitFor(() => d.discord.receives() > 1), d.running.then(() => { throw new Error('daemon stopped during startup'); })]);
  assert.equal(d.ended(), false);
  d.stop();
  await d.running;
}

for (const aiw of ['missing', 'old'] as const) {
  test(`daemon channels: a catalog start with ${aiw} aiw runs on, dispatch waiting`, { timeout: 20_000 }, async t => {
    const { home } = await catalogHome(t, aiw, true);
    await startsAndStops(t, home);
  });
}

test('daemon channels: a catalog start whose aiw table went missing makes it again', { timeout: 20_000 }, async t => {
  const { home, table } = await catalogHome(t, 'ok', false);
  await startsAndStops(t, home);
  assert.ok(JSON.parse(readFileSync(table, 'utf8')).capabilities.includes('agent-runtime-v1'));
});

test('daemon channels: a catalog start whose aiw templates are not a template file runs on', { timeout: 20_000 }, async t => {
  const { home } = await catalogHome(t, 'ok', true, null);
  await startsAndStops(t, home);
});


test('daemon：供应商迁移完成后才初始化服务，失败绑定保留且通知一次', { timeout: 20_000 }, async t => {
  const legacyHome = mkdtempSync(join(tmpdir(), 'daemon-provider-migration-'));
  t.after(() => rmSync(legacyHome, { recursive: true, force: true }));
  const dir = join(legacyHome, '.config', 'magpie'); mkdirSync(dir, { recursive: true });
  const key = randomUUID(), keys = new MemoryKeychain();
  writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers: [{ id: 'good', name: '迁移测试', key, anthropic: 'https://example.test' }] }));
  let checked = false;
  const d = await start(t, {
    config: { accounts: Object.fromEntries(['good', 'missing'].map(id => [id, { kind: 'api', agent: 'claude', label: id,
      baseUrl: 'https://example.test', magpie: id, apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', id] }])) },
    daemon: { providerMigration: { home: legacyHome, applications: join(legacyHome, 'apps'), keychain: keys } },
    channel: config => {
      const saved = JSON.parse(readFileSync(join(config.transport === 'file' ? join(config.inbox, '..') : '', 'config.json'), 'utf8'));
      assert.equal((saved.accounts?.good as { provider?: string }).provider, 'good');
      assert.equal((saved.accounts?.missing as { magpie?: string }).magpie, 'missing');
      checked = true;
      return { async receive() {}, async send() { return { messageId: 'offline' }; }, stop() {} };
    },
  });
  assert.ok(checked); assert.equal(await keys.read('good'), key);
  const notices = d.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'local-alert:provider-migration:%'").all();
  assert.equal(notices.length, 1);
  assert.ok(!JSON.stringify([notices, d.logs, readFileSync(join(d.home, 'config.json'), 'utf8')]).includes(key));
  d.stop(); await d.running;
});

for (const failure of ['sync-json', 'migration-json', 'lock', 'slow-keychain'] as const) {
  test(`H2 daemon：${failure} 仍进入服务循环`, { timeout: 20_000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'provider-startup-'));
    // 停 daemon 后迁移的收尾写入可能还在落盘，删目录偶发 ENOTEMPTY；让 rmSync 重试。
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
    const keys = new MemoryKeychain();
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 },
      discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
      accounts: { old: { kind: 'api', label: '旧供应商', agent: 'claude', magpie: 'old', baseUrl: 'https://example.test', apiKeyCommand: ['/fake/bin/heya', 'magpie', 'key', 'old'] } },
    }));
    let unlock: (() => void) | undefined;
    if (failure === 'sync-json') writeFileSync(join(home, 'provider-sync.json'), '{"version":1,');
    if (failure === 'migration-json') writeFileSync(join(home, 'provider-migration.json'), '{');
    if (failure === 'lock') {
      const { acquireLock } = await import('../src/daemon/lock.ts');
      unlock = acquireLock(join(home, 'provider-migration.lock')); t.after(unlock);
    }
    if (failure === 'slow-keychain') {
      const dir = join(home, '.config/magpie'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers: [{ id: 'old', name: '测试', key: randomUUID(), anthropic: 'https://example.test' }] }));
      keys.read = async () => new Promise(() => {});
    }
    const d = await start(t, { home, daemon: { providerMigration: { home, applications: join(home, 'apps'), keychain: keys, timeoutMs: 30 } } });
    await waitFor(() => d.discord.receives() > 1);
    assert.equal(d.ended(), false);
    d.stop(); await d.running;
  });
}

test('daemon alerts prefer agent.cliAlert with app.notify also configured', { skip: process.platform === 'win32' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-cli-alerts-'));
  const script = join(home, 'capture-alert');
  writeFileSync(script, `#!/bin/sh
printf '%s\\n' "$1" >> "$0.log"
`, { mode: 0o700 });
  const recipients = ['person:direct'];
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['done'] },
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    agent: { kind: 'claude', runtime: 'hc', cliAlert: { command: [script], recipients } },
    app: { port: 8790, notify: { url: 'http://127.0.0.1:9/api/events', recipients: ['fallback'], source: 'heya' } },
  }));
  let now = Date.parse('2026-11-27T10:00:00Z'), ready = false, fetches = 0;
  let watchAlert: AppChannelOptions['watchAlert'];
  const startAt = now;
  writeFileSync(join(home, 'cli-versions.json'), JSON.stringify({ claude: { version: '1.0.0', seenAt: now } }));
  writeFileSync(join(home, 'toolkit.json'), JSON.stringify({ checkedAt: now, machines: [{ name: 'local', checkedAt: now }],
    tools: [{ name: 'test-tool', cells: { local: { version: '1', latest: '2', state: 'behind' } } }] }));
  t.mock.method(globalThis, 'fetch', async () => { fetches++; return new Response(''); });
  const d = await start(t, { home, cleanupRoot: home, app: false, daemon: {
    now: () => new Date(now), windowsService: active => { ready = active; }, herdr: replyingHerdr([]),
    cliWatch: { version: async kind => kind === 'claude' ? '2.0.0' : undefined, probe: async () => 'failed' },
    toolkit: async () => assert.fail('the fixture already has a current Toolkit check'),
    appChannel: options => {
      watchAlert = options.watchAlert;
      return new AppChannel({ ...options, config: { ...options.config, port: 0 } });
    },
  } });
  try {
    await waitFor(() => ready || d.ended());
    assert.equal(ready, true);
    assert.ok(watchAlert, 'the configured watch should use the direct route');
    watchAlert('盯到测试消息', '测试内容');
    now = startAt + 120_000;
    const messages = () => existsSync(script + '.log')
      ? readFileSync(script + '.log', 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    await waitFor(() => messages().length === 3 || d.ended());
    const sent = messages();
    assert.equal(sent.length, 3);
    for (const message of sent) assert.deepEqual(message.recipient_keys, recipients);
    assert.ok(sent.some(message => message.title === '盯到测试消息'));
    assert.ok(sent.some(message => message.title.includes('Claude Code')));
    assert.ok(sent.some(message => message.body.includes('test-tool')));
    assert.equal(fetches, 0);
  } finally {
    d.stop();
    await d.running;
  }
});
