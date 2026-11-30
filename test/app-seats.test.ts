import { emptyAiwConfig, registeredAiwConfig } from './aiw-fixture.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { taskData } from '../src/agent/tasks.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import type { SeatTable } from '../src/config/index.ts';
import { CLAUDE_MODELS, withSeatModels } from '../src/seats/models.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { prepareCatalog } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { registerRoster } from '../src/team/context.ts';
import { taskRules } from '../src/agent/task-rules.ts';

const seats: SeatTable = {
  paid: { adapter: 'claude', label: '付费', model: 'base', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  free: { adapter: 'aiw', label: '免费', private: false, cost: 'free', canMain: false, canLead: false },
  codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true },
  local: { adapter: 'claude', label: '本地', model: 'local-model', private: true, cost: 'paid', canMain: true, canLead: true,
    endpoint: { sshHost: 'private-host', remotePort: 11434, localPort: 11435 } },
};
function fixture(t: TestContext, options: Partial<AppChannelOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-seats-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  let now = 1_000_000, pokes = 0;
  const roles = { write: ['paid'], review: ['free'], draft: [] };
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, mainSeat: 'paid', seatRoles: roles,
    taskData: () => taskData(store.agentTasksSince(0)),
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke: () => { pokes++; } }, ...options });
  const key = deviceKey(), device = 's'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (method: string, pathname: string, body?: unknown, signed = true) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result!: { status: number; body: any };
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signed ? signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) : {} }, response, new AbortController().signal);
    return result;
  };
  return { channel, home, store, call, roles, now: () => now, advance: (ms: number) => { now += ms; }, pokes: () => pokes };
}

test('seats: explicit public shape, defaults, main row overrides and empty configuration', async t => {
  const f = fixture(t);
  const expected = Object.entries(seats).map(([name, seat]) => ({ name, label: seat.label, adapter: seat.adapter,
    model: seat.model ?? null, effort: seat.effort ?? null, cost: seat.cost, private: seat.private,
    canMain: seat.canMain, canLead: seat.canLead, local: !!seat.endpoint, hereOnly: true }));
  assert.deepEqual(await f.call('GET', '/api/seats'), { status: 200, body: { seats: expected,
    main: { seat: 'paid', label: '付费', model: 'base', effort: 'high' }, roles: f.roles, models: withSeatModels({ claude: CLAUDE_MODELS, codex: [] }, seats) } });
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', seat: 'paid', model: 'override', effort: 'low', cwd: f.home,
    agentName: 'main', tokenHash: 'a'.repeat(64) }, f.now());
  assert.equal(f.store.currentAgentSession('main')!.id, session.id);
  const result = await f.call('GET', '/api/seats');
  assert.deepEqual(result.body.main, { seat: 'paid', label: '付费', model: 'override', effort: 'low' });
  assert.doesNotMatch(JSON.stringify(result), /private-host|11434|11435|endpoint/);
  // A /seat change ends the session; until the next one starts, main is the seat it hands on.
  f.store.setAgentSessionOptions(session.id, { pendingSeat: 'codex' });
  f.store.setAgentSessionStatus(session.id, 'ended', f.now());
  assert.deepEqual((await f.call('GET', '/api/seats')).body.main, { seat: 'codex', label: 'Codex', model: null, effort: null });
  const empty = fixture(t, { seats: undefined });
  assert.deepEqual(await empty.call('GET', '/api/seats'), { status: 200, body: { seats: [], main: null, roles: { write: [], review: [], draft: [] } } });
});

test('local status: one concurrent lookup, 60 second cache, expiry and safe unreachable fallback', async t => {
  let calls = 0, release!: (result: { state: 'loaded' }) => void;
  const f = fixture(t, { localStatus: async seat => {
    calls++; assert.equal(seat, seats.local);
    if (calls === 1) return new Promise(resolve => { release = resolve; });
    throw new Error('private-host:11434 fake-status-secret');
  } });
  const first = f.call('GET', '/api/seats/local-status'), second = f.call('GET', '/api/seats/local-status');
  assert.equal(calls, 1); release({ state: 'loaded' });
  const expected = { status: 200, body: { seats: [{ name: 'local', state: 'loaded' }] } };
  assert.deepEqual(await first, expected); assert.deepEqual(await second, expected);
  f.advance(59_999); assert.deepEqual(await f.call('GET', '/api/seats/local-status'), expected); assert.equal(calls, 1);
  f.advance(1); const failed = await f.call('GET', '/api/seats/local-status');
  assert.deepEqual(failed, { status: 200, body: { seats: [{ name: 'local', state: 'unreachable' }] } });
  assert.equal(calls, 2); assert.doesNotMatch(JSON.stringify(failed), /private-host|11434|fake-status-secret/);
});

