import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { computerTaskAction } from '../src/daemon/computer-task-action.ts';
import { startComputers } from '../src/computers/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { appCodeHash } from '../src/store/index.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { ComputerRoutes } from '../src/computers/routes.ts';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { changeHabits, readHabits } from '../src/agent/habits.ts';
import { setPause } from '../src/team/policy.ts';
import { due, enqueue, type Envelope } from '../src/computers/outbox.ts';
import { legacyPeer } from './helpers/computer-legacy-peer.ts';
import { fakeRelay } from './computers-fixtures.ts';
import { fixture, serve, statusOf, target } from './provider-sync-fixture.ts';
import { UNSUPPORTED_FEATURE } from '../src/computers/compatibility.ts';
import { PROVIDER_SYNC_FEATURE } from '../src/providers/sync.ts';

const A = 'd_' + 'a'.repeat(22), B = 'd_' + 'b'.repeat(22);
const nodes = [{ id: 'cn', api: 'https://fake.invalid', ws: 'wss://fake.invalid' }];
type Version = 'main' | 'current' | 'before-984';
type Wire = { from: string; path: string; body: { envelopes?: Envelope[] } };
type Range = { protocol: number; minProtocol: number };

async function pair(t: TestContext, aVersion: Version, bVersion: Version, aRange?: Range, bRange?: Range, duty = false) {
  const previous = process.env.HEYA_HOME, mac = process.env.HEYA_CONFIG_DIR;
  const a = fixture(t, A, ['fixture-original', 'fixture-model']), b = fixture(t, B, ['fixture-original', 'fixture-model']);
  process.env.HEYA_HOME = a.home;
  process.env.HEYA_CONFIG_DIR = join(a.home, 'fake-heya');
  mkdirSync(process.env.HEYA_CONFIG_DIR);
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    if (mac === undefined) delete process.env.HEYA_CONFIG_DIR; else process.env.HEYA_CONFIG_DIR = mac;
  });
  const requests: Wire[] = [], logs: string[] = [];
  let now = 1_000_000;
  const versionOf = new Map<string, () => Version>();
  function endpoint(local: typeof a, remote: typeof b, version: Version, initialRange?: Range) {
    const range = { ...initialRange ?? { protocol: 1, minProtocol: 1 } };
    let advertised = range;
    const id = local.device.signer.device, peer = remote.device.signer.device;
    versionOf.set(id, () => version);
    const cloud = { account: 'u_' + 'a'.repeat(22), device: id, deviceKey: local.device.der, hostKey: randomBytes(32).toString('base64'), nodes };
    writeFileSync(join(local.home, 'cloud.json'), JSON.stringify(cloud));
    writeFileSync(join(local.home, 'cloud-roster.json'), JSON.stringify({ v: 1, device: id, nodes: { cn: { at: 1, seq: 1,
      devices: [{ id: peer, kind: 'host', name: peer, key: remote.device.x963, revoked: false }] } } }));
    const guard = buildGuard({}, [], 60_000);
    writeGuard(local.home, guard);
    const main = legacyPeer('main', local.store), older = legacyPeer('before-984', local.store);
    const read = () => ({ ...statusOf(id), agents: [{ kind: 'codex', ready: true as const }],
      ...(version === 'current' ? { minProtocol: advertised.minProtocol,
        features: [...main.status.features!.filter(f => f !== 'provider-sync-v1'), UNSUPPORTED_FEATURE, PROVIDER_SYNC_FEATURE] }
        : version === 'main' ? main.status : older.status),
      protocol: advertised.protocol,
      ...(duty ? { triageDuty: { computer: A, epoch: 0, at: 0 } } : {}),
      providersRev: local.service.snapshot().providersRev });
    const statusRoutes = new ComputerRoutes({ status: read, peerKey: from => from === peer ? { key: remote.device.x963, revoked: false } : undefined });
    const legacyRoutes = new ComputerRoutes({ status: read, peerKey: from => from === peer ? { key: remote.device.x963, revoked: false } : undefined,
      handlers: { 'POST /api/computer/inbox': (from, body) => {
        const legacy = legacyPeer(version === 'main' ? 'main' : 'before-984', local.store);
        const envelopes = (body as { envelopes: Envelope[] }).envelopes;
        const result = computers.handoff.inbox(from, { envelopes: envelopes.filter(e => legacy.known.has(e.kind)) }).body as { stored: string[]; pauses: string[] };
        return { status: 200, body: { ...result, stored: [...result.stored, ...legacy.inbox(from, envelopes.filter(e => !legacy.known.has(e.kind)), now)] } };
      } } });
    const relay = fakeRelay(undefined, async (head, payload) => {
      const body = payload.length ? JSON.parse(payload.toString()) as Wire['body'] : {};
      requests.push({ from: peer, path: head.path, body });
      if (head.path === '/api/computer/status') {
        // 旧端跑的其实也是新代码。旧版 main 只认 provider-sync-v1、要对端也声明 v1 才拉；新端只声明 v4，
        // 旧端看不懂就不拉。给旧端看的状态里去掉 v4，等同它不认识这个功能名。
        const reply = await serve(statusRoutes)(head, payload);
        if (versionOf.get(peer)?.() === 'current' || reply.status !== 200) return reply;
        const status = JSON.parse(reply.body.toString()) as { features?: string[] };
        return { ...reply, body: Buffer.from(JSON.stringify({ ...status, features: status.features?.filter(f => f !== PROVIDER_SYNC_FEATURE) })) };
      }
      if (version !== 'current' && head.path === '/api/computer/inbox') return serve(legacyRoutes)(head, payload);
      return serve(computers.routes)(head, payload);
    });
    let outbound: typeof relay['dial'];
    const boot = () => startComputers({ store: local.store, home: local.home, now: () => now, log: line => logs.push(line),
      taskDir: () => local.home, kinds: ['codex'], outlet: () => 'app', poke() {}, taskAction: computerTaskAction(async (_id, _action, _cascade) => {}), switchSeat: () => ({ changed: true }), providers: local.service, ...(duty ? { triageDuty: A } : {}) },
    { dial: url => outbound(url), manual: true, protocolRange: range, sample: () => read(), borrowHome: local.home })!;
    let computers = boot();
    assert.ok(computers);
    t.after(async () => { await computers.handoff.tick(); computers.stop(); });
    return { home: local.home, service: local.service, get store() { return local.store; }, get computers() { return computers; },
      sendLegacy: async (...envelopes: Envelope[]) => {
        assert.notEqual(version, 'current');
        const known = (version === 'main' ? main : older).known;
        assert.ok(envelopes.every(e => known.has(e.kind)));
        const session = await computers.directory.session(peer);
        return session.request('POST', '/api/computer/inbox', { envelopes });
      },
      relay, connect: (dial: typeof outbound) => { outbound = dial; },
      restart: async () => { await computers.handoff.tick(); computers.stop(); local.reopen(); computers = boot(); },
      upgrade: (next: Range, local = false) => { version = 'current'; advertised = next; if (local) Object.assign(range, next); },
      setVersion: (v: Version) => { version = v; } };
  }
  const left = endpoint(a, b, aVersion, aRange), right = endpoint(b, a, bVersion, bRange);
  left.connect(right.relay.dial); right.connect(left.relay.dial);
  const discover = async () => { await left.computers.directory.refresh(); await right.computers.directory.refresh(); };
  const tick = async () => { now += 10; await left.computers.tick(); await right.computers.tick(); };
  const wire = (from: string, kind: string) => requests.filter(r => r.from === from).flatMap(r => r.body.envelopes ?? []).filter(e => e.kind === kind);
  await discover(); await tick();
  return { left, right, requests, logs, wire, discover, tick, advance: (ms: number) => { now += ms; }, now: () => now };
}

