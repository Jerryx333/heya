import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfig, SeatTable } from '../src/config/index.ts';
import type { StartClaudeOptions, StartCodexOptions } from '../src/agent/herdr.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { cleanupSnapshots, finishSnapshot, prepareSnapshot, taskChangesText } from '../src/agent/changes.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { HerdrError } from '../src/agent/herdr.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { claimStartPrompt } from '../src/agent/start-batch.ts';
import { setLang } from '../src/l10n/index.ts';
import { switchTaskSeat, taskPrompt } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { Store, taskLogical, type AgentTask } from '../src/store/index.ts';
import { appReopen, pendingRebrief } from '../src/agent/reopen.ts';
import { registerRoster } from '../src/team/context.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { setTaskPin, refuseTaskPin } from '../src/store/task-pins.ts';

// a closed or stopped task opens again, on its own Claude session with
// --resume when it can, else a new session told the task and why the old one could not go on.
const seats: SeatTable = {
  opus: { adapter: 'claude', label: 'Opus', model: 'claude-opus-5-5', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex', model: 'gpt-6', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  local: { adapter: 'claude', label: 'Local', model: 'qwen', private: true, cost: 'free', canMain: true, canLead: true, endpoint: { sshHost: 'x', remotePort: 1, localPort: 2 } },
};
const DAY = 86_400_000;

function fixture(t: TestContext, options: { disabled?: Set<string>; seats?: SeatTable } = {}) {
  const table = options.seats ?? seats;
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-reopen-')));
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  let clock = 10_000_000;
  const now = () => clock;
  const starts: (StartClaudeOptions | StartCodexOptions)[] = [], prompts: string[] = [], closed: string[] = [];
  const agents = new Map<string, { pane_id: string; agent_status: string }>();
  const config: AgentConfig = { kind: 'claude', effort: 'high', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/hc', guard: { rules: [] },
    rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
  let pane = 0;
  // The next prompt finds no agent (it went away), once; or the next start exits at once.
  const fail = { next: false }, failStart = { next: false };
  const herdr = {
    async createWorkspace() { pane++; return { paneId: `w${pane}:p1`, workspaceId: `w${pane}`, terminalId: `t${pane}` }; },
    async paneTerminal(paneId: string) { return `t${paneId.slice(1, paneId.indexOf(':'))}`; },
    async closeWorkspace(id: string) { closed.push(id); for (const [name, agent] of agents) if (agent.pane_id.startsWith(`${id}:`)) agents.delete(name); },
    async startClaude(o: StartClaudeOptions) {
      if (failStart.next) { failStart.next = false; throw new HerdrError('agent start', 'agent_exited', 'agent exited while starting', { code: 0 }); }
      starts.push(o); agents.set(o.name, { pane_id: o.paneId, agent_status: 'idle' }); return { status: 'ready' as const, agent: {} as never };
    },
    async startCodex(o: StartCodexOptions) { starts.push(o); agents.set(o.name, { pane_id: o.paneId, agent_status: 'idle' }); return { status: 'ready' as const, agent: {} as never }; },
    async getAgent(name: string) { return agents.get(name) as never; },
    async readAgent() { return ''; },
    async prompt(_name: string, text: string) { if (fail.next) { fail.next = false; throw new HerdrError('agent prompt', 'agent_not_found', 'gone'); } prompts.push(text); },
    async sendKeys() {},
  };
  const manager = new AgentSessionManager({ home, store, config, seats: table, repoRoot: resolve(fileURLToPath(new URL('..', import.meta.url))),
    approvalTtlMs: 3_600_000, userSettingsPath: join(home, 'no-user-settings.json'), now, log: () => {}, ingest: () => {}, notice: () => {}, context: () => ({}),
    task: logical => { const task = store.agentTask(Number(logical.slice(5))); return task && { seat: task.seat, cwd: task.cwd, kind: task.kind, model: task.model, effort: task.effort }; },
    herdr });
  const disabled = options.disabled ?? new Set<string>();
  const makeRouter = () => new AgentRouter({ home, store, ownerUserId: 'owner', now, log: () => {}, seats: table, disabledSeats: () => disabled, herdr, sessions: manager });
  let router = makeRouter();
  t.after(async () => { await f.router.drain(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const turn = async () => { f.router.poke(); await f.router.drain(); };
  // A task whose session ran one turn: its start prompt answered, a Claude session ID and transcript on record.
  const create = (seat = 'opus', extra: Partial<Pick<AgentTask, 'machine' | 'cwd'>> = {}) => {
    const kind = seats[seat]!.adapter as 'claude' | 'codex';
    const task = store.createAgentTask({ seat, title: '修登录页', cwd: extra.cwd ?? home, kind, model: seats[seat]!.model ?? null, effort: 'high', outlet: 'app',
      ...(extra.machine ? { machine: extra.machine } : {}) }, id => taskPrompt(id, '最初说明：修好登录页'), clock);
    const session = store.createAgentSession({ logical: taskLogical(task.id), seat, kind, model: seats[seat]!.model ?? null, effort: 'high',
      agentName: `heya-task-${task.id}-old`, cwd: home, tokenHash: randomBytes(32).toString('hex') }, clock);
    store.setAgentSessionStatus(session.id, 'active', clock);
    store.updateAgentSessionIds(session.id, { paneId: 'w0:p1', workspaceId: 'w0', terminalId: 't0', sessionId: '0f1e2d3c-old-session' });
    const transcript = join(home, `${task.id}.jsonl`);
    writeFileSync(transcript, '{}\n');
    store.setAgentTranscript(session.id, transcript);
    const ids = store.queuedAgentRequests(taskLogical(task.id)).map(request => request.requestId);
    store.transitionAgentRequests(ids, 'sending', { batchId: 'b1', sessionRow: session.id }, clock);
    store.transitionAgentRequests(ids, 'sent', undefined, clock);
    store.transitionAgentRequests(ids, 'answered', undefined, clock);
    store.setAgentTaskStatus(task.id, 'idle', clock);
    return { task: store.agentTask(task.id)!, session, transcript };
  };
  // The next session's SessionStart, as ingest records it.
  // (A second past the start, when the router looks again.)
  const started = (id: number) => { const s = store.currentAgentSession(taskLogical(id))!; store.setAgentSessionStatus(s.id, 'active', clock); clock += 1000; return s; };
  const f = { get router() { return router; },
    // The daemon restarted: a new router, nothing of the old one's memory.
    async restart() { await router.drain(); router = makeRouter(); }, fail };
  return { home, store, get router() { return router; }, restart: f.restart, fail, failStart, manager, starts, prompts, closed, turn, create, started, tick: (ms: number) => { clock += ms; }, now };
}

test('reopen a closed task: the same session row resumes with --resume and goes on sending and receiving', async t => {
  const f = fixture(t), { task, session } = f.create();
  assert.deepEqual(await f.router.taskAction(task.id, 'close'), { status: 'closed' });
  assert.equal(f.store.agentSession(session.id)!.status, 'ended');
  assert.ok(f.closed.includes('w0'));
  // Nothing can be sent to it while it is closed.
  assert.equal(f.store.sendAgentTask(task.id, '还在吗', f.now()), false);

  f.tick(60_000);
  assert.deepEqual(await f.router.reopen(task.id, true), { status: 'idle', resumed: true });
  const reopened = f.store.agentTask(task.id)!;
  assert.deepEqual([reopened.status, reopened.closedAt, reopened.cwd, reopened.seat, reopened.machine ?? null], ['idle', null, task.cwd, 'opus', null]);
  const row = f.store.currentAgentSession(taskLogical(task.id))!;
  assert.equal(row.id, session.id, 'the old session row comes back, not a new one');
  assert.deepEqual([row.status, row.paneId, row.workspaceId, row.sessionId], ['starting', null, null, '0f1e2d3c-old-session']);
  // The owner's reopen from Heya is told to the main session.
  const notice = f.store.agentRequest(`task-reopened-by-owner:${task.id}:${f.now()}`);
  assert.match(notice!.content, /^\[heya 任务 #1 已被用户重新打开\] 本条是系统通知：用户重新打开了已关闭的后台任务 #1「修登录页」/);
  // Asking again changes nothing.
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle' });

  // No message, no start: the session waits for one.
  await f.turn();
  assert.equal(f.starts.length, 0);
  assert.equal(f.store.sendAgentTask(task.id, '再把注册页也改了', f.now()), true);
  await f.turn();
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]!.resumeSessionId, '0f1e2d3c-old-session');
  assert.equal(f.starts[0]!.model, 'claude-opus-5-5');
  const token = f.store.currentAgentSession(taskLogical(task.id))!.tokenHash;
  assert.notEqual(token, session.tokenHash, 'a new token for the new process');
  f.started(task.id);
  await f.turn();
  // It went in at the start, so nothing is typed into the session afterwards.
  assert.equal(f.prompts.length, 0);
  assert.match(f.starts.at(-1)!.prompt!, /再把注册页也改了/);
  assert.doesNotMatch(f.starts.at(-1)!.prompt!, /换了会话|续不上/, 'a resumed session keeps its context: no rebrief');
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
});

test('reopen a stopped task the same way; a closing one is refused', async t => {
  const f = fixture(t), { task, session } = f.create();
  const other = f.create();
  assert.equal((await f.router.taskAction(task.id, 'stop'))!.status, 'stopped');
  f.store.setAgentTaskStatus(other.task.id, 'closing', f.now());
  assert.match(appReopen(await f.router.reopen(other.task.id, false))!.note!, /关闭/);
  assert.deepEqual(await f.router.reopen(999, false), { error: 'not-found' });
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle', resumed: true });
  assert.equal(f.store.queuedAgentRequests('main').some(request => request.requestId.startsWith('task-reopened-by-owner:')), false, 'heya reopened it itself: no notice to heya');
  f.store.sendAgentTask(task.id, '接着做', f.now());
  await f.turn();
  assert.equal(f.starts.at(-1)!.resumeSessionId, '0f1e2d3c-old-session');
  assert.equal(f.store.currentAgentSession(taskLogical(task.id))!.id, session.id);
});

for (const [name, setup, why] of [
  ['codex', (f: ReturnType<typeof fixture>) => f.create('codex'), 'kind'],
  ['a local model', (f: ReturnType<typeof fixture>) => f.create('local'), 'local-model'],
  ['a transcript gone', (f: ReturnType<typeof fixture>) => { const made = f.create(); rmSync(made.transcript); return made; }, 'transcript'],
] as const) {
  test(`reopen falls back to a new session told the task when it cannot resume: ${name}`, async t => {
    const f = fixture(t), { task, session } = setup(f);
    await f.router.taskAction(task.id, 'close');
    f.tick(60_000);
    const result = await f.router.reopen(task.id, false);
    assert.deepEqual(result, { status: 'idle', resumed: false, why });
    assert.equal(f.store.currentAgentSession(taskLogical(task.id)), undefined, 'the old session stays ended');
    assert.equal(f.store.agentSession(session.id)!.status, 'ended');
    f.store.sendAgentTask(task.id, '继续', f.now());
    await f.turn();
    const fresh = f.store.currentAgentSession(taskLogical(task.id))!;
    assert.notEqual(fresh.id, session.id);
    assert.equal(f.starts.at(-1)!.resumeSessionId, undefined);
    f.started(task.id);
    await f.turn();
    const sent = f.starts.at(-1)!.prompt ?? '';
    assert.match(sent, /^\[heya 换了会话\] 用户重新打开了已关闭的任务 #1，原来的会话续不上（/);
    assert.match(sent, /最初说明：修好登录页/, 'the rebrief carries the start instructions');
    assert.match(sent, /继续/);
  });
}

test('reopen refuses a paused seat and leaves the task closed', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) }), { task } = f.create();
  await f.router.taskAction(task.id, 'close');
  const result = appReopen(await f.router.reopen(task.id, false))!;
  assert.equal(result.error, 'task-state');
  assert.match(result.note!, /Opus.*已暂停/);
  assert.equal(f.store.agentTask(task.id)!.status, 'closed');
});

test('reopen replaces a paused seat with the default and delivers the task and progress in a new session', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) }), { task, session } = f.create();
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  f.store.reportAgentTask('progress', [], task.id, '之前已修好登录按钮', 'answered', f.now());
  await f.router.taskAction(task.id, 'close');
  const writes = t.mock.method(f.store, 'setAgentTaskOptions');
  const result = await f.router.reopen(task.id, true);
  assert.ok(!('error' in result));
  assert.deepEqual(await f.router.reopen(task.id, true), { status: 'idle' });
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(result.resumed, false);
  assert.equal(result.why, 'seat');
  assert.match(appReopen(result)!.note!, /原来的模型（Opus）用不了：已暂停，已换成 Codex 开新会话/);
  assert.equal(f.store.agentTask(task.id)!.seat, 'codex');
  assert.equal(f.store.agentSession(session.id)!.status, 'ended');
  assert.ok(pendingRebrief(f.store, task.id));
  await f.restart();
  f.store.sendAgentTask(task.id, '继续', f.now());
  await f.turn();
  assert.equal(f.store.currentAgentSession(taskLogical(task.id))!.kind, 'codex');
  assert.equal(f.starts.at(-1)!.model, seats.codex!.model);
  assert.equal(f.starts.at(-1)!.resumeSessionId, undefined);
  assert.match(f.starts.at(-1)!.prompt!, /最初说明：修好登录页/);
  assert.match(f.starts.at(-1)!.prompt!, /之前已修好登录按钮/);
});