// The catalog's lanes: the App replaces them through the same route; the hook reads them at once.
const pPaid = { agent: 'claude-code', account: 'paid', model: 'base' } as Pick;
const pFree = { agent: 'pi', account: 'free', model: 'model-one' } as Pick;
const pCodex = { agent: 'codex', account: 'codex', model: 'model-a' } as Pick;
const pLocal = { agent: 'claude-code', account: 'local', model: 'local-model' } as Pick;
const rolesCatalog: Catalog = {
  'claude-code': { label: 'Claude', runner: 'claude', template: 'claude-code', accounts: {
    paid: { label: '付费', cost: 'subscription', private: true, models: [{ id: 'base', label: 'Base' }] },
    local: { label: '本地', cost: 'subscription', private: true, endpoint: { sshHost: 'private-host', remotePort: 11434, localPort: 11435 },
      models: [{ id: 'local-model', label: 'Local' }] } } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: { free: { label: '免费', cost: 'free', private: false, models: [{ id: 'model-one', label: 'One' }] } } },
  codex: { label: 'Codex', runner: 'codex', template: 'codex', accounts: { codex: { label: 'Codex', cost: 'subscription', private: true,
    models: [{ id: 'model-a', label: 'Model A' }] } } },
};
function catalogRolesFixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-app-seats-cat-'))), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const prepared = prepareCatalog(home, { catalog: rolesCatalog, main: pPaid,
    aliases: { paid: pPaid, free: pFree, codex: pCodex, local: pLocal },
    lanes: { change: { primary: { kind: 'pick', pick: pPaid }, backups: [] },
      check: { primary: { kind: 'pick', pick: pFree }, backups: [] },
      research: { primary: { kind: 'self' }, backups: [] } },
    tools: { version: 1, capabilities: ['tool-templates-v1'], tools: {
      'claude-code': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
      pi: { kind: 'cli', argv_rw: ['write'], argv_ro: ['read'] },
      codex: { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
    } } });
  const store = prepared.store, token = 'b'.repeat(64), roles = { write: ['paid'], review: ['free'], draft: [] };
  let now = 1_000_000;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, mainSeat: 'paid', seatRoles: roles,
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke() {} } });
  const key = deviceKey(), device = 's'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result;
  };
  t.after(() => { channel.stop(); store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) }, now);
  const hook = new AgentHookServer({ aiwConfig: prepared.aiwConfig, store, seats, seatRoles: roles, guard: buildGuard({}, [], 1000, { seats: true }), ownerUserId: 'owner',
    now: () => now, log: () => {}, destination: () => 'app' });
  const check = (name: string, flag = '') => hook.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'main', tool_name: 'Bash', cwd: home,
    tool_use_id: `use-${name}`, tool_input: { command: `aiw ${name} . 900 prompt.md ${flag}` } } }, new AbortController().signal);
  return { store, call, check, token, roles };
}

test('roles: validate replacement and guard immediately reads new lists for all adapters', async t => {
  const f = catalogRolesFixture(t);
  writeFileSync(join(process.env.HEYA_HOME!, 'prompt.md'), '整理一下 README');
  assert.equal((await f.check('paid')).decision, 'allow');
  assert.equal((await f.check('codex')).decision, 'deny');
  for (const roles of [{ ...f.roles, write: ['unknown'] }, { ...f.roles, write: ['paid', 'paid'] },
    { ...f.roles, write: Array(11).fill('paid') }, { write: [], review: [] }, { ...f.roles, extra: [] }])
    assert.deepEqual(await f.call('PUT', '/api/seats/roles', { roles }), { status: 400, body: { error: 'invalid' } });
  const roles = { write: ['codex', 'free'], review: ['local'], draft: [] };
  assert.deepEqual(await f.call('PUT', '/api/seats/roles', { roles }), { status: 200, body: { roles } });
  // The lanes are projected back as the generated rows the hook and tasks dispatch by.
  assert.deepEqual((await f.call('GET', '/api/seats')).body.roles,
    { write: [transportName(pCodex, 'rw'), transportName(pFree, 'rw')], review: [transportName(pLocal, 'ro')], draft: [] });
  assert.equal((await f.check('paid')).decision, 'deny'); assert.equal((await f.check('codex')).decision, 'allow');
  assert.equal((await f.check('free')).decision, 'allow');
  assert.equal((await f.check('local', '--ro')).decision, 'allow'); assert.equal((await f.check('local')).decision, 'deny');
});

