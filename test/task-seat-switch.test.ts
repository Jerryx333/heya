import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HerdrAgent } from '../src/agent/herdr.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { taskData, taskPrompt } from '../src/agent/tasks.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import type { SeatTable } from '../src/config/index.ts';
import { Store, appCodeHash, taskLogical, type AgentSession } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { jsonl } from './transcript-fixtures.ts';

// the owner switches an open task's model from Heya. Same kind resumes the
// session on the new model; another kind ends it and the new one is told the task.
const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'medium', private: true, cost: 'paid', canMain: true, canLead: true },
  'claude-sonnet': { adapter: 'claude', label: 'Sonnet 5.5', model: 'claude-sonnet-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'GPT-6-Astra', model: 'gpt-6-astra', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  free: { adapter: 'claude', label: 'Free', model: 'free-1', private: false, cost: 'free', canMain: false, canLead: true },
  local: { adapter: 'claude', label: 'Local', model: 'qwen', private: true, cost: 'free', canMain: true, canLead: true, endpoint: { sshHost: 'x', remotePort: 1, localPort: 2 } },
  aiw: { adapter: 'aiw', label: 'Aiw', private: true, cost: 'free', canMain: false, canLead: false },
};

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-seat-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), now = 1_000_000;
  store.setEventOutlets({ ownerUserId: 'owner' });
  const prompts: string[] = [], ended: number[] = [], restarted: number[] = [];
  let status: HerdrAgent['agent_status'] = 'idle';
  const ensure = async (logical: string) => {
    const session = store.currentAgentSession(logical) ?? (() => {
      const task = store.agentTask(Number(logical.slice(5)))!;
      return store.createAgentSession({ logical, seat: task.seat, kind: task.kind as 'claude' | 'codex', model: task.model, effort: task.effort,
        agentName: `heya-new-${randomUUID().slice(0, 8)}`, cwd: home, tokenHash: randomBytes(32).toString('hex') }, now);
    })();
    store.setAgentSessionStatus(session.id, 'active', now);
    return { state: 'ready' as const, session: store.agentSession(session.id)!, agentName: session.agentName };
  };
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => now, log: () => {},
    herdr: { prompt: async (_name: string, text: string) => { prompts.push(text); }, getAgent: async () => ({ agent_status: status } as HerdrAgent), sendKeys: async () => {} },
    sessions: { ensure, end: async (session: AgentSession) => { ended.push(session.id); store.setAgentSessionStatus(session.id, 'ended', now); },
      restart: async (session: AgentSession) => { restarted.push(session.id); return true; } } });
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, log: () => {}, taskAction: (id, action) => router.taskAction(id, action),
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke: () => {} },
    taskData: () => taskData(store.agentTasksSince(0)) });
  const key = deviceKey(), device = 't'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(async () => { channel.stop(); await router.drain(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  // A task on codex at max whose session has run.
  const create = () => {
    const task = store.createAgentTask({ seat: 'codex', title: '修复新单', cwd: home, kind: 'codex', model: 'gpt-6-astra', effort: 'max', outlet: 'app' },
      id => taskPrompt(id, '最初说明：修好新单'), now);
    const session = store.createAgentSession({ logical: taskLogical(task.id), seat: 'codex', kind: 'codex', model: 'gpt-6-astra', effort: 'max',
      agentName: `heya-task-${task.id}`, cwd: home, tokenHash: randomBytes(32).toString('hex') }, now);
    store.setAgentSessionStatus(session.id, 'active', now);
    store.updateAgentSessionIds(session.id, { paneId: 'p', workspaceId: 'w', terminalId: 't' });
    return { task, session };
  };
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result: { status: number; body: unknown } | undefined;
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result!;
  };
  const turn = async () => { router.poke(); await router.drain(); };
  // Takes requests through to answered, as a turn does.
  const answer = (requests: { requestId: string; status: string }[], sessionRow?: number) => {
    const ids = requests.map(r => r.requestId);
    if (requests.some(r => r.status === 'queued')) store.transitionAgentRequests(ids, 'sending', { batchId: randomUUID(), sessionRow: sessionRow! }, now);
    if (requests.some(r => r.status !== 'sent')) store.transitionAgentRequests(ids, 'sent', undefined, now);
    store.transitionAgentRequests(ids, 'answered', undefined, now);
  };
  return { home, store, router, create, call, now, prompts, ended, restarted, turn, answer, working: (value: HerdrAgent['agent_status']) => { status = value; } };
}

test('switch seat: the same kind restarts the session on the new model before the next turn, context kept', async t => {
  const f = fixture(t), { task, session } = f.create();
  // The first instruction went in already.
  f.answer(f.store.queuedAgentRequests(taskLogical(task.id)), session.id);
  const path = join(f.home, 'codex.jsonl');
  f.store.setAgentTranscript(session.id, path);
  writeFileSync(path, jsonl([{ type: 'turn_context', payload: { model: 'gpt-6-astra', effort: 'max' } }]));
  type Detail = { task: { seat: string; model: string; effort: string; actual: unknown } };
  assert.deepEqual(((await f.call('GET', `/api/tasks/${task.id}`)).body as Detail).task.actual, { model: 'gpt-6-astra', effort: 'max' });

  const moved = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex', effort: 'high' });
  assert.deepEqual(moved, { status: 200, body: { seat: 'codex', kind: 'codex', model: 'gpt-6-astra', effort: 'high', changed: true, resume: true } });
  const row = f.store.agentSession(session.id)!;
  assert.deepEqual([row.status, row.model, row.effort, row.pendingAction], ['active', 'gpt-6-astra', 'high', 'restart']);
  const detail = ((await f.call('GET', `/api/tasks/${task.id}`)).body as Detail).task;
  assert.deepEqual([detail.seat, detail.model, detail.effort, detail.actual], ['codex', 'gpt-6-astra', 'high', null], 'no old model shown while it switches');
  // Asking again for what it already is changes nothing.
  assert.deepEqual((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex', effort: 'high' })).body, { seat: 'codex', kind: 'codex', model: 'gpt-6-astra', effort: 'high', changed: false, resume: true });

  // Nothing queued: nothing restarts yet.
  await f.turn();
  assert.deepEqual(f.restarted, []);
  f.store.sendAgentTask(task.id, '继续', f.now);
  await f.turn();
  assert.deepEqual(f.restarted, [session.id]);
  assert.equal(f.store.agentSession(session.id)!.pendingAction, null);
  await f.turn();
  assert.equal(f.prompts.length, 1);
  assert.doesNotMatch(f.prompts[0]!, /换了会话/, 'a resumed session keeps its context');
  assert.deepEqual(f.ended, []);
});

test('switch seat: another kind ends the session before the next turn; the new one is told the task once', async t => {
  const f = fixture(t), { task, session } = f.create();
  f.answer(f.store.queuedAgentRequests(taskLogical(task.id)), session.id);
  const moved = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus' });
  assert.deepEqual(moved.body, { seat: 'claude-opus', kind: 'claude', model: 'claude-opus-5-5', effort: 'medium', changed: true, resume: false });
  const stored = f.store.agentTask(task.id)!;
  assert.deepEqual([stored.seat, stored.kind, stored.model, stored.effort], ['claude-opus', 'claude', 'claude-opus-5-5', 'medium']);
  assert.equal(f.store.agentSession(session.id)!.pendingAction, 'new');

  // Still working after its turn (background agents): it waits.
  f.store.sendAgentTask(task.id, '接着修', f.now);
  f.working('working');
  await f.turn();
  assert.deepEqual([f.ended, f.prompts], [[], []]);
  f.working('idle');
  await f.turn();
  assert.deepEqual(f.ended, [session.id]);
  const fresh = f.store.currentAgentSession(taskLogical(task.id))!;
  assert.deepEqual([fresh.seat, fresh.kind, fresh.model], ['claude-opus', 'claude', 'claude-opus-5-5']);
  assert.equal(f.prompts.length, 1);
  assert.match(f.prompts[0]!, /^\[heya 换了会话\] 用户给任务 #\d+ 换了模型/);
  assert.match(f.prompts[0]!, /最初说明：修好新单/, 'the start prompt with its rules');
  assert.match(f.prompts[0]!, /=== 新消息 ===[\s\S]*接着修/);
  // The next turn on the new session is a plain one.
  f.answer(f.store.inFlightAgentRequests(taskLogical(task.id)));
  f.store.sendAgentTask(task.id, '再看看', f.now);
  await f.turn();
  assert.equal(f.prompts.length, 2);
  assert.doesNotMatch(f.prompts[1]!, /换了会话/);

  // Switching back before the next turn resumes instead.
  const other = f.create();
  await f.call('PUT', `/api/tasks/${other.task.id}/seat`, { seat: 'claude-opus' });
  assert.equal((await f.call('PUT', `/api/tasks/${other.task.id}/seat`, { seat: 'codex' })).status, 200);
  assert.equal(f.store.agentSession(other.session.id)!.pendingAction, 'restart');
  // A local model cannot take over a session either.
  assert.equal(((await f.call('PUT', `/api/tasks/${other.task.id}/seat`, { seat: 'local' })).body as { resume: boolean }).resume, false);
});

test('switch seat: a task with no session yet just starts on the new seat; refusals', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ seat: 'codex', title: '新', cwd: f.home, kind: 'codex', model: 'gpt-6-astra', effort: 'max', outlet: 'app' }, id => taskPrompt(id, 'x'), f.now);
  assert.deepEqual((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-sonnet', effort: 'max' })).body,
    // The task's own tier sent along is not kept: the new seat's.
    { seat: 'claude-sonnet', kind: 'claude', model: 'claude-sonnet-5-5', effort: 'low', changed: true, resume: true });
  for (const [body, error] of [[{ seat: 'nope' }, 'seat'], [{ seat: 'aiw' }, 'seat-lead'],
    [{ seat: 'codex', effort: 'huge' }, 'effort'], [{ seat: 'codex', kind: 'x' }, 'invalid'], [{}, 'seat']] as const)
    assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, body), { status: 400, body: { error } }, JSON.stringify(body));
  assert.equal((await f.call('PUT', '/api/tasks/999/seat', { seat: 'codex' })).status, 404);
  // Refusals leave the task where it was.
  assert.equal(f.store.agentTask(task.id)!.seat, 'claude-sonnet');
  // private:false 的座位不再被拦（共享账号也能换过去），密钥遮罩和送出前的密钥扫描照旧。
  assert.deepEqual((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'free' })).body,
    { seat: 'free', kind: 'claude', model: 'free-1', effort: null, changed: true, resume: true });
  f.store.setAgentTaskStatus(task.id, 'closed', f.now);
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex' }), { status: 409, body: { error: 'task-state', status: 'closed' } });
});

