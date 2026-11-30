import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig, SeatTable } from '../src/config/index.ts';
import { AgentEndpointManager, type EndpointDeps } from '../src/agent/endpoint.ts';
import { EventEmitter } from 'node:events';
import { AgentSessionManager } from '../src/agent/session.ts';
import { AgentRouter, TASK_SLEEP_MS } from '../src/agent/router.ts';
import { sessionContext } from '../src/agent/persona.ts';
import { HANDOFF_PROMPT } from '../src/agent/rotation.ts';
import type { HerdrAgent, StartClaudeOptions, StartCodexOptions } from '../src/agent/herdr.ts';
import { submitted, withoutMarker } from './delivery-fixtures.ts';
import { Store } from '../src/store/index.ts';

const seats: SeatTable = {
  main: { adapter: 'claude', label: '主座', private: true, cost: 'paid', model: 'opus', effort: 'high', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: '代码座', private: true, cost: 'paid', model: 'sol', effort: 'low', canMain: true, canLead: true, contextWindow: 10000 },
  local: { adapter: 'claude', label: '本地座', private: true, cost: 'paid', model: 'local-model', canMain: true, canLead: true,
    endpoint: { sshHost: 'host', remotePort: 1234, localPort: 1235 } },
  free: { adapter: 'claude', label: '免费座', private: false, cost: 'free', canMain: false, canLead: true },
  aiw: { adapter: 'aiw', label: '派单座', private: false, cost: 'free', canMain: false, canLead: false },
};
function fixture(t: TestContext, endpointDeps?: Partial<EndpointDeps>) {
  const home = mkdtempSync(join(tmpdir(), 'heya-seats-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); });
  writeFileSync(join(home, 'user-settings.json'), '{}');
  const starts: (StartClaudeOptions | StartCodexOptions)[] = [], prompts: string[] = [];
  const tokens = new Map<string, string>();
  let serial = 0, router!: AgentRouter;
  const config: AgentConfig = { kind: 'claude', seat: 'main', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
    rotate: { contextRatio: 0.6, windowTokens: 200000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
  const herdr = {
    async createWorkspace(o: { label: string; env: Record<string, string> }) { tokens.set(o.label, o.env.HEYA_AGENT_TOKEN!); return { workspaceId: `w${++serial}`, paneId: `p${serial}`, terminalId: `t${serial}` }; },
    async closeWorkspace(_id: string) {}, async paneTerminal() { return undefined; }, async readAgent() { return ''; },
    async getAgent(): Promise<HerdrAgent | undefined> { return { pane_id: 'pane', agent_status: 'idle' }; },
    async startClaude(o: StartClaudeOptions) { starts.push(o); return { status: 'ready' as const, agent: { pane_id: o.paneId, agent_status: 'idle' as const } }; },
    async startCodex(o: StartCodexOptions) { starts.push(o); return { status: 'ready' as const, agent: { pane_id: o.paneId, agent_status: 'idle' as const } }; },
    async prompt(_name: string, text: string) { prompts.push(text); },
  };
  let clock = 100;
  const notices: string[] = [];
  // A daemon restart: a new manager and router over the same store and runtime, their in-memory state gone.
  const boot = (runtime: typeof herdr) => {
    const endpoints = endpointDeps ? new AgentEndpointManager({ log() {}, ...endpointDeps }) : undefined;
    const manager = new AgentSessionManager({ endpoints, home, store, herdr: runtime, config, seats, repoRoot: home, approvalTtlMs: 60000,
      userSettingsPath: join(home, 'user-settings.json'), userSkillsDir: join(home, 'skills'),
      now: () => clock, log: () => {}, ingest: () => router.ingest(), notice: (_kind, text) => { notices.push(text); }, context: () => ({}) });
    router = new AgentRouter({ endpoints, home, store, herdr: runtime, sessions: manager, seats, seat: 'main', ownerUserId: 'owner', now: () => clock, log: () => {} });
    return manager;
  };
  const manager = boot(herdr);
  const message = (content: string, extra = {}) => ({ id: `m${++serial}`, requestId: `r${serial}`, content, authorId: 'owner', dm: true, ...extra });
  const command = (content: string) => router.answer(message(content));
  const hook = (event: string, payload: object) => {
    const row = store.currentAgentSession('main')!;
    const spool = join(home, 'agent', 'spool'); mkdirSync(spool, { recursive: true });
    writeFileSync(join(spool, `${++serial}.json`), JSON.stringify({ v: 1, event, token: tokens.get(row.agentName), receivedAt: 100,
      gen: row.startGen, payload: { session_id: `session-${row.id}`, ...payload } }));
    router.ingest();
  };
  const said = () => store.list().at(-1)?.content ?? '';
  return { notices, advance: (ms: number) => { clock += ms; }, home, store, manager, router, starts, prompts, command, message, hook, said,
    restartDaemon: (runtime: Partial<typeof herdr>) => ({ manager: boot({ ...herdr, ...runtime }), router }) };
}

test('seat commands: list, validation, owner scope, restart and endpoint refusal', async t => {
  const f = fixture(t);
  await f.manager.ensure(); f.hook('SessionStart', {});
  assert.equal(f.store.currentAgentSession('main')?.seat, 'main');
  assert.equal(f.starts[0]?.model, 'opus'); assert.equal(f.starts[0]?.effort, 'high');
  f.command('/seat'); assert.match(f.said(), /当前座位：主座（main）/); assert.match(f.said(), /代码座（codex）/); assert.doesNotMatch(f.said(), /免费座|派单座/);
  for (const [target, reason] of [['missing', '没有座位'], ['free', '不能接收私密内容'], ['aiw', '只能被派单'], ['bad_name', '座位名无效']]) {
    f.command(`/seat ${target}`); assert.ok(f.said().includes(reason!)); assert.equal(f.store.currentAgentSession('main')?.pendingAction, null);
  }
  f.command('/SEAT MAIN'); assert.match(f.said(), /已经是/);
  for (const extra of [{ authorId: 'other' }, { dm: false, channelId: 'public' }]) assert.equal(f.router.answer(f.message('/seat codex', extra)), false);
  assert.equal(f.command('/seat codex more'), false);
  f.command('/model override'); assert.equal(f.store.currentAgentSession('main')?.pendingAction, 'restart');
  await f.router.pump(); assert.equal(f.store.currentAgentSession('main')?.pendingAction, null);
  const row = f.store.currentAgentSession('main')!;
  f.store.db.prepare('UPDATE agent_sessions SET seat=? WHERE id=?').run('local', row.id);
  f.command('/model other'); assert.equal(f.said(), '这个座位的模型在配置里改'); assert.equal(f.store.currentAgentSession('main')?.model, 'override');
  const old = new AgentRouter({ home: f.home, store: f.store, herdr: { async prompt() {}, async getAgent() { return undefined; } },
    sessions: f.manager, ownerUserId: 'owner', now: () => 100, log: () => {} });
  old.answer(f.message('/seat')); assert.equal(f.said(), '没有配置座位表');
});

test('seat change uses the real handoff and manager: new backend, cleared overrides, defaults and inherited seat', async t => {
  const f = fixture(t);
  await f.manager.ensure(); f.hook('SessionStart', {});
  const first = f.store.currentAgentSession('main')!;
  f.command('/model override'); f.command('/effort max'); f.command('/seat codex');
  assert.equal(f.store.currentAgentSession('main')?.pendingAction, 'new');
  assert.equal(f.store.currentAgentSession('main')?.pendingSeat, 'codex');
  // Pending owner decisions hold the switch.
  f.store.createApproval(`agent:${first.id}:s:t`, 'Bash', { command: 'x' }, 'owner', 60000, 100);
  await f.router.pump(); assert.deepEqual(f.prompts, []);
  f.store.voidAgentApprovals();
  await f.router.pump(); assert.equal(withoutMarker(f.prompts[0]!), HANDOFF_PROMPT);
  f.hook('UserPromptSubmit', { prompt: submitted(f.store, 'main', HANDOFF_PROMPT), prompt_id: 'handoff' });
  f.hook('Stop', { last_assistant_message: '交接资料', prompt_id: 'handoff' });
  await f.router.pump();
  assert.equal(f.store.agentSession(first.id)?.status, 'ended');
  assert.equal(f.store.latestAgentHandoff('main'), '交接资料');
  await f.manager.ensure();
  const next = f.store.currentAgentSession('main')!;
  assert.equal(next.seat, 'codex'); assert.equal(next.kind, 'codex');
  assert.equal(next.model, null); assert.equal(next.effort, null); assert.equal(next.pendingSeat, null);
  assert.equal(f.starts.at(-1)?.model, 'sol'); assert.equal(f.starts.at(-1)?.effort, 'low'); assert.equal(f.starts.at(-1)?.resumeSessionId, undefined);
  assert.deepEqual(f.router.statusData().session?.seat, { name: 'codex', label: '代码座' });
  assert.equal(f.router.statusData().session?.windowTokens, 10000);
  f.command('/status'); assert.match(f.said(), /座位：代码座（codex）/);
  await f.manager.end(next); await f.manager.ensure();
  assert.equal(f.store.currentAgentSession('main')?.seat, 'codex');
});

test('seat contextWindow triggers rotation using the same window as status', async t => {
  const f = fixture(t); await f.manager.ensure(); f.hook('SessionStart', {});
  const row = f.store.currentAgentSession('main')!;
  f.store.db.prepare('UPDATE agent_sessions SET seat=?, contextTokens=? WHERE id=?').run('codex', 6001, row.id);
  f.router.admit(f.message('继续')); await f.router.pump();
  assert.equal(withoutMarker(f.prompts[0]!), HANDOFF_PROMPT);
  assert.equal(f.router.statusData().session?.windowTokens, 10000);
});

test('private=false main seat omits memory without reading it, while retaining handoff', () => {
  let reads = 0;
  const store = { latestAgentHandoff: () => '交接', memoryDigest: () => { reads++; return '私密记忆'; },
    latestEndedAgentSession: () => ({ id: 7, createdAt: 1, endedAt: 2 }) };
  const options = { digestChars: 4000, dateOf: () => '2026-10-25' };
  // A free seat is not told where the private old session is either.
  assert.deepEqual(sessionContext(store, 'main', options, seats.free), { handoff: '交接' }); assert.equal(reads, 0);
  assert.deepEqual(sessionContext(store, 'main', options, seats.main),
    { handoff: '交接', memory: '私密记忆', handoffFrom: { id: 7, createdAt: 1, endedAt: 2, dateOf: options.dateOf } });
  assert.deepEqual(sessionContext(store, 'task:1', options, seats.main), { handoff: '交接' }); assert.equal(reads, 1);
});

test('seat migration leaves existing rows and legacy options NULL', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-seats-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'heya.db');
  const old = new Store(path);
  const row = old.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-old', cwd: home, tokenHash: 'a'.repeat(64) });
  // As older code left it: no seat columns, and no trigger reading them (store/seat-faults.ts, #160).
  old.db.exec('DROP TRIGGER agent_requests_turn_seat; ALTER TABLE agent_sessions DROP COLUMN seat; ALTER TABLE agent_sessions DROP COLUMN pendingSeat');
  old.close();
  const migrated = new Store(path);
  try {
    assert.equal(migrated.agentSession(row.id)?.seat, null);
    assert.equal(migrated.agentSession(row.id)?.pendingSeat, null);
    assert.deepEqual(migrated.previousAgentOptions('main'), { seat: null, model: null, effort: null });
  } finally { migrated.close(); }
});


test('legacy NULL seat inherits default model, effort, window and command/status values', async t => {
  const f = fixture(t);
  f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'legacy', cwd: f.home, tokenHash: 'a'.repeat(64) });
  await f.manager.ensure(); assert.equal(f.starts[0]?.model, 'opus'); assert.equal(f.starts[0]?.effort, 'high');
  assert.deepEqual(f.router.statusData().session?.seat, { name: 'main', label: '主座' });
  f.command('/model'); assert.match(f.said(), /opus/); f.command('/effort'); assert.match(f.said(), /high/);
});