test('PUT /api/seats/model: the body and each refusal map to their own codes', async t => {
  const custom: SeatTable = { ...seats,
    relay: { adapter: 'aiw', label: '中继', model: 'rx', models: [{ id: 'rx', label: 'RX', efforts: ['high'] }], private: true, cost: 'paid', canMain: false, canLead: false },
    synced: { adapter: 'claude', label: '同步', model: 'sx', models: [{ id: 'sx', label: 'SX', efforts: ['high'] }], modelSyncCommand: ['/bin/false'],
      private: true, cost: 'paid', canMain: true, canLead: true } };
  const f = fixture(t, { seats: custom }), ok = { name: 'paid', model: 'base', effort: 'high' };
  for (const [body, error] of [
    [{ ...ok, extra: 1 }, 'invalid'], [{ name: 'paid', model: 3, effort: 'high' }, 'invalid'],
    [{ ...ok, name: 'missing' }, 'seat'], [{ name: 'free', model: 'base', effort: 'high' }, 'seat-model'],
    [{ ...ok, model: 'nope' }, 'model'], [{ ...ok, effort: 'bogus' }, 'effort'],
    [{ ...ok, effort: '' }, 'effort'],
  ] as const) {
    const result = await f.call('PUT', '/api/seats/model', body);
    assert.equal(result.status, 400, error); assert.equal(result.body.error, error);
  }
  assert.deepEqual(await f.call('PUT', '/api/seats/model', { name: 'relay', model: 'rx', effort: 'high' }), { status: 503, body: { error: 'aiw-config' } });
  assert.deepEqual(await f.call('PUT', '/api/seats/model', { name: 'synced', model: 'sx', effort: 'high' }), { status: 503, body: { error: 'model-sync' } });
});

test('a second model save for the same seat is refused while the first is waiting', async () => {
  const { setSeatModel } = await import('../src/seats/models.ts');
  let release!: () => void;
  const deps = { seats: { s: { adapter: 'claude', label: 'S', model: 'sx', models: [{ id: 'sx', label: 'SX', efforts: ['high'] }],
      modelSyncCommand: ['/bin/true'], private: true, cost: 'paid', canMain: true, canLead: true } } as SeatTable,
    store: { setSeatModel() {} } as never, catalog: { claude: [], codex: [] }, now: 1, by: 'app' as const,
    sync: () => new Promise<void>(resolve => { release = resolve; }) };
  const first = setSeatModel('s', 'sx', 'high', deps);
  await assert.rejects(() => setSeatModel('s', 'sx', 'high', deps), (error: Error & { code?: string }) => error.code === 'seat-busy');
  release();
  assert.deepEqual(await first, { model: 'sx', effort: 'high', aiw: true });
});

test('replaceSeatRoles without an initialized catalog records no new-order notice', async t => {
  const f = fixture(t);
  f.store.replaceSeatRoles({ write: ['paid'], review: [], draft: [] }, 5);
  assert.equal(f.store.db.prepare('SELECT rolesAt FROM seat_switch WHERE id=1').get()?.rolesAt, null);
  const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', cwd: f.home, agentName: 'main', tokenHash: hashAgentToken('t'.repeat(64)) }, 1);
  assert.equal(f.store.pendingSeatRolesNotice(session), undefined);
});