const selection = { model: { ns: 'openai', id: 'fixture-model' }, effort: null } as const;
function task(side: { store: Awaited<ReturnType<typeof pair>>['left']['store']; home: string }, now: number, machine?: string) {
  return side.store.createAgentTask({ title: '验收任务', cwd: side.home, kind: 'codex', model: null, effort: null, outlet: 'app', machine }, () => '开单', now);
}

for (const [name, leftVersion, rightVersion] of [
  ['新→旧', 'current', 'main'], ['旧→新', 'main', 'current'], ['新→新', 'current', 'current'],
] as const) test(`${name}：生产入口实际发送换模型、搬家、借能力、设置、暂停、供应商`, async t => {
  const f = await pair(t, leftVersion, rightVersion), { left, right } = f;
  const moving = task(left, f.now());
  left.store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify({ ...selection, model: { ns: 'openai', id: 'fixture-original' } }), moving.id);
  assert.equal((await left.computers.mover.move(moving.id, B, true)).ok, true);
  await f.tick();
  assert.equal(f.wire(A, 'start-exact').find(e => e.task === moving.id)?.epoch, 1);
  const hosted = right.store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=?').get(A, moving.id)?.task;
  assert.equal(typeof hosted, 'number');
  left.computers.away.select(left.store.agentTask(moving.id)!, selection);
  await f.tick();
  assert.deepEqual(f.wire(A, 'selection').map(e => e.selection), [selection]);
  assert.deepEqual(JSON.parse(right.store.agentTask(Number(hosted))!.selection!), selection);
  // Create a task in the opposite direction so the borrow request also goes from A to B.
  const borrowedTask = task(right, f.now(), 'peer:' + A);
  right.computers.away.forward(borrowedTask);
  await f.tick();
  const borrower = left.store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=?').get(B, borrowedTask.id);
  assert.ok(borrower);
  const file = join(right.home, 'borrow.txt');
  writeFileSync(file, '测试文件');
  const borrowed = await left.computers.borrow(Number(borrower.task), { capability: 'files', argv: ['read', file] });
  assert.ok(borrowed.ok);
  assert.equal(borrowed.result.encoding, 'base64');
  assert.equal(Buffer.from(borrowed.result.stdout, 'base64').toString(), '测试文件');
  assert.deepEqual(f.requests.find(r => r.from === A && r.path === '/api/computer/borrow')?.body,
    { task: borrowedTask.id, capability: 'files', argv: ['read', file] });
  changeHabits(left.home, () => '文本验收');
  setPause(left.store, 'agent:codex', true, f.now() + 1);
  await f.tick();
  assert.equal(f.wire(A, 'setting').find(e => e.key === 'habits')?.value, '文本验收');
  assert.equal(readHabits(right.home), '文本验收');
  assert.equal(f.wire(A, 'pause').find(e => e.target === 'agent:codex')?.paused, true);
  assert.ok(right.store.prepare('SELECT 1 FROM pauses WHERE target=?').get('agent:codex'));
  const key = randomBytes(32).toString('hex');
  await right.service.add(target, key, ['codex']);
  await f.discover();
  // 供应商同步是 provider-sync-v4：两端都新才交换，混合版本暂停（docs/design/provider-identity.md）。
  const both = leftVersion === 'current' && rightVersion === 'current';
  const providerPaths = ['/api/computer/providers-v4', '/api/computer/provider-key-v4'];
  if (both) for (const path of providerPaths) assert.ok(f.requests.some(r => r.from === A && r.path === path), path);
  else assert.ok(!f.requests.some(r => /^\/api\/computer\/provider/.test(r.path)), '混合版本两端都不发供应商请求');
  assert.equal(left.service.snapshot().snapshot.records.length, both ? 1 : 0);
  if (!both) {
    // 旧版 main 若真发来已签名的旧路径拉取，新端的生产路由回 404。
    const [legacy, fresh] = leftVersion === 'current' ? [right, A] : [left, B];
    const session = await legacy.computers.directory.session(fresh);
    for (const [method, path] of [['GET', '/api/computer/providers'], ['POST', '/api/computer/provider-key']] as const)
      assert.equal((await session.request(method, path, method === 'POST' ? {} : undefined)).status, 404, path);
  }
  assert.ok(!JSON.stringify({ requests: f.requests, logs: f.logs }).includes(key));
  const known = legacyPeer('main', right.store).known;
  assert.ok(f.requests.filter(r => (r.from === A ? rightVersion : leftVersion) === 'main')
    .flatMap(r => r.body.envelopes ?? []).every(e => known.has(e.kind)));
});

