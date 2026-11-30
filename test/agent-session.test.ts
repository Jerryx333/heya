import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AgentConfig } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { HerdrError, type CreateWorkspaceOptions, type HerdrAgent, type StartClaudeOptions, type StartClaudeResult, type StartCodexOptions } from '../src/agent/herdr.ts';
import { AgentSessionManager, type AgentSessionDeps } from '../src/agent/session.ts';
import { codexLoginScreen, popupNotice } from '../src/agent/popup.ts';
import { HANDOFF_PROMPT } from '../src/agent/rotation.ts';
import { noteStartPrompt, requeueCarried, startPromptState, watchSendingBatch } from '../src/agent/start-batch.ts';
import { deliverComposed, startCarrier } from '../src/agent/send-batch.ts';
import { posixCommands } from '../src/platform/posix.ts';
import { stableNode } from '../src/daemon/launchd.ts';
import { ingestSpool } from '../src/agent/ingest.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';

const SECRET = 'fake-session-secret-81af';
const PROMPT = 'private queued prompt';
const config: AgentConfig = { kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] }, rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
const events = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'SessionEnd'];
const RTK = { matcher: 'Bash', hooks: [{ type: 'command', command: 'command -v rtk >/dev/null 2>&1 || exit 0; exec rtk hook claude' }] };

test('CLI manager refuses a native task before starting a terminal', async t => {
  const f = fixture(t);
  f.deps.task = () => ({ cwd: f.home, kind: 'native-api', model: 'claude-opus-5-5', effort: null });
  assert.equal((await f.manager.ensure('task:1')).state, 'failed');
  assert.equal(f.starts.length, 0); assert.equal(f.workspaces.length, 0);
});

// the batch offered to this call goes in at the start, against that start's
// generation. A session already up is not a start: its callback is never run.
test('a first prompt is offered once, only when this call starts the agent', async t => {
  const f = fixture(t);
  const offered: number[] = [];
  const started = await f.manager.ensure('main', async session => {
    offered.push(session.startGen);
    return `first words ${offered.length}`;
  });
  assert.equal(started.state, 'starting');
  assert.equal(offered.length, 1);
  const row = f.store.currentAgentSession('main')!;
  assert.equal(offered[0], row.startGen);
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]!.prompt, 'first words 1');

  // It reported in and is idle: this call finds it up and runs no start of its own.
  f.sessionStart();
  f.advance(1000);
  f.setAgent({ pane_id: row.paneId!, agent_status: 'idle' });
  const again = await f.manager.ensure('main', async () => { offered.push(-1); return 'not it'; });
  assert.equal(again.state, 'ready');
  assert.deepEqual(offered, [row.startGen]);
  assert.equal(f.starts.length, 1);
});

// review: a handoff (HANDOFF_OUTLET) sent while the old process is gone is carried
// into the start of that same session row, with --resume, so it reaches the old
// conversation and never a new one.
test('a handoff carried into a start resumes the old conversation', async t => {
  const f = fixture(t);
  await f.manager.ensure('main');
  const row = f.store.currentAgentSession('main')!;
  f.sessionStart();
  f.advance(1000);
  assert.equal(f.store.currentAgentSession('main')!.sessionId, 'claude-session-id');
  const transcript = join(f.home, 'handoff-transcript.jsonl');
  writeFileSync(transcript, '{}\n');
  f.store.setAgentTranscript(row.id, transcript);
  // The old process is gone: the next ensure must bring the old conversation back.
  f.setAgent(undefined);
  f.setTerminal(undefined);
  const result = await f.manager.ensure('main', async () => HANDOFF_PROMPT);
  assert.equal(result.state, 'starting');
  assert.equal(f.starts.at(-1)!.resumeSessionId, 'claude-session-id');
  assert.equal(f.starts.at(-1)!.prompt, HANDOFF_PROMPT);
  assert.equal(f.store.currentAgentSession('main')!.id, row.id, 'the same session row, not a new conversation');
});

test('a dead task session starts with the queued prompt instead of inheriting its open notification', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '试验', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' },
    () => '继续', f.deps.now());
  f.deps.task = () => ({ cwd: f.home, kind: 'claude', model: null, effort: null });
  const logical = `task:${task.id}`;
  await f.manager.ensure(logical);
  f.sessionStart(logical);
  const row = f.store.currentAgentSession(logical)!;
  f.store.noteAgentPrompt(row.id, f.deps.now(), 'open-notification');
  f.setAgent(undefined);
  f.setTerminal(undefined);
  f.deps.herdr.paneTerminal = async () => undefined;
  f.advance(1000);
  const result = await f.manager.ensure(logical, async () => '继续');
  assert.equal(result.state, 'starting');
  assert.equal(f.starts.at(-1)?.prompt, '继续');
  const restarted = f.store.currentAgentSession(logical)!;
  assert.ok(restarted.id !== row.id || restarted.startGen > row.startGen);
  assert.equal(restarted.activePromptId, null);
  assert.equal(restarted.taskNotificationEndedAt, null);
});

// review: codex normally counts a ready start as active (it fires SessionStart
// only with its first prompt). One carrying a batch must wait for that prompt's own
// report, or the 120 s check would start before the submission could land.
test('a codex start carrying a batch is not marked active before that batch reports', async t => {
  const f = fixture(t, { kind: 'codex' });
  f.deps.herdr.startCodex = async options => {
    f.setAgent({ pane_id: options.paneId, agent_status: 'idle' });
    return { status: 'ready', agent: { name: options.name, agent_status: 'idle', pane_id: options.paneId } };
  };
  assert.equal((await f.manager.ensure('main', async () => 'words')).state, 'starting');
  const row = f.store.currentAgentSession('main')!;
  // The note and the batch it names are written together by the start: the batch
  // is still sending, so this start really is waiting for its first prompt.
  f.store.enqueueAgentRequest({ requestId: 'one', logical: 'main', destination: 'owner', replyTo: 'one', content: 'words' }, f.deps.now());
  f.store.beginAgentDelivery(['one'], { marker: '[heya-delivery:v1:' + 'a'.repeat(32) + ']', protocol: 1, logical: 'main', batchId: 'batch-1', sessionRow: row.id, startGen: row.startGen }, f.deps.now());
  noteStartPrompt(f.store, 'batch-1', row.id, row.startGen, f.deps.now());
  f.advance(1000);
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.store.currentAgentSession('main')!.status, 'starting', 'not active before its prompt reports');
  // Its own SessionStart marks it, as for a carried claude start.
  f.sessionStart();
  assert.equal(f.store.currentAgentSession('main')!.status, 'active');
});

test('a start that fails before the process runs tells the router the prompt did not go in', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'agent_pane_busy', 'busy'));
  const result = await f.manager.ensure('main', async () => 'words');
  assert.deepEqual(result, { state: 'starting', startFailed: true });
  assert.equal(f.starts.length, 1);
});

// review: once terminal.run has gone in, any fault may have left the process
// carrying the first prompt. The router must keep the batch sending, not requeue it.
test('a fault after the process started does not say the prompt certainly stayed behind', async t => {
  const f = fixture(t);
  const error = new HerdrError('agent start', 'protocol', 'poll failed');
  error.ran = true;
  f.setStartError(error);
  assert.deepEqual(await f.manager.ensure('main', async () => 'words'), { state: 'starting' });
  assert.equal(f.starts.length, 1);

  // The same for an exception from session.ts itself after the start returned: it
  // carries `ran` so the router knows the batch may already be in the process.
  const g = fixture(t);
  g.setStartError(Object.assign(new Error('after the start'), { after: true }));
  await assert.rejects(g.manager.ensure('main', async () => 'words'), (thrown: unknown) => {
    assert.equal((thrown as { ran?: true }).ran, true);
    return true;
  });

  // A step before the start (here, the workspace) cannot have carried anything.
  const h = fixture(t);
  h.setWorkspaceError(new Error('workspace failed'));
  await assert.rejects(h.manager.ensure('main', async () => 'words'), (thrown: unknown) => {
    assert.equal((thrown as { ran?: true }).ran, undefined);
    return true;
  });
});

// review: a failure while handling a start failure (here the offline notice) is
// thrown from the catch block, past the check that marks `ran`: the start had still been
// issued, so the router must know the process may carry the batch. A failure before it
// was issued carries nothing.
test('an error thrown while handling a start failure still says the start ran', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'unavailable', 'down'));
  f.setNoticeError(new Error('notice failed'));
  await assert.rejects(f.manager.ensure('main', async () => 'words'), (thrown: unknown) => {
    assert.equal((thrown as { ran?: true }).ran, true);
    return true;
  });
  const g = fixture(t);
  g.setWorkspaceError(new HerdrError('workspace create', 'unavailable', 'down'));
  g.setNoticeError(new Error('notice failed'));
  await assert.rejects(g.manager.ensure('main', async () => 'words'), (thrown: unknown) => {
    assert.equal((thrown as { ran?: true }).ran, undefined);
    return true;
  });
});

function fixture(t: TestContext, optional: Partial<AgentConfig> = {}) {
  const home = mkdtempSync(join(tmpdir(), "heya agent's session-"));
  writeFileSync(join(home, 'user-settings.json'), '{}');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => {
    store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  let clock = 1000;
  const order: string[] = [], logs: string[] = [];
  const workspaces: CreateWorkspaceOptions[] = [], starts: StartClaudeOptions[] = [];
  const notices: { kind: string; content: string }[] = [];
  let agent: HerdrAgent | undefined;
  let getError: HerdrError | undefined, workspaceError: unknown, startError: unknown, noticeError: unknown;
  let terminalId: string | undefined = 't1', paneError: HerdrError | undefined;
  let closeError: unknown, closeEndsTerminal = true;
  let onPane: (() => void) | undefined;
  const closedWorkspaces: string[] = [];
  let blockedStart = false;
  let read = '';
  let ingest = () => {};
  let context: { memory?: string; handoff?: string } = {};
  const deps: AgentSessionDeps = {
    home, store, config: { ...config, ...optional }, repoRoot: join(home, "heya repo's root"), approvalTtlMs: 3_600_000, context: () => context,
    userSettingsPath: join(home, 'user-settings.json'),
    now: () => clock, log: line => { logs.push(line); },
    ingest: () => { order.push('ingest'); ingest(); },
    notice: (kind, content) => { if (noticeError) throw noticeError; notices.push({ kind, content }); },
    herdr: {
      async createWorkspace(options) {
        order.push('workspace'); workspaces.push(options);
        if (workspaceError) throw workspaceError;
        terminalId = `t${workspaces.length}`;
        return { paneId: `w${workspaces.length}:p1`, workspaceId: `w${workspaces.length}`, terminalId };
      },
      async paneTerminal(paneId) {
        order.push('pane');
        assert.equal(paneId, store.currentAgentSession('main')?.paneId);
        onPane?.();
        if (paneError) throw paneError;
        return terminalId;
      },
      async closeWorkspace(workspaceId) {
        order.push('close'); closedWorkspaces.push(workspaceId);
        if (closeError) throw closeError;
        // Closing ends the terminal unless a test models one still ending (hc's
        // closeWorkspace swallows some terminal.rm failures).
        if (closeEndsTerminal) terminalId = undefined;
      },
      async startClaude(options): Promise<StartClaudeResult> {
        order.push('start'); starts.push(options);
        assert.equal(options.timeoutMs, 30_000);
        assert.equal(store.db.prepare('SELECT status FROM agent_sessions WHERE agentName=?').get(options.name)?.status, 'starting');
        if (startError) throw startError;
        agent = { pane_id: options.paneId, agent_status: blockedStart ? 'blocked' : 'idle' };
        return blockedStart ? { status: 'blocked', code: 'agent_not_ready' } : { status: 'ready', agent };
      },
      async getAgent() { order.push('get'); if (getError) throw getError; return agent; },
      async readAgent(name, lines) {
        order.push('read');
        assert.ok(store.db.prepare("SELECT 1 FROM agent_sessions WHERE agentName=? AND status!='ended'").get(name));
        assert.equal(lines, 40);
        return `${workspaces.at(-1)?.env.HEYA_AGENT_TOKEN ?? ''} ${read}`;
      },
    },
  };
  const sessionStart = (logical = 'main') => {
    const session = store.currentAgentSession(logical)!;
    const token = workspaces.findLast(workspace => workspace.label === session.agentName)!.env.HEYA_AGENT_TOKEN;
    const spool = join(home, 'agent', 'spool');
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    const path = join(spool, 'session-start.json');
    writeFileSync(path, JSON.stringify({ v: 1, event: 'SessionStart', token, receivedAt: clock, gen: session.startGen,
      payload: { session_id: 'claude-session-id', source: 'startup' } }), { mode: 0o600 });
    ingestSpool(home, store, { now: () => clock, log: () => {}, defaultDestination: () => 'owner' });
    assert.equal(existsSync(path), false);
    assert.equal(store.currentAgentSession(logical)?.status, 'active');
  };
  t.after(() => {
    for (const workspace of workspaces) assert.ok(!JSON.stringify([logs, notices]).includes(workspace.env.HEYA_AGENT_TOKEN));
  });
  return { home, store, deps, order, logs, notices, workspaces, starts, closedWorkspaces, manager: new AgentSessionManager(deps),
    sessionStart,
    advance: (ms: number) => { clock += ms; },
    setAgent: (value: HerdrAgent | undefined) => { agent = value; },
    setGetError: (value?: HerdrError) => { getError = value; },
    setWorkspaceError: (value?: unknown) => { workspaceError = value; },
    setStartError: (value?: unknown) => { startError = value; },
    setNoticeError: (value?: unknown) => { noticeError = value; },
    setTerminal: (value: string | undefined) => { terminalId = value; },
    setCloseError: (value: unknown) => { closeError = value; },
    setCloseEndsTerminal: (value: boolean) => { closeEndsTerminal = value; },
    onPane: (callback: () => void) => { onPane = callback; },
    setPaneError: (value?: HerdrError) => { paneError = value; },
    blockStart: () => { blockedStart = true; }, setRead: (value: string) => { read = value; },
    onIngest: (callback: () => void) => { ingest = callback; },
    setContext: (value: typeof context) => { context = value; },
  };
}

test('first ensure writes private settings/cwd, safely quotes hooks and starts with optional model/effort', async t => {
  for (const optional of [{}, { model: 'opus' }, { effort: 'max' as const }, { model: 'opus', effort: 'high' as const }]) {
    await t.test(JSON.stringify(optional), async t => {
      const f = fixture(t, optional);
      const result = await f.manager.ensure();
      assert.deepEqual(result, { state: 'starting' });
      const session = f.store.currentAgentSession('main')!;
      assert.match(session.agentName, /^heya-main-[a-z0-9]+$/);
      assert.match(session.agentName, /^[a-z][a-z0-9_-]{0,31}$/);
      assert.equal(session.status, 'starting');
      assert.equal(session.createdAt, 1000);
      // The row stores only owner overrides (/model); the configured model is passed at start.
      assert.equal(session.model, null);
      assert.equal(session.sessionId, null);
      const settingsPath = join(f.home, 'agent', `claude-settings-${session.id}.json`), cwd = join(f.home, 'agent', 'home');
      assert.equal(session.startGen, 1);
      for (const name of ['CLAUDE.md', 'AGENTS.md']) {
        assert.equal(statSync(join(cwd, name)).mode & 0o777, 0o600);
        assert.match(readFileSync(join(cwd, name), 'utf8'), /^# Heya：用户的个人助手/);
        assert.ok(readFileSync(join(cwd, name), 'utf8').includes(`${join(f.deps.repoRoot, 'bin', 'heya')} memory add`));
      }
      // Nothing to inject: no context file.
      assert.deepEqual(readdirSync(join(f.home, 'agent', 'context')), []);
      for (const path of [join(f.home, 'agent'), cwd]) assert.equal(statSync(path).mode & 0o777, 0o700);
      assert.equal(statSync(settingsPath).mode & 0o777, 0o600);
      const hook = join(f.deps.repoRoot, 'bin', 'heya-hook');
      const quoted = `'${hook.replaceAll("'", "'\\''")}'`;
      const hooks = Object.fromEntries([...events.map(event => [event, [{ hooks: [{ type: 'command', command: `${quoted} ${event} 1`, timeout: 30 }] }]]),
        ...['PreToolUse', 'PermissionRequest'].map(event => [event, [...(event === 'PreToolUse' ? [RTK] : []),
          { matcher: '*', hooks: [{ type: 'command', command: `${quoted} ${event} 1 3605000`, timeout: 3665 }] }]])]);
      const statusLine = { type: 'command', command: `'${join(f.deps.repoRoot, 'bin', 'heya-statusline').replaceAll("'", "'\\''")}'`, padding: 0 };
      assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), { env: SIGNED_IN_ENV, statusLine, skipDangerousModePermissionPrompt: true,
        claudeMdExcludes: [join(f.home, 'CLAUDE.md'), join(f.home, 'rules', '**')], hooks });
      // Parse the generated command with sh to prove spaces/apostrophes form one argument.
      for (const event of events) {
        const command = hooks[event][0].hooks[0].command;
        assert.deepEqual(execFileSync('/bin/sh', ['-c', `set -- ${command}; printf '%s\\n' "$@"`], { encoding: 'utf8' }).trim().split('\n'), [hook, event, '1']);
      }
      assert.equal(f.workspaces.length, 1);
      const token = f.workspaces[0].env.HEYA_AGENT_TOKEN;
      assert.match(token, /^[0-9a-f]{64}$/);
      assert.equal(session.tokenHash, hashAgentToken(token));
      assert.equal(session.paneId, 'w1:p1');
      assert.equal(session.workspaceId, 'w1');
      assert.equal(session.terminalId, 't1');
      assert.deepEqual(f.workspaces[0], { cwd, label: session.agentName, env: { HEYA_HOME: f.home, HEYA_AGENT_TOKEN: token, HEYA_NODE: stableNode(process.execPath), DISABLE_AUTO_UPDATE: 'true' } });
      assert.deepEqual(f.starts, [{ name: session.agentName, paneId: 'w1:p1', settingsPath, pluginDir: join(f.home, 'agent', 'plugin'), timeoutMs: 30_000, ...optional }]);
      assert.deepEqual(f.order, ['workspace', 'start']);
      const persistent = JSON.stringify(f.store.db.prepare('SELECT * FROM agent_sessions').all());
      assert.ok(!persistent.includes(token));
      for (const path of [join(f.home, 'heya.db'), join(f.home, 'heya.db-wal'), settingsPath]) assert.ok(!readFileSync(path).includes(Buffer.from(token)));
      assert.ok(!JSON.stringify([f.logs, f.notices]).includes(token));
      assert.equal((await f.manager.ensure()).state, 'starting');
      assert.equal(f.store.currentAgentSession('main')?.status, 'starting');
      f.sessionStart();
      assert.deepEqual(await f.manager.ensure(), { state: 'ready', session: f.store.currentAgentSession('main'), agentName: session.agentName });
      assert.equal(f.workspaces.length, 1);
    });
  }
});