test('task start: offline main, shared parser errors, object allow, list seat and main report destination', async t => {
  const f = fixture(t);
  assert.equal(f.store.currentAgentSession('main'), undefined);
  // 任务说明里的名单按本机 aiw 座位表过滤：先登记 codex、free 两个座位，和线上从座位表来一样。
  registerRoster(f.store, { seats, aiwConfig: registeredAiwConfig(t, f.home, { codex: { kind: 'cli', adapter: 'codex' }, free: { kind: 'cli', adapter: 'opencode' } }) });
  const result = await f.call('POST', '/api/tasks', { title: '新任务', prompt: '做事', seat: 'paid', allow: { write: 'codex', review: 'free', draft: null } });
  assert.equal(result.status, 200); const id = result.body.id;
  const task = f.store.agentTask(id)!;
  assert.equal(task.seat, 'paid'); assert.equal(task.outlet, 'app'); assert.equal(task.model, 'base'); assert.equal(f.pokes(), 1);
  assert.deepEqual(JSON.parse(task.allow!), { write: 'codex', review: 'free', draft: null });
  assert.match(f.store.queuedAgentRequests(`task:${id}`)[0].content, /开任务时用户选的派单：写代码 codex；评审 free；起草 不用。/);
  assert.equal((await f.call('GET', '/api/tasks')).body.tasks[0].seat, 'paid');
  f.store.reportAgentTask('report', [], id, '任务回报', 'answered', f.now());
  assert.equal(f.store.taskTimelineRequests(id).find(request => request.logical === 'main')!.content, '任务回报');
  for (const [fields, error] of [[{ seat: 'missing' }, 'seat'], [{ seat: 'free' }, 'seat-lead'],
    [{ seat: 'paid', kind: 'claude' }, 'seat-kind-conflict'], [{ effort: 'bogus' }, 'effort'], [{ title: '' }, 'title'],
    [{ kind: 'codex', model: 'claude-opus-5-5' }, 'model-kind'],
    [{ allow: { write: 'missing' } }, 'allow'], [{ allow: 'write=paid' }, 'allow']] as const)
    assert.deepEqual(await f.call('POST', '/api/tasks', { title: '标题', prompt: '说明', ...fields }), { status: 400, body: { error } });
  for (const [method, path] of [['GET', '/api/seats'], ['GET', '/api/seats/local-status'], ['PUT', '/api/seats/roles'], ['POST', '/api/tasks']])
    assert.equal((await f.call(method, path, {}, false)).status, 401);
});