test('reopen cannot replace a locked task with a default outside its makers', async t => {
  const lockedSeats = { ...seats, opus: { ...seats.opus!, maker: 'anthropic' }, codex: { ...seats.codex!, maker: 'openai' } };
  const f = fixture(t, { disabled: new Set(['opus']), seats: lockedSeats }), { task } = f.create();
  registerRoster(f.store, { seats: lockedSeats, agent: { seat: 'codex' } as AgentConfig });
  setTaskLock(f.store.db, task.id, { makers: ['anthropic'] }, f.now());
  await f.router.taskAction(task.id, 'close');
  const result = appReopen(await f.router.reopen(task.id, true))!;
  assert.equal(result.error, 'task-state');
  assert.match(result.note!, /已暂停/);
  assert.match(result.note!, /不在这单锁定的厂商里/);
  assert.equal(f.store.agentTask(task.id)!.seat, 'opus');
  assert.equal(f.store.agentTask(task.id)!.status, 'closed');
  assert.equal(pendingRebrief(f.store, task.id), undefined);
});

test('reopen and switch refuse native-api for locked and peer tasks, and non-lead adapters', async t => {
  for (const mode of ['locked', 'peer', 'adapter'] as const) {
    const table: SeatTable = { ...seats, opus: { ...seats.opus!, maker: 'anthropic' },
      codex: { ...seats.codex!, adapter: mode === 'adapter' ? 'aiw' : 'native-api', maker: 'anthropic' } };
    const f = fixture(t, { disabled: new Set(['opus']), seats: table }), { task } = f.create();
    registerRoster(f.store, { seats: table, agent: { seat: 'codex' } as AgentConfig });
    if (mode === 'locked') setTaskLock(f.store.db, task.id, { makers: ['anthropic'] }, f.now());
    if (mode === 'peer') f.store.prepare("UPDATE agent_tasks SET via='peer' WHERE id=?").run(task.id);
    assert.deepEqual(switchTaskSeat(f.store, task.id, { seat: 'codex' }, table),
      { error: mode === 'locked' ? 'seat-disabled' : mode === 'peer' ? 'machine-account' : 'seat-lead' });
    await f.router.taskAction(task.id, 'close');
    const before = f.store.agentTask(task.id);
    const result = appReopen(await f.router.reopen(task.id, true))!;
    assert.equal(result.error, 'task-state');
    assert.match(result.note!, /默认模型.*用不了/);
    assert.match(result.note!, mode === 'locked' ? /锁定任务/ : mode === 'peer' ? /其他电脑/ : /不能主导/);
    assert.deepEqual(f.store.agentTask(task.id), before);
    assert.equal(pendingRebrief(f.store, task.id), undefined);
  }
});