async function listed(side: Awaited<ReturnType<typeof pair>>['left'], now: number) {
  const key = deviceKey(), id = 't'.repeat(22), store = side.store;
  const code = appCodeHash('fixture-pairing');
  store.createAppPairing(code, now + 1000, now);
  store.claimAppPairing(code, { id, name: '验收 App', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(id, 'active');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, log() {}, computers: side.computers });
  const app = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  app.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  let output: { compatibility?: string }[] | undefined;
  const path = '/api/computers';
  try {
    await app.handle({ via: 'proxy', method: 'GET', body: Buffer.alloc(0), path, pathname: path, query: new URLSearchParams(),
      headers: signedHeaders(key, 'GET', path, { device: id, timestamp: now, body: '' }) },
    { json: (status: number, body: { computers: typeof output }) => { assert.equal(status, 200); output = body.computers; },
      error: (status: number) => assert.fail(`电脑列表返回 ${status}`), raw: new ServerResponse(new IncomingMessage(new Socket())) } satisfies AppResponse, new AbortController().signal);
    return output?.[0]?.compatibility;
  } finally { channel.stop(); }
}

test('主版本双向不相容：自动放置、点名、搬家、借能力、三类同步和电脑列表', async t => {
  const f = await pair(t, 'current', 'current', undefined, { protocol: 2, minProtocol: 2 });
  const { left, right } = f;
  assert.equal(await listed(left, f.now()), 'local-too-old');
  assert.equal(await listed(right, f.now()), 'peer-too-old');
  for (const [local, peer] of [[left, B], [right, A]] as const) {
    const input = { title: '验收', prompt: '检查文本', attachments: [] };
    assert.equal(local.computers.place(input), null);
    assert.deepEqual(local.computers.pin(input, peer), { error: 'computer-protocol' });
    const here = task(local, f.now());
    assert.deepEqual(await local.computers.mover.move(here.id, peer, true), { ok: false, error: 'old' });
    const hosted = task(local, f.now());
    local.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES (?,?,?,0,?)').run(hosted.id, peer, 81, f.now());
    assert.deepEqual(await local.computers.borrow(hosted.id, { capability: 'files', argv: ['read', '/example/file'] }),
      { ok: false, error: 'computer-protocol' });
    assert.deepEqual(await local.computers.ledger(hosted.id, { op: 'schedule.cancel', id: 1 }),
      { ok: false, error: 'computer-protocol' });
    assert.equal(local.store.prepare('SELECT count(*) n FROM computer_ledger_out').get()?.n, 0);
    changeHabits(local.home, () => '先暂缓');
    setPause(local.store, 'agent:codex', true, f.now() + 1);
    await local.service.add(target, randomBytes(32).toString('hex'), ['codex']);
    const first = task(local, f.now(), 'peer:' + peer);
    local.computers.away.forward(first);
    local.computers.away.forward(first);
    assert.equal(local.store.queuedAgentRequests('task:' + first.id).length, 1);
    assert.deepEqual(due(local.store.db, peer), []);
    assert.equal(local.store.prepare("SELECT count(*) n FROM agent_requests WHERE replyTo=? AND content LIKE '%后台协议不兼容%'")
      .get('task:' + first.id)?.n, 1);
  }
  await f.discover(); await f.tick();
  assert.deepEqual(f.requests.filter(r => r.path !== '/api/computer/status'), []);
  assert.deepEqual(due(left.store.db, B), []);
  assert.deepEqual(due(right.store.db, A), []);
  for (const local of [left, right]) {
    const records = readFileSync(join(local.home, 'logs', 'seats.log'), 'utf8');
    for (const kind of ['暂停', '设置', '供应商']) assert.match(records, new RegExp(kind + '同步已暂缓'));
  }
});

