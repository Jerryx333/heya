import { configurePersonal } from '../src/agent/personal.ts';
import { emptyAiwConfig } from './aiw-fixture.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDispatch } from '../src/seats/dispatch.ts';
import { withoutMarker } from './delivery-fixtures.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { startTask } from '../src/agent/tasks.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import type { SeatRoles, SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { taskRules } from '../src/agent/task-rules.ts';

const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
  doubao: { adapter: 'aiw', label: '豆包', private: false, cost: 'free', canMain: false, canLead: false },
};
const roles: SeatRoles = { write: ['codex', 'qoder'], review: ['qoder', 'doubao'], draft: ['doubao'] };

function temp(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('readDispatch reads aiw off the way dispatch.py does; anything odd counts as on', t => {
  const dir = temp(t, 'heya-dispatch-read-'), now = 1_000_000_000_000, file = join(dir, 'dispatch.json');
  const write = (text: string) => writeFileSync(file, text);
  assert.deepEqual(readDispatch(undefined, now), { off: false, until: null });
  assert.deepEqual(readDispatch(dir, now), { off: false, until: null });
  write(JSON.stringify({ off: true, until: now / 1000 + 60, since: now / 1000, host: 'h' }));
  assert.deepEqual(readDispatch(dir, now), { off: true, until: now + 60_000 });
  write(JSON.stringify({ off: true, until: null }));
  assert.deepEqual(readDispatch(dir, now), { off: true, until: null });
  for (const text of [JSON.stringify({ off: true, until: now / 1000 }), JSON.stringify({ off: true }), JSON.stringify({ off: true, until: '1' }),
    JSON.stringify({ off: 1, until: null }), JSON.stringify([true]), '{', JSON.stringify({ off: true, until: null, pad: 'x'.repeat(4096) })])
  { write(text); assert.deepEqual(readDispatch(dir, now), { off: false, until: null }, text.slice(0, 40)); }
  rmSync(file); mkdirSync(file);
  assert.deepEqual(readDispatch(dir, now), { off: false, until: null });
});

test('dispatch off: a new task gets no seats unless --allow names some; heya task allow still opens one', async t => {
  const home = temp(t, 'heya-dispatch-task-'), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const token = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  let off = true;
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, dispatchOff: () => off, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} } });
  const task = (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal);
  const start = (payload: Record<string, unknown>) => task({ action: 'start', title: 'T', prompt: 'P', seat: 'claude-opus', ...payload });
  assert.deepEqual(await start({}), { ok: true, id: 1 });
  assert.deepEqual(JSON.parse(store.agentTask(1)!.allow!), { write: null, review: null, draft: null });
  // 名单栏空时写明自己做、自查。
  assert.match(store.queuedAgentRequests('task:1')[0]!.content, /这一单可以派给：写代码 本机无可派座位，自己做；评审 本机无可用评审座位：按清单自查，回报写明缺独立评审；起草 不用。/);
  assert.deepEqual(await start({ allow: 'write=codex' }), { ok: true, id: 2 });
  assert.deepEqual(JSON.parse(store.agentTask(2)!.allow!), { write: 'codex', review: null, draft: null });
  // Opening one up mid-way, while dispatch is still off.
  assert.deepEqual(await task({ action: 'allow', id: 1, allow: 'review=qoder' }), { ok: true, id: 1, allow: { write: null, review: 'qoder', draft: null } });
  off = false;
  assert.deepEqual(await start({}), { ok: true, id: 3 });
  assert.deepEqual(JSON.parse(store.agentTask(3)!.allow!), { write: 'codex+qoder', review: 'qoder+doubao', draft: 'doubao' });
});