test('reopen checks and describes the same default once, with no option writes, including null seats', async t => {
  for (const nullSeat of [false, true]) {
    let pausedChecks = 0;
    class CountingDisabled extends Set<string> { override has(name: string) { if (name === 'opus') pausedChecks++; return super.has(name); } }
    const f = fixture(t, { disabled: new CountingDisabled(['opus']) }), { task } = f.create();
    registerRoster(f.store, { seats, agent: { seat: 'opus' } as AgentConfig });
    await f.router.taskAction(task.id, 'close');
    if (nullSeat) f.store.prepare('UPDATE agent_tasks SET seat=NULL, lead=NULL WHERE id=?').run(task.id);
    const before = f.store.agentTask(task.id);
    const writes = t.mock.method(f.store, 'setAgentTaskOptions');
    pausedChecks = 0;
    const result = appReopen(await f.router.reopen(task.id, false))!;
    assert.equal(result.error, 'task-state');
    assert.equal(result.note!.match(/已暂停/g)?.length, 1);
    assert.equal(pausedChecks, 1);
    assert.equal(writes.mock.callCount(), 0);
    assert.deepEqual(f.store.agentTask(task.id), before);
  }
});

test('reopen rolls back an options write failure and returns an explanation without internal details', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) }), { task } = f.create();
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  await f.router.taskAction(task.id, 'close');
  const before = f.store.agentTask(task.id);
  const setOptions = f.store.setAgentTaskOptions.bind(f.store);
  t.mock.method(f.store, 'setAgentTaskOptions', (...args: Parameters<Store['setAgentTaskOptions']>) => { setOptions(...args); throw new Error('task-agent-missing'); });
  const result = appReopen(await f.router.reopen(task.id, true))!;
  assert.equal(result.error, 'task-state');
  assert.match(result.note!, /Opus.*已暂停.*默认模型.*无法保存切换/);
  assert.doesNotMatch(result.note!, /task-agent/);
  assert.deepEqual(f.store.agentTask(task.id), before);
  assert.equal(pendingRebrief(f.store, task.id), undefined);
  assert.equal(f.store.queuedAgentRequests('main').length, 0);
});