function fakeEndpoint() {
  let kills = 0, fail = false, active = false;
  const bodies: unknown[] = [];
  const deps: Partial<EndpointDeps> = {
    spawn() { active = true; return Object.assign(new EventEmitter(), { kill() { kills++; active = false; } }); },
    async probe() { return active; }, async fetch(_url, options) { bodies.push(JSON.parse(String(options.body))); return { ok: !fail }; },
  };
  return { deps, bodies, kills: () => kills, fail: () => { fail = true; } };
}

test('endpoint settings override user env, remove API key and route all model aliases; ordinary settings preserve env', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  const env = { ANTHROPIC_API_KEY: 'fake-settings-secret', ANTHROPIC_BASE_URL: 'old', ANTHROPIC_AUTH_TOKEN: 'old', KEEP: 'yes', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_BEDROCK_BASE_URL: 'old-bedrock', ANTHROPIC_VERTEX_BASE_URL: 'old-vertex' };
  writeFileSync(join(f.home, 'user-settings.json'), JSON.stringify({ env, language: 'Chinese' }));
  await f.manager.ensure();
  const ordinary = JSON.parse(readFileSync((f.starts[0] as StartClaudeOptions).settingsPath, 'utf8'));
  // Claude's own login: what picks a service or sign-in is blanked, the rest is kept.
  assert.deepEqual(ordinary.env, { KEEP: 'yes', ANTHROPIC_BASE_URL: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '',
    CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '' });
  assert.equal(ordinary.language, 'Chinese');
  const row = f.store.currentAgentSession('main')!; await f.manager.end(row);
  f.store.setAgentSessionOptions(row.id, { pendingSeat: 'local' });
  await f.manager.ensure();
  const raw = readFileSync((f.starts.at(-1) as StartClaudeOptions).settingsPath, 'utf8');
  const settings = JSON.parse(raw);
  assert.deepEqual(settings.env, { KEEP: 'yes', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1235', ANTHROPIC_AUTH_TOKEN: 'ollama',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'local-model', ANTHROPIC_DEFAULT_SONNET_MODEL: 'local-model', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'local-model', CLAUDE_CODE_SUBAGENT_MODEL: 'local-model', ANTHROPIC_SMALL_FAST_MODEL: 'local-model', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
  assert.doesNotMatch(raw, /fake-settings-secret|ANTHROPIC_API_KEY/);
});

test('failed endpoint switch leaves session identity intact and sends no handoff', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  await f.manager.ensure(); f.hook('SessionStart', {});
  const before = f.store.currentAgentSession('main')!;
  local.fail(); f.command('/seat local'); await f.router.pump();
  assert.deepEqual(f.prompts, []); assert.deepEqual(f.store.currentAgentSession('main'), before);
  assert.match(f.said(), /没换成：本地模型加载失败，还在 主座/); assert.equal(local.kills(), 1);
});