test('重开同一数据库后回执仍只报告一次，升级恢复任务和三类同步且旧失败信不复活', async t => {
  const f = await pair(t, 'current', 'current'), { left, right } = f;
  const moving = task(left, f.now());
  assert.equal((await left.computers.mover.move(moving.id, B, true)).ok, true);
  await f.tick();
  const epoch = 1;
  const old = { id: 'rejected-original', task: moving.id, epoch, kind: 'future-kind' };
  enqueue(left.store.db, B, old, f.now());
  const open = async () => (await left.computers.directory.checkedSession(B)).session;
  // Simulate an original sent by a newer build before this one took over its persisted queue.
  await (await open()).request('POST', '/api/computer/inbox', { envelopes: [old] });
  await right.computers.handoff.tick();
  const [receipt] = f.wire(B, 'unsupported');
  assert.ok(receipt);
  const count = () => left.store.prepare("SELECT count(*) n FROM agent_requests WHERE content LIKE '%对方版本太旧%'").get()?.n;
  assert.equal(count(), 1);
  const db = left.store.db;
  await left.restart();
  assert.notEqual(left.store.db, db);
  assert.throws(() => db.prepare('SELECT 1'));
  await f.discover();
  const sendReceipt = async (envelope: Envelope) => {
    const session = (await right.computers.directory.checkedSession(A)).session;
    const reply = await session.request('POST', '/api/computer/inbox', { envelopes: [envelope] });
    assert.equal(reply.status, 200);
  };
  await sendReceipt(receipt);
  await sendReceipt({ ...receipt, id: 'reissued-receipt' });
  assert.equal(count(), 1);

  right.setVersion('before-984');
  await f.discover();
  const mark = f.requests.length;
  left.computers.away.select(left.store.agentTask(moving.id)!, selection);
  assert.ok(!due(left.store.db, B).some(e => e.kind === 'selection'));
  right.upgrade({ protocol: 2, minProtocol: 2 });
  await f.discover();
  const held = { id: 'old-pending-action', task: moving.id, epoch, kind: 'action', action: 'interrupt' };
  enqueue(left.store.db, B, held, f.now());
  enqueue(left.store.db, B, { id: 'old-setting', task: 0, epoch: 0, kind: 'setting', key: 'habits', value: '过期设置' }, f.now());
  changeHabits(left.home, () => '中间版本');
  setPause(left.store, 'agent:codex', true, f.now() + 1);
  await f.tick();
  changeHabits(left.home, () => '当前版本');
  setPause(left.store, 'agent:codex', false, f.now() + 1);
  await right.service.add(target, randomBytes(32).toString('hex'), ['codex']);
  await f.tick();
  assert.deepEqual(due(left.store.db, B).map(e => e.id), [held.id]);
  assert.equal(left.store.prepare("SELECT count(*) n FROM agent_requests WHERE content LIKE '%后台协议不兼容%'").get()?.n, 1);
  assert.ok(!f.requests.slice(mark).some(r => r.from === A && r.path !== '/api/computer/status'));

  right.upgrade({ protocol: 2, minProtocol: 1 });
  await f.discover(); await f.tick();
  left.computers.away.select(left.store.agentTask(moving.id)!, selection);
  await f.tick();
  assert.equal(left.computers.list()[0]?.compatibility, 'compatible');
  assert.equal(readHabits(right.home), '当前版本');
  assert.equal(f.wire(A, 'pause').at(-1)?.paused, false);
  assert.equal(left.service.snapshot().snapshot.records.length, 1);
  assert.ok(f.wire(A, 'action').some(e => e.id === held.id));
  assert.deepEqual(f.wire(A, 'selection').map(e => e.selection), [selection]);
  assert.equal(f.wire(A, 'future-kind').length, 1);
  assert.ok(!f.wire(A, 'setting').some(e => e.id === 'old-setting'));
  assert.equal(due(left.store.db, B).length, 0);
});

