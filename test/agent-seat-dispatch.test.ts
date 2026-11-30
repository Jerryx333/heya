import { spawnSync } from 'node:child_process';
import { taskRules } from '../src/agent/task-rules.ts';
import { fakeAiwConfig } from './fixtures/aiw-config.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { AgentSessionManager } from '../src/agent/session.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { emptySeatRoles, readConfig, type SeatTable, type SeatRoles } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { mainChatSeat, parseTaskStart, taskData, taskPrompt } from '../src/agent/tasks.ts';
import { personaText } from '../src/agent/persona.ts';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { HerdrError } from '../src/agent/herdr.ts';
import { HANDOFF_OUTLET, HANDOFF_PROMPT } from '../src/agent/rotation.ts';
import { withoutMarker } from './delivery-fixtures.ts';
import { applySeatModelRows } from '../src/seats/models.ts';
import { prepareCatalog, type CatalogFixtureSpec } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { activePage } from '../src/agents/active-page.ts';

const seats: SeatTable = {
  codex: { adapter: 'codex', label: 'Codex', model: 'model-a', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
  doubao: { adapter: 'aiw', label: 'Doubao', private: false, cost: 'free', canMain: false, canLead: false },
  free: { adapter: 'claude', label: 'Free', private: false, cost: 'free', canMain: false, canLead: true },
};
const roles: SeatRoles = { write: ['codex', 'qoder'], review: ['qoder'], draft: [] };
const pcCodex = { agent: 'codex', account: 'codex', model: 'model-a' } as Pick;
const pcQoder = { agent: 'pi', account: 'qoder', model: 'model-q' } as Pick;
const pcDoubao = { agent: 'pi', account: 'doubao', model: 'model-d' } as Pick;
const pcFree = { agent: 'claude-code', account: 'free', model: 'free-model' } as Pick;
const noticeCatalog: Catalog = {
  codex: { label: 'Codex', runner: 'codex', template: 'codex', accounts: { codex: { label: 'Codex', cost: 'subscription', private: true,
    models: [{ id: 'model-a', label: 'Model A' }] } } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: {
    qoder: { label: 'Qoder', cost: 'free', private: false, models: [{ id: 'model-q', label: 'Q' }] },
    doubao: { label: 'Doubao', cost: 'free', private: false, models: [{ id: 'model-d', label: 'D' }] } } },
  'claude-code': { label: 'Claude', runner: 'claude', template: 'claude-code', accounts: { free: { label: 'Free', cost: 'free', private: false,
    models: [{ id: 'free-model', label: 'Free' }] } } },
};
const noticePicks = { codex: pcCodex, qoder: pcQoder, doubao: pcDoubao, free: pcFree } as const;
const tr = (name: keyof typeof noticePicks, use: 'rw' | 'ro' | 'text') => transportName(noticePicks[name], use);
const noticeTools = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
  codex: { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  pi: { kind: 'cli', argv_rw: ['write'], argv_ro: ['read'] },
  'claude-code': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
} };
function catalogStore(t: TestContext, lanes: CatalogFixtureSpec['lanes'] = { change: { primary: { kind: 'pick' as const, pick: pcCodex }, backups: [pcQoder] },
  check: { primary: { kind: 'pick' as const, pick: pcQoder }, backups: [] }, research: { primary: { kind: 'self' as const }, backups: [] } }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-seat-notice-'))), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const prepared = prepareCatalog(home, { catalog: noticeCatalog, main: pcCodex,
    aliases: { codex: pcCodex, qoder: pcQoder, doubao: pcDoubao, free: pcFree }, lanes, tools: noticeTools });
  t.after(() => { prepared.store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  return { home, store: prepared.store, aiwConfig: prepared.aiwConfig };
}

function noticeFixture(t: TestContext) {
  const f = catalogStore(t), home = f.home, store = f.store, token = 'fake-seat-notice-token';
  let clock = 1000, serial = 0, failure: string | undefined;
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) }, clock);
  store.updateAgentSessionIds(session.id, { sessionId: 'main-id' });
  store.setAgentSessionStatus(session.id, 'active', clock);
  const prompts: { logical: string; text: string }[] = [], logs: string[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => clock, log: line => { logs.push(line); },
    sessions: { async ensure(logical = 'main') {
      const session = store.currentAgentSession(logical)!;
      return { state: 'ready', session, agentName: session.agentName };
    } },
    herdr: { async getAgent() { return { pane_id: 'pane', agent_status: 'working' }; },
      async prompt(logical, text) {
        prompts.push({ logical, text });
        if (failure) throw new HerdrError('agent prompt', failure, token);
        if (text.startsWith('[heya 设置]')) assert.equal(store.pendingSeatRolesNotice(session), undefined, 'notice and acknowledgement are stored before sending');
      } },
  });
  const hook = (event: 'UserPromptSubmit' | 'Stop', payload: Record<string, unknown>) => {
    const spool = join(home, 'agent', 'spool');
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${++serial}.json`), JSON.stringify({ v: 1, event, token, receivedAt: clock,
      payload: { session_id: 'main-id', ...payload } }), { mode: 0o600 });
    router.ingest();
  };
  t.after(() => { assert.ok(!logs.join('\n').includes(token)); });
  return { home, store, session, router, prompts, hook,
    change: (value = roles) => { store.replaceSeatRoles(value, ++clock); },
    enqueue: (id: string, content: string, destination = 'owner') => store.enqueueAgentRequest({ requestId: id, content, logical: 'main', destination, replyTo: id }, ++clock),
    fail: (code?: string) => { failure = code; },
  };
}

test('main notice precedes the complete batch, is acknowledged once, and reappears after another change', async t => {
  const f = noticeFixture(t);
  f.change();
  f.enqueue('one', '第一条\n保留换行'); f.enqueue('two', '第二条');
  await f.router.pump();
  assert.equal(withoutMarker(f.prompts[0]!.text), `[heya 设置] 分工变了（派单顺序）：写代码 ${tr('codex', 'rw')} → ${tr('qoder', 'rw')}；评审 ${tr('qoder', 'ro')}；起草 不用。以后按这个顺序点名座位。\n\n第一条\n保留换行\n\n第二条`);
  assert.equal(f.store.pendingSeatRolesNotice(f.session), undefined);
  assert.equal(f.store.agentRequest('one')!.content + '\n\n' + f.store.agentRequest('two')!.content, withoutMarker(f.prompts[0]!.text));
  f.hook('UserPromptSubmit', { prompt: f.prompts[0].text, prompt_id: 'turn-one' });
  assert.equal(f.store.agentRequest('one')!.status, 'sent');
  f.hook('Stop', { prompt_id: 'turn-one', last_assistant_message: '完成' });
  assert.equal(f.store.agentRequest('two')!.status, 'answered');
  f.enqueue('three', '下一批'); await f.router.pump();
  assert.equal(withoutMarker(f.prompts[1]!.text), '下一批');
  f.hook('UserPromptSubmit', { prompt: f.prompts[1].text, prompt_id: 'turn-two' });
  f.hook('Stop', { prompt_id: 'turn-two', last_assistant_message: '完成' });
  f.change({ write: [], review: [], draft: ['doubao', 'qoder'] });
  f.enqueue('four', '再改一次'); await f.router.pump();
  assert.equal(withoutMarker(f.prompts[2]!.text), `[heya 设置] 分工变了（派单顺序）：写代码 不用；评审 不用；起草 ${tr('doubao', 'text')} → ${tr('qoder', 'text')}。以后按这个顺序点名座位。\n\n再改一次`);
});

test('main sessions started at or after the setting change receive no notice', async t => {
  const f = noticeFixture(t);
  f.store.replaceSeatRoles(roles, f.session.createdAt);
  f.enqueue('same-time', '启动时已知'); await f.router.pump();
  assert.equal(withoutMarker(f.prompts[0]!.text), '启动时已知');
  f.hook('UserPromptSubmit', { prompt: f.prompts[0].text, prompt_id: 'same-time-turn' });
  f.hook('Stop', { prompt_id: 'same-time-turn', last_assistant_message: '完成' });
  f.store.replaceSeatRoles(roles, f.session.createdAt - 1);
  f.enqueue('earlier', '启动前已知'); await f.router.pump();
  assert.equal(withoutMarker(f.prompts[1]!.text), '启动前已知');
});

test('handoff and task batches omit notices and leave the main acknowledgement pending', async t => {
  const f = noticeFixture(t);
  f.change();
  f.enqueue('handoff', HANDOFF_PROMPT, HANDOFF_OUTLET);
  const task = f.store.createAgentTask({ title: 'task', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'owner' }, () => '任务正文', 1000);
  f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: f.home, agentName: `task-${task.id}`, tokenHash: hashAgentToken('fake-task-notice-token') }, 1000);
  await f.router.pump();
  assert.deepEqual(f.prompts.map(prompt => ({ ...prompt, text: withoutMarker(prompt.text) })),
    [{ logical: 'main', text: HANDOFF_PROMPT }, { logical: `task-${task.id}`, text: '任务正文' }]);
  assert.deepEqual(f.store.pendingSeatRolesNotice(f.session), { write: [tr('codex', 'rw'), tr('qoder', 'rw')], review: [tr('qoder', 'ro')], draft: [] });
});

for (const code of ['unavailable', 'timeout']) test(`notice stays in the request after ${code} without duplication`, async t => {
  const f = noticeFixture(t);
  f.change(); f.enqueue('failed', '失败批次'); f.fail(code);
  await f.router.pump();
  assert.equal(f.store.pendingSeatRolesNotice(f.session), undefined);
  assert.equal(f.store.agentRequest('failed')!.status, code === 'unavailable' ? 'queued' : 'uncertain');
  assert.equal(f.store.agentRequest('failed')!.content, withoutMarker(f.prompts[0]!.text));
  f.fail();
  if (code === 'unavailable') {
    await f.router.pump();
    assert.equal(withoutMarker(f.prompts[1]!.text), withoutMarker(f.prompts[0]!.text));
    assert.equal(f.prompts[1].text.split('[heya 设置]').length - 1, 1);
    f.hook('UserPromptSubmit', { prompt: f.prompts[1].text, prompt_id: 'retry' });
    assert.equal(f.store.agentRequest('failed')!.status, 'sent');
    f.hook('Stop', { prompt_id: 'retry', last_assistant_message: '完成' });
  } else {
    f.enqueue('next', '下一批'); await f.router.pump();
    assert.equal(withoutMarker(f.prompts[1]!.text), '下一批');
    f.hook('UserPromptSubmit', { prompt: f.prompts[1].text, prompt_id: 'next' });
    f.hook('Stop', { prompt_id: 'next', last_assistant_message: '完成' });
  }
  f.change({ write: [], review: [], draft: ['doubao'] });
  f.enqueue('changed', '新顺序'); await f.router.pump();
  assert.match(withoutMarker(f.prompts[2]!.text), new RegExp(`^\\[heya 设置\\].*起草 ${tr('doubao', 'text')}。`));
  assert.equal(f.prompts[2].text.split('[heya 设置]').length - 1, 1);
});

test('task seat parsing and fixed errors; legacy input stays unchanged', () => {
  const parse = (extra: Record<string, unknown>, table: SeatTable | undefined = seats) => parseTaskStart({ title: 'T', prompt: 'P', ...extra }, '/tmp', ['claude', 'codex'], undefined, table, roles);
  assert.deepEqual(parse({ seat: 'codex', model: 'override' }), { title: 'T', prompt: 'P', cwd: '/tmp', kind: 'codex', model: 'override', effort: 'high', seat: 'codex', allow: { write: 'codex', review: 'qoder', draft: null } });
  assert.equal('error' in parse({ seat: 'free' }), false);
  for (const [extra, error] of [
    [{ seat: 'qoder' }, 'seat-lead'], [{ seat: 'missing' }, 'seat'], [{ seat: 'codex', kind: 'codex' }, 'seat-kind-conflict'],
    ...['write=codex,write=qoder', 'other=codex', 'review=missing', 'write=codex,', 'write=', 'write=codex+', 'write=codex+codex', 'write=codex+missing', 'write=none+codex'].map(allow => [{ allow }, 'allow']),
  ] as [Record<string, unknown>, string][]) assert.deepEqual(parse(extra), { error });
  assert.deepEqual(parseTaskStart({ title: 'T', prompt: 'P', kind: 'codex' }, '/tmp', ['claude', 'codex']), { title: 'T', prompt: 'P', cwd: '/tmp', kind: 'codex', model: null, effort: null });
  // A task that names no kind runs the configured agent's, first in kinds: the owner's
  // Claude, a friend's Codex.
  assert.equal((parseTaskStart({ title: 'T', prompt: 'P' }, '/tmp', ['claude', 'codex']) as { kind: string }).kind, 'claude');
  assert.equal((parseTaskStart({ title: 'T', prompt: 'P' }, '/tmp', ['codex', 'claude']) as { kind: string }).kind, 'codex');
  const selected = parse({ allow: 'write=qoder,review=none,draft=none' });
  assert.ok(!('error' in selected)); assert.deepEqual(selected.allow, { write: 'qoder', review: null, draft: null });
  const fanned = parse({ allow: 'write=codex+qoder+doubao' });
  assert.ok(!('error' in fanned)); assert.equal(fanned.allow!.write, 'codex+qoder+doubao');
  assert.match(taskPrompt(1, 'P', fanned.allow), /这一单可以派给：写代码 codex、qoder、doubao；/);
  // 派单按风险分级定评审，新开任务的提示里看得到。
  // A task heya started also starts one on the owner's words in it.
  for (const prompt of [taskPrompt(1, 'P'), taskPrompt(1, 'P', undefined, undefined, false, true)]) assert.match(prompt, /heya task rules <主题>.*start 开单/);
  assert.match(taskRules('start', 'heya')!, /用户在这个任务里明说要另开一个任务时[^\n]*task start --title/);
  for (const prompt of [taskPrompt(1, 'P', fanned.allow), taskPrompt(1, 'P', fanned.allow, undefined, false, true)]) { assert.match(prompt, /task tier small\|simple\|complex/); assert.match(taskRules('work', 'heya')!, /高风险必须换家评审/); }
});

// with only a model, the model's family picks the agent instead of the
// configured default (a Claude model on a Codex-default machine used to be sent
// to Codex, which refuses it on a ChatGPT account).
test('task start: a lone model picks its agent family; a conflicting kind or seat is refused', () => {
  const start = (extra: Record<string, unknown>, kinds: readonly string[] = ['claude', 'codex']) =>
    parseTaskStart({ title: 'T', prompt: 'P', ...extra }, '/tmp', kinds);
  const kindOf = (extra: Record<string, unknown>, kinds: readonly string[] = ['claude', 'codex']) =>
    (start(extra, kinds) as { kind: string }).kind;

  // Only a Claude model → claude, even when Codex is the configured default.
  assert.equal(kindOf({ model: 'claude-opus-5-5' }, ['codex', 'claude']), 'claude');
  assert.equal(kindOf({ model: 'claude-sonnet-5-5' }, ['codex', 'claude']), 'claude');
  assert.equal(kindOf({ model: 'opus' }, ['codex', 'claude']), 'claude');
  // Only a GPT/o-series model → codex, even when Claude is the configured default.
  assert.equal(kindOf({ model: 'gpt-6.1-sol' }, ['claude', 'codex']), 'codex');
  assert.equal(kindOf({ model: 'o3' }, ['claude', 'codex']), 'codex');
  // No model → the configured default, as before.
  assert.equal(kindOf({}, ['claude', 'codex']), 'claude');
  assert.equal(kindOf({}, ['codex', 'claude']), 'codex');
  // An unknown model keeps the default too.
  assert.equal(kindOf({ model: 'some-unknown-model' }, ['claude', 'codex']), 'claude');

  // An inferred agent that is not configured is refused.
  assert.deepEqual(start({ model: 'claude-opus-5-5' }, ['codex']), { error: 'kind-unsupported' });
  assert.deepEqual(start({ model: 'gpt-6.1-sol' }, ['claude']), { error: 'kind-unsupported' });

  // An explicit kind (or a seat's adapter) and a model from the other family cannot run together.
  assert.deepEqual(start({ kind: 'codex', model: 'claude-opus-5-5' }), { error: 'model-kind' });
  assert.deepEqual(start({ kind: 'claude', model: 'gpt-6.1-sol' }), { error: 'model-kind' });
  assert.deepEqual(parseTaskStart({ title: 'T', prompt: 'P', seat: 'codex', model: 'claude-opus-5-5' }, '/tmp', ['claude', 'codex'], undefined, seats, roles), { error: 'model-kind' });
  // Matching families, and unknown models with an explicit kind, keep the old behavior.
  assert.equal(kindOf({ kind: 'claude', model: 'claude-opus-5-5' }), 'claude');
  assert.equal(kindOf({ kind: 'codex', model: 'gpt-6.1-sol' }), 'codex');
  assert.equal(kindOf({ kind: 'codex', model: 'some-unknown-model' }), 'codex');
});

// and #138 started with no seat and ran on Claude Code's own settings,
// low; the Seats page said Opus 5.5 · max.
test('a task that names no seat, kind or model is led from the main seat, with its model and tier from the Seats page', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-seat-default-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const table: SeatTable = { ...seats, 'claude-opus': { adapter: 'claude', label: 'Opus 5.5', model: 'claude-opus-5-5', effort: 'low', private: true, cost: 'paid', canMain: true, canLead: true } };
  // The owner's pick in the App, laid over the configured tier at start.
  applySeatModelRows(table, [{ name: 'claude-opus', model: 'claude-opus-5-5', effort: 'max', label: 'Opus 5.5' }]);
  const token = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  let disabled = new Set<string>(), mainSeat = 'claude-opus';
  const server = () => new AgentHookServer({ ...fakeAiwConfig(home, table), store, seats: table, seatRoles: roles, disabledSeats: () => disabled, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {}, mainSeat } });
  const start = async (extra: Record<string, unknown> = {}) => {
    const result = await server().handle({ v: 1, op: 'task', token, payload: { action: 'start', title: 'T', prompt: 'P', ...extra } }, new AbortController().signal) as { ok: boolean; id: number };
    assert.equal(result.ok, true, JSON.stringify(extra));
    const task = store.agentTask(result.id)!;
    return [task.seat, task.kind, task.model, task.effort];
  };
  assert.deepEqual(await start(), ['claude-opus', 'claude', 'claude-opus-5-5', 'max']);
  assert.deepEqual(await start({ allow: 'write=none' }), ['claude-opus', 'claude', 'claude-opus-5-5', 'max'], 'an allow list alone keeps the default');
  // A tier alone is the main seat at that tier, matching the iPhone’s 默认 seat with a tier selected.
  assert.deepEqual(await start({ effort: 'high' }), ['claude-opus', 'claude', 'claude-opus-5-5', 'high']);
  // A kind or a model with no seat is the old way, untouched.
  assert.deepEqual(await start({ kind: 'codex' }), [null, 'codex', null, null]);
  assert.deepEqual(await start({ kind: 'claude' }), [null, 'claude', null, null]);
  assert.deepEqual(await start({ model: 'claude-sonnet-5-5' }), [null, 'claude', 'claude-sonnet-5-5', null]);
  assert.deepEqual(await start({ kind: 'claude', effort: 'high' }), [null, 'claude', null, 'high']);
  assert.deepEqual(await start({ seat: 'codex' }), ['codex', 'codex', 'model-a', 'high']);
  assert.deepEqual(await start({ seat: 'claude-opus', effort: 'high' }), ['claude-opus', 'claude', 'claude-opus-5-5', 'high']);
  // The Main chat moved to another seat (/seat): tasks follow it, as the iPhone's New task does; after a rotation too.
  store.db.prepare('UPDATE agent_sessions SET seat=? WHERE id=?').run('codex', main.id);
  assert.deepEqual(await start(), ['codex', 'codex', 'model-a', 'high']);
  assert.deepEqual(await start({ effort: 'max' }), ['codex', 'codex', 'model-a', 'max'], 'codex takes every tier');
  store.db.prepare('UPDATE agent_sessions SET seat=NULL WHERE id=?').run(main.id);
  assert.deepEqual(await start(), ['claude-opus', 'claude', 'claude-opus-5-5', 'max'], 'a session row with no seat: the configured one');
  // Between a rotation and the next session (the App starts tasks then too), the seat it hands on.
  store.db.prepare('UPDATE agent_sessions SET seat=? WHERE id=?').run('codex', main.id);
  store.setAgentSessionStatus(main.id, 'ended', 2000);
  assert.equal(mainChatSeat(store, 'claude-opus'), 'codex');
  assert.equal(mainChatSeat(store, undefined), undefined, 'no configured main seat: no default at all');
  store.db.prepare('UPDATE agent_sessions SET seat=NULL, status=? WHERE id=?').run('active', main.id);
  // A paused default must refuse, never silently start on the same underlying agent.
  disabled = new Set(['claude-opus']);
  for (const extra of [{}, { effort: 'high' }]) assert.deepEqual(await server().handle({ v: 1, op: 'task', token,
    payload: { action: 'start', title: 'T', prompt: 'P', ...extra } }, new AbortController().signal), { ok: false, error: 'seat-disabled' });
  disabled = new Set();
  for (const name of ['missing', 'qoder', 'free']) {
    mainSeat = name;
    assert.deepEqual(await start(), [null, 'claude', null, null], name);
  }
  // The persona teaches the seat, not --kind.
  const persona = personaText('/repo', undefined, table, roles);
  assert.match(persona, /task start --title <一句话标题> \[--cwd <绝对路径目录>\] \[--seat <座位>\] \[--effort <档位>\] -/);
  assert.match(persona, /任务不写 `--seat` 时由主会话的座位主导，模型和思考档位跟座位页走；只换档位写 `--effort <档位>`/);
  assert.match(personaText('/repo'), /\[--kind claude\|codex\|agy\] \[--model <模型>\] \[--effort <档位>\] -/, 'without seats the old flags stay');
});

test('tasks with NULL allow use the current main seatRoles union', async t => {
  const f = catalogStore(t, { change: { primary: { kind: 'pick', pick: pcCodex }, backups: [] },
    check: { primary: { kind: 'pick', pick: pcQoder }, backups: [] },
    research: { primary: { kind: 'pick', pick: pcDoubao }, backups: [] } });
  const { home, store, aiwConfig } = f;
  const task = store.createAgentTask({ title: 'old', cwd: home, kind: 'codex', model: null, effort: null, outlet: 'owner' }, () => 'do it', 1000);
  assert.equal(task.allow, null);
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: home, agentName: 'old-task', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'old-task-id' });
  const server = new AgentHookServer({ aiwConfig, store, seats, seatRoles: { write: ['codex'], review: ['qoder'], draft: ['doubao'] },
    ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }), now: () => 1000, log() {}, destination: () => 'owner' });
  let serial = 0;
  const file = join(home, 'f');
  writeFileSync(file, '整理一下这个仓库的 README');
  const dispatch = (seat: string, flag = '') => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'old-task-id', tool_name: 'Bash',
    tool_use_id: `legacy-${++serial}`, tool_input: { command: `aiw ${seat} . 30 ${file} ${flag}` } } }, new AbortController().signal);
  assert.deepEqual(await dispatch('codex'), { decision: 'allow' });
  assert.deepEqual(await dispatch('qoder', '--ro'), { decision: 'allow' });
  assert.deepEqual(await dispatch('doubao', '--text'), { decision: 'allow' });
  assert.equal((await dispatch('free', '--text')).decision, 'deny');
  store.replaceSeatRoles({ write: [], review: [], draft: ['free'] });
  assert.deepEqual(await dispatch('free', '--text'), { decision: 'allow' });
  assert.equal((await dispatch('codex')).decision, 'deny');
  assert.equal((await dispatch('qoder', '--ro')).decision, 'deny');
  assert.equal((await dispatch('doubao', '--text')).decision, 'deny');
  store.db.prepare('UPDATE agent_tasks SET allow = ? WHERE id = ?').run(JSON.stringify({ write: null, review: null, draft: null }), task.id);
  assert.equal((await dispatch('free', '--text')).decision, 'deny');
});

test('old task database migrates idempotently, with nullable seat and allow', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-seat-migrate-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, 'heya.db'), db = new DatabaseSync(path);
  db.exec(`CREATE TABLE agent_tasks (id INTEGER PRIMARY KEY, title TEXT, cwd TEXT, kind TEXT, model TEXT, effort TEXT, outlet TEXT, status TEXT, turns INTEGER, createdAt INTEGER, updatedAt INTEGER, closedAt INTEGER);
    INSERT INTO agent_tasks VALUES (1,'old','/tmp','claude',NULL,NULL,'owner','idle',1,1,1,NULL)`);
  db.close();
  for (let i = 0; i < 2; i++) {
    const store = new Store(path);
    try { assert.equal(store.agentTask(1)!.seat, null); assert.equal(store.agentTask(1)!.allow, null); assert.deepEqual(store.seatRoles(roles), roles); }
    finally { store.close(); }
  }
});

test('seat roles notice attachment requires a queued request and commits with its acknowledgement', t => {
  const f = noticeFixture(t);
  f.change();
  assert.equal(f.store.attachSeatRolesNotice('missing', f.session, '通知'), false);
  assert.deepEqual(f.store.pendingSeatRolesNotice(f.session), { write: [tr('codex', 'rw'), tr('qoder', 'rw')], review: [tr('qoder', 'ro')], draft: [] });
  f.enqueue('busy', '在途');
  f.store.transitionAgentRequests(['busy'], 'sending', { batchId: 'busy', sessionRow: f.session.id }, 1010);
  assert.equal(f.store.attachSeatRolesNotice('busy', f.session, '通知'), false);
  assert.equal(f.store.agentRequest('busy')!.content, '在途');
  assert.deepEqual(f.store.pendingSeatRolesNotice(f.session), { write: [tr('codex', 'rw'), tr('qoder', 'rw')], review: [tr('qoder', 'ro')], draft: [] });
  f.enqueue('queued', '原正文');
  assert.throws(() => f.store.transaction(() => {
    assert.equal(f.store.attachSeatRolesNotice('queued', f.session, '通知'), true);
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(f.store.agentRequest('queued')!.content, '原正文');
  assert.deepEqual(f.store.pendingSeatRolesNotice(f.session), { write: [tr('codex', 'rw'), tr('qoder', 'rw')], review: [tr('qoder', 'ro')], draft: [] });
  assert.equal(f.store.attachSeatRolesNotice('queued', f.session, '通知'), true);
  assert.equal(f.store.agentRequest('queued')!.content, '通知\n\n原正文');
  assert.equal(f.store.pendingSeatRolesNotice(f.session), undefined);
  assert.equal(f.store.attachSeatRolesNotice('queued', f.session, '重复通知'), false);
  assert.equal(f.store.agentRequest('queued')!.content, '通知\n\n原正文');
});

test('local task prepares selected model before start and failures report to main', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-local-seat-'));
  const store = new Store(join(home, 'heya.db'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const localSeats: SeatTable = { local: { ...seats.free!, model: 'configured', endpoint: { sshHost: 'fake', localPort: 12345, remotePort: 12346 } } };
  const task = store.createAgentTask({ seat: 'local', allow: '{}', title: 'local', cwd: home, kind: 'claude', model: 'override', effort: 'low', outlet: 'owner' }, () => 'do it', 1000);
  writeFileSync(join(home, 'settings.json'), '{}');
  let ok = true;
  const order: string[] = [];
  const manager = new AgentSessionManager({ home, store, seats: localSeats, repoRoot: home, approvalTtlMs: 1000,
    config: { kind: 'claude', herdrSession: 'fake', runtime: 'hc', hcBin: 'fake', guard: { rules: [] }, rotate: { contextRatio: 0.6, windowTokens: 10000, idleHours: 1 }, transcripts: { keepDays: 365, maxMiB: 1024 } },
    userSettingsPath: join(home, 'settings.json'), context: () => ({}), now: () => 1000, log() {}, ingest() {}, notice() {},
    task: logical => store.agentTask(Number(logical.slice(5))),
    endpoints: { async prepare(seat) { order.push(`prepare:${seat.model}`); return ok ? { ok: true } : { ok: false, reason: 'fake failure' }; } },
    herdr: { async getAgent() { return undefined; }, async readAgent() { return ''; }, async paneTerminal() { return undefined; }, async closeWorkspace() {},
      async createWorkspace() { order.push('workspace'); return { paneId: 'pane', workspaceId: 'ws', terminalId: 'terminal' }; },
      async startClaude(options) {
        order.push('start'); assert.equal(options.model, 'override'); assert.equal(options.effort, 'low');
        const settings = JSON.parse(readFileSync(options.settingsPath, 'utf8'));
        assert.equal(settings.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:12345');
        assert.equal(settings.env.CLAUDE_CODE_SUBAGENT_MODEL, 'override');
        return { status: 'ready', agent: { pane_id: 'pane', agent_status: 'idle' } };
      } },
  });
  assert.equal((await manager.ensure(`task:${task.id}`)).state, 'starting');
  assert.deepEqual(order, ['prepare:override', 'workspace', 'start']);
  assert.equal(store.currentAgentSession(`task:${task.id}`)!.seat, 'local');
  ok = false;
  const failed = store.createAgentTask({ seat: 'local', title: 'failure', cwd: home, kind: 'claude', model: 'override', effort: null, outlet: 'owner' }, () => 'fail', 1000);
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1000, log() {}, sessions: manager,
    herdr: { async getAgent() { return undefined; }, async prompt() {}, async sendKeys() {} } });
  await router.pump();
  // A local model that fails to prepare leaves the task open for the owner to retry.
  assert.equal(store.agentTask(failed.id)!.status, 'idle');
  assert.equal(store.agentRequest(`task:${failed.id}:1`)?.status, 'uncertain');
  assert.ok(store.taskTimelineRequests(failed.id).some(row => row.logical === 'main' && row.content.includes('任务的本地模型准备失败')));
});


test('Windows lead and task guidance dispatches with aiw in the foreground, without hands-off mode', () => {
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const { personaText } = await import(${JSON.stringify(new URL('../src/agent/persona.ts', import.meta.url).href)});
    const { taskRules } = await import(${JSON.stringify(new URL('../src/agent/task-rules.ts', import.meta.url).href)});
    console.log(JSON.stringify({ main: personaText('.', undefined, {}), work: taskRules('work', 'heya'), dispatch: taskRules('dispatch', 'heya') }));
  `], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const { main, work, dispatch } = JSON.parse(child.stdout) as Record<string, string>;
  assert.match(main!, /heya task start/);
  for (const prompt of [main!, work!]) assert.match(prompt, /Windows 上 aiw 只在前台派单：不用 --background、--deliver、--verify/);
  assert.match(work!, /派单用 aiw <座位> <目录> <超时秒> <说明文件>/);
  assert.doesNotMatch(work!, /主导不动手/);
  assert.equal(dispatch, 'Windows 暂不支持主导不动手模式。');
  for (const prompt of [main!, work!, dispatch!]) assert.doesNotMatch(prompt, /Windows 暂不支持 aiw 派单/);
});