test('successful endpoint switch hands off, then switching away unloads after old session ends', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  await f.manager.ensure(); f.hook('SessionStart', {});
  for (const target of ['local', 'main']) {
    f.command(`/seat ${target}`); await f.router.pump(); assert.equal(withoutMarker(f.prompts.at(-1)!), HANDOFF_PROMPT);
    f.hook('UserPromptSubmit', { prompt: submitted(f.store, 'main', HANDOFF_PROMPT), prompt_id: target });
    f.hook('Stop', { last_assistant_message: '交接', prompt_id: target });
    await f.router.pump(); await f.manager.ensure(); f.hook('SessionStart', {});
    assert.equal(f.store.currentAgentSession('main')?.seat, target);
  }
  assert.deepEqual(local.bodies, [{ model: 'local-model', keep_alive: '30m' }, { model: 'local-model', keep_alive: 0 }]);
  assert.equal(local.kills(), 1); assert.equal(f.starts.at(-1)?.model, 'opus');
});

test('endpoint ensure failure waits for a new message and deduplicates each reason for ten minutes', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  const row = f.store.createAgentSession({ logical: 'main', seat: 'local', kind: 'claude', agentName: 'lost', cwd: f.home, tokenHash: 'b'.repeat(64) });
  local.fail();
  for (let i = 0; i < 2; i++) {
    f.router.admit(f.message('重试')); await f.manager.ensure();
  }
  assert.equal(f.starts.length, 0); assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0], '本地模型连不上：本地模型加载失败。发 /seat main 换回');
  const attempts = local.bodies.length; await f.manager.ensure(); assert.equal(local.bodies.length, attempts);
  f.advance(600_000); f.router.admit(f.message('再试')); await f.manager.ensure(); assert.equal(f.notices.length, 2);
  assert.equal(f.store.currentAgentSession('main')?.id, row.id);
});