// the task page picks a model of the seat and a tier, as New task does.
test('switch seat: a model of the seat for this task only; a local seat keeps its own', async t => {
  const f = fixture(t), { task } = f.create();
  const moved = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 'claude-sonnet-5-5', effort: 'high' });
  assert.deepEqual(moved.body, { seat: 'claude-opus', kind: 'claude', model: 'claude-sonnet-5-5', effort: 'high', changed: true, resume: false });
  const stored = f.store.agentTask(task.id)!;
  assert.deepEqual([stored.seat, stored.model, stored.effort], ['claude-opus', 'claude-sonnet-5-5', 'high']);
  assert.equal(seats['claude-opus']!.model, 'claude-opus-5-5', 'the seat keeps its own');
  // The same again changes nothing; back to the seat's own does.
  assert.equal(((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 'claude-sonnet-5-5', effort: 'high' })).body as { changed: boolean }).changed, false);
  assert.deepEqual(((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 'claude-opus-5-5', effort: 'high' })).body as { model: string }).model, 'claude-opus-5-5');
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'local', model: 'claude-opus-5-5' }), { status: 400, body: { error: 'model' } });
  // A tier changed only (the Mac's, an older Heya's) keeps this task's model; another seat takes its own.
  await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 'claude-sonnet-5-5', effort: 'high' });
  assert.equal(((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', effort: 'low' })).body as { model: string }).model, 'claude-sonnet-5-5');
  assert.equal(((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-sonnet', effort: 'low' })).body as { model: string }).model, 'claude-sonnet-5-5');
  assert.equal(((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex' })).body as { model: string }).model, 'gpt-6-astra');
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 'bad model!' }), { status: 400, body: { error: 'model' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', model: 7 }), { status: 400, body: { error: 'model' } });
});

test('switch seat: another model of the same seat resumes the session on it before the next turn', async t => {
  const f = fixture(t), { task, session } = f.create();
  f.answer(f.store.queuedAgentRequests(taskLogical(task.id)), session.id);
  const moved = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex', model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(moved.body, { seat: 'codex', kind: 'codex', model: 'gpt-6.1-sol', effort: 'high', changed: true, resume: true });
  const row = f.store.agentSession(session.id)!;
  assert.deepEqual([row.model, row.effort, row.pendingAction], ['gpt-6.1-sol', 'high', 'restart']);
  f.store.sendAgentTask(task.id, '继续', f.now);
  await f.turn();
  assert.deepEqual([f.restarted, f.ended], [[session.id], []]);
});

// Heya keeps the task's tier when it moves; a model without that tier takes its default instead of a 500.
test('switching to a model without the task\'s tier takes the model\'s default tier', async t => {
  const { switchTaskSeat } = await import('../src/agent/tasks.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-task-tier-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const tiered: SeatTable = { ...seats,
    codex: { ...seats.codex!, models: [{ id: 'gpt-6-astra', label: 'Astra', efforts: ['high', 'ultra'] }, { id: 'gpt-6-luna', label: 'Luna', efforts: ['low', 'high'], defaultEffort: 'low' }] },
    luna: { adapter: 'codex', label: 'Luna', model: 'gpt-6-luna', effort: 'ultra', private: true, cost: 'paid', canMain: true, canLead: true,
      models: [{ id: 'gpt-6-luna', label: 'Luna', efforts: ['low', 'high'], defaultEffort: 'high' }] } };
  const task = store.createAgentTask({ seat: 'codex', title: '档位', cwd: home, kind: 'codex', model: 'gpt-6-astra', effort: 'ultra', outlet: 'app' }, id => taskPrompt(id, 'x'), 1);
  // Another seat: its own tier does not fit either, so the model's default.
  assert.deepEqual(switchTaskSeat(store, task.id, { seat: 'luna', effort: 'ultra' }, tiered, new Set(), true), { seat: 'luna', kind: 'codex', model: 'gpt-6-luna', effort: 'high', changed: true, resume: true });
  // Another tier picked with the move is kept (the task is at high, ultra picked).
  assert.equal((switchTaskSeat(store, task.id, { seat: 'codex', effort: 'ultra', model: 'gpt-6-astra' }, tiered, new Set(), true) as { effort: string }).effort, 'ultra');
  // The same seat, another model, the task's tier sent along: the model's own default (low), not the old one.
  assert.equal((switchTaskSeat(store, task.id, { seat: 'codex', effort: 'ultra', model: 'gpt-6-luna' }, tiered, new Set(), true) as { effort: string }).effort, 'low');
  // A tier asked for on the model the task is on is refused, the task unchanged.
  assert.deepEqual(switchTaskSeat(store, task.id, { seat: 'codex', effort: 'ultra', model: 'gpt-6-luna' }, tiered, new Set(), true), { error: 'effort' });
  assert.equal(store.agentTask(task.id)!.effort, 'low');
  // The other Mac's final choice is kept even when it is the tier the task was on.
  // (From Heya the same move would take Luna's own default, high.)
  assert.equal((switchTaskSeat(store, task.id, { seat: 'luna', effort: 'low' }, tiered) as { effort: string }).effort, 'low');
});

// review: under the Agent catalog, a tierless model and a seat on its default model ('@default') switch too.
test('catalog task switches to a tierless model and to a default-model seat', async t => {
  const { fixture: agentsFixture } = await import('./agents-fixture.ts');
  const { cutoverAgents } = await import('../src/agents/cutover.ts');
  const { readConfig } = await import('../src/config/index.ts');
  const { activeSeats } = await import('../src/agents/compat.ts');
  const { switchTaskSeat } = await import('../src/agent/tasks.ts');
  const f = agentsFixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', effort: 'ultra', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', effort: 'ultra', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const config = readConfig(f.home);
  const account = Object.values(Object.values(config.agents!)[0]!.accounts)[0]!;
  account.models.push({ id: 'tierless', label: 'Tierless', efforts: [] }, { id: '@default', label: 'Default', efforts: ['high'], defaultEffort: 'high' });
  writeFileSync(f.inputs.configPath, JSON.stringify(config));
  const task = f.store.createAgentTask({ title: 'Tier', cwd: f.home, kind: 'codex', seat: 'custom', model: 'model', effort: 'ultra', outlet: 'app' }, () => 'x');
  const seats = activeSeats(f.store, config.agents!);
  assert.equal((switchTaskSeat(f.store, task.id, { seat: task.seat, model: 'tierless', effort: 'ultra' }, seats) as { effort: string | null }).effort, null);
  const name = Object.keys(seats).find(n => n.includes(':%40default@high'))!;
  assert.equal((switchTaskSeat(f.store, task.id, { seat: name, effort: 'ultra' }, seats) as { effort: string | null }).effort, 'high');
  assert.equal(f.store.agentTask(task.id)!.effort, 'high');
});

// (需求屏 10): Heya asks what a switch would do before it makes it; nothing changes.
test('switch seat preview: every check runs, the answer says carry on or a new conversation, nothing is written', async t => {
  const f = fixture(t), { task, session } = f.create();
  const same = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex', effort: 'high', preview: true });
  assert.deepEqual(same, { status: 200, body: { seat: 'codex', kind: 'codex', model: 'gpt-6-astra', effort: 'high', changed: true, resume: true } });
  const other = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus', preview: true });
  assert.equal((other.body as { resume: boolean }).resume, false, 'Codex to Claude Code: a new conversation with a handoff');
  const refused = await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'aiw', preview: true });
  assert.notEqual(refused.status, 200);
  assert.deepEqual(refused, await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'aiw' }), 'a seat that cannot lead: the preview says what the switch says');
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'codex', preview: 'yes' })).status, 400);
  const row = f.store.agentTask(task.id)!;
  assert.deepEqual([row.seat, row.effort], ['codex', 'max'], 'nothing changed');
  assert.equal(f.store.agentSession(session.id)!.pendingAction, null);
});