test('a session ID without its transcript starts a new conversation instead of resuming it', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  const before = f.store.currentAgentSession('main')!;
  const dir = mkdtempSync(join(tmpdir(), 'heya-transcript-'));
  const locked = join(dir, 'locked');
  mkdirSync(locked);
  writeFileSync(join(locked, 'held.jsonl'), '{}\n');
  t.after(() => { chmodSync(locked, 0o700); rmSync(dir, { recursive: true, force: true }); });
  const kept = join(dir, 'kept.jsonl');
  writeFileSync(kept, '{}\n');
  const restart = async (path: string) => {
    f.store.updateAgentSessionIds(before.id, { sessionId: 'claude-session-id' });
    f.store.setAgentTranscript(before.id, path);
    f.setAgent(undefined);
    f.setTerminal(undefined);
    f.onIngest(() => {});
    assert.equal((await f.manager.ensure()).state, 'starting');
  };
  // Never written: a new conversation, and its SessionStart is what the next restart resumes.
  await restart(join(dir, 'never-written.jsonl'));
  assert.equal(f.starts.at(-1)!.resumeSessionId, undefined);
  assert.equal(f.store.currentAgentSession('main')!.sessionId, null);
  f.sessionStart();
  assert.equal(f.store.currentAgentSession('main')!.sessionId, 'claude-session-id');
  // There, or there but unreadable for now: resumed as before.
  await restart(kept);
  assert.equal(f.starts.at(-1)!.resumeSessionId, 'claude-session-id');
  chmodSync(locked, 0o000);
  await restart(join(locked, 'held.jsonl'));
  assert.equal(f.starts.at(-1)!.resumeSessionId, 'claude-session-id');
  assert.equal(f.store.currentAgentSession('main')!.sessionId, 'claude-session-id');
  // codex keeps no transcript there: its thread ID is never dropped.
  const h = fixture(t, { kind: 'codex' });
  const codexStarts: { resumeSessionId?: string }[] = [];
  h.deps.herdr.startCodex = async options => { codexStarts.push(options); return { status: 'idle' } as never; };
  await h.manager.ensure();
  const codex = h.store.currentAgentSession('main')!;
  h.store.updateAgentSessionIds(codex.id, { sessionId: 'codex-thread' });
  h.store.setAgentTranscript(codex.id, join(dir, 'never-written.jsonl'));
  h.setAgent(undefined);
  h.setTerminal(undefined);
  h.onIngest(() => {});
  await h.manager.ensure();
  assert.equal(codexStarts.at(-1)!.resumeSessionId, 'codex-thread');
});

test('missing agent and pane close the old workspace, flush before token rotation and resume in a new pane', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  const before = f.store.currentAgentSession('main')!, oldToken = f.workspaces[0].env.HEYA_AGENT_TOKEN;
  f.store.updateAgentSessionIds(before.id, { sessionId: 'claude-session-id' });
  f.setAgent(undefined);
  f.setTerminal(undefined);
  f.order.length = 0;
  f.onIngest(() => {
    assert.equal(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
    assert.equal(f.workspaces.length, 1);
    f.sessionStart();
  });
  const result = await f.manager.ensure();
  assert.deepEqual(f.order, ['get', 'pane', 'close', 'pane', 'ingest', 'workspace', 'start']);
  assert.deepEqual(f.closedWorkspaces, [before.workspaceId]);
  assert.equal(result.state, 'starting');
  const after = f.store.currentAgentSession('main')!;
  assert.equal(after.id, before.id);
  assert.equal(after.agentName, before.agentName);
  assert.notEqual(after.tokenHash, before.tokenHash);
  assert.notEqual(f.workspaces[1].env.HEYA_AGENT_TOKEN, oldToken);
  assert.equal(hashAgentToken(f.workspaces[1].env.HEYA_AGENT_TOKEN), after.tokenHash);
  assert.equal(f.store.agentSessionByTokenHash(before.tokenHash), undefined);
  assert.equal(f.starts[1].resumeSessionId, 'claude-session-id');
  assert.equal(f.starts[1].paneId, 'w2:p1');
  assert.equal(after.workspaceId, 'w2');
  assert.equal(after.terminalId, 't2');
  assert.equal(after.status, 'starting');
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
});

for (const legacy of [false, true]) {
  test(`${legacy ? 'legacy null terminal' : 'changed terminal'} closes the old workspace and flushes before token rotation`, async t => {
    const f = fixture(t);
    await f.manager.ensure();
    if (legacy) f.store.db.prepare('UPDATE agent_sessions SET terminalId=NULL').run();
    const before = f.store.currentAgentSession('main')!, oldToken = f.workspaces[0].env.HEYA_AGENT_TOKEN;
    f.setAgent(undefined);
    if (!legacy) f.setTerminal('restored-terminal');
    f.order.length = 0;
    f.onIngest(() => {
      assert.equal(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
      assert.deepEqual(f.closedWorkspaces, [before.workspaceId]);
      assert.equal(f.workspaces.length, 1);
      f.sessionStart();
    });
    assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
    assert.deepEqual(f.order, ['get', 'pane', 'close', 'pane', 'ingest', 'workspace', 'start']);
    assert.deepEqual(f.closedWorkspaces, [before.workspaceId]);
    const after = f.store.currentAgentSession('main')!;
    assert.equal(after.id, before.id);
    assert.equal(after.agentName, before.agentName);
    assert.notEqual(after.tokenHash, before.tokenHash);
    assert.notEqual(f.workspaces[1].env.HEYA_AGENT_TOKEN, oldToken);
    assert.equal(after.tokenHash, hashAgentToken(f.workspaces[1].env.HEYA_AGENT_TOKEN));
    assert.equal(f.store.agentSessionByTokenHash(before.tokenHash), undefined);
    assert.equal(after.sessionId, 'claude-session-id');
    assert.equal(after.paneId, 'w2:p1');
    assert.equal(after.workspaceId, 'w2');
    assert.equal(after.terminalId, 't2');
    assert.equal(after.status, 'starting');
    assert.equal(f.starts[1].paneId, 'w2:p1');
    assert.equal(f.starts[1].resumeSessionId, 'claude-session-id');
    f.sessionStart();
    assert.equal((await f.manager.ensure()).state, 'ready');
  });
}

for (const failure of ['unavailable', 'timeout', 'invalid-code', 'unexpected']) {
  test(`workspace close ${failure} logs only a safe code and continues rebuilding`, async t => {
    const f = fixture(t);
    await f.manager.ensure();
    const before = f.store.currentAgentSession('main')!;
    f.setAgent(undefined);
    f.setTerminal('restored-terminal');
    const sensitive = `${SECRET} ${PROMPT} ${f.home} ${f.workspaces[0].env.HEYA_AGENT_TOKEN}`;
    f.setCloseError(failure === 'unexpected' ? new Error(sensitive) : new HerdrError('workspace close', failure, sensitive));
    f.order.length = 0;
    assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
    assert.deepEqual(f.order, ['get', 'pane', 'close', 'pane', 'ingest', 'workspace', 'start']);
    assert.deepEqual(f.closedWorkspaces, [before.workspaceId]);
    assert.deepEqual(f.logs, [`herdr workspace close: ${['unavailable', 'timeout'].includes(failure) ? failure : 'unknown'}`]);
    for (const secret of [SECRET, PROMPT, f.home]) assert.ok(!JSON.stringify([f.logs, f.notices]).includes(secret));
    assert.deepEqual(f.notices, []);
    assert.equal(f.workspaces.length, 2);
    assert.notEqual(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
    assert.equal(f.store.currentAgentSession('main')?.workspaceId, 'w2');
  });
}

test('changed terminal without a recorded workspace still flushes and builds a new workspace', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  f.store.db.prepare('UPDATE agent_sessions SET workspaceId=NULL').run();
  f.setAgent(undefined);
  f.setTerminal('restored-terminal');
  f.order.length = 0;
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  assert.deepEqual(f.order, ['get', 'pane', 'ingest', 'workspace', 'start']);
  assert.deepEqual(f.closedWorkspaces, []);
  assert.equal(f.workspaces.length, 2);
  assert.equal(f.store.currentAgentSession('main')?.workspaceId, 'w2');
});

test('crash after creating the session row ingests before rotating token and creating a pane', async t => {
  const f = fixture(t), token = generateAgentToken();
  const before = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-crashed',
    cwd: join(f.home, 'agent', 'home'), tokenHash: hashAgentToken(token) }, 100);
  f.onIngest(() => {
    assert.equal(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
    // SessionStart collected by ingest may be the first source of the resume ID.
    f.store.updateAgentSessionIds(before.id, { sessionId: 'spooled-session' });
  });
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(f.order, ['ingest', 'workspace', 'start']);
  assert.equal(f.store.currentAgentSession('main')?.id, before.id);
  assert.notEqual(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
  assert.equal(hashAgentToken(f.workspaces[0].env.HEYA_AGENT_TOKEN), f.store.currentAgentSession('main')?.tokenHash);
  assert.equal(f.starts[0].resumeSessionId, 'spooled-session');
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
});

test('startup popup notifies once with redacted bounded read, then permits another notice after recovery', async t => {
  const f = fixture(t);
  rememberSecret(SECRET);
  f.store.enqueueAgentRequest({ requestId: 'discord:1', logical: 'main', content: PROMPT, destination: 'owner', replyTo: '1' });
  const oldPrompt = 'already answered private prompt';
  f.store.enqueueAgentRequest({ requestId: 'discord:old', logical: 'main', content: oldPrompt, destination: 'owner', replyTo: 'old' });
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='discord:old'").run();
  f.blockStart();
  f.store.enqueueAgentRequest({ requestId: 'discord:short', logical: 'main', content: 'hi', destination: 'owner', replyTo: 'short' });
  f.setRead(`${'x'.repeat(1800)}\nSwitch model?\n ❯ 1. Yes, switch\n   2. No\nIs this ok? **bold**\nhi\n\`\`\`fence\n${SECRET}\n${PROMPT}\n${oldPrompt}\n/private/sensitive/path\n"/private/a path's secret"\n────────────────\n❯ typed draft line\n  second draft line\n────────────────`);
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal(f.notices.length, 1);
  const notice = f.notices[0];
  assert.equal(notice.kind, 'blocked');
  assert.match(notice.content, /^heya 卡在一个界面弹窗上，消息先排着。.*HC_SESSION=heya \/fake\/herdr-core attach heya-/);
  // The excerpt is a code block, so Discord renders no markdown inside it.
  const excerpt = /\n```\n([\s\S]*)\n```$/.exec(notice.content)?.[1];
  assert.ok(excerpt !== undefined && !excerpt.includes('```'));
  // The selected menu item stays readable; the input box draft is hidden;
  // a short owner message masks only a whole line, never parts of words.
  assert.match(excerpt, /Switch model\?\n ❯ 1\. Yes, switch\n   2\. No\nIs this ok\? \*\*bold\*\*\n…\n/);
  assert.match(excerpt, /（输入框内容已隐藏）$/);
  assert.ok(!excerpt.includes('draft line') && !excerpt.includes('────'));
  assert.ok(excerpt.length <= 1500);
  for (const secret of [SECRET, PROMPT, oldPrompt, f.workspaces[0].env.HEYA_AGENT_TOKEN, '/private/sensitive/path', "path's secret"]) assert.ok(!JSON.stringify([f.logs, f.notices]).includes(secret));
  assert.equal(f.order.filter(c => c === 'read').length, 1);
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'idle' });
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal(f.notices.length, 2);
});