test('pending seat rejects model and effort mutations but still displays current values', async t => {
  const f = fixture(t); await f.manager.ensure();
  f.command('/seat codex');
  const before = f.store.currentAgentSession('main');
  for (const command of ['/model other', '/effort low']) {
    f.command(command); assert.equal(f.said(), '正在换到 codex，换好后再改');
    assert.deepEqual(f.store.currentAgentSession('main'), before);
  }
  f.command('/model'); assert.match(f.said(), /现在的模型：opus/);
  f.command('/effort'); assert.match(f.said(), /现在的思考档位：high/);
  f.store.db.prepare('UPDATE agent_sessions SET seat=? WHERE id=?').run('local', before!.id);
  f.command('/model'); assert.match(f.said(), /现在的模型：local-model/);
});

for (const action of ['close', 'stop'] as const) test(`local task ${action} releases only after last session user ends`, async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  await f.manager.ensure();
  const first = f.store.currentAgentSession('main')!;
  await f.manager.end(first); f.store.setAgentSessionOptions(first.id, { pendingSeat: 'local' });
  await f.manager.ensure();
  const main = f.store.currentAgentSession('main')!;
  const task = f.store.createAgentTask({ seat: 'local', title: 'shared', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 100);
  f.store.createAgentSession({ logical: `task:${task.id}`, seat: 'local', kind: 'claude', agentName: 'shared-task', cwd: f.home, tokenHash: 'c'.repeat(64) });
  await f.router.taskAction(task.id, action);
  assert.equal(f.store.currentAgentSession(`task:${task.id}`), undefined);
  assert.equal(local.kills(), 0); assert.deepEqual(local.bodies, [{ model: 'local-model', keep_alive: '30m' }]);
  f.command('/seat main'); await f.router.pump();
  assert.equal(f.store.agentSession(main.id)?.status, 'ended');
  assert.equal(local.kills(), 1); assert.deepEqual(local.bodies.at(-1), { model: 'local-model', keep_alive: 0 });
});