test('旧端按 main 原样发开单和补话，新端直接接收', async t => {
  const { left, right, now, wire } = await pair(t, 'main', 'current');
  const original = task(left, now(), 'peer:' + B);
  const envelopes: Envelope[] = [
    { id: 'main-start', task: original.id, epoch: 0, kind: 'start', title: '旧端开单', kindOf: 'codex', prompt: '旧端首句', policy: buildGuard({}, [], 60_000) },
    { id: 'main-message', task: original.id, epoch: 0, kind: 'message', text: '旧端补话' },
  ];
  const reply = await left.sendLegacy(...envelopes);
  assert.equal(reply.status, 200);
  assert.deepEqual(JSON.parse(reply.body.toString()).stored, envelopes.map(e => e.id));
  assert.deepEqual([...wire(A, 'start'), ...wire(A, 'message')], envelopes);
  const hosted = right.store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=?').get(A, original.id);
  assert.ok(hosted);
  assert.ok(right.store.queuedAgentRequests(`task:${hosted.task}`).some(request => request.content === '旧端补话'));
});

test('托管回报和开单应答遇到协议阻挡仍排队，两端同轮升级后各送一次', async t => {
  const f = await pair(t, 'current', 'current'), { left, right } = f;
  const running = task(left, f.now(), 'peer:' + B);
  left.computers.away.forward(running);
  await f.tick();
  const hosted = right.store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=?').get(A, running.id);
  assert.ok(hosted);
  left.upgrade({ protocol: 2, minProtocol: 2 }, true);
  await f.discover();

  // Inbox can accept a batch that crossed before the receiver got the incompatible reading.
  // Call the business handler to reproduce that timing without bypassing the reply's send gate.
  const opening = task(left, f.now(), 'peer:' + B);
  left.store.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,?,0,?)').run(opening.id, B, f.now());
  const refused = task(left, f.now(), 'peer:' + B);
  left.store.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,?,0,?)').run(refused.id, B, f.now());
  right.computers.handoff.inbox(A, { envelopes: [
    { id: 'crossing-start', task: opening.id, epoch: 0, kind: 'start', title: '在途开单', kindOf: 'codex', prompt: '开始', policy: buildGuard({}, [], 60_000) },
    { id: 'crossing-refused', task: refused.id, epoch: 0, kind: 'start', title: '拒绝开单', kindOf: 'missing-kind', prompt: '开始' },
  ] });
  right.store.reportAgentTask('host-held-report', [], Number(hosted.task), '托管期间的回报', 'answered', f.now());
  await f.tick();
  const held = due(right.store.db, A).filter(e => ['report', 'started', 'refused'].includes(e.kind));
  assert.deepEqual(held.map(e => e.kind).sort(), ['refused', 'report', 'started']);
  assert.equal(right.store.prepare("SELECT 1 FROM agent_requests WHERE logical='main' AND content LIKE '%托管期间的回报%'").get(), undefined);
  for (const e of held) assert.ok(!f.wire(B, e.kind).some(w => w.id === e.id));

  right.upgrade({ protocol: 2, minProtocol: 2 }, true);
  await f.discover(); await f.tick(); await f.tick();
  for (const e of held) assert.equal(f.wire(B, e.kind).filter(w => w.id === e.id).length, 1);
  assert.equal(due(right.store.db, A).length, 0);
  assert.equal(left.store.prepare("SELECT count(*) n FROM agent_requests WHERE content LIKE '%托管期间的回报%'").get()?.n, 1);
  assert.equal(typeof left.store.prepare('SELECT remote FROM computer_away WHERE task=?').get(opening.id)?.remote, 'number');
  assert.equal(left.store.agentTask(refused.id)?.machine, null);
});