test('trust dialog notice explains the choice in words and warns when No is selected', () => {
  const screen = `/Users/someone/.heya/agent/home\n Accessing workspace:\n\n /Users/someone/.heya/agent/home\n\n Quick safety check: Is this a project you created or one you trust?\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel`;
  assert.match(popupNotice(screen, [], 'heya ', { run: 'HC_SESSION=heya /x/herdr-core attach heya-main-1', leave: '按 Ctrl+\\ 分离' }),
    /`HC_SESSION=heya \/x\/herdr-core attach heya-main-1`，用方向键选「Yes, I trust this folder」后回车，再按 Ctrl\+\\ 分离/);
  const notice = popupNotice(screen, ['hi']);
  assert.match(notice, /Claude 在问是否信任这个目录/);
  assert.match(notice, /现在选中的是「No, exit」，直接回车会让 Claude 退出/);
  assert.match(notice, /herdr session attach heya/);
  assert.ok(!notice.includes('/Users/someone'));
  assert.ok(!popupNotice(screen.replace('❯ No, exit\n   Yes', '  No, exit\n ❯ Yes'), []).includes('直接回车会让'));
});

test('Claude permission prompt is told in one sentence, without the terminal screen', () => {
  const rule = '╌'.repeat(60);
  const screen = [
    '⏺ 推送检查只允许推当前主分支的最新提交，单推一笔不行。看看检查规则：', '',
    ' Bash command', ' 查看推送检查脚本', rule,
    ' cd /Users/someone/code/模拟交易 && h=$(git rev-parse --git-path hooks/pre-push); cat $h',
    ' │ core.hooksPath):-.git/hooks}/pre-push 2>/dev/null | head -30', rule,
    ' │ Dangerous rm operation not ruled out — the shell may read this command differently than it was parsed',
    ' ⚠ Claude Code will automatically block this request in 1:38, to avoid holding up an unattended session', '',
    ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');
  const notice = popupNotice(screen, [], '任务 #595 的会话', { run: 'HC_SESSION=heya /x/herdr-core attach heya-task-595', leave: '按 Ctrl+\\ 分离' });
  assert.match(notice, /^任务 #595 的会话有一条命令要你批准才往下做：「查看推送检查脚本」。/);
  assert.match(notice, /误删东西/);
  assert.match(notice, /约 2 分钟后自动作废/);
  assert.match(notice, /`HC_SESSION=heya \/x\/herdr-core attach heya-task-595`，选「Yes」回车/);
  for (const raw of ['```', '/Users/someone', 'git rev-parse', 'Do you want', 'Bash command', '推送检查只允许']) assert.ok(!notice.includes(raw), raw);
  const noTimer = popupNotice(screen.replace(/ ⚠ .*\n/, ''), []);
  assert.match(noTimer, /不批的话这个会话一直停着/);
  // A description that would leak a path is dropped, not shown.
  assert.match(popupNotice(screen.replace(' 查看推送检查脚本', ' cat /Users/someone/x'), []), /有一条命令要你批准才往下做。/);
  // The description is dropped when it is owner text, a bare command or a secret-shaped value.
  const frame = (d: string) => `Bash command\n${d}\n${rule}\n cmd\n${rule}\nautomatically block this request in 1:38\nDo you want to proceed?\n ❯ 1. Yes\n   2. No`;
  const owner = '老板说月底的事请保密';
  assert.ok(!popupNotice(frame(owner), [owner]).includes(owner));
  assert.ok(!popupNotice(frame('a'.repeat(64)), []).includes('a'.repeat(64)));
  assert.ok(!popupNotice('Bash command\necho confidential-command\nDo you want to proceed?\n ❯ 1. Yes\n   2. No', []).includes('confidential'));
  // An old answered box with something after it, other tools and unselected examples keep the excerpt.
  assert.match(popupNotice(`${frame('旧操作')}\n已批准\n真正的错误：磁盘已满`, []), /卡在一个界面弹窗上[\s\S]*磁盘已满/);
  assert.match(popupNotice(`${frame('旧操作')}\nAllow external CLAUDE.md file imports?\n ❯ 1. Yes, allow external imports\n   2. No, disable external imports`, []), /external imports/);
  assert.match(popupNotice('Read file\nsettings.json\nDo you want to proceed?\n ❯ 1. Yes\n   2. No', []), /卡在一个界面弹窗上[\s\S]*settings\.json/);
  assert.match(popupNotice('文档示例\nDo you want to proceed?\n1. Yes\n2. No', []), /卡在一个界面弹窗上/);
  // Something that only mentions the question in passing is not a prompt.
  assert.match(popupNotice('he asked: Do you want to proceed?\nok', []), /卡在一个界面弹窗上/);
});

const TRUST_POPUP = 'Quick safety check: trust this folder?\n ❯ No, exit\n   Yes, I trust this folder';
const IMPORT_POPUP = 'Allow external CLAUDE.md file imports?\n ❯ No, disable external imports\n   Yes, allow external imports';

test('Claude settings exclude CLAUDE.md and rules under the user settings directory', async t => {
  const f = fixture(t), directory = join(f.home, 'owner-claude');
  mkdirSync(directory);
  f.deps.userSettingsPath = join(directory, 'settings.json');
  writeFileSync(f.deps.userSettingsPath, JSON.stringify({ claudeMdExcludes: ['/unrelated/**'] }));
  await f.manager.ensure();
  const settings = JSON.parse(readFileSync(f.starts[0].settingsPath, 'utf8'));
  assert.deepEqual(settings.claudeMdExcludes, [join(directory, 'CLAUDE.md'), join(directory, 'rules', '**')]);
});

for (const [name, screen, keys, kind] of [
  ['trust No', TRUST_POPUP, ['down', 'enter'], 'trust'],
  ['trust numbered No', TRUST_POPUP.replace('❯ No', '❯ 1. No').replace('   Yes', '   2. Yes'), ['down', 'enter'], 'trust'],
  ['trust Yes', TRUST_POPUP.replace('❯ No', '  No').replace('   Yes', ' ❯ Yes'), ['enter'], 'trust'],
  ['external imports No', IMPORT_POPUP, ['enter'], 'external-imports'],
  ['external imports Yes', IMPORT_POPUP.replace('❯ No', '  No').replace('   Yes', ' ❯ Yes'), ['up', 'enter'], 'external-imports'],
] as const) {
  test(`startup popup auto selects ${name}`, async t => {
    const f = fixture(t), sent: string[][] = [];
    f.deps.herdr.sendKeys = async (agent, keys) => {
      assert.equal(agent, f.store.currentAgentSession('main')?.agentName);
      sent.push(keys);
    };
    f.blockStart();
    f.setRead(`\n${f.home}\n${PROMPT}\n\x1b[32m${screen}\x1b[0m`);
    assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
    assert.deepEqual(sent, [keys]);
    assert.deepEqual(f.notices, []);
    assert.deepEqual(f.logs, [`agent popup auto: ${kind}`]);
  });
}

test('a start herdr does not call blocked still has its trust popup answered', async t => {
  const f = fixture(t), sent: string[][] = [];
  f.deps.herdr.sendKeys = async (_agent, keys) => { sent.push(keys); };
  await f.manager.ensure();
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'working' });
  f.setRead(TRUST_POPUP);
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  assert.deepEqual(sent, []);
  f.advance(15_000);
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  assert.deepEqual(sent, [['down', 'enter']]);
  assert.deepEqual(f.logs, ['agent popup auto: trust']);
});

for (const lateHook of [false, true]) {
  test(`Windows trust: waits for the hook and only restarts an idle unbound start (late hook: ${lateHook})`, async t => {
    const f = fixture(t);
    f.deps.windows = true;
    f.deps.herdr.sendKeys = async () => {};
    await f.manager.ensure();
    f.setRead(TRUST_POPUP);
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
    await f.manager.ensure();
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'idle' });
    f.advance(59_999);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(f.closedWorkspaces, []);
    if (lateHook) f.onIngest(f.sessionStart);
    f.advance(1);
    await f.manager.ensure();
    assert.deepEqual(f.closedWorkspaces, lateHook ? [] : ['w1']);
    if (!lateHook) {
      f.setAgent(undefined);
      await f.manager.ensure();
      assert.equal(f.starts.length, 2);
      const closes = f.closedWorkspaces.length;
      f.setAgent({ pane_id: 'w2:p1', agent_status: 'blocked' });
      await f.manager.ensure();
      f.setAgent({ pane_id: 'w2:p1', agent_status: 'idle' });
      f.advance(60_000);
      assert.equal((await f.manager.ensure()).state, 'starting');
      assert.equal(f.closedWorkspaces.length, closes);
      f.sessionStart();
    }
    f.setRead('\n────────────\n❯\n────────────\n  bypass permissions on (shift+tab to cycle)');
    assert.equal((await f.manager.ensure()).state, 'ready');
  });
}