test('replacement ends a leftover live session through the session manager before reopening', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) }), { task, session } = f.create();
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  f.store.setAgentTaskStatus(task.id, 'closed', f.now());
  const ending = t.mock.method(f.manager, 'end');
  const result = await f.router.reopen(task.id, false);
  assert.ok(!('error' in result));
  assert.equal(ending.mock.callCount(), 1);
  assert.ok(f.closed.includes('w0'));
  assert.equal(f.store.agentSession(session.id)!.status, 'ended');
  assert.equal(f.store.currentAgentSession(taskLogical(task.id)), undefined);
});

test('replacement stays closed when the old session cannot end', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) }), { task, session } = f.create();
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  f.store.setAgentTaskStatus(task.id, 'closed', f.now());
  t.mock.method(f.manager, 'end', async () => { throw new Error('offline'); });
  const result = appReopen(await f.router.reopen(task.id, false))!;
  assert.equal(result.error, 'task-state');
  assert.match(result.note!, /原来的会话还没结束/);
  assert.equal(f.store.agentTask(task.id)!.status, 'closed');
  assert.equal(f.store.agentTask(task.id)!.seat, 'opus');
  assert.notEqual(f.store.agentSession(session.id)!.status, 'ended');
});

test('reopen explanations use English and never expose missing internal model keys', async t => {
  const f = fixture(t), { task } = f.create();
  await f.router.taskAction(task.id, 'close');
  const internal = 'removed/account:model@low';
  f.store.prepare('UPDATE agent_tasks SET seat=? WHERE id=?').run(internal, task.id);
  registerRoster(f.store, { seats, agent: { seat: 'gone' } as AgentConfig });
  setLang('en');
  try {
    const result = appReopen(await f.router.reopen(task.id, false))!;
    assert.match(result.note!, /original model.*default model/);
    assert.doesNotMatch(result.note!, /removed|gone|座位|[\u4e00-\u9fff]/);
    registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
    const changed = appReopen(await f.router.reopen(task.id, false))!;
    assert.match(changed.note!, /original model.*Switched to Codex/);
    assert.doesNotMatch(changed.note!, /removed|gone|[\u4e00-\u9fff]/);
  } finally { setLang('zh-Hans'); }
});