test('缺精确能力在入队前或发送时发现，结果同为收回且没有 unsupportedAt', async t => {
  const f = await pair(t, 'current', 'before-984');
  const { left, right } = f;
  const exact = () => {
    const created = task(left, f.now(), 'peer:' + B);
    left.store.prepare('UPDATE agent_tasks SET selection=? WHERE id=?').run(JSON.stringify(selection), created.id);
    return left.store.agentTask(created.id)!;
  };
  const early = exact();
  left.computers.away.forward(early);
  right.setVersion('current');
  await f.discover();
  const late = exact();
  left.store.sendAgentTask(late.id, '同批补话', f.now());
  left.computers.away.forward(late);
  assert.deepEqual(due(left.store.db, B).map(e => e.kind), ['start-exact', 'message']);
  // Expire the cached capability before the scheduled flush can transmit.
  right.setVersion('before-984');
  f.advance(46_000);
  await f.tick();
  for (const id of [early.id, late.id]) {
    const result = left.store.agentTask(id);
    assert.equal(result?.machine, null);
    assert.equal(result?.status, 'stopped');
    assert.equal(left.store.prepare('SELECT 1 FROM computer_forwarded WHERE task=? AND unsupportedAt IS NOT NULL').get(id), undefined);
  }
  assert.equal(f.wire(A, 'start-exact').length, 0);
  assert.equal(f.wire(A, 'message').length, 0);
  assert.deepEqual(due(left.store.db, B), []);
});