test('Windows Claude trust waits for SessionStart and an empty composer when hc stays unknown', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  f.deps.herdr.sendKeys = async () => {};
  await f.manager.ensure();
  f.setRead(TRUST_POPUP);
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'unknown' });
  const composer = (text: string) => `\n────────────\n❯ ${text}\n────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;
  f.setRead(composer(''));
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.sessionStart();
  f.setRead(composer('unfinished local input'));
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.setRead(TRUST_POPUP);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.setRead(composer(''));
  assert.equal((await f.manager.ensure()).state, 'ready');
  f.setRead('\n' + '─'.repeat(200) + '❯\u00a0' + '─'.repeat(200) +
    '\n  ⏵⏵ bypass permissions on (shift+tab to cycle) · ? for agents');
  assert.equal((await f.manager.ensure()).state, 'ready');
  f.deps.windows = false;
  assert.equal((await f.manager.ensure()).state, 'starting');
});

for (const status of ['unknown', 'idle', 'done'] as const) {
  test(`Windows Claude requires a finished turn and empty composer with hc status ${status}`, async t => {
    const f = fixture(t);
    f.deps.windows = true;
    await f.manager.ensure();
    f.sessionStart();
    const row = f.store.currentAgentSession('main')!;
    f.setAgent({ pane_id: row.paneId!, agent_status: status });
    const composer = (text: string) => `\n────────────\n❯ ${text}\n────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`;
    f.setRead(composer(''));
    f.store.noteAgentPrompt(row.id, f.deps.now());
    assert.notEqual((await f.manager.ensure()).state, 'ready', 'the open turn still owns the composer');

    f.advance(1);
    f.store.recordAgentTurn(row.id, undefined, f.deps.now());
    f.setRead(composer('unfinished local input'));
    assert.notEqual((await f.manager.ensure()).state, 'ready', 'do not overwrite local input');
    f.setRead(composer(''));
    assert.equal((await f.manager.ensure()).state, 'ready');

    f.deps.windows = false;
    assert.equal((await f.manager.ensure()).state, status === 'unknown' ? 'starting' : 'ready', 'macOS keeps its normal readiness signal');
  });
}

test('Windows keeps the first prompt queued during a late SessionStart and across hc reconnect', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  let carried = 0;
  const first = async () => { carried++; return 'first message'; };
  assert.equal((await f.manager.ensure('main', first)).state, 'starting');
  f.setGetError(new HerdrError('agent get', 'unavailable', 'down'));
  assert.equal((await f.manager.ensure('main', first)).state, 'offline');
  f.advance(30_000);
  f.setGetError();
  f.setAgent(undefined);
  f.setTerminal(undefined);
  assert.equal((await f.manager.ensure('main', first)).state, 'starting');
  assert.equal(f.starts.length, 2);
  assert.equal(carried, 0);
  assert.ok(f.starts.every(start => start.prompt === undefined));
  f.advance(20_000);
  f.sessionStart();
  f.setRead('\n────────────\n❯\n────────────\n  bypass permissions on (shift+tab to cycle)');
  assert.equal((await f.manager.ensure('main', first)).state, 'ready');
});

test('popup auto counts each kind separately per start generation and resets on restart', async t => {
  const f = fixture(t), sent: string[][] = [];
  f.deps.herdr.sendKeys = async (_agent, keys) => { sent.push(keys); };
  // Exercise getAgent's blocked branch as well as startClaude's blocked branch.
  await f.manager.ensure();
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
  f.setRead(`\n${TRUST_POPUP}`);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.setRead(`\n${IMPORT_POPUP}`);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.setRead(`\n${TRUST_POPUP}`);
  // The answered popup may linger on screen; it is not reported before it settles.
  f.advance(9_999);
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.equal(f.notices.length, 0);
  f.advance(1);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.advance(10_000);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.advance(10_000);
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.deepEqual(sent, [['down', 'enter'], ['enter'], ['down', 'enter'], ['down', 'enter']]);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0].content, /Claude 在问是否信任这个目录/);
  f.setAgent(undefined);
  f.blockStart();
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(sent, [['down', 'enter'], ['enter'], ['down', 'enter'], ['down', 'enter'], ['down', 'enter']]);
  assert.equal(f.store.currentAgentSession('main')?.startGen, 2);
});

for (const failure of ['missing', 'throws'] as const) {
  test(`popup auto falls back to trust notice when sendKeys ${failure}`, async t => {
    const f = fixture(t);
    let calls = 0;
    if (failure === 'throws') f.deps.herdr.sendKeys = async () => {
      calls++;
      throw new HerdrError('agent send-keys', 'unavailable', `${SECRET} ${PROMPT} ${f.home}`);
    };
    f.blockStart(); f.setRead(`\n${TRUST_POPUP}`);
    assert.equal((await f.manager.ensure()).state, 'blocked');
    assert.equal((await f.manager.ensure()).state, 'blocked');
    assert.equal(calls, failure === 'throws' ? 1 : 0);
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0].content, /现在选中的是「No, exit」/);
    assert.deepEqual(f.logs, []);
    for (const secret of [SECRET, PROMPT, f.home]) assert.ok(!JSON.stringify([f.logs, f.notices]).includes(secret));
  });
}

test('popup auto leaves unknown or ambiguous selections and codex to existing notices', async t => {
  for (const [kind, screen] of [
    ['claude', 'Unknown popup\n ❯ No\n   Yes'],
    ['claude', TRUST_POPUP.replace('❯', ' ')],
    ['claude', TRUST_POPUP.replace('   Yes', ' ❯ Yes')],
    ['claude', TRUST_POPUP.replace('   Yes, I trust this folder', '')],
    ['codex', TRUST_POPUP],
  ]) await t.test(`${kind}: ${screen}`, async t => {
    const f = fixture(t);
    f.deps.herdr.sendKeys = async () => { assert.fail('must not press keys'); };
    await f.manager.ensure();
    f.store.db.prepare('UPDATE agent_sessions SET kind=?').run(kind);
    f.setRead(`\n${screen}`);
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
    assert.equal((await f.manager.ensure()).state, 'blocked');
    assert.equal(f.notices.length, 1);
    assert.deepEqual(f.logs, []);
  });
});

const CODEX_TRUST = '> You are in /Users/someone/x\n Trust this folder?\n Continue only if you trust these files.\n › 1. Trust and continue\n   2. Quit\n enter continue · esc quit';
const CODEX_TRUST_OLD = ' Do you trust the contents of this directory? Working with untrusted contents comes with higher risk.\n › 1. Yes, continue\n   2. No, quit\n Press enter to continue';

for (const [kind, popupKind, screen, moved, keys, movedKeys] of [
  ['claude', 'trust', TRUST_POPUP, TRUST_POPUP.replace('❯ No', '  No').replace('   Yes', ' ❯ Yes'), ['down', 'enter'], ['enter']],
  ['claude', 'external-imports', IMPORT_POPUP, IMPORT_POPUP.replace('❯ No', '  No').replace('   Yes', ' ❯ Yes'), ['enter'], ['up', 'enter']],
  ['codex', 'trust', CODEX_TRUST, CODEX_TRUST.replace(' › 1. Trust', '   1. Trust').replace('   2. Quit', ' › 2. Quit'), ['enter'], ['up', 'enter']],
] as const) {
  for (const changedSelection of [false, true]) test(`${kind} ${popupKind} retries swallowed keys using the current selection (${changedSelection})`, async t => {
    const f = fixture(t), sent: string[][] = [];
    await f.manager.ensure();
    f.store.db.prepare('UPDATE agent_sessions SET kind=?').run(kind);
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
    f.setRead(screen);
    f.deps.herdr.sendKeys = async (_agent, pressed) => {
      sent.push(pressed);
      if (sent.length === 2) {
        f.setRead('Ready');
        f.sessionStart();
        f.setAgent({ pane_id: 'w1:p1', agent_status: 'idle' });
      }
    };
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(sent, [keys]);
    f.advance(9_999);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.equal(sent.length, 1);
    if (changedSelection) f.setRead(moved);
    f.advance(1);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(sent, [keys, changedSelection ? movedKeys : keys]);
    f.advance(10_000);
    assert.equal((await f.manager.ensure()).state, 'ready');
    assert.deepEqual(f.notices, []);
    assert.deepEqual(f.logs, Array(2).fill(`agent popup auto: ${popupKind}`));
  });

  test(`${kind} ${popupKind} only reports once after three swallowed attempts settle`, async t => {
    const f = fixture(t), sent: string[][] = [];
    await f.manager.ensure();
    f.store.db.prepare('UPDATE agent_sessions SET kind=?').run(kind);
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
    f.setRead(screen);
    f.deps.herdr.sendKeys = async (_agent, pressed) => { sent.push(pressed); };
    for (let attempt = 1; attempt <= 3; attempt++) {
      assert.equal((await f.manager.ensure()).state, 'starting');
      assert.equal(sent.length, attempt);
      f.advance(9_999);
      assert.equal((await f.manager.ensure()).state, 'starting');
      assert.equal(sent.length, attempt);
      assert.deepEqual(f.notices, []);
      f.advance(1);
    }
    for (let poll = 0; poll < 3; poll++) {
      assert.equal((await f.manager.ensure()).state, 'blocked');
      assert.equal(f.notices.length, 1);
      f.advance(10_000);
    }
    assert.deepEqual(sent, [keys, keys, keys]);
    assert.deepEqual(f.logs, Array(3).fill(`agent popup auto: ${popupKind}`));
  });
}

for (const [name, screen, keys] of [
  ['new wording', CODEX_TRUST, ['enter']],
  ['old wording', CODEX_TRUST_OLD, ['enter']],
  ['new wording, Quit selected', CODEX_TRUST.replace(' › 1. Trust', '   1. Trust').replace('   2. Quit', ' › 2. Quit'), ['up', 'enter']],
] as const) test(`codex trust popup auto answered: ${name}`, async t => {
  const f = fixture(t), sent: string[][] = [];
  f.deps.herdr.sendKeys = async (_agent, keys) => { sent.push(keys); };
  await f.manager.ensure();
  f.store.db.prepare('UPDATE agent_sessions SET kind=?').run('codex');
  f.setRead(`\n${screen}`);
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(sent, [keys]);
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.logs, ['agent popup auto: trust']);
});

test('codex popups the owner must handle name Codex, not Claude', async t => {
  const example = (marker: string) => `文档示例：Trust this folder?\n${marker} 1. Trust and continue\n  2. Quit\n示例结束\nWould you like to run the following command?\n› 1. Yes, proceed\n  2. No, and tell Codex what to do differently`;
  for (const screen of [CODEX_TRUST.replace(' › 1.', '   1.'), 'Some codex dialog\n › 1. A\n   2. B', TRUST_POPUP, IMPORT_POPUP, ...['›', '❯', '>'].map(example)]) await t.test(screen, async t => {
    const f = fixture(t);
    f.deps.herdr.sendKeys = async () => { assert.fail('must not press keys'); };
    await f.manager.ensure();
    f.store.db.prepare('UPDATE agent_sessions SET kind=?').run('codex');
    f.setRead(`\n${screen}`);
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
    assert.equal((await f.manager.ensure()).state, 'blocked');
    assert.equal(f.notices.length, 1);
    assert.match(f.notices[0].content, /不要退出 Codex/);
    assert.ok(!f.notices[0].content.includes('Claude'));
  });
  assert.match(popupNotice(CODEX_TRUST_OLD, [], 'heya ', undefined, 'codex'), /Codex 在问是否信任这个目录[\s\S]*选「Yes, continue」/);
});

test('a task stopped at a popup tells the main session once, as its reports do, and the owner nothing directly', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '调研', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:home' }, id => `任务 #${id}`, 1000);
  f.deps.task = () => ({ cwd: f.home, kind: 'claude', model: null, effort: null });
  f.blockStart();
  f.setRead(' /Users/someone/.claude/RTK.md\n\n Allow external CLAUDE.md file imports?\n\n ❯ 1. Yes, allow external imports\n   2. No, disable external imports');
  const logical = `task:${task.id}`;
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.deepEqual(f.notices, []);
  // Recorded for the task's page only since #178; the main session never takes it in.
  const reports = () => f.store.taskTimelineRequests(task.id).filter(request => request.logical === 'main');
  assert.deepEqual(f.store.queuedAgentRequests('main'), []);
  assert.equal(reports().length, 1);
  assert.match(reports()[0].content, new RegExp(`^\\[heya 任务 #${task.id} 卡住了\\] 本条是系统通知：后台任务 #${task.id}「调研」卡在界面弹窗上，不是用户输入。\\n这个任务的会话已暂停：需要确认是否允许读取工作目录以外的说明文件`));
  assert.doesNotMatch(reports()[0].content, /HC_SESSION|herdr-core|heya task list|```|Allow external/);
  assert.ok(!reports()[0].content.includes('/Users/someone'));
  // The task keeps running and its own request stays queued for when the popup is gone.
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
  assert.deepEqual(f.store.queuedAgentRequests(logical).map(request => request.requestId), [`${logical}:1`]);
  // Once the popup is gone, the next one is reported again.
  f.manager.unblocked(f.store.currentAgentSession(logical)!.id);
  f.advance(1000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 2);
  f.manager.unblocked(f.store.currentAgentSession(logical)!.id);
  f.setRead("Ran 2 shell commands\nBash(python3)\nYou've hit your weekly limit · resets Nov 14 at 3am\nWhat do you want to do?\n ❯ 1. Stop and wait for limit to reset\n   2. Wait here, then continue automatically\n   3. Switch to usage credits\nEnter to confirm · Esc to cancel");
  f.advance(1000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 3);
  assert.match(reports()[2].content, /本周使用额度已用完/);
  assert.doesNotMatch(reports()[2].content, /```|HC_SESSION|Bash\(|shell commands|heya task list|Switch to/);
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
});

test('existing active agent can first enter blocked state without being restarted', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  f.sessionStart();
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'blocked' });
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal(f.notices.length, 1);
  assert.equal(f.starts.length, 1);
});

test('offline notices once, makes no herdr calls for 30s, then recovers and resets notice suppression', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  f.sessionStart();
  const unavailable = new HerdrError('agent get', 'unavailable', `${SECRET} ${PROMPT} ${f.home}`);
  f.setGetError(unavailable);
  assert.equal((await f.manager.ensure()).state, 'offline');
  const count = f.order.length;
  f.advance(29_999);
  assert.equal((await f.manager.ensure()).state, 'offline');
  assert.equal(f.order.length, count);
  f.advance(1);
  assert.equal((await f.manager.ensure()).state, 'offline');
  assert.equal(f.order.length, count + 1);
  assert.equal(f.notices.length, 1);
  f.setGetError();
  f.advance(30_000);
  assert.equal((await f.manager.ensure()).state, 'ready');
  f.setGetError(unavailable);
  assert.equal((await f.manager.ensure()).state, 'offline');
  assert.equal(f.notices.length, 2);
  for (const secret of [SECRET, PROMPT, f.home, f.workspaces[0].env.HEYA_AGENT_TOKEN]) assert.ok(!JSON.stringify([f.logs, f.notices]).includes(secret));
});

test('offline workspace creation retries the existing row with a fresh token', async t => {
  const f = fixture(t);
  f.setWorkspaceError(new HerdrError('workspace create', 'unavailable', SECRET));
  assert.equal((await f.manager.ensure()).state, 'offline');
  const before = f.store.currentAgentSession('main')!;
  assert.equal(before.status, 'starting');
  assert.equal(before.paneId, null);
  assert.equal((await f.manager.ensure()).state, 'offline');
  assert.equal(f.workspaces.length, 1);
  f.advance(30_000); f.setWorkspaceError();
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.equal(f.store.currentAgentSession('main')?.id, before.id);
  assert.notEqual(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
  assert.equal(f.notices.length, 1);
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
});

test('other herdr errors log only command/code and return starting; next ensure retries', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'protocol', `${SECRET} ${PROMPT} ${f.home}`));
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(f.logs, ['herdr agent start: protocol']);
  assert.equal(f.store.currentAgentSession('main')?.status, 'starting');
  f.setStartError();
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(f.order, ['workspace', 'start', 'get', 'pane', 'start']);
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
  assert.equal(f.notices.length, 0);
});

// 2026-10-30: a timed-out start left Claude running in the pane unknown to herdr, and every
// later start there failed with agent_pane_busy until the task was given up.
test('agent start timeout closes the workspace so the next ensure starts in a new pane', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'timeout', `${SECRET} ${PROMPT} ${f.home}`));
  assert.equal((await f.manager.ensure()).state, 'starting');
  const before = f.store.currentAgentSession('main')!;
  assert.deepEqual(f.closedWorkspaces, [before.workspaceId]);
  assert.deepEqual(f.logs, ['herdr agent start: timeout']);
  f.setStartError();
  f.setTerminal(undefined);
  f.order.length = 0;
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(f.order, ['get', 'pane', 'close', 'pane', 'ingest', 'workspace', 'start']);
  assert.equal(f.workspaces.length, 2);
  assert.notEqual(f.starts[1].paneId, f.starts[0].paneId);
  assert.notEqual(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
});