test('reopen permits a replacement within the task lock without altering its makers', async t => {
  const lockedSeats = { ...seats, opus: { ...seats.opus!, maker: 'anthropic' }, codex: { ...seats.codex!, maker: 'openai' } };
  const f = fixture(t, { disabled: new Set(['opus']), seats: lockedSeats }), { task } = f.create();
  registerRoster(f.store, { seats: lockedSeats, agent: { seat: 'codex' } as AgentConfig });
  setTaskLock(f.store.db, task.id, { makers: ['anthropic', 'openai'] }, f.now());
  await f.router.taskAction(task.id, 'close');
  const result = await f.router.reopen(task.id, false);
  assert.ok(!('error' in result));
  assert.equal(result.why, 'seat');
  assert.equal(f.store.agentTask(task.id)!.seat, 'codex');
  assert.equal(f.store.prepare('SELECT makers FROM task_locks WHERE taskId=?').get(task.id)!.makers, '["anthropic","openai"]');
});

test('reopen replaces a deleted seat and rejects an unavailable default without changing the task', async t => {
  const f = fixture(t), { task } = f.create();
  await f.router.taskAction(task.id, 'close');
  registerRoster(f.store, { seats: { codex: seats.codex! }, agent: { seat: 'gone' } as AgentConfig });
  const refused = appReopen(await f.router.reopen(task.id, false))!;
  assert.equal(refused.error, 'task-state');
  assert.match(refused.note!, /没有这个 AI.*默认模型用不了：没有这个 AI/);
  assert.equal(f.store.agentTask(task.id)!.seat, 'opus');
  assert.equal(f.store.agentTask(task.id)!.status, 'closed');
  registerRoster(f.store, { seats: { codex: seats.codex! }, agent: { seat: 'codex' } as AgentConfig });
  const result = appReopen(await f.router.reopen(task.id, false))!;
  assert.equal(result.resumed, false);
  assert.match(result.note!, /没有这个 AI.*已换成 Codex/);
  assert.equal(f.store.agentTask(task.id)!.seat, 'codex');
  assert.ok(pendingRebrief(f.store, task.id));
});