test('供应商的不兼容提示随恢复清除，即使该台已不允许同步', async t => {
  const f = await pair(t, 'current', 'current');
  f.right.upgrade({ protocol: 2, minProtocol: 2 });
  await f.discover();
  const directory = f.left.computers.directory;
  assert.equal(directory.list()[0]?.providerSyncError, 'computer-protocol');
  t.mock.method(directory, 'providerAllowed', () => false);
  f.right.upgrade({ protocol: 2, minProtocol: 1 });
  await f.discover();
  assert.equal(directory.list()[0]?.providerSyncError, undefined);
  f.right.upgrade({ protocol: 2, minProtocol: 2 });
  await f.discover();
  assert.equal(directory.list()[0]?.compatibility, 'local-too-old');
  assert.equal(directory.list()[0]?.providerSyncError, undefined);
});

test('两端在同一次探测前升到新版，双向待发信照常送达', async t => {
  const f = await pair(t, 'current', 'current'), { left, right } = f;
  for (const [side, peer] of [[left, B], [right, A]] as const)
    side.computers.away.forward(task(side, f.now(), 'peer:' + peer));
  left.upgrade({ protocol: 2, minProtocol: 2 }, true);
  right.upgrade({ protocol: 2, minProtocol: 2 }, true);
  await f.discover(); await f.tick(); await f.tick();
  for (const [side, id, peer] of [[left, A, B], [right, B, A]] as const) {
    assert.equal(side.computers.list()[0]?.compatibility, 'compatible');
    assert.equal(f.wire(id, 'start').length, 1);
    assert.equal(f.wire(id, 'started').length, 1);
    assert.deepEqual(due(side.store.db, peer), []);
  }
});

test('值班镜像和交接过会话主版本闸并记同步日志', async t => {
  const f = await pair(t, 'current', 'current', undefined, undefined, true);
  const { left, right } = f;
  right.upgrade({ protocol: 2, minProtocol: 2 }, true);
  await f.discover();
  await left.computers.duty!.sync();
  assert.equal((await right.computers.duty!.change(B, 0)).ok, false);
  assert.equal(right.computers.duty!.status()?.computer, A);
  assert.ok(!f.requests.some(r => r.path.startsWith('/api/computer/triage/')));
  for (const side of [left, right])
    assert.match(readFileSync(join(side.home, 'logs', 'seats.log'), 'utf8'), /值班同步已暂缓/);
  left.upgrade({ protocol: 2, minProtocol: 2 }, true);
  await f.discover();
  await left.computers.duty!.sync();
  assert.ok(f.requests.some(r => r.from === A && r.path === '/api/computer/triage/mirror'));
  assert.equal((await right.computers.duty!.change(B, 0)).ok, true);
  assert.ok(f.requests.some(r => r.from === B && r.path === '/api/computer/triage/handover'));
});