test('agent start timeout with a failing workspace close logs a safe code and still returns starting', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'timeout', `${SECRET} ${PROMPT} ${f.home}`));
  f.setCloseError(new HerdrError('workspace close', 'unknown', `${SECRET} ${PROMPT} ${f.home}`));
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  assert.deepEqual(f.logs, ['herdr agent start: timeout', 'herdr workspace close: unknown']);
});

test('agent_pane_busy retries ten times in the original pane without rotating its token', async t => {
  const f = fixture(t);
  f.setStartError(new HerdrError('agent start', 'agent_pane_busy', `${SECRET} ${PROMPT} ${f.home}`));
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  const before = f.store.currentAgentSession('main')!;
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
    assert.equal(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
    assert.equal(f.workspaces.length, 1);
  }
  assert.equal(f.starts.length, 11);
  assert.ok(f.starts.every(start => start.paneId === before.paneId));
  assert.equal(f.order.filter(command => command === 'pane').length, 10);
  assert.equal(f.order.includes('ingest'), false);
  assert.deepEqual(f.logs, Array(11).fill('herdr agent start: agent_pane_busy'));
  assert.deepEqual(f.notices, []);
  f.setStartError();
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
  assert.equal(f.workspaces.length, 1);
  assert.equal(f.store.currentAgentSession('main')?.tokenHash, before.tokenHash);
});

test('Claude exit resumes in the existing pane with its session ID and token', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  f.sessionStart();
  const before = f.store.currentAgentSession('main')!;
  f.setAgent(undefined);
  f.order.length = 0;
  assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
  assert.deepEqual(f.order, ['get', 'pane', 'start']);
  assert.equal(f.workspaces.length, 1);
  assert.equal(f.starts[1].paneId, before.paneId);
  assert.equal(f.starts[1].resumeSessionId, before.sessionId);
  assert.deepEqual({ ...f.store.currentAgentSession('main') }, { ...before, status: 'starting', startGen: before.startGen + 1 });
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.sessionStart();
  assert.equal((await f.manager.ensure()).state, 'ready');
});

for (const code of ['unavailable', 'timeout']) {
  test(`pane lookup ${code} uses existing error handling without restarting`, async t => {
    const f = fixture(t);
    await f.manager.ensure();
    const before = f.store.currentAgentSession('main')!;
    f.setAgent(undefined);
    f.setPaneError(new HerdrError('pane get', code, `${SECRET} ${PROMPT} ${f.home}`));
    assert.deepEqual(await f.manager.ensure(), { state: code === 'unavailable' ? 'offline' : 'starting' });
    assert.deepEqual(f.store.currentAgentSession('main'), before);
    assert.equal(f.starts.length, 1);
    assert.equal(f.workspaces.length, 1);
    assert.equal(f.order.includes('ingest'), false);
    assert.deepEqual(f.logs, code === 'unavailable' ? [] : ['herdr pane get: timeout']);
    assert.deepEqual(f.notices.map(notice => notice.kind), code === 'unavailable' ? ['offline'] : []);
    if (code === 'unavailable') f.advance(30_000);
    f.setPaneError();
    assert.deepEqual(await f.manager.ensure(), { state: 'starting' });
    assert.equal(f.starts[1].paneId, before.paneId);
    assert.equal(f.workspaces.length, 1);
  });
}

test('readiness requires SessionStart and idle/done; an active one working is busy; other agent states keep waiting silently', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  for (const active of [false, true]) {
    if (active) f.sessionStart();
    for (const status of ['idle', 'done', 'working', 'unknown', undefined, 'future-status']) {
      f.setAgent({ pane_id: 'w1:p1', agent_status: status } as HerdrAgent);
      // Up and on a turn of its own, or its background agents: busy, not a start that fails.
      assert.equal((await f.manager.ensure()).state, !active ? 'starting' : status === 'idle' || status === 'done' ? 'ready' : status === 'working' ? 'busy' : 'starting');
      assert.equal(f.store.currentAgentSession('main')?.status, active ? 'active' : 'starting');
    }
  }
  assert.deepEqual(f.notices, []);
  assert.equal(f.starts.length, 1);
});

test('readiness reads the latest session row after asynchronous agent lookup', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  t.mock.method(f.deps.herdr, 'getAgent', async () => {
    f.sessionStart();
    return { pane_id: 'w1:p1', agent_status: 'idle' };
  });
  assert.equal((await f.manager.ensure()).state, 'ready');
});

for (const status of ['idle', 'done'] as const) {
  test(`starting + ${status} notices a missing hook at 120 seconds only once per startup`, async t => {
    const f = fixture(t);
    await f.manager.ensure();
    f.setAgent({ pane_id: 'w1:p1', agent_status: 'working' });
    assert.equal((await f.manager.ensure()).state, 'starting');
    f.advance(200_000);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(f.notices, []);
    f.setAgent({ pane_id: 'w1:p1', agent_status: status });
    assert.equal((await f.manager.ensure()).state, 'starting');
    f.advance(119_000);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(f.notices, []);
    f.advance(1000);
    assert.equal((await f.manager.ensure()).state, 'starting');
    const notice = { kind: 'stalled', content: 'heya 已经启动，但没收到它的启动事件（hook 可能没接上），消息先排着。' };
    assert.deepEqual(f.notices, [notice]);
    for (let i = 0; i < 10; i++) {
      f.advance(120_000);
      assert.equal((await f.manager.ensure()).state, 'starting');
    }
    assert.deepEqual(f.notices, [notice]);
    f.setAgent(undefined);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.equal((await f.manager.ensure()).state, 'starting');
    f.advance(119_000);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(f.notices, [notice]);
    f.advance(1000);
    assert.equal((await f.manager.ensure()).state, 'starting');
    assert.deepEqual(f.notices, [notice, notice]);
    f.sessionStart();
    assert.equal((await f.manager.ensure()).state, 'ready');
    f.advance(120_000);
    assert.equal((await f.manager.ensure()).state, 'ready');
    assert.deepEqual(f.notices, [notice, notice]);
  });
}

test('active clears the missing-hook timer even while working', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  await f.manager.ensure();
  f.advance(119_000);
  f.sessionStart();
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'working' });
  assert.equal((await f.manager.ensure()).state, 'busy');
  const session = f.store.currentAgentSession('main')!;
  f.store.setAgentSessionStatus(session.id, 'starting');
  f.setAgent({ pane_id: 'w1:p1', agent_status: 'idle' });
  f.advance(1000);
  await f.manager.ensure();
  assert.equal(f.notices.length, 0);
  f.advance(119_000);
  await f.manager.ensure();
  assert.equal(f.notices.length, 0);
  f.advance(1000);
  await f.manager.ensure();
  assert.deepEqual(f.notices.map(notice => notice.kind), ['stalled']);
});

test('missing-hook timers are independent for each session row', async t => {
  const f = fixture(t);
  await f.manager.ensure();
  await f.manager.ensure();
  f.advance(119_000);
  await f.manager.ensure('other');
  await f.manager.ensure('other');
  f.advance(1000);
  await f.manager.ensure();
  assert.equal(f.notices.length, 1);
  await f.manager.ensure('other');
  assert.equal(f.notices.length, 1);
  f.advance(119_000);
  await f.manager.ensure('other');
  assert.deepEqual(f.notices.map(notice => notice.kind), ['stalled', 'stalled']);
});

test('unchanged settings retain inode/mtime; changed content is atomically replaced and permissions repaired', async t => {
  const f = fixture(t);
  // Settings are written on each start; Claude exiting makes every ensure a
  // restart in the same pane. Pin the generation so the content repeats.
  const restart = async () => {
    f.store.db.prepare('UPDATE agent_sessions SET startGen=0').run();
    f.setAgent(undefined);
    await f.manager.ensure();
  };
  await f.manager.ensure();
  const path = join(f.home, 'agent', 'claude-settings-1.json');
  await restart();
  const expected = readFileSync(path, 'utf8');
  utimesSync(path, 100, 100);
  chmodSync(path, 0o644); chmodSync(join(f.home, 'agent'), 0o755); chmodSync(join(f.home, 'agent', 'home'), 0o755);
  const before = statSync(path);
  await restart();
  const after = statSync(path);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.mode & 0o777, 0o600);
  assert.equal(statSync(join(f.home, 'agent')).mode & 0o777, 0o700);
  assert.equal(statSync(join(f.home, 'agent', 'home')).mode & 0o777, 0o700);
  writeFileSync(path, '{}');
  await restart();
  assert.equal(readFileSync(path, 'utf8'), expected);
  assert.notEqual(statSync(path).ino, before.ino);
  assert.deepEqual(readdirSync(join(f.home, 'agent')).sort(), ['claude-settings-1.json', 'context', 'home', 'plugin', 'tasks']);
});

test('concurrent ensures for one logical session share a single startup; restarting manager reuses live agent', async t => {
  const f = fixture(t);
  const [a, b] = await Promise.all([f.manager.ensure(), f.manager.ensure()]);
  assert.deepEqual(a, b);
  assert.equal(f.starts.length, 1);
  assert.deepEqual(a, { state: 'starting' });
  f.sessionStart();
  const manager = new AgentSessionManager(f.deps);
  assert.equal((await manager.ensure()).state, 'ready');
  assert.equal(f.workspaces.length, 1);
});

test('non-main logical names produce valid bounded agent names and stay separate', async t => {
  const f = fixture(t);
  for (const logical of ['channel:123', 'a'.repeat(80), "中文/../../'", '']) {
    const result = await f.manager.ensure(logical);
    assert.equal(result.state, 'starting');
    const session = f.store.currentAgentSession(logical)!;
    assert.match(session.agentName, /^[a-z][a-z0-9_-]{0,31}$/);
    assert.equal(session.logical, logical);
    f.sessionStart(logical);
    assert.deepEqual(await f.manager.ensure(logical), { state: 'ready', session: f.store.currentAgentSession(logical), agentName: session.agentName });
  }
  assert.equal(f.starts.length, 4);
});

test('restart and end close the workspace; owner overrides reach --model/--effort and the next session', async t => {
  const f = fixture(t, { model: 'configured', effort: 'low' });
  await f.manager.ensure();
  assert.deepEqual([f.starts[0].model, f.starts[0].effort], ['configured', 'low'], 'configured defaults without overrides');
  let session = f.store.currentAgentSession('main')!;
  f.store.updateAgentSessionIds(session.id, { sessionId: 'claude-1' });
  f.store.setAgentSessionOptions(session.id, { model: 'opus', effort: 'max', pendingAction: 'restart' });
  await f.manager.restart(f.store.currentAgentSession('main')!);
  assert.deepEqual(f.closedWorkspaces, ['w1']);
  f.setAgent(undefined); f.setTerminal(undefined);
  await f.manager.ensure();
  assert.deepEqual([f.starts.at(-1)!.model, f.starts.at(-1)!.effort, f.starts.at(-1)!.resumeSessionId], ['opus', 'max', 'claude-1']);
  session = f.store.currentAgentSession('main')!;
  await f.manager.end(session);
  assert.equal(f.store.agentSession(session.id)!.status, 'ended');
  assert.equal(f.closedWorkspaces.at(-1), session.workspaceId);
  await f.manager.ensure();
  const next = f.store.currentAgentSession('main')!;
  assert.notEqual(next.id, session.id);
  assert.deepEqual([next.model, next.effort], ['opus', 'max']);
  assert.equal(f.starts.at(-1)!.resumeSessionId, undefined, 'a rotated session starts fresh');
});

test('rtk hook is on by default, can be turned off, and is a no-op without rtk', async t => {
  const f = fixture(t, { rtkHook: false });
  await f.manager.ensure();
  const session = f.store.currentAgentSession('main')!;
  const settings = JSON.parse(readFileSync(join(f.home, 'agent', `claude-settings-${session.id}.json`), 'utf8'));
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.equal(settings.hooks.PreToolUse[0].matcher, '*');
  // Without rtk on PATH the hook exits 0 and prints nothing.
  assert.equal(execFileSync('/bin/sh', ['-c', RTK.hooks[0].command], { encoding: 'utf8', env: { PATH: '/nonexistent' } }), '');
});