test('a task stopped for a used-up quota: Heya is told which seats it may not move to, and a switch there is refused', async t => {
  const f = fixture(t), { task } = f.create();
  const stop = { id: 's', task: task.id, requestIds: [], seat: 'codex', fault: { kind: 'quota', source: 'codex' }, acted: true, calls: [], unsure: [],
    detail: '', preview: 'x', destination: 'app', at: f.now, question: 'q', blocked: ['claude-sonnet'] };
  f.store.metadata(`task-stop:${task.id}`, stop);
  type Detail = { task: { stopBlocked?: string[] } };
  assert.deepEqual(((await f.call('GET', `/api/tasks/${task.id}`)).body as Detail).task.stopBlocked, ['claude-sonnet']);
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-sonnet' }), { status: 409, body: { error: 'same-provider' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-sonnet', preview: true }), { status: 409, body: { error: 'same-provider' } });
  assert.equal(f.store.agentTask(task.id)!.seat, 'codex');
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/seat`, { seat: 'claude-opus' })).status, 200, 'another seat is fine');
  f.store.prepare('DELETE FROM metadata WHERE key=?').run(`task-stop:${task.id}`);
  assert.equal(((await f.call('GET', `/api/tasks/${task.id}`)).body as Detail).task.stopBlocked, undefined, 'no longer stopped: nothing held back');
});

test('the model picker keeps recent and favorite models by model, lower case, bounded; bad input is refused', async t => {
  const f = fixture(t);
  assert.deepEqual((await f.call('GET', '/app/models/picks')).body, { favorites: [], recent: [] });
  for (const choice of ['openai/gpt-6-astra', 'anthropic/claude-opus-5-5', 'OpenAI/GPT-6-Astra']) assert.equal((await f.call('POST', '/app/models/recent', { choice })).status, 200);
  assert.deepEqual(((await f.call('GET', '/app/models/picks')).body as { recent: string[] }).recent, ['openai/gpt-6-astra', 'anthropic/claude-opus-5-5'], 'newest first, once, lower case');
  for (let i = 0; i < 20; i++) await f.call('POST', '/app/models/recent', { choice: `x/m${i}` });
  assert.equal(((await f.call('GET', '/app/models/picks')).body as { recent: string[] }).recent.length, 12);
  assert.equal((await f.call('PUT', '/app/models/favorites', { choice: 'qwen/qwen3.7-max', on: true })).status, 200);
  assert.equal((await f.call('PUT', '/app/models/favorites', { choice: 'openai/gpt-6-astra', on: true })).status, 200);
  assert.deepEqual(((await f.call('PUT', '/app/models/favorites', { choice: 'qwen/qwen3.7-max', on: false })).body as { favorites: string[] }).favorites, ['openai/gpt-6-astra']);
  for (const bad of [{ choice: 'no-slash' }, { choice: 'a/b c' }, { choice: 'a/b', on: 'yes' }, { choice: 'a/b', on: true, extra: 1 }, { choice: 7, on: true }])
    assert.equal((await f.call('PUT', '/app/models/favorites', bad)).status, 400, JSON.stringify(bad));
  assert.equal((await f.call('POST', '/app/models/recent', { choice: '../etc' })).status, 400);
});

test('a preview with a selection is refused before anything is written (review #1232 ⑦ P1)', async t => {
  const f = fixture(t), { task } = f.create();
  const before = JSON.stringify(f.store.agentTask(task.id));
  const asked = await f.call('PUT', `/api/tasks/${task.id}/seat`, { selection: { model: { ns: 'openai', id: 'gpt-6-astra' }, effort: 'high' }, preview: true });
  assert.deepEqual(asked, { status: 400, body: { error: 'invalid' } });
  assert.equal(JSON.stringify(f.store.agentTask(task.id)), before);
});