test('reopen refuses when both original and default seats are paused', async t => {
  const f = fixture(t, { disabled: new Set(['opus', 'codex']) }), { task } = f.create();
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  await f.router.taskAction(task.id, 'stop');
  const result = appReopen(await f.router.reopen(task.id, false))!;
  assert.equal(result.error, 'task-state');
  assert.match(result.note!, /Opus.*已暂停.*Codex.*已暂停/);
  assert.equal(f.store.agentTask(task.id)!.status, 'stopped');
  assert.equal(f.store.agentTask(task.id)!.seat, 'opus');
});

test('reopen explains a refused pinned computer and never replaces a remote seat', async t => {
  const f = fixture(t, { disabled: new Set(['opus']) });
  registerRoster(f.store, { seats, agent: { seat: 'codex' } as AgentConfig });
  const pinned = f.create(), remote = f.create('opus', { machine: 'mini' });
  setTaskPin(f.store.db, pinned.task.id, 'peer:mini', 'Mini', f.now());
  refuseTaskPin(f.store.db, pinned.task.id, 'computer-offline', f.now());
  for (const { task } of [pinned, remote]) await f.router.taskAction(task.id, 'close');
  const pinResult = appReopen(await f.router.reopen(pinned.task.id, true))!;
  assert.equal(pinResult.error, 'task-state');
  assert.match(pinResult.note!, /指定的电脑.*Mini.*没接/);
  const remoteResult = appReopen(await f.router.reopen(remote.task.id, true))!;
  assert.equal(remoteResult.error, 'task-state');
  assert.match(remoteResult.note!, /Opus.*已暂停/);
  for (const { task } of [pinned, remote]) {
    assert.equal(f.store.agentTask(task.id)!.seat, 'opus');
    assert.equal(f.store.agentTask(task.id)!.status, 'closed');
    assert.equal(pendingRebrief(f.store, task.id), undefined);
  }
});

test('a task on another Mac reopens there, resumed without a local transcript check', async t => {
  const f = fixture(t), { task, transcript } = f.create('opus', { machine: 'mini' });
  rmSync(transcript);
  await f.router.taskAction(task.id, 'close');
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle', resumed: true });
  assert.equal(f.store.agentTask(task.id)!.machine, 'mini');
});