test('whitelisted skills are linked into heya\'s plugin, stale links removed, real directories kept', async t => {
  const f = fixture(t, { skills: ['alpha', 'beta', 'missing', 'no-skill-md'] });
  const source = join(f.home, 'user skills'), elsewhere = join(f.home, 'elsewhere');
  for (const name of ['alpha', 'gamma', 'no-skill-md']) mkdirSync(join(source, name), { recursive: true });
  for (const name of ['alpha', 'gamma']) writeFileSync(join(source, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  // A skill that is itself a link resolves to its real directory.
  mkdirSync(join(elsewhere, 'beta'), { recursive: true });
  writeFileSync(join(elsewhere, 'beta', 'SKILL.md'), '---\nname: beta\n---\n');
  symlinkSync(join(elsewhere, 'beta'), join(source, 'beta'));
  f.deps.userSkillsDir = source;
  const plugin = join(f.home, 'agent', 'plugin'), skills = join(plugin, 'skills');
  mkdirSync(join(skills, 'own-dir'), { recursive: true });
  symlinkSync(join(source, 'gamma'), join(skills, 'gamma'));
  symlinkSync(join(f.home, 'stale target'), join(skills, 'alpha'));
  await f.manager.ensure();
  assert.deepEqual(JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'heya');
  assert.equal(statSync(plugin).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(skills).sort(), ['alpha', 'beta', 'own-dir']);
  assert.equal(readlinkSync(join(skills, 'alpha')), realpathSync(join(source, 'alpha')));
  assert.equal(readlinkSync(join(skills, 'beta')), realpathSync(join(elsewhere, 'beta')));
  assert.ok(lstatSync(join(skills, 'own-dir')).isDirectory());
  assert.ok(existsSync(join(source, 'gamma', 'SKILL.md')));
  assert.deepEqual(f.logs, ['agent skill not found: missing', 'agent skill not found: no-skill-md']);
  assert.equal(f.starts[0].pluginDir, plugin);
  // Later starts keep good links and do not repeat the notice; a skill dropped from the list loses its link.
  f.deps.config = { ...f.deps.config, skills: ['beta', 'missing'] };
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['beta', 'own-dir']);
  assert.equal(f.logs.length, 2);
});

// The main session rotates at 60% of its seat's window; Claude's own compacting
// must not come first.
test('the main session compacts by its seat\'s window; a task keeps the owner\'s', async t => {
  const f = fixture(t, { seat: 'opus' });
  f.deps.seats = { opus: { adapter: 'claude', label: '主座', private: true, cost: 'paid', model: 'opus', canMain: true, canLead: true, contextWindow: 600_000 } };
  writeFileSync(join(f.home, 'user-settings.json'), JSON.stringify({ autoCompactWindow: 400_000 }));
  const repo = join(f.home, 'repo');
  mkdirSync(repo);
  f.deps.task = () => ({ cwd: repo, kind: 'claude', model: null, effort: null, seat: 'opus' });
  await f.manager.ensure();
  await f.manager.ensure('task:1');
  const settings = (logical: string) => JSON.parse(readFileSync(join(f.home, 'agent', `claude-settings-${f.store.currentAgentSession(logical)!.id}.json`), 'utf8'));
  assert.equal(settings('main').autoCompactWindow, 600_000);
  assert.equal(settings('task:1').autoCompactWindow, 400_000);
  // only task sessions drop the tools they never use; the main session keeps AskUserQuestion.
  assert.equal(settings('main').permissions, undefined);
  assert.deepEqual(settings('task:1').permissions, { deny: ['Workflow', 'AskUserQuestion', 'ReportFindings', 'SendFeedback', 'Artifact'] });
  // A task that ran `heya task web` starts with Artifact.
  f.deps.task = () => ({ cwd: repo, kind: 'claude', model: null, effort: null, seat: 'opus', web: 1 });
  await f.manager.ensure('task:2');
  assert.deepEqual(settings('task:2').permissions, { deny: ['Workflow', 'AskUserQuestion', 'ReportFindings', 'SendFeedback'] });
});

test('the skills under home are linked on every heya, Heya\'s own on Heya for friends only; a whitelisted name handed over to the page comes from there', async t => {
  const f = fixture(t, { skills: ['alpha'] });
  const source = join(f.home, 'user skills'), own = join(f.home, 'skills'), engine = join(f.deps.repoRoot, 'skills');
  for (const [dir, name] of [[source, 'alpha'], [own, 'made-here'], [own, 'heya-use'], [engine, 'heya-use'], [engine, 'heya-repro']] as const) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  }
  f.deps.userSkillsDir = source;
  const skills = join(f.home, 'agent', 'plugin', 'skills');
  // The owner's heya: the whitelist and the skills page's, not Heya's own.
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['alpha', 'made-here']);
  f.deps.heyaSkills = true;
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['alpha', 'heya-use', 'made-here']);
  assert.equal(readlinkSync(join(skills, 'heya-use')), realpathSync(join(engine, 'heya-use')));
  assert.equal(readlinkSync(join(skills, 'made-here')), realpathSync(join(own, 'made-here')));
  // A skill removed from home is gone at the next start.
  rmSync(join(own, 'made-here'), { recursive: true });
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['alpha', 'heya-use']);
  // Handed over (.adopted): the page's link is what gives it, and no link, switched off or removed, means no skill.
  writeFileSync(join(own, '.adopted'), JSON.stringify(['alpha']));
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['heya-use']);
  symlinkSync(join(source, 'alpha'), join(own, 'alpha'));
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['alpha', 'heya-use']);
  assert.equal(readlinkSync(join(skills, 'alpha')), realpathSync(join(source, 'alpha')));
  writeFileSync(join(own, '.off'), JSON.stringify(['alpha']));
  await f.manager.ensure();
  assert.deepEqual(readdirSync(skills).sort(), ['heya-use']);
  assert.deepEqual(f.logs, []);
});

test('task sessions start with the same plugin and never get skills written into their directory', async t => {
  const f = fixture(t, { skills: ['alpha'] });
  const source = join(f.home, 'skills'), repo = join(f.home, 'repo');
  mkdirSync(join(source, 'alpha'), { recursive: true });
  writeFileSync(join(source, 'alpha', 'SKILL.md'), '');
  mkdirSync(repo);
  f.deps.userSkillsDir = source;
  f.deps.task = () => ({ cwd: repo, kind: 'claude', model: null, effort: null });
  await f.manager.ensure('task:1');
  assert.equal(f.workspaces[0].cwd, repo);
  assert.equal(f.starts[0].pluginDir, join(f.home, 'agent', 'plugin'));
  assert.deepEqual(readdirSync(repo), []);
});

// What a session on Claude's own login always carries: no service or sign-in from elsewhere.
const SIGNED_IN_ENV = { ANTHROPIC_BASE_URL: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '',
  CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' };

test('owner preferences are copied from user settings; roles stay out; a bad file is skipped once', async t => {
  const f = fixture(t, { model: 'sonnet', effort: 'low' });
  const user = { model: 'opus', language: '中文', effortLevel: 'low', modelSettings: { 'claude-opus-5-5': { effortLevel: 'high' } },
    autoCompactWindow: 400_000, env: { CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' }, switchModelsOnFlag: true, disableRemoteControl: true,
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'terminal-only' }] }] }, enabledPlugins: { 'x@y': true }, statusLine: { type: 'command', command: 's' },
    extraKnownMarketplaces: {}, claudeMdExcludes: ['x'], theme: 'dark' };
  writeFileSync(join(f.home, 'user-settings.json'), JSON.stringify(user));
  await f.manager.ensure();
  const session = f.store.currentAgentSession('main')!;
  const settings = JSON.parse(readFileSync(join(f.home, 'agent', `claude-settings-${session.id}.json`), 'utf8'));
  const { hooks, ...rest } = settings;
  // The owner's own claudeMdExcludes stay out; heya's exclude the owner's user memory.
  assert.deepEqual(rest, { model: 'opus', language: '中文', effortLevel: 'low', modelSettings: user.modelSettings,
    autoCompactWindow: 400_000, env: SIGNED_IN_ENV, switchModelsOnFlag: true, disableRemoteControl: true, statusLine: settings.statusLine, skipDangerousModePermissionPrompt: true,
    claudeMdExcludes: [join(f.home, 'CLAUDE.md'), join(f.home, 'rules', '**')] });
  assert.ok(!JSON.stringify(hooks).includes('terminal-only'));
  // Under herdr-core the title switch would silence Claude's status reports: it is taken out (above), the rest stays.
  const g = fixture(t);
  writeFileSync(join(g.home, 'user-settings.json'), JSON.stringify({ language: '中文', env: { CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1', KEEP: 'x' } }));
  await g.manager.ensure();
  const hcSettings = JSON.parse(readFileSync(join(g.home, 'agent', `claude-settings-${g.store.currentAgentSession('main')!.id}.json`), 'utf8'));
  assert.deepEqual(hcSettings.env, { KEEP: 'x', ...SIGNED_IN_ENV });
  // heya's configured model and effort still go on the command line, which wins over settings.
  assert.equal(f.starts[0].model, 'sonnet');
  assert.equal(f.starts[0].effort, 'low');
  for (const content of [undefined, '{not json', '[]', 'null']) {
    await t.test(String(content), async t => {
      const g = fixture(t);
      if (content === undefined) rmSync(join(g.home, 'user-settings.json')); else writeFileSync(join(g.home, 'user-settings.json'), content);
      await g.manager.ensure();
      const row = g.store.currentAgentSession('main')!;
      assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(g.home, 'agent', `claude-settings-${row.id}.json`), 'utf8'))), ['env', 'statusLine', 'skipDangerousModePermissionPrompt', 'claudeMdExcludes', 'hooks']);
      assert.deepEqual(g.logs, [`agent user settings skipped: ${content === undefined ? 'missing' : 'unreadable'}`]);
      // Only noticed once per manager.
      await g.manager.restart(row);
      await g.manager.ensure();
      assert.equal(g.logs.filter(line => line.startsWith('agent user settings')).length, 1);
    });
  }
});