test('a main session hears once that dispatch went off, and again when it comes back on', async t => {
  const home = temp(t, 'heya-dispatch-notice-'), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  let clock = 1000;
  const begin = () => {
    const session = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: `main-${clock}`, tokenHash: hashAgentToken(`fake-dispatch-${clock}`) }, clock);
    store.setAgentSessionStatus(session.id, 'active', clock);
    return session;
  };
  const first = begin();
  const prompts: string[] = [];
  let dispatch: { off: boolean; until: number | null } = { off: true, until: 45_000_000 };
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => clock, log() {}, seats, seatRoles: roles, timezone: 'UTC', dispatchState: () => dispatch,
    sessions: { async ensure(logical = 'main') { const current = store.currentAgentSession(logical)!; return { state: 'ready', session: current, agentName: current.agentName }; } },
    herdr: { async getAgent() { return { pane_id: 'pane', agent_status: 'idle' }; }, async prompt(_logical, text) { prompts.push(text); } } });
  const ask = async (id: string) => {
    store.enqueueAgentRequest({ requestId: id, content: id, logical: 'main', destination: 'owner', replyTo: id }, ++clock);
    await router.pump();
    store.transitionAgentRequests([id], 'sent', undefined, ++clock); store.transitionAgentRequests([id], 'answered', undefined, ++clock);
    return prompts.at(-1);
  };
  const offLine = '[heya 设置] 用户关了派单（至 12:30）：自己做，不要主动派单；用户点名派给某个座位时照做。新开的任务默认不派单，要让哪个任务派单，开任务时用 --allow 写上座位，正在跑的用 heya task allow。';
  // What the session is typed is the batch's words plus heya's transport line and marker;
  // the owner sees the words, which is what these assertions compare.
  assert.equal(withoutMarker((await ask('one'))!), `${offLine}\n\none`);
  assert.equal(withoutMarker((await ask('two'))!), 'two');
  dispatch = { off: true, until: null };
  assert.equal(withoutMarker((await ask('three'))!), '[heya 设置] 用户关了派单（直到用户打开）：自己做，不要主动派单；用户点名派给某个座位时照做。新开的任务默认不派单，要让哪个任务派单，开任务时用 --allow 写上座位，正在跑的用 heya task allow。\n\nthree');
  dispatch = { off: false, until: null };
  assert.equal(withoutMarker((await ask('four'))!), '[heya 设置] 用户打开了派单：照派单顺序点名座位，新开的任务也照派单顺序放行。\n\nfour');
  assert.equal(withoutMarker((await ask('five'))!), 'five');
  // A new session starts out taking dispatch as on; off until tomorrow shows the date.
  store.setAgentSessionStatus(first.id, 'ended', ++clock);
  begin();
  assert.equal(withoutMarker((await ask('six'))!), 'six');
  dispatch = { off: true, until: 86_400_000 + 60_000 };
  assert.match(withoutMarker((await ask('seven'))!), /^\[heya 设置\] 用户关了派单（至 1970-01-02 00:01）/);
});

test('dispatch off: a task the owner started or wrote into may go to any seat the owner names, switched-off ones aside', async t => {
  const home = temp(t, 'heya-dispatch-owner-'), previous = process.env.HEYA_HOME;
  const personal = join(home, 'persona'); mkdirSync(personal);
  writeFileSync(join(personal, 'task.md'), '## owner-seats\n这只是开任务时的默认，不是限制：老板点名时照做，不要写 `heya task allow`。\n');
  configurePersonal({ callName: '老板', personal }, home);
  t.after(() => configurePersonal());
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const deps = { store, defaultCwd: home, kinds: ['claude', 'codex'], seats, seatRoles: roles, destination: () => 'owner', now: () => 1000, poke() {}, dispatchOff: () => true };
  assert.deepEqual(await startTask({ prompt: 'P' }, { ...deps, untitled: true, byOwner: true }), { id: 1 });
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', seat: 'claude-opus' }, deps), { id: 2 });
  const prompt = store.queuedAgentRequests('task:1')[0]!.content;
  // 老板亲开：空栏不写死自己做；点名派的规矩在细则 work 里，开场列了这个主题。
  assert.match(prompt, /开任务时老板选的派单：写代码 没选，已登记未停用的座位都能点名派；评审 没选，已登记未停用的座位都能点名派；起草 不用。/);
  assert.match(prompt, /task rules <主题>`：.*work 做事/);
  assert.match(taskRules('work', '/x/bin/heya')!, /老板亲开或在普通任务发过话后，已登记且未停用的座位都能点名派，无需因名单外再请求批准/);
  assert.doesNotMatch(store.queuedAgentRequests('task:2')[0]!.content, /老板自己开的单/);
  let disabled = new Set<string>();
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, dispatchOff: () => true, disabledSeats: () => disabled, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} } });
  const tokens = [1, 2].map(id => {
    const token = generateAgentToken(), session = store.createAgentSession({ logical: `task:${id}`, kind: 'claude', cwd: home, agentName: `task-${id}`, tokenHash: hashAgentToken(token) });
    store.updateAgentSessionIds(session.id, { sessionId: `task-${id}` });
    return token;
  });
  writeFileSync(join(home, 'f'), '画个 logo');
  let serial = 0;
  const bash = (id: number, seat: string) => server.handle({ v: 1, op: 'pretool', token: tokens[id - 1], payload: { session_id: `task-${id}`, tool_name: 'Bash',
    tool_use_id: `call-${++serial}`, tool_input: { command: `aiw ${seat} ${home} 30 ${join(home, 'f')}` } } }, new AbortController().signal);
  for (const seat of ['codex', 'qoder', 'doubao']) assert.deepEqual(await bash(1, seat), { decision: 'allow' }, seat);
  assert.deepEqual(await bash(1, 'claude-opus'), { decision: 'allow' }, 'registered seats outside default role lists are allowed');
  assert.equal((await bash(2, 'doubao')).decision, 'deny');
  // The owner writing into heya's task opens it the same way.
  assert.ok(store.sendAgentTask(2, '派给豆包', 1001, { requestId: 'owner-1', text: '派给豆包' }));
  assert.deepEqual(await bash(2, 'doubao'), { decision: 'allow' });
  disabled = new Set(['doubao']);
  assert.ok(JSON.stringify(await bash(1, 'doubao')).includes('doubao 已被老板停用'));
});