test('a task closed over a day ago reopens: its cleaned-up change baseline is taken again, no error', async t => {
  const f = fixture(t);
  const repo = join(f.home, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q'); writeFileSync(join(repo, 'a.txt'), 'a\n'); git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'a');
  const { task } = f.create('opus', { cwd: repo });
  finishSnapshot(f.store, f.home, task.id, prepareSnapshot(f.store, f.home, repo, f.now()), f.now());
  const objects = join(f.home, 'agent', 'snapshots', `task-${task.id}`);
  assert.ok(existsSync(objects));
  await f.router.taskAction(task.id, 'close');
  f.tick(2 * DAY);
  cleanupSnapshots(f.store, f.home, f.now());
  assert.equal(existsSync(objects), false);
  assert.deepEqual(await f.router.reopen(task.id, true), { status: 'idle', resumed: true });
  assert.ok(existsSync(objects), 'a new baseline');
  writeFileSync(join(repo, 'b.txt'), 'b\n');
  assert.match(taskChangesText(f.store, f.home, task, f.now()), /1 个文件，\+1 −0\n- b\.txt \+1 −0/);
  // Open again, it is not cleaned up however long it has been since it closed before.
  f.tick(2 * DAY);
  cleanupSnapshots(f.store, f.home, f.now());
  assert.ok(existsSync(objects));
});

test('a schedule the task set goes back to it once it is reopened', async t => {
  const f = fixture(t), { task } = f.create();
  const id = f.store.createAgentSchedule({ title: '看看 CI', rule: { daily: '09:00' }, prompt: '看看 CI 过了没' }, null, 'app', f.now(), task.id)!;
  await f.router.taskAction(task.id, 'close');
  assert.ok(f.store.deliverAgentSchedule(id, '2026-11-05', '看看 CI 过了没', f.now(), '看看 CI 过了没'));
  assert.ok(f.store.queuedAgentRequests('main').some(request => request.requestId === `later:${id}:2026-11-05`), 'closed: to the main session');
  await f.router.reopen(task.id, false);
  assert.ok(f.store.deliverAgentSchedule(id, '2026-11-06', '看看 CI 过了没', f.now(), '看看 CI 过了没'));
  assert.ok(f.store.queuedAgentRequests(taskLogical(task.id)).some(request => request.requestId === `later:${id}:2026-11-06`), 'open again: to the task');
});

test('heya task reopen: the main session only, with words that follow as a task send', async t => {
  const f = fixture(t), { task } = f.create();
  const mainToken = generateAgentToken(), taskToken = generateAgentToken();
  f.store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: f.home, tokenHash: hashAgentToken(mainToken) });
  const server = new AgentHookServer({ store: f.store, ownerUserId: 'owner', now: f.now, log: () => {}, guard: buildGuard({}, [], 3_600_000),
    destination: () => 'app', tasks: { defaultCwd: f.home, kinds: ['claude'], poke: () => {} }, reopen: id => f.router.reopen(id, false) });
  const ask = (payload: Record<string, unknown>, token = mainToken) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal);
  assert.deepEqual(await ask({ action: 'reopen', id: task.id }), { ok: true, id: task.id, status: 'idle' }, 'still open: nothing to do');
  await f.router.taskAction(task.id, 'close');
  const own = f.store.currentAgentSession(taskLogical(task.id));
  assert.equal(own, undefined);
  assert.deepEqual(await ask({ action: 'reopen', id: 99 }), { ok: false, error: 'no-task' });
  assert.deepEqual(await ask({ action: 'reopen', id: task.id, text: '  ' }), { ok: false, error: 'prompt' });
  assert.deepEqual(await ask({ action: 'reopen', id: task.id, text: '把注册页也改了' }), { ok: true, id: task.id, status: 'idle', resumed: true });
  const queued = f.store.queuedAgentRequests(taskLogical(task.id));
  assert.equal(queued.length, 1);
  assert.match(queued[0]!.content, /把注册页也改了/);
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
  // A task's session cannot reopen anything.
  const other = f.create();
  await f.router.taskAction(other.task.id, 'close');
  await f.router.reopen(task.id, false);
  f.store.rotateAgentSessionToken(f.store.agentSession(f.store.latestAgentSession(taskLogical(task.id))!.id)!.id, hashAgentToken(taskToken));
  assert.deepEqual(await ask({ action: 'reopen', id: other.task.id }, taskToken), { ok: false, error: 'not-main' });
});

test('a task closed before its session ever started reopens to a new session that is told the task', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ seat: 'opus', title: '查资料', cwd: f.home, kind: 'claude', model: 'claude-opus-5-5', effort: 'high', outlet: 'app' },
    id => taskPrompt(id, '最初说明：找三篇论文'), f.now());
  await f.router.taskAction(task.id, 'close');
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle', resumed: false, why: 'no-session' });
  f.store.sendAgentTask(task.id, '只要 2025 年以后的', f.now());
  await f.turn();
  f.started(task.id);
  await f.turn();
  const sent = f.starts.at(-1)!.prompt ?? '';
  assert.match(sent, /^\[heya 换了会话\] 用户重新打开了已关闭的任务 #1，原来的会话续不上（原来的会话还没开始对话）/);
  assert.match(sent, /最初说明：找三篇论文[\s\S]*只要 2025 年以后的/);
});