for (const action of ['close', 'stop'] as const) test(`task ${action} unloads its endpoint when it is the only user`, async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  const task = f.store.createAgentTask({ seat: 'local', title: 'sole', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 100);
  f.store.createAgentSession({ logical: `task:${task.id}`, seat: 'local', kind: 'claude', agentName: 'sole-task', cwd: f.home, tokenHash: 'd'.repeat(64) });
  await f.manager.ensure(`task:${task.id}`);
  await f.router.taskAction(task.id, action);
  assert.equal(local.kills(), 1); assert.deepEqual(local.bodies.at(-1), { model: 'local-model', keep_alive: 0 });
});


// 2026-10-30: a task that cannot start stays open, so its session and endpoint stay until it is closed.
// a task not up at its start limit is no longer given up, so its message still waits and the task still runs:
// its model stays loaded as any running local task's does (before, the give-up unloaded it and the message was lost).
// Closing the task unloads it, once.
test('a local task that cannot start keeps its message and its model at the start limit; closing it unloads the model once', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  const task = f.store.createAgentTask({ seat: 'local', title: 'sole', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 100);
  f.store.createAgentSession({ logical: `task:${task.id}`, seat: 'local', kind: 'claude', agentName: 'sole-task', cwd: f.home, tokenHash: 'd'.repeat(64) });
  await f.manager.ensure(`task:${task.id}`);
  await f.router.pump(); f.advance(600_001); await f.router.pump(); await f.router.pump();
  assert.equal(f.store.agentTask(task.id)?.status, 'running');
  assert.deepEqual(f.store.queuedAgentRequests(`task:${task.id}`).map(request => request.status), ['queued']);
  assert.ok(f.store.currentAgentSession(`task:${task.id}`));
  assert.equal(local.kills(), 0);
  const unloads = local.bodies.length;
  await f.router.taskAction(task.id, 'close');
  assert.equal(local.kills(), 1); assert.deepEqual(local.bodies.at(-1), { model: 'local-model', keep_alive: 0 });
  assert.equal(local.bodies.length, unloads + 1, 'one unload');
});