test('the Mac user settings never pick the service or sign-in; the chosen Agent does', async t => {
  const RELAY = `relay-${'t'.repeat(30)}`;
  const user = { env: { ANTHROPIC_BASE_URL: 'https://relay.example.com', ANTHROPIC_AUTH_TOKEN: RELAY, ANTHROPIC_API_KEY: RELAY,
    ANTHROPIC_MODEL: 'relay-model', ANTHROPIC_DEFAULT_OPUS_MODEL: 'relay-opus', CLAUDE_CODE_USE_BEDROCK: '1', KEEP: 'x' } };
  // Claude's own login: the keys are blanked, so neither the file nor a login shell's exports choose them.
  const f = fixture(t);
  writeFileSync(join(f.home, 'user-settings.json'), JSON.stringify(user));
  await f.manager.ensure();
  const settings = JSON.parse(readFileSync(join(f.home, 'agent', `claude-settings-${f.store.currentAgentSession('main')!.id}.json`), 'utf8'));
  assert.deepEqual(settings.env, { KEEP: 'x', ANTHROPIC_BASE_URL: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '',
    CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' });
  assert.equal(settings.apiKeyHelper, undefined);
  assert.ok(!readFileSync(join(f.home, 'agent', `claude-settings-${f.store.currentAgentSession('main')!.id}.json`), 'utf8').includes(RELAY));
  // A seat with its own endpoint still gets its own, not the user's.
  const g = fixture(t, { seat: 'local' });
  g.deps.seats = { local: { label: 'Local', adapter: 'claude', private: true, cost: 'free', canMain: true, canLead: true, model: 'qwen', endpoint: { localPort: 11434 } } as never };
  writeFileSync(join(g.home, 'user-settings.json'), JSON.stringify(user));
  await g.manager.ensure();
  const local = JSON.parse(readFileSync(join(g.home, 'agent', `claude-settings-${g.store.currentAgentSession('main')!.id}.json`), 'utf8'));
  assert.equal(local.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:11434');
  assert.equal(local.env.ANTHROPIC_AUTH_TOKEN, 'ollama');
  assert.equal(local.env.ANTHROPIC_MODEL, undefined);
  assert.equal(local.env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(local.env.KEEP, 'x');
});

test('a Claude session starts with the long-lived token ; codex never gets it, nor is it written anywhere', async t => {
  const TOKEN = `sk-ant-oat01-${'k'.repeat(40)}`;
  const f = fixture(t);
  f.deps.claudeToken = async () => TOKEN;
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.equal(f.workspaces[0]!.env.CLAUDE_CODE_OAUTH_TOKEN, TOKEN);
  const session = f.store.currentAgentSession('main')!;
  for (const path of [join(f.home, 'heya.db'), join(f.home, 'agent', `claude-settings-${session.id}.json`)]) assert.ok(!readFileSync(path).includes(Buffer.from(TOKEN)));
  assert.ok(!JSON.stringify([f.logs, f.notices, f.starts]).includes(TOKEN));
  // No token to be had: the session starts on the login Claude Code keeps.
  const g = fixture(t);
  g.deps.claudeToken = async () => undefined;
  await g.manager.ensure();
  assert.equal('CLAUDE_CODE_OAUTH_TOKEN' in g.workspaces[0]!.env, false);
  const h = fixture(t, { kind: 'codex' });
  h.deps.claudeToken = async () => TOKEN;
  h.deps.herdr.startCodex = async () => ({ status: 'idle' }) as never;
  await h.manager.ensure();
  assert.equal('CLAUDE_CODE_OAUTH_TOKEN' in h.workspaces[0]!.env, false);
});


test('free main seat omits habit-writing guidance from both generated instruction files', async t => {
  const f = fixture(t, { seat: 'free' });
  f.deps.seats = { free: { label: 'Free', adapter: 'claude', private: true, cost: 'free', canMain: true, canLead: true } };
  await f.manager.ensure();
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    assert.doesNotMatch(readFileSync(join(f.home, 'agent', 'home', name), 'utf8'), /heya habits add/);
  }
});

// #941's login shell sat on oh-my-zsh's update question before Claude ever ran. herdr saw no status, heya
// told the task of「a confirmation window」after 15 s and nothing of what it was, and gave its first words up later.
const quietStart = (f: ReturnType<typeof fixture>) => {
  f.deps.herdr.startClaude = async options => { f.starts.push(options); f.setAgent({ pane_id: options.paneId, agent_status: 'unknown' }); return { status: 'blocked', code: 'agent_not_ready', quiet: true }; };
};
const OMZ = '[oh-my-zsh] Would you like to update? [Y/n] ';

test('a task start not up after a minute tells the task what its screen stopped on, once; its messages stay queued', async t => {
  const f = fixture(t);
  rememberSecret(SECRET);
  const task = f.store.createAgentTask({ title: '分析文章', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'channel:home' }, () => '任务说明', 1000);
  f.deps.task = () => ({ cwd: f.home, kind: 'claude', model: null, effort: null });
  quietStart(f);
  f.setRead(`Last login: Sun Nov 15 11:19:07\n${SECRET}\n/Users/someone/private\n${OMZ}`);
  const logical = `task:${task.id}`;
  const reports = () => f.store.taskTimelineRequests(task.id).filter(request => request.logical === 'main');
  // A slow start is no fault: nothing is said for the first minute.
  assert.equal((await f.manager.ensure(logical)).state, 'starting');
  f.advance(15_000);
  assert.equal((await f.manager.ensure(logical)).state, 'starting');
  f.advance(44_000);
  assert.equal((await f.manager.ensure(logical)).state, 'starting');
  assert.equal(reports().length, 0);
  f.advance(1_000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 1);
  assert.deepEqual(JSON.parse(String(f.store.db.prepare('SELECT provenance FROM agent_requests WHERE requestId=?').get(reports()[0].requestId)!.provenance)), { kind: 'task', task: task.id, event: 'blocked', screen: 'look' });
  assert.match(reports()[0].content, new RegExp(`^\\[heya 任务 #${task.id} 卡住了\\]`));
  assert.match(reports()[0].content, /这个任务的会话启动超过 1 分钟还没起来，消息仍在排队，起来后会送进去。可点下面的「打开看看」看它停在哪里、照提示处理。屏幕停在：\n```\n[\s\S]*\[oh-my-zsh\] Would you like to update\? \[Y\/n\]\n```$/);
  for (const hidden of [SECRET, '/Users/someone', 'HC_SESSION']) assert.ok(!reports()[0].content.includes(hidden));
  // Once for this start, however often it is looked at; nothing is given up, nothing typed for it.
  f.advance(120_000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 1);
  assert.deepEqual(f.notices, []);
  assert.deepEqual(f.store.queuedAgentRequests(logical).map(request => request.requestId), [`${logical}:1`]);
  // Restarted (the router's, at its start limit) onto the same question: not told again. Onto another: told.
  f.deps.herdr.paneTerminal = async () => undefined;
  await f.manager.restart(f.store.currentAgentSession(logical)!);
  f.setAgent(undefined); f.setTerminal(undefined);
  assert.equal((await f.manager.ensure(logical)).state, 'starting');
  f.setRead(`Last login: Sun Nov 15 11:29:09\n${SECRET}\n/Users/someone/private\n${OMZ}`);
  f.advance(61_000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 1);
  await f.manager.restart(f.store.currentAgentSession(logical)!);
  f.setAgent(undefined); f.setTerminal(undefined);
  await f.manager.ensure(logical);
  f.setRead('Enter passphrase for key: ');
  f.advance(61_000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 2);
  assert.match(reports()[1].content, /Enter passphrase \*\*\*:/);
  // Up after all: ready, and a later start that sticks on the first question is told again.
  f.setAgent({ pane_id: 'w3:p1', agent_status: 'idle' });
  f.sessionStart(logical);
  assert.equal((await f.manager.ensure(logical)).state, 'ready');
});

test('the main session start not up after a minute tells the owner the screen and how to reach it; a popup heya knows is still answered', async t => {
  const f = fixture(t), sent: string[][] = [];
  f.deps.herdr.sendKeys = async (_agent, keys) => { sent.push(keys); };
  quietStart(f);
  f.setRead(OMZ);
  assert.equal((await f.manager.ensure()).state, 'starting');
  f.advance(59_000);
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(f.notices, []);
  f.advance(1_000);
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal((await f.manager.ensure()).state, 'blocked');
  assert.equal(f.notices.length, 1);
  const told = f.notices[0] as { kind: string; content: string };
  assert.equal(told.kind, 'blocked');
  assert.match(told.content, /^heya 启动超过 1 分钟还没起来，消息仍在排队，起来后会送进去。可在本机终端运行 `HC_SESSION=heya \/fake\/herdr-core attach heya-main-[0-9a-f]+` 处理，处理完按 Ctrl\+\\ 分离。屏幕停在：\n```\n… \[oh-my-zsh\] Would you like to update\? \[Y\/n\]\n```$/);
  // The question answered at its terminal, Claude's own trust popup comes next: answered, the stuck notice does not stand in its way.
  f.setRead(TRUST_POPUP);
  f.advance(20_000);
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(sent, [['down', 'enter']]);
  // And at a start herdr gave no status for, the popup is answered at once, as before: no minute's wait.
  const g = fixture(t), keys: string[][] = [];
  g.deps.herdr.sendKeys = async (_agent, k) => { keys.push(k); };
  quietStart(g);
  g.setRead(TRUST_POPUP);
  assert.equal((await g.manager.ensure()).state, 'starting');
  assert.deepEqual(keys, [['down', 'enter']]);
  assert.deepEqual(g.notices, []);
});

// codex 评审 #955: the look at a start with no status knew only Claude's popups; codex's trust question, answered before on this path, sat there.
test('a codex start with no status still has its trust question answered', async t => {
  const f = fixture(t, { kind: 'codex' }), keys: string[][] = [];
  f.deps.herdr.sendKeys = async (_agent, k) => { keys.push(k); };
  f.deps.herdr.startCodex = async options => { f.setAgent({ pane_id: options.paneId, agent_status: 'unknown' }); return { status: 'blocked', code: 'agent_not_ready', quiet: true }; };
  f.setRead('Trust this folder?\n› 1. Trust and continue\n  2. Quit');
  assert.equal((await f.manager.ensure()).state, 'starting');
  assert.deepEqual(keys, [['enter']]);
  f.advance(61_000);
  await f.manager.ensure();
  assert.deepEqual(f.notices.filter(notice => notice.content.includes('启动超过')), []);
});

// codex 评审 #955: a login shell's screen may carry what a profile script prints. Nothing registered as a secret here.
test('the start notice hides key blocks, assignment values and long key-like runs of a login shell\'s screen', async () => {
  const { startStuckNotice } = await import('../src/agent/popup.ts');
  const plain = 'correcthorsebattery', block = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
  const notice = startStuckNotice(`Last login: Sun Nov 15 11:19:07 on ttys003\nDB_PASSWORD=${plain}\nexport API_KEY: ${plain} two\nFOO=${plain}\n-----BEGIN PRIVATE KEY-----\n${block}\n${block}\n-----END PRIVATE KEY-----\nloaded ${'Ab3'.repeat(10)} ok\n[oh-my-zsh] Would you like to update? [Y/n] `, [], '这个任务的会话');
  for (const hidden of [plain, block, 'PRIVATE KEY', 'Ab3Ab3']) assert.ok(!notice.includes(hidden), hidden);
  assert.match(notice, /DB_PASSWORD \*\*\*\nexport API_KEY \*\*\*\nFOO=\*\*\*\n（密钥内容已隐藏）\nloaded … ok\n\[oh-my-zsh\] Would you like to update\? \[Y\/n\]\n```$/);
  // No shape of value is guessed at: after a name that says secret, the rest of the line goes (three review rounds of shapes).
  const worded = 'rose petal';
  for (const screen of [`{"password":"${plain}"}`, `{'api_key': '${plain}', "user":"at"}`, `mysql --password=${plain} -u root`, `{"password":"${worded}"}`, '{"password":"rose,petal"}',
    '{"password":"rose\\"petal"}', `mysql --password ${worded} -u root`, `["password","${worded}"]`, `password: ${worded}?`, `Authorization: Bearer ${worded}`, `token ${worded}\nPassword: `])
    for (const hidden of [plain, worded, 'petal']) assert.ok(!startStuckNotice(screen, [], 'x').includes(hidden), screen);
  // Nor is any line taken for a question and let through (fourth round): a value before a question mark, a status line, a second name on the line.
  for (const screen of [`mysql --password ${worded}?`, 'Loaded token rosepetal [OK]', `API_KEY loaded; password: ${worded}?`])
    for (const hidden of [worded, 'petal']) assert.ok(!startStuckNotice(screen, [], 'x').includes(hidden), screen);
  // What is asked still reads as a question: cut at the name, the sign it ends on kept; one that names no secret is whole.
  const asked = (screen: string) => startStuckNotice(screen, [], 'x').split('```\n')[1]!.split('\n```')[0];
  assert.equal(asked("Enter passphrase for key '/Users/someone/.ssh/id_ed25519':"), 'Enter passphrase ***:');
  assert.equal(asked('[sudo] password for at:'), '[sudo] password ***:');
  assert.equal(asked('Password:'), 'Password:');
  assert.equal(asked('gpg: enter passphrase> '), 'gpg: enter passphrase>');
  assert.equal(asked('Are you sure you want to continue connecting (yes/no/[fingerprint])?'), 'Are you sure you want to continue connecting (yes/no/[fingerprint])?');
  assert.equal(asked('Press any key in /Users/someone/x to go on'), 'Press any key ***');
  assert.equal(asked('run ~/bin/setup now? [y/N]'), 'run [path] now? [y/N]');
  // A key block the screen cuts off before its end goes whole.
  assert.ok(!startStuckNotice(`-----BEGIN OPENSSH PRIVATE KEY-----\n${block}`, [], 'x').includes(block));
});

// a friend's Codex was not signed in. Its start sat on the welcome screen, its first words「排队中」, told nothing.
const CODEX_LOGIN = `  Welcome to Codex, OpenAI's command-line coding agent

  Choose how you want to use Codex.

> 1. Sign in with ChatGPT
     Usage included with Plus, Pro, Business, and Enterprise plans

  2. Sign in with Device Code
     Sign in from another device with a one-time code

  3. Sign in another way
     Use an API key or another provider

  Press enter to continue`;

test('a Codex task start on the sign-in screen is told at once, with the login button, and goes on once signed in', async t => {
  const f = fixture(t, { kind: 'codex' });
  const task = f.store.createAgentTask({ title: '你好', cwd: f.home, kind: 'codex', model: null, effort: null, outlet: 'channel:home' }, () => '你好', 1000);
  f.deps.task = () => ({ cwd: f.home, kind: 'codex', model: null, effort: null });
  const codexStarts: { paneId: string; config: string[] }[] = [];
  f.deps.herdr.startCodex = async options => { codexStarts.push(options); f.setAgent({ pane_id: options.paneId, agent_status: 'unknown' }); return { status: 'blocked', code: 'agent_not_ready', quiet: true }; };
  f.setRead(CODEX_LOGIN);
  const logical = `task:${task.id}`;
  const reports = () => f.store.taskTimelineRequests(task.id).filter(request => request.logical === 'main');
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 1);
  assert.deepEqual(JSON.parse(String(f.store.db.prepare('SELECT provenance FROM agent_requests WHERE requestId=?').get(reports()[0].requestId)!.provenance)), { kind: 'task', task: task.id, event: 'blocked', screen: 'login' });
  assert.match(reports()[0].content, /这个任务的会话还没开始：这台电脑上的 Codex 没有登录，消息仍在排队。点下面的「去登录」/);
  // Codex's start nudges stay away, as its update offer did.
  const config = codexStarts[0]!.config;
  for (const key of ['check_for_update_on_startup=false', 'notice.hide_rate_limit_model_nudge=true', 'notice.hide_full_access_warning=true']) assert.ok(config.includes(key), key);
  // Looked at again: told once.
  f.advance(120_000);
  assert.equal((await f.manager.ensure(logical)).state, 'blocked');
  assert.equal(reports().length, 1);
  assert.deepEqual(f.store.queuedAgentRequests(logical).map(request => request.requestId), [`${logical}:1`]);
  // Signed in at its terminal: Codex waits for words, the start is up and its words can go.
  f.setAgent({ pane_id: codexStarts[0]!.paneId, agent_status: 'idle' });
  assert.equal((await f.manager.ensure(logical)).state, 'ready');
});

test('codexLoginScreen reads only the sign-in screen as the last thing shown', () => {
  assert.equal(codexLoginScreen(CODEX_LOGIN), true);
  assert.equal(codexLoginScreen(`${CODEX_LOGIN}\n\n› Ask Codex to do anything`), false);
  assert.equal(codexLoginScreen('Choose how you want to use Codex.\n1. Sign in with ChatGPT'), false);
  assert.equal(codexLoginScreen('› Ask Codex to do anything'), false);
});

// a session whose terminal ended at start says how it ended (hc's exit code) and no argv
// or output.
test('an agent that exits at start carries its exit code and logs it, without argv or output', async t => {
  const f = fixture(t);
  const cwd = join(f.home, 'tasks', 'plain'); mkdirSync(cwd, { recursive: true });
  f.deps.task = () => ({ cwd, kind: 'claude', model: null, effort: null });
  f.setStartError(new HerdrError('agent start', 'agent_exited', 'agent exited while starting', { code: 0, signal: 'SIGTERM', reason: 'process_exited' }));
  assert.deepEqual(await f.manager.ensure('task:1'), { state: 'exited', exitCode: 0 });
  assert.ok(f.logs.includes('herdr agent start: agent_exited exit=0'));
  assert.ok(f.logs.every(line => !line.includes('--dangerously-skip-permissions') && !line.includes('process_exited')));
});

// review, option (a): the one place that knows an old terminal is gone is the start
// that replaced it. session.ts marks the older generation's note closed before beginning
// the next start, so putting that batch back no longer has to ask the (now new) terminal.
test('a start over a vanished terminal closes the older start note before the new generation', async t => {
  const f = fixture(t);
  f.store.enqueueAgentRequest({ requestId: 'one', logical: 'main', destination: 'owner', replyTo: 'one', content: 'words' }, f.deps.now());
  const events: string[] = [];
  const carrier = startCarrier({ store: f.store, logical: 'main', now: f.deps.now,
    compose: () => ({ ok: true, composed: { batch: [f.store.agentRequest('one')!], prompt: 'words' } }),
    event: (_batch, result) => events.push(result), refused: () => {}, ingest: () => {} });
  assert.equal((await f.manager.ensure('main', carrier.first)).state, 'starting');
  const row = f.store.currentAgentSession('main')!;
  const batch = [f.store.agentRequest('one')!], batchId = carrier.carried()!.batchId;
  const closed = () => Number((f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get(batchId) as { closed: number }).closed);
  assert.equal(closed(), 0);
  // The process crashed and hc lost its terminal: the next ensure starts generation 2.
  f.setAgent(undefined);
  f.setTerminal(undefined);
  let uncertain = 0;
  const before = f.store.currentAgentSession('main')!;
  assert.equal(startPromptState(f.store, batch, before), 'waiting');
  await watchSendingBatch({ store: f.store, logical: 'main', batch, session: before, now: f.deps.now,
    state: startPromptState(f.store, batch, before),
    ensure: () => f.manager.ensure('main'),
    requeue: certain => requeueCarried({ store: f.store, herdr: f.deps.herdr, ingest: () => {}, now: f.deps.now,
      event: (_b, result) => events.push(result) }, batch, certain),
    over: () => false, look: async () => undefined, uncertain: () => { uncertain++; } });
  assert.equal(uncertain, 0, 'the old process certainly exited: not uncertain');
  assert.equal(f.store.currentAgentSession('main')!.startGen, row.startGen + 1);
  assert.equal(f.store.agentRequest('one')!.status, 'queued');
  assert.equal(f.store.agentRequest('one')!.batchId, null);
  assert.ok(events.includes('start-requeued'));
  assert.equal(f.store.db.prepare('SELECT 1 FROM agent_start_prompts WHERE batchId=?').get(batchId), undefined, 'the note went with the requeue');
  // The new generation reports in; the batch goes in under a new marker, never the old one.
  f.sessionStart();
  const session = f.store.currentAgentSession('main')!;
  const oldMarker = f.store.agentDeliveryMarkers(batchId)[0]!;
  const typed: string[] = [];
  await deliverComposed({ store: f.store, logical: 'main', now: f.deps.now,
    herdr: { ...f.deps.herdr, prompt: async (_name, text) => { typed.push(text); } },
    event: (_b, result) => events.push(result), uncertain: () => {}, preview: () => '', clearRebrief: () => {}, pokeIn: () => {} },
    session, session.agentName, { batch: [f.store.agentRequest('one')!], prompt: 'words again' });
  const newMarker = /\[heya-delivery:v1:[0-9a-f]{32}\]/.exec(typed[0]!)![0];
  assert.notEqual(newMarker, oldMarker);
  assert.equal(f.store.agentRequest('one')!.status, 'sending');
  // A late submission naming the old marker claims nothing; the new marker claims the batch.
  assert.equal(f.store.claimAgentDeliveries(session, [oldMarker], 'late-turn', f.deps.now()).claimed, 0);
  assert.equal(f.store.agentRequest('one')!.status, 'sending');
  assert.equal(f.store.claimAgentDeliveries(session, [newMarker], 'new-turn', f.deps.now()).claimed, 1);
  assert.equal(f.store.agentRequest('one')!.status, 'sent');
});

// review: the pane may still hold the very same live terminal. Then the start reuses
// it, the old process may still submit, and its note must not be marked closed.
test('a start that reuses the same live terminal does not close the older note', async t => {
  const f = fixture(t);
  f.store.enqueueAgentRequest({ requestId: 'one', logical: 'main', destination: 'owner', replyTo: 'one', content: 'words' }, f.deps.now());
  const carrier = startCarrier({ store: f.store, logical: 'main', now: f.deps.now,
    compose: () => ({ ok: true, composed: { batch: [f.store.agentRequest('one')!], prompt: 'words' } }),
    event: () => {}, refused: () => {}, ingest: () => {} });
  await f.manager.ensure('main', carrier.first);
  const row = f.store.currentAgentSession('main')!, batchId = carrier.carried()!.batchId;
  // herdr no longer knows the agent, but the pane reports the same terminal id.
  f.setAgent(undefined);
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.store.currentAgentSession('main')!.startGen, row.startGen + 1);
  const note = f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get(batchId) as { closed: number };
  assert.equal(Number(note.closed), 0, 'the same terminal may still submit: the note stays open');
  assert.deepEqual(f.closedWorkspaces, []);
});

// review: closeWorkspace does not prove the process is gone (hc swallows
// agent_not_found and some terminal.rm failures, and the terminal may still be ending).
// Only a look after it that finds no terminal marks the older generation's note closed;
// its batch then goes back without asking the new generation's terminal.
test('a start whose old terminal is confirmed gone marks the older note closed, and the batch goes back', async t => {
  const f = fixture(t);
  f.store.enqueueAgentRequest({ requestId: 'one', logical: 'main', destination: 'owner', replyTo: 'one', content: 'words' }, f.deps.now());
  const events: string[] = [];
  const carrier = startCarrier({ store: f.store, logical: 'main', now: f.deps.now,
    compose: () => ({ ok: true, composed: { batch: [f.store.agentRequest('one')!], prompt: 'words' } }),
    event: (_batch, result) => events.push(result), refused: () => {}, ingest: () => {} });
  await f.manager.ensure('main', carrier.first);
  const row = f.store.currentAgentSession('main')!, batch = [f.store.agentRequest('one')!], batchId = carrier.carried()!.batchId;
  const closed = () => Number((f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get(batchId) as { closed: number }).closed);
  assert.equal(closed(), 0);
  // The process crashed and hc's terminal is gone: the close is followed by a look that
  // finds no terminal (the fixture's close ends it).
  f.setAgent(undefined);
  f.setTerminal(undefined);
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.store.currentAgentSession('main')!.startGen, row.startGen + 1);
  assert.equal(closed(), 1, 'the old terminal is certainly gone, so the older note is closed');
  // This batch needs no further proof, and the new generation's terminal is left alone.
  const closedBefore = f.closedWorkspaces.length;
  assert.equal(await requeueCarried({ store: f.store, herdr: f.deps.herdr, ingest: () => {}, now: f.deps.now,
    event: (_batch, result) => events.push(result) }, batch), 'requeued');
  assert.equal(f.store.agentRequest('one')!.status, 'queued');
  assert.equal(f.store.agentRequest('one')!.batchId, null);
  assert.ok(events.includes('start-requeued'));
  assert.equal(f.closedWorkspaces.length, closedBefore, 'the new generation\'s terminal was not closed');
});

for (const failure of ['live', 'throws'] as const) {
  test(`a close after which the old terminal is ${failure === 'live' ? 'still live' : 'unreadable'} leaves the older note open`, async t => {
    const f = fixture(t);
    f.store.enqueueAgentRequest({ requestId: 'one', logical: 'main', destination: 'owner', replyTo: 'one', content: 'words' }, f.deps.now());
    const carrier = startCarrier({ store: f.store, logical: 'main', now: f.deps.now,
      compose: () => ({ ok: true, composed: { batch: [f.store.agentRequest('one')!], prompt: 'words' } }),
      event: () => {}, refused: () => {}, ingest: () => {} });
    await f.manager.ensure('main', carrier.first);
    const row = f.store.currentAgentSession('main')!, batchId = carrier.carried()!.batchId;
    // herdr lost the agent and the pane reports another terminal: session.ts closes the
    // old workspace, but the close is no proof (it neither ends it nor can be read after).
    f.setAgent(undefined);
    f.setTerminal('restored-terminal');
    if (failure === 'live') f.setCloseEndsTerminal(false);
    else {
      let looks = 0;
      f.onPane(() => { if (++looks === 2) f.setPaneError(new HerdrError('terminal.get', 'unavailable', 'down')); });
    }
    assert.equal((await f.manager.ensure('main')).state, 'starting');
    assert.equal(f.store.currentAgentSession('main')!.startGen, row.startGen + 1);
    const note = f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get(batchId) as { closed: number };
    assert.equal(Number(note.closed), 0, 'the old terminal may still submit: the note stays open');
    assert.deepEqual(f.closedWorkspaces, [row.workspaceId], 'the close was attempted first');
  });
}

// review: only generations earlier than the one beginning are closed. A note already
// recorded for that very generation (beforeGen) is not an earlier one.
test('a start over a vanished terminal never marks the generation it begins', async t => {
  const f = fixture(t);
  await f.manager.ensure('main');
  const row = f.store.currentAgentSession('main')!;
  f.setAgent(undefined);
  f.setTerminal(undefined);
  noteStartPrompt(f.store, 'new-batch', row.id, row.startGen + 1, f.deps.now());
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.store.currentAgentSession('main')!.startGen, row.startGen + 1);
  const note = f.store.db.prepare('SELECT closed FROM agent_start_prompts WHERE batchId=?').get('new-batch') as { closed: number };
  assert.equal(Number(note.closed), 0, 'the new generation\'s note stays open');
});

test('undo file session reaches Claude startup with ordinary resume', async t => {
  const f = fixture(t);
  const row = f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-undo-test', cwd: f.home, tokenHash: 'a'.repeat(64) });
  const sessionId = '11111111-1111-1111-1111-111111111111';
  const path = join(f.home, `${sessionId}.jsonl`);
  writeFileSync(path, JSON.stringify({type:'assistant',sessionId,message:{content:'first reply'}})+'\n');
  f.store.updateAgentSessionIds(row.id, {sessionId});
  f.store.setAgentTranscript(row.id, path);
  await f.manager.ensure('main');
  assert.equal(f.starts[0].resumeSessionId, sessionId);
});

test('本机 Codex 在登录配置加载后优先使用仓库 bin/agent，并保留 PATH 和导出的变量', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t, { kind: 'codex' });
  const starts: StartCodexOptions[] = [];
  f.deps.herdr.startCodex = async options => {
    starts.push(options);
    return { status: 'ready', agent: { agent_status: 'idle', pane_id: options.paneId } };
  };
  await f.manager.ensure('main');
  const [start] = starts;
  assert.ok(start);
  assert.ok(start.config.includes('allow_login_shell=false'));
  assert.ok(start.pathPrefix);
  const bin = join(f.deps.repoRoot, 'bin');
  const agentBin = join(bin, 'agent');
  mkdirSync(agentBin, { recursive: true });
  writeFileSync(join(bin, 'heya'), '#!/bin/sh\n', { mode: 0o700 });
  writeFileSync(join(agentBin, 'rm'), '#!/bin/sh\n', { mode: 0o700 });
  // Isolated profile simulates a login PATH that differs from the daemon's.
  writeFileSync(join(f.home, 'preload.cjs'), "console.log('preload output');\n");
  writeFileSync(join(f.home, '.zprofile'), 'export PATH=/profile/bin:/usr/bin:/bin\nexport HEYA_TEST_PROFILE=loaded\nexport NODE_OPTIONS="--require=$ZDOTDIR/preload.cjs"\n');
  const launch = posixCommands.agentLaunch(['/bin/sh', '-c', 'printf "%s\n" "$PATH" "$HEYA_TEST_PROFILE"; command -v rm; command -v heya; printf "%s\n" "$0" "$1" "$NODE_OPTIONS"'], undefined, '/bin/zsh', start.pathPrefix);
  const actual = execFileSync(launch.argv[0], launch.argv.slice(1), { encoding: 'utf8', env: { HOME: f.home, ZDOTDIR: f.home, PATH: '/usr/bin:/bin', HEYA_NODE: process.execPath } });
  const path = `${agentBin}:${bin}:/profile/bin:/usr/bin:/bin`;
  assert.deepEqual(actual.trimEnd().split('\n'), [path, 'loaded', join(agentBin, 'rm'), join(bin, 'heya'), '-c', `shell_environment_policy.set.PATH=${JSON.stringify(path)}`, `--require=${join(f.home, 'preload.cjs')}`]);
  writeFileSync(join(f.home, '.zshrc'), 'node() { "$HEYA_TEST_NODE" "$@"; }\n');
  const viaFunction = execFileSync(launch.argv[0], launch.argv.slice(1), {
    encoding: 'utf8', env: { HOME: f.home, ZDOTDIR: f.home, PATH: '/usr/bin:/bin', HEYA_TEST_NODE: process.execPath },
  });
  assert.equal(viaFunction, actual);
});

test('main launch fingerprint survives daemon replacement and changes with the model or provider', async t => {
  const f = fixture(t, { kind: 'codex', model: 'deepseek-flash', account: 'relay' });
  f.deps.windows = true;
  const relay = { kind: 'api' as const, agent: 'codex' as const, label: 'relay', baseUrl: 'https://model.example.test/v1', apiKeyCommand: ['fake-key-reader'] };
  f.deps.accounts = { relay };
  f.deps.herdr.startCodex = async options => ({ status: 'ready', agent: { pane_id: options.paneId, agent_status: 'idle' } });
  await f.manager.ensure();
  const row = f.store.currentAgentSession('main')!;
  assert.match(row.launchFingerprint ?? '', /^[0-9a-f]{64}$/);
  assert.equal(f.manager.launchChanged({ ...row, launchFingerprint: null }), true);
  assert.equal(new AgentSessionManager(f.deps).launchChanged(row), false);
  assert.equal(new AgentSessionManager({ ...f.deps, config: { ...f.deps.config, model: 'deepseek-pro' } }).launchChanged(row), true);
  assert.equal(new AgentSessionManager({ ...f.deps, accounts: { relay: { ...relay, baseUrl: 'https://other.example.test/v1' } } }).launchChanged(row), true);
  assert.equal(new AgentSessionManager({ ...f.deps, config: { ...f.deps.config, account: 'other' }, accounts: { other: relay } }).launchChanged(row), true);
});

test('Mac leaves the old main process and queue alone when the launch fingerprint changes', async t => {
  const f = fixture(t);
  f.deps.windows = false;
  await f.manager.ensure();
  const row = f.store.currentAgentSession('main')!;
  assert.equal(f.manager.launchChanged({ ...row, launchFingerprint: null }), false);
});

test('Windows Claude resumes after the old process exits with an unfinished turn', async t => {
  const f = fixture(t);
  f.deps.windows = true;
  await f.manager.ensure();
  f.sessionStart();
  const old = f.store.currentAgentSession('main')!;
  f.store.noteAgentPrompt(old.id, f.deps.now());
  f.setAgent(undefined);
  f.setTerminal(undefined);
  await f.manager.ensure();
  f.sessionStart();
  const current = f.store.currentAgentSession('main')!;
  assert.equal(current.id, old.id);
  assert.ok(current.startGen > old.startGen);
  f.setAgent({ pane_id: current.paneId!, agent_status: 'idle' });
  f.setRead('\n────────────\n❯\n────────────\n  bypass permissions on (shift+tab to cycle)');
  assert.equal((await f.manager.ensure()).state, 'ready');
});

test('a reused terminal collects the previous generation Stop before starting again', async t => {
  const f = fixture(t);
  Object.assign(f.deps, { windows: true });
  await f.manager.ensure('main');
  f.sessionStart();
  const row = f.store.currentAgentSession('main')!;
  const spool = join(f.home, 'agent', 'spool', 'previous-stop.json');
  f.advance(1000);
  const stoppedAt = f.deps.now();
  f.store.noteAgentPrompt(row.id, stoppedAt - 500, 'previous');
  writeFileSync(spool, JSON.stringify({ v: 1, event: 'Stop', token: f.workspaces[0]!.env.HEYA_AGENT_TOKEN,
    receivedAt: stoppedAt, gen: row.startGen, payload: { session_id: row.sessionId, prompt_id: 'previous', last_assistant_message: '上一轮回复' } }), { mode: 0o600 });
  f.onIngest(() => ingestSpool(f.home, f.store, { now: f.deps.now, windows: true, log: () => {}, defaultDestination: () => 'owner' }));
  f.setAgent(undefined);
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  const current = f.store.currentAgentSession('main')!;
  assert.equal(current.startGen, row.startGen + 1);
  assert.equal(current.lastTurnAt, stoppedAt);
  assert.equal(existsSync(spool), false);
});