test('task start: with dispatch off (aiw off), Default gives the task no seats; a chosen seat still goes through', async t => {
  const state = mkdtempSync(join(tmpdir(), 'heya-app-dispatch-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const f = fixture(t, { aiwState: state });
  writeFileSync(join(state, 'dispatch.json'), JSON.stringify({ off: true, until: null, since: 1, host: 'h' }));
  const plain = await f.call('POST', '/api/tasks', { title: '新任务', prompt: '做事', seat: 'paid' });
  assert.deepEqual(JSON.parse(f.store.agentTask(plain.body.id)!.allow!), { write: null, review: null, draft: null });
  const chosen = await f.call('POST', '/api/tasks', { title: '新任务', prompt: '做事', seat: 'paid', allow: { write: 'codex' } });
  assert.deepEqual(JSON.parse(f.store.agentTask(chosen.body.id)!.allow!), { write: 'codex', review: null, draft: null });
  rmSync(join(state, 'dispatch.json'));
  const on = await f.call('POST', '/api/tasks', { title: '新任务', prompt: '做事', seat: 'paid' });
  assert.deepEqual(JSON.parse(f.store.agentTask(on.body.id)!.allow!), { write: 'paid', review: 'free', draft: null });
});

test('untitled task: the first line stands in, the task names itself once, and the App sees it', async t => {
  const f = fixture(t), token = 'c'.repeat(64);
  const hook = new AgentHookServer({ aiwConfig: emptyAiwConfig(f.home), store: f.store, seats, seatRoles: f.roles, guard: buildGuard({}, [], 1000, { seats: true }), ownerUserId: 'owner',
    now: f.now, log: () => {}, destination: () => 'app', tasks: { defaultCwd: f.home, kinds: ['claude', 'codex'], poke: () => {} } });
  const result = await f.call('POST', '/api/tasks', { prompt: '  把登录页的报错改成中文提示\n细节见设计稿' });
  assert.equal(result.status, 200); const id = result.body.id;
  assert.equal(f.store.agentTask(id)!.title, '把登录页的报错改成中文提示');
  assert.match(f.store.queuedAgentRequests(`task:${id}`)[0].content, /开工前跑一次 `\/\S+\/bin\/heya task title "<标题>"`/);
  const long = await f.call('POST', '/api/tasks', { prompt: '长'.repeat(60) });
  assert.equal(f.store.agentTask(long.body.id)!.title, `${'长'.repeat(40)}…`);
  // A title the App gives is kept, and the task is not asked to name itself.
  const titled = await f.call('POST', '/api/tasks', { title: '定好的标题', prompt: '做事' });
  assert.doesNotMatch(f.store.queuedAgentRequests(`task:${titled.body.id}`)[0].content, /heya task title/);
  assert.deepEqual(await f.call('POST', '/api/tasks', { prompt: ' ' }), { status: 400, body: { error: 'prompt' } });

  const session = (logical: string, hash: string) => {
    const row = f.store.createAgentSession({ logical, kind: 'claude', cwd: f.home, agentName: logical.replace(':', '-'), tokenHash: hash }, f.now());
    f.store.setAgentSessionStatus(row.id, 'active', f.now());
  };
  session(`task:${id}`, hashAgentToken(token));
  session(`task:${titled.body.id}`, hashAgentToken('d'.repeat(64)));
  session('main', hashAgentToken('e'.repeat(64)));
  const name = (title: unknown, as = token) => hook.handle({ v: 1, op: 'task', token: as, payload: { action: 'title', title } }, new AbortController().signal);
  assert.deepEqual(await name('登录页\n报错'), { ok: false, error: 'title' });
  assert.deepEqual(await name('登录页报错改中文', 'e'.repeat(64)), { ok: false, error: 'not-task' });
  assert.deepEqual(await name('改个名', 'd'.repeat(64)), { ok: false, error: 'named' });
  assert.deepEqual(await name(' 登录页报错改中文 '), { ok: true, id });
  assert.deepEqual(await name('再改一次'), { ok: false, error: 'named' });
  const listed = (await f.call('GET', '/api/tasks')).body.tasks.find((task: { id: number }) => task.id === id);
  assert.equal(listed.title, '登录页报错改中文');
});

// a task turns on the web-publishing tool for itself; its session restarts with it before a follow-up.
test('heya task web: once, from the task itself; the session restarts before a follow-up that says go on', async t => {
  const f = fixture(t), token = 'f'.repeat(64);
  let pokes = 0;
  const hook = new AgentHookServer({ aiwConfig: emptyAiwConfig(f.home), store: f.store, seats, seatRoles: f.roles, guard: buildGuard({}, [], 1000, { seats: true }), ownerUserId: 'owner',
    now: f.now, log: () => {}, destination: () => 'app', tasks: { defaultCwd: f.home, kinds: ['claude', 'codex'], poke: () => { pokes++; } } });
  const { id } = (await f.call('POST', '/api/tasks', { title: '做个演示页', prompt: '做事' })).body;
  // 开场只留红线和细则索引：`heya task web` 的用法在细则 web 主题里，开场点到这个主题。
  assert.match(f.store.queuedAgentRequests(`task:${id}`)[0].content, /task rules <主题>`：.*web 网页/);
  assert.match(taskRules('web', '/x/bin/heya')!, /`\/x\/bin\/heya task web`/);
  const row = f.store.createAgentSession({ logical: `task:${id}`, kind: 'claude', cwd: f.home, agentName: `task-${id}`, tokenHash: hashAgentToken(token) }, f.now());
  f.store.setAgentSessionStatus(row.id, 'active', f.now());
  f.store.createAgentSession({ logical: 'main', kind: 'claude', cwd: f.home, agentName: 'main', tokenHash: hashAgentToken('9'.repeat(64)) }, f.now());
  const web = (as = token) => hook.handle({ v: 1, op: 'task', token: as, payload: { action: 'web' } }, new AbortController().signal);
  assert.deepEqual(await web('9'.repeat(64)), { ok: false, error: 'not-task' });
  const before = f.store.queuedAgentRequests(`task:${id}`).length;
  assert.equal(f.store.agentTask(id)!.web ?? null, null);
  assert.deepEqual(await web(), { ok: true, id });
  assert.equal(f.store.agentTask(id)!.web, 1);
  assert.equal(f.store.agentSession(row.id)!.pendingAction, 'restart');
  const queued = f.store.queuedAgentRequests(`task:${id}`);
  assert.equal(queued.length, before + 1);
  assert.match(queued.at(-1)!.content, /网页发布工具（Artifact）已经打开/);
  assert.equal(pokes, 1);
  assert.deepEqual(await web(), { ok: false, error: 'web-on' });
});

test('recent task directories: full paths, last used first, only those still there, never the default', async t => {
  const f = fixture(t);
  const dir = (name: string) => { const path = join(f.home, name); mkdirSync(path); return realpathSync(path); };
  const [a, b, gone] = [dir('a'), dir('b'), dir('gone')];
  for (const cwd of [a, gone, b, undefined, a])
    assert.equal((await f.call('POST', '/api/tasks', { prompt: '做事', ...(cwd ? { cwd } : {}) })).status, 200);
  rmSync(gone, { recursive: true });
  assert.deepEqual(await f.call('GET', '/api/tasks/dirs'), { status: 200, body: { dirs: [a, b] } });
  assert.equal((await f.call('GET', '/api/tasks/dirs', undefined, false)).status, 401);
  const none = fixture(t, { taskStart: undefined });
  assert.deepEqual(await none.call('GET', '/api/tasks/dirs'), { status: 503, body: { error: 'busy' } });
});

// New task's 电脑: `computer` names this Mac or another of the account's; the menu reads GET /api/computers.
test('New task names its computer: this Mac, another by id, or why that one cannot take it', async t => {
  const asked: string[] = [];
  const f = fixture(t, {
    taskStart: { defaultCwd: '/tmp', kinds: ['claude'], heyaHome: '/tmp', destination: () => 'app', poke: () => {},
      pin: (_input, device) => { asked.push(device); return device === 'd_b' ? { name: 'mac-b' } : { error: 'computer-full' }; } },
    computers: { routes: { matches: () => false } as never, list: () => [{ id: 'd_b', name: 'mac-b', mode: 'peer' }], name: () => 'mac-a' } });
  const there = await f.call('POST', '/api/tasks', { prompt: '调研一下', computer: 'd_b' });
  assert.equal(there.status, 200);
  assert.equal(f.store.agentTask(there.body.id)!.machine, 'peer:d_b');
  assert.deepEqual(await f.call('POST', '/api/tasks', { prompt: '调研一下', computer: 'd_c' }), { status: 400, body: { error: 'computer-full' } });
  const here = await f.call('POST', '/api/tasks', { prompt: '调研一下', computer: 'local' });
  assert.equal(f.store.agentTask(here.body.id)!.machine, null);
  assert.deepEqual(asked, ['d_b', 'd_c']);
  for (const computer of [7, '', 'a b', '../x']) assert.deepEqual(await f.call('POST', '/api/tasks', { prompt: 'x', computer }), { status: 400, body: { error: 'computer' } });
  assert.deepEqual((await f.call('GET', '/api/computers')).body, { computers: [{ id: 'd_b', name: 'mac-b', mode: 'peer' }], self: { name: 'mac-a' } });
});

// Legacy compatibility field derives from cells, not from account/tunnel names.
test('seats: unresolved legacy identities have no cross-computer cell', async t => {
  const base = { adapter: 'codex', label: 'x', private: true, cost: 'paid', canMain: true, canLead: true } as const;
  const f = fixture(t, { seats: { ...seats, sub: { ...base, account: 'chatgpt' } as never } });
  const body = (await f.call('GET', '/api/seats')).body;
  assert.ok(body.seats.every((s: { hereOnly: boolean }) => s.hereOnly));
});

test('H: legacy seats endpoint refreshes local sign-in before deriving cells', async t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/fake/in', outbox: '/fake/out', failSends: 0 }, outbox: { retryBaseMs: 1000 },
    agents: { claude: { label: 'Claude', runner: 'claude', accounts: { own: { label: 'Own', private: true, cost: 'subscription', models: [{ id: 'claude-opus-5-5', label: 'Opus' }] } } } } }));
  let ready = false, probes = 0;
  f.channel.options.taskStart!.modelAgents = async () => { probes++; return [{ kind: 'claude', ready }]; };
  const { appModelFacts } = await import('../src/channels/app/task-options-routes.ts');
  assert.equal((await f.call('GET', '/api/seats')).status, 200);
  assert.equal(probes, 1); assert.equal(appModelFacts(f.channel).self.offers.length, 0);
  ready = true; await f.call('GET', '/api/seats');
  assert.equal(probes, 2); assert.equal(appModelFacts(f.channel).self.offers.length, 1);
});