// 2026-11-02: an idle task put to sleep before a daemon restart still counts as parked after it,
// so the model unloads once the seat's last running session sleeps too.
test('after a daemon restart a local task whose process is gone stays parked without closing its workspace again', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  const idle = (title: string, hash: string) => {
    const task = f.store.createAgentTask({ seat: 'local', title, cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 100);
    f.store.setAgentTaskStatus(task.id, 'idle', 100);
    f.store.db.prepare('DELETE FROM agent_requests WHERE logical=?').run(`task:${task.id}`);
    const row = f.store.createAgentSession({ logical: `task:${task.id}`, seat: 'local', kind: 'claude', agentName: `${title}-task`, cwd: f.home, tokenHash: hash.repeat(64) });
    f.store.updateAgentSessionIds(row.id, { paneId: `p-${title}`, workspaceId: `w-${title}`, terminalId: `t-${title}` });
    f.store.setAgentSessionStatus(row.id, 'active', 100);
    return task.id;
  };
  const asleep = idle('asleep', 'f'), live = idle('live', 'e');
  f.store.db.prepare("UPDATE agent_sessions SET lastTurnAt=100 WHERE logical=?").run(`task:${asleep}`);
  f.advance(TASK_SLEEP_MS);
  const closed: string[] = [];
  const { manager, router } = f.restartDaemon({ async getAgent() { return undefined; }, async closeWorkspace(id: string) { closed.push(id); } });
  await router.pump(); await router.pump();
  assert.deepEqual(closed, []);
  assert.equal(f.store.currentAgentSession(`task:${asleep}`)?.workspaceId, 'w-asleep');
  // The other task on the seat starts and then sleeps: with the first parked, nothing keeps the model loaded.
  await manager.ensure(`task:${live}`);
  assert.equal(local.kills(), 0);
  await manager.restart(f.store.currentAgentSession(`task:${live}`)!, { release: true });
  assert.equal(local.kills(), 1); assert.deepEqual(local.bodies.at(-1), { model: 'local-model', keep_alive: 0 });
});

test('main leaving a local seat keeps it loaded until its remaining task closes', async t => {
  const local = fakeEndpoint(), f = fixture(t, local.deps);
  await f.manager.ensure();
  const first = f.store.currentAgentSession('main')!;
  await f.manager.end(first); f.store.setAgentSessionOptions(first.id, { pendingSeat: 'local' });
  await f.manager.ensure();
  const task = f.store.createAgentTask({ seat: 'local', title: 'remaining', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => 'do it', 100);
  f.store.createAgentSession({ logical: `task:${task.id}`, seat: 'local', kind: 'claude', agentName: 'remaining-task', cwd: f.home, tokenHash: 'e'.repeat(64) });
  f.command('/seat main'); await f.router.pump();
  assert.equal(f.store.currentAgentSession('main')?.seat, 'main'); assert.equal(local.kills(), 0);
  await f.router.taskAction(task.id, 'close');
  assert.equal(local.kills(), 1); assert.deepEqual(local.bodies.at(-1), { model: 'local-model', keep_alive: 0 });
});