test('POST /api/tasks/:id/reopen: 200 with resumed and the note, 409 while closing, 404 for none', async t => {
  const { AppChannel } = await import('../src/channels/app/index.ts');
  const { fingerprint, RequestVerifier } = await import('../src/channels/app/auth.ts');
  const { deviceKey, signedHeaders } = await import('./app-helpers.ts');
  const { appCodeHash } = await import('../src/store/index.ts');
  const f = fixture(t), now = f.now();
  const channel = new AppChannel({ store: f.store, config: { port: 0 }, now: () => now, seats, log: () => {},
    // 77: one the router finds closing (it closes it on its next pass, so a real one would not stay so).
    taskAction: (id, action) => action === 'reopen' && id === 77 ? Promise.resolve({ error: 'task-state' as const, status: 'closing' }) : f.router.taskAction(id, action) });
  t.after(() => channel.stop());
  const key = deviceKey(), device = 'r'.repeat(22);
  f.store.createAppPairing(appCodeHash('code'), now + 1000, now);
  f.store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: InstanceType<typeof RequestVerifier>; handle: import('../src/channels/app/http.ts').AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const post = async (pathname: string) => {
    let result: { status: number; body: unknown } | undefined;
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as import('../src/channels/app/http.ts').AppResponse;
    await internals.handle({ via: 'proxy', method: 'POST', path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from('{}'),
      headers: signedHeaders(key, 'POST', pathname, { device, timestamp: now, body: '{}' }) }, response, new AbortController().signal);
    return result!;
  };
  const resumed = f.create(), fresh = f.create('codex');
  for (const { task } of [resumed, fresh]) await f.router.taskAction(task.id, 'close');
  assert.deepEqual(await post(`/api/tasks/${resumed.task.id}/reopen`), { status: 200, body: { status: 'idle', resumed: true } });
  assert.deepEqual(await post(`/api/tasks/${fresh.task.id}/reopen`), { status: 200, body: { status: 'idle', resumed: false,
    note: '没能续上原来的会话（原来的会话不是 Claude Code），下一条消息会开新会话，带上任务开头的说明和之前做到哪里。' } });
  assert.deepEqual(await post(`/api/tasks/${resumed.task.id}/reopen`), { status: 200, body: { status: 'idle' } });
  assert.deepEqual(await post('/api/tasks/77/reopen'), { status: 409, body: { error: 'task-state', status: 'closing' } });
  assert.deepEqual(await post('/api/tasks/99/reopen'), { status: 404, body: { error: 'not-found' } });
});

test('the rebrief a reopen owes survives a daemon restart and a start that carried it but died', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ seat: 'opus', title: '查资料', cwd: f.home, kind: 'claude', model: 'claude-opus-5-5', effort: 'high', outlet: 'app' },
    id => taskPrompt(id, '最初说明：找三篇论文'), f.now());
  await f.router.taskAction(task.id, 'close');
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle', resumed: false, why: 'no-session' });
  await f.restart();
  f.store.sendAgentTask(task.id, '只要 2025 年以后的', f.now());
  // The start that would carry them exits at once: they come back, the rebrief still owed.
  f.failStart.next = true;
  await f.turn();
  assert.equal(f.store.queuedAgentRequests(taskLogical(task.id)).length, 1, 'it did not go in');
  f.tick(3000);
  await f.turn();
  assert.match(f.starts.at(-1)!.prompt!, /^\[heya 换了会话\] 用户重新打开了已关闭的任务 #1，原来的会话续不上（原来的会话还没开始对话）[\s\S]*最初说明：找三篇论文[\s\S]*只要 2025 年以后的/);
  f.started(task.id);
  // Told once: its marked submission claims the carried batch, as ingest records it —
  // only then is the rebrief over.
  const sessionRow = f.store.currentAgentSession(taskLogical(task.id))!;
  const carried = f.store.inFlightAgentRequests(taskLogical(task.id));
  const marker = f.store.agentDeliveryMarkers(carried[0]!.batchId!)[0]!;
  f.store.claimAgentDeliveries(sessionRow, [marker], 'turn-1', f.now());
  claimStartPrompt(f.store, carried[0]!.batchId!, [marker], taskLogical(task.id));
  f.store.transitionAgentRequests(carried.map(r => r.requestId), 'answered', undefined, f.now());
  f.store.sendAgentTask(task.id, '再加一篇', f.now());
  f.tick(1000);
  await f.turn();
  assert.doesNotMatch(f.prompts.at(-1)!, /换了会话/);
});

test('a resumed task whose transcript goes before its next start gets a new conversation told the task', async t => {
  const f = fixture(t), { task, session, transcript } = f.create();
  await f.router.taskAction(task.id, 'close');
  assert.deepEqual(await f.router.reopen(task.id, false), { status: 'idle', resumed: true });
  rmSync(transcript);
  f.store.sendAgentTask(task.id, '继续', f.now());
  await f.turn();
  assert.equal(f.starts.at(-1)!.resumeSessionId, undefined);
  assert.equal(f.store.currentAgentSession(taskLogical(task.id))!.id, session.id);
  f.started(task.id);
  await f.turn();
  assert.match(f.starts.at(-1)!.prompt!, /^\[heya 换了会话\] 任务 #1 原来会话的记录文件不在了，续不上，这是新开的会话[\s\S]*最初说明：修好登录页[\s\S]*继续/);
});