test('task send instruction hash and autonomous-send contract', () => {
  const heya = new URL('../bin/heya', import.meta.url).pathname;
  assert.match(taskPrompt(1, 'x'), /heya task rules <主题>.*send/);
  const line = taskRules('send', heya)!;
  assert.equal(createHash('sha256').update(line.replaceAll(heya, '/heya')).digest('hex'),
    '30e43da0e279d2853a235a5acbe6e7cd8055b6e0d59fb96d0739efa63909fb01');
  assert.match(line, /写清来由、要那边做什么和怎么验收/);
  assert.match(line, /这条适用于任何轮次/);
  assert.match(line, /用户没发话也可以.*一小时最多 6 条/);
  assert.match(line, /已经关了.*「要你定：」建议另开/);
});

test('an explicitly configured reviewer on the existing owner-style catalog suppresses the suggestion', t => {
  const { store, home } = catalogStore(t);
  const config = readConfig(home);
  config.agents!.codex.accounts.codex.models[0].maker = 'openai';
  config.agents!.pi.accounts.qoder.models[0].maker = 'example-reviewer';
  assert.ok(!Object.hasOwn(activePage(store, config), 'checkSuggestion'));
  store.prepare('UPDATE agent_choice SET value=? WHERE key=?')
    .run(JSON.stringify({ primary: { kind: 'self' }, backups: [] }), 'lane:check');
  assert.deepEqual(activePage(store, config).checkSuggestion?.pick, pcQoder);
});
