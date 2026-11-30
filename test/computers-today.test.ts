import { setImmediate } from 'node:timers/promises';
import { test, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TodayCache } from '../src/channels/app/today-routes.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { call as appCall, deviceKey, signedHeaders as appHeaders } from './app-helpers.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { machineDay, mergeDays, todayWindow, type MachineDay, type TodayWindow } from '../src/agent/today.ts';
import { TodayReader } from '../src/agent/today-sources.ts';
import { LocalToday } from '../src/computers/today-local.ts';
import { ComputerToday, validMachineDay } from '../src/computers/today.ts';
import { Directory, type ComputerRow } from '../src/computers/directory.ts';
import { handoffTables } from '../src/computers/handoff-tables.ts';
import { ComputerRoutes } from '../src/computers/routes.ts';
import { signedHeaders } from '../src/computers/peer.ts';
import { rawPublic } from '../src/channels/app/relay.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import { device, fakeRelay, type Head } from './computers-fixtures.ts';

const root = mkdtempSync(join(tmpdir(), 'heya-computers-today-')), oldHome = process.env.HEYA_HOME;
const oldState = process.env.AIW_STATE;
process.env.HEYA_HOME = root;
process.env.AIW_STATE = join(root, 'missing-aiw');
after(() => { if (oldState === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = oldState; });
after(() => { if (oldHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = oldHome; rmSync(root, { recursive: true, force: true }); });
const FROM = new Date(2026, 10, 18).getTime(), DAY = 86_400_000, MIN = 60_000;
const A = 'd_' + 'a'.repeat(22), B = 'd_' + 'b'.repeat(22);
const SID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const win = (to = FROM + 3600_000): TodayWindow => ({ from: FROM, to, dayEnd: FROM + DAY });
const blank = (w = win()) => machineDay({ machine: 'local', sessions: [], runs: [], approvals: [], issues: [] }, w);
const sample = (w: TodayWindow, offset = 0): MachineDay => ({ ...machineDay({ machine: 'remote', issues: [], approvals: [],
  sessions: [{ session: SID[0], task: 80, turns: [{ start: FROM + offset, end: FROM + offset + 120_000 }] }],
  runs: [{ session: SID[0], runDir: 'one', key: 'codex', name: 'Codex', kind: 'ok', declared: 'success',
    start: FROM + offset + 30_000, end: FROM + offset + 90_000 }] }, w), clockAt: w.to });
const response = (body: unknown, status = 200) => ({ status, body: Buffer.from(JSON.stringify(body)), headers: [] as [string, string][] });
type Answer = (path: string, signal?: AbortSignal) => Promise<ReturnType<typeof response>>;
function fake(now: () => number, answer: Answer, ids = [B]) {
  let rows: ComputerRow[] = ids.map(id => ({ id, name: id === B ? 'remote' : id, mode: 'peer', lastOk: now() }));
  const directory: Pick<Directory, 'list' | 'session'> = { list: () => rows,
    session: async () => ({ request: (_method: string, path: string, _body: unknown, opts?: { signal?: AbortSignal }) => answer(path, opts?.signal) }) as Awaited<ReturnType<Directory['session']>> };
  return { overview: new ComputerToday(directory, now), rows, directory, setRows: (next: ComputerRow[]) => { rows = next; } };
}
function requested(path: string): TodayWindow {
  const q = new URLSearchParams(path.split('?')[1]), from = Number(q.get('from')), to = Number(q.get('to'));
  return { from, to, dayEnd: from + DAY };
}
function fixture(t: TestContext, sid: string, task: number, shared?: string) {
  const home = mkdtempSync(join(root, 'home-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); });
  const aiwState = shared ?? join(home, 'aiw'); mkdirSync(join(aiwState, 'inflight'), { recursive: true });
  const session = store.createAgentSession({ logical: `task:${task}`, kind: 'codex', agentName: 'test', cwd: home, tokenHash: '0'.repeat(64) }, FROM - MIN);
  const transcript = join(home, `${sid}.jsonl`);
  writeFileSync(transcript, [['task_started', 0], ['task_complete', 120_000]].map(([type, delta]) => JSON.stringify({ type: 'event_msg', timestamp: new Date(FROM + Number(delta)).toISOString(), payload: { type } })).join('\n') + '\n');
  store.updateAgentSessionIds(session.id, { sessionId: sid }); store.setAgentTranscript(session.id, transcript);
  const local = new LocalToday({ db: store.db, aiwState, machine: 'same-physical-mac', seats: { codex: { label: 'Codex · test' } } }, () => FROM + 3600_000);
  return { store, local, aiwState, home };
}
function serve(routes: ComputerRoutes) {
  return async (head: Head, body: Buffer) => {
    const url = new URL(head.path, 'http://test');
    const request = { method: head.method, path: head.path, pathname: url.pathname, query: url.searchParams,
      headers: Object.fromEntries(head.headers.map(([k, v]) => [k.toLowerCase(), v])), body } as AppRequest;
    let out = response({}, 0);
    const res = { json: (status: number, body: unknown) => { out = response(body, status); }, error: (status: number, error: string) => { out = response({ error }, status); } } as AppResponse;
    await routes.handle(request, res, new AbortController().signal);
    return out;
  };
}
const status = (): ComputerStatus => ({ computer: B, name: 'remote', boot: 'b', protocol: 1, cores: 8, cpuIdle: 1,
  memTotalMiB: 1, memFreeMiB: 1, memPressure: 1, userActive: false, onBattery: false, capacity: 2, running: 0,
  reserved: { cpu: 0, memMiB: 0 }, agents: [], owns: [], repos: [] });

test('今天跨机：首次在途是 pending，不误报不完整；成功即合并，失败后不被重试掩盖', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = win().to, calls = 0, release: ((value: ReturnType<typeof response>) => void) | undefined;
  const f = fake(() => now, async () => { calls++; return new Promise(resolve => { release = resolve; }); });
  let view = f.overview.view(blank(), win());
  assert.deepEqual(view.machines[1], { name: 'remote', ok: false, asOf: 0, why: 'pending' });
  assert.equal(view.complete, true);
  assert.equal(f.overview.view({ ...blank(), complete: false, issues: ['file-unreadable'] }, win()).complete, false);
  await Promise.resolve(); assert.equal(calls, 1);
  release!(response(sample(win()))); await f.overview.settled();
  view = f.overview.view(blank(), win()); assert.equal(view.machines[1].ok, true); assert.equal(view.agents[0].ms, MIN);
  now += MIN; f.rows[0].lastOk = now;
  view = f.overview.view(blank(win(now)), win(now));
  assert.equal(view.machines[1].why, undefined); assert.equal(view.agents[0].ms, MIN);
  t.mock.timers.tick(3001); await f.overview.settled();
  assert.equal(f.overview.view(blank(win(now)), win(now)).machines[1].why, 'offline');

  const empty = fake(() => now, async () => new Promise(() => {}));
  assert.equal(empty.overview.view(blank(win(now)), win(now)).machines[1].why, 'pending');
  t.mock.timers.tick(3001); await empty.overview.settled();
  view = empty.overview.view(blank(win(now)), win(now));
  assert.equal(view.machines[1].why, 'offline'); assert.equal(view.complete, false);
  now += MIN; empty.rows[0].lastOk = now;
  assert.equal(empty.overview.view(blank(win(now)), win(now)).machines[1].why, 'offline');
  t.mock.timers.tick(3001); await empty.overview.settled();
});

test('今天跨机：真实 Directory 签名路由、两台同家相加、发起方任务号、镜像审批及共用账本不翻倍', async t => {
  const a = fixture(t, SID[0], 80), b = fixture(t, SID[1], 7, a.aiwState);
  handoffTables(b.store);
  b.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES(?,?,?,?,?)').run(7, A, 80, 0, FROM);
  writeFileSync(join(a.aiwState, 'seat-ledger.jsonl'), SID.map((session, i) => JSON.stringify({ session, ts: new Date(FROM + 90_000).toISOString(), secs: 60, seat: 'codex', run_dir: `r${i}`, kind: 'ok', declared: 'success' })).join('\n') + '\n');
  for (const store of [a.store, b.store]) store.prepare(`INSERT INTO approvals(id,callId,tool,argsDigest,preview,status,createdAt,expiresAt,decidedAt) VALUES(?,?,?,?,?,'approved',?,?,?)`)
    .run('card', `agent:1:${SID[1]}:tool`, 'shell', '', 'private-preview', FROM + 10_000, FROM + MIN, FROM + 20_000);
  const me = device(A), peer = device(B), hostKey = generateKeyPairSync('x25519').privateKey;
  let calls = 0;
  const routes = new ComputerRoutes({ status, peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined,
    today: (...args) => { calls++; return b.local.handle(...args); } });
  const relay = fakeRelay(hostKey, serve(routes));
  writeFileSync(join(a.home, 'cloud-roster.json'), JSON.stringify({ v: 1, device: A, nodes: { cn: { seq: 1, at: 1,
    devices: [{ id: B, kind: 'host', name: 'remote', key: peer.x963, revoked: false }] } } }));
  const directory = new Directory({ home: a.home, now: () => win().to, dial: relay.dial, identity: () => ({ account: 'u_test', device: A,
    deviceKey: me.der, hostKey: rawPublic(hostKey).toString('base64'), nodes: [{ id: 'cn', api: 'https://relay.example', ws: 'wss://relay.example' }] }) });
  t.after(() => directory.stop()); await directory.refresh();
  const overview = new ComputerToday(directory, () => win().to), local = await a.local.read(win());
  const first = overview.view(local, win()); assert.equal(first.agents[0].ms, MIN); // 首屏本机，不等 peer。
  await overview.settled(); const view = overview.view(local, win());
  assert.equal(calls, 1); // peer 只读自己，不递归。
  assert.equal(view.agents[0].ms, 2 * MIN); assert.equal(view.agents[0].runs, 2);
  assert.deepEqual(view.familyNames, ['codex']); assert.equal(view.agentCount, 1);
  assert.deepEqual(view.heya.tasks, [80]); assert.deepEqual(view.rings[0].tasks[0], [80]);
  assert.deepEqual(view.rings[1].tasks[0], [80]); assert.equal(view.heya.waitApprovalMs, 10_000);
  assert.equal(view.heya.workMs, 110_000); assert.equal(view.complete, true);
  assert.ok(view.machines.every(m => m.ok));
  const unrelated = await b.local.read(win(), 'different-origin');
  assert.deepEqual(unrelated.heya.tasks, []); assert.equal(unrelated.heya.otherTasks, 1);
  assert.deepEqual(unrelated.rings[0].tasks[0], []); assert.equal(unrelated.rings[0].otherTasks![0], 1);
  assert.ok(!JSON.stringify(view).includes('private-preview')); assert.ok(!JSON.stringify(view).includes(a.home));
});

test('今天跨机：3 秒超时用原缓存和时间，迟到回包不写缓存、不延长正在跑', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = win().to, hang = false, late: ((r: ReturnType<typeof response>) => void) | undefined;
  const f = fake(() => now, async path => {
    if (hang) return new Promise(resolve => { late = resolve; });
    const d = sample(requested(path)); d.results.running = 1; d.agents[0].running = 1;
    return response(d);
  });
  f.overview.view(blank(), win()); await f.overview.settled();
  const initial = f.overview.view(blank(), win()); hang = true; now += MIN; f.rows[0].lastOk = now;
  const w = win(now); const immediate = f.overview.view(blank(w), w);
  assert.equal(immediate.agents[0].ms, MIN); assert.equal(immediate.machines[1].asOf, initial.machines[1].asOf);
  await Promise.resolve(); t.mock.timers.tick(3001); await f.overview.settled();
  let cached = f.overview.view(blank(w), w);
  assert.deepEqual(cached.machines[1], { name: 'remote', ok: false, asOf: initial.machines[1].asOf, why: 'offline' });
  assert.equal(cached.agents[0].ms, MIN); assert.equal(cached.results.running, 1);
  late?.(response(sample(w))); await Promise.resolve(); await Promise.resolve();
  cached = f.overview.view(blank(w), w); assert.equal(cached.machines[1].why, 'offline');
});

test('今天跨机：404 保留当日缓存；没缓存 asOf=0；离线不发请求；跨日和删除设备清缓存', async () => {
  let now = win().to, code = 200, calls = 0;
  const f = fake(() => now, async path => { calls++; return response(sample(requested(path)), code); });
  f.overview.view(blank(), win()); await f.overview.settled(); code = 404; now += MIN; f.rows[0].lastOk = now;
  f.overview.view(blank(win(now)), win(now)); await f.overview.settled();
  let view = f.overview.view(blank(win(now)), win(now)); assert.equal(view.machines[1].why, 'unsupported'); assert.equal(view.agents[0].ms, MIN);
  now = FROM + DAY + MIN; const w = todayWindow(now);
  view = f.overview.view(blank(w), w); await f.overview.settled();
  assert.equal(view.agents.length, 0); assert.equal(view.machines[1].asOf, 0); assert.equal(view.machines[1].why, 'offline'); assert.equal(calls, 2);
  f.rows[0].lastOk = now; now += MIN; f.overview.view(blank(todayWindow(now)), todayWindow(now)); await f.overview.settled();
  view = f.overview.view(blank(todayWindow(now)), todayWindow(now)); assert.equal(view.machines[1].why, 'unsupported'); assert.equal(view.machines[1].asOf, 0);
  f.setRows([]); assert.equal(f.overview.view(blank(w), w).machines.length, 1);
});

test('今天跨机：汇总层快/慢 5 分钟拉正午夜窗口和格，10 分钟或 RTT >2 秒用旧缓存', async () => {
  // 此处只验证汇总校时；真实 peer 的 60 秒签名门槛另有用例，不伪称能穿过验签。
  for (const skew of [5 * MIN, -5 * MIN]) {
    let now = win().to, offset = skew, delay = 0; const seen: TodayWindow[] = [];
    const f = fake(() => now, async path => {
      const w = requested(path); seen.push(w); const d = sample(w, offset); now += delay;
      return response({ ...d, clockAt: now + offset });
    });
    f.overview.view(blank(), win()); await f.overview.settled();
    const aligned = f.overview.view(blank(), win());
    assert.equal(seen.length, 2); assert.equal(seen[1].from, FROM + skew); assert.equal(seen[1].to, win().to + skew);
    assert.equal(aligned.agents[0].ms, MIN); assert.equal(aligned.rings[1].cells[0], MIN); assert.equal(aligned.machines[1].ok, true);
    assert.equal(aligned.machines[1].asOf, win().to);
    now += MIN; offset = 10 * MIN; f.rows[0].lastOk = now;
    f.overview.view(blank(win(now)), win(now)); await f.overview.settled();
    let view = f.overview.view(blank(win(now)), win(now)); assert.equal(view.machines[1].why, 'clock'); assert.equal(view.agents[0].ms, MIN);
    now += MIN; offset = 30_000; delay = 2001; f.rows[0].lastOk = now;
    f.overview.view(blank(win(now)), win(now)); await f.overview.settled();
    view = f.overview.view(blank(win(now)), win(now)); assert.equal(view.machines[1].why, 'clock');
  }
});

test('今天跨机：小偏差慢回包只问一次，后续刷新保持原点，RTT 超 2 秒也不误报时钟', async () => {
  for (const delay of [1500, 2500]) {
    let now = win().to;
    const origins: number[] = [];
    const f = fake(() => now, async path => {
      const w = requested(path); origins.push(w.from);
      now += delay; // 回包时对方慢 0.4 秒；中点测量还包括半程 RTT。
      return response({ ...sample(w), clockAt: now - 400 });
    });
    for (let round = 0; round < 2; round++) {
      const w = win(now);
      f.overview.view(blank(w), w); await f.overview.settled();
      const view = f.overview.view(blank(w), w);
      assert.equal(view.machines[1].ok, true); assert.equal(view.complete, true);
      assert.equal(view.machines[1].asOf, w.to); assert.equal(view.agents[0].ms, MIN);
      assert.equal(origins.length, round + 1); assert.equal(origins[round], FROM);
      now += MIN; f.rows[0].lastOk = now;
    }
  }
});

test('今天跨机：校正门槛按绝对偏差 2 秒，窗口保留毫秒偏差', async () => {
  for (const skew of [-2499, -2000, -1999, 1999, 2000, 2499, 2501]) {
    const origins: number[] = [], now = win().to;
    const f = fake(() => now, async path => {
      const w = requested(path); origins.push(w.from);
      return response({ ...sample(w, skew), clockAt: now + skew });
    });
    f.overview.view(blank(), win()); await f.overview.settled();
    assert.equal(f.overview.view(blank(), win()).machines[1].ok, true);
    assert.deepEqual(origins, Math.abs(skew) < 2000 ? [FROM] : [FROM, FROM + Math.round(skew)]);
  }
});

test('今天跨机：2 秒门槛附近连续抖动只校正一次，正负偏差都保持原点', async () => {
  for (const sign of [1, -1]) {
    let now = win().to, skew = 0;
    const origins: number[] = [];
    const f = fake(() => now, async path => {
      const w = requested(path); origins.push(w.from);
      return response({ ...sample(w, skew), clockAt: now + skew });
    });
    for (const [round, measured] of [1980, 2020, 1990, 2010, 1980, 2020, 1990, 2010].entries()) {
      skew = sign * measured;
      const w = win(now);
      f.overview.view(blank(w), w); await f.overview.settled();
      assert.equal(f.overview.view(blank(w), w).machines[1].ok, true);
      assert.equal(origins.length, round === 0 ? 1 : round + 2);
      now += MIN; f.rows[0].lastOk = now;
    }
    assert.deepEqual(origins, [FROM, FROM, ...Array(7).fill(FROM + sign * 2020)]);
  }
});

test('今天跨机：沿用已有偏差时往返超过 2 秒也不判 clock，新校正仍受往返限制', async () => {
  let now = win().to, rtt = 50, skew = 2020;
  const origins: number[] = [];
  const f = fake(() => now, async path => {
    const w = requested(path); origins.push(w.from);
    const t0 = now; now += rtt;
    return response({ ...sample(w, skew), clockAt: (t0 + now) / 2 + skew });
  });
  let w = win(now);
  f.overview.view(blank(w), w); await f.overview.settled();
  assert.equal(f.overview.view(blank(w), w).machines[1].ok, true);
  assert.deepEqual(origins, [FROM, FROM + 2020]);
  now += MIN; f.rows[0].lastOk = now; rtt = 2200; skew = 2010;
  w = win(now);
  f.overview.view(blank(w), w); await f.overview.settled();
  const kept = f.overview.view(blank(w), w).machines[1];
  assert.equal(kept.ok, true); assert.equal(kept.why, undefined);
  now += MIN; f.rows[0].lastOk = now; skew = 4500;
  w = win(now);
  f.overview.view(blank(w), w); await f.overview.settled();
  assert.equal(f.overview.view(blank(w), w).machines[1].why, 'clock');
});

test('今天跨机：2499 毫秒校正后抖动 600 或恰好 1000 不误报 clock，超过容差仍拒绝', async () => {
  for (const sign of [1, -1]) for (const jitter of [600, 1000, 1001]) {
    const now = win().to, origins: number[] = [];
    const f = fake(() => now, async path => {
      const w = requested(path); origins.push(w.from);
      const measured = sign * (2499 + (origins.length === 1 ? 0 : jitter));
      return response({ ...sample(w, sign * 2499), clockAt: now + measured });
    });
    f.overview.view(blank(), win()); await f.overview.settled();
    const machine = f.overview.view(blank(), win()).machines[1];
    assert.deepEqual(origins, [FROM, FROM + sign * 2499]);
    assert.equal(machine.ok, jitter <= 1000);
    assert.equal(machine.why, jitter <= 1000 ? undefined : 'clock');
  }
});

test('今天跨机：三台都挂起时，排队第三台继续 pending，第二次补拉读到最终失败', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = win().to, calls = 0;
  const f = fake(() => now, async () => { calls++; return new Promise(() => {}); }, ['one', 'two', 'three']);
  const first = f.overview.view(blank(), win());
  assert.deepEqual(first.machines.slice(1).map(m => m.why), ['pending', 'pending', 'pending']);
  await setImmediate(); assert.equal(calls, 2);
  now += 3500; t.mock.timers.tick(3500); await setImmediate();
  const second = f.overview.view(blank(win(now)), win(now));
  assert.deepEqual(second.machines.slice(1).map(m => m.why), ['offline', 'offline', 'pending']);
  assert.equal(calls, 3); assert.equal(second.complete, false);
  now += 3500; t.mock.timers.tick(3500); await f.overview.settled();
  const third = f.overview.view(blank(win(now)), win(now));
  assert.ok(third.machines.slice(1).every(m => m.why === 'offline'));
  assert.equal(calls, 3);
});

test('今天跨机：最多同时两台；跨午夜先 pending，旧轮结束立即拉新轮且不复活旧缓存', async () => {
  let now = FROM + DAY - 1000, active = 0, peak = 0;
  const releases: (() => void)[] = [], seen: TodayWindow[] = [];
  const f = fake(() => now, async path => {
    const w = requested(path); seen.push(w);
    active++; peak = Math.max(peak, active);
    await new Promise<void>(resolve => releases.push(resolve)); active--;
    return response(sample(w));
  }, ['one', 'two', 'three']);
  const first = f.overview.view(blank(win(now)), win(now));
  assert.ok(first.machines.slice(1).every(m => m.why === 'pending'));
  f.overview.view(blank(win(now)), win(now)); await setImmediate();
  assert.equal(releases.length, 2); assert.equal(peak, 2);
  now = FROM + DAY + 1000; const w = todayWindow(now);
  for (let i = 0; i < 2; i++) {
    const midnight = f.overview.view(blank(w), w);
    assert.ok(midnight.machines.slice(1).every(m => m.why === 'pending' && m.asOf === 0));
    assert.equal(midnight.complete, true);
  }
  releases.splice(0).forEach(release => release()); await setImmediate();
  // No further view call: finishing the obsolete round starts today immediately.
  assert.deepEqual(seen.map(w => w.from), [FROM, FROM, w.from, w.from]);
  assert.equal(releases.length, 2);
  const inFlight = f.overview.view(blank(w), w);
  assert.equal(inFlight.agents.length, 0); assert.ok(inFlight.machines.slice(1).every(m => m.why === 'pending'));
  releases.splice(0).forEach(release => release()); await setImmediate();
  assert.equal(releases.length, 1); releases.shift()!(); await f.overview.settled();
  const view = f.overview.view(blank(w), w);
  assert.equal(view.agents.length, 0); assert.ok(view.machines.slice(1).every(m => m.ok && m.asOf === w.to));
  assert.equal(seen.length, 5); assert.equal(peak, 2);
});

test('今天 peer：验签在读源前、query 入签名、窗口校验、未来 to 钳到 now、真实 5 分钟受既有 60 秒签名限制', async t => {
  const b = fixture(t, SID[1], 7), me = device(A); let calls = 0;
  const routes = new ComputerRoutes({ status, now: () => win().to, peerKey: id => id === A ? { key: me.x963, revoked: false } : undefined,
    today: (...args) => { calls++; return b.local.handle(...args); } });
  const call = serve(routes), body = Buffer.alloc(0), path = `/api/computer/today?from=${FROM}&to=${win().to}`;
  const head = (path: string, at = win().to): Head => ({ method: 'GET', path, headers: signedHeaders(me.signer, 'GET', path, body, at) });
  assert.equal((await call({ method: 'GET', path, headers: [] }, body)).status, 401); assert.equal(calls, 0);
  const tampered = head(path); tampered.path += '0'; assert.equal((await call(tampered, body)).status, 401); assert.equal(calls, 0);
  const skewed = await call(head(path, win().to - 5 * MIN), body); assert.equal(skewed.status, 401); assert.match(skewed.body.toString(), /computer-clock/); assert.equal(calls, 0);
  for (const query of ['from=bad&to=0', `from=${FROM}&to=${FROM + 27 * 3600_000 + 1}`, `from=${FROM}&from=${FROM}&to=${win().to}`, `from=${FROM}`,
    `from=${win().to - 27 * 3600_000 - 1}&to=${win().to}`, `from=${win().to + 5 * MIN + 1}&to=${win().to + 5 * MIN + 1}`]) {
    assert.equal((await call(head(`/api/computer/today?${query}`), body)).status, 400);
  }
  const good = await call(head(path + '0'), body); assert.equal(good.status, 400);
  const future = await call(head(`/api/computer/today?from=${FROM}&to=${win().to + MIN}`), body);
  assert.equal(future.status, 200); assert.equal(JSON.parse(future.body.toString()).to, win().to);
  const farFuture = await call(head(`/api/computer/today?from=${FROM}&to=${FROM + 27 * 3600_000}`), body);
  assert.equal(farFuture.status, 200);
  assert.deepEqual(JSON.parse(farFuture.body.toString()).rings, JSON.parse(future.body.toString()).rings);
  for (const from of [win().to - 27 * 3600_000, win().to + 5 * MIN]) {
    const edge = await call(head(`/api/computer/today?from=${from}&to=${Math.max(from, win().to)}`), body);
    assert.equal(edge.status, 200); assert.equal(validMachineDay(JSON.parse(edge.body.toString())), true);
  }
  const f = fake(() => win().to, async () => skewed); f.overview.view(blank(), win()); await f.overview.settled();
  assert.equal(f.overview.view(blank(), win()).machines[1].why, 'clock');
});

test('今天 peer：退役副本取真实归属；缺失退役记录只计时长，不发负号', async t => {
  const b = fixture(t, SID[1], 7); handoffTables(b.store);
  b.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES(7,?,80,0,?)').run(A, FROM);
  b.store.prepare('UPDATE computer_hosted SET epoch=-1, originTask=-task WHERE task=7').run();
  const request = { path: `/api/computer/today?from=${FROM}&to=${win().to}` } as AppRequest;
  let reply = await b.local.handle(A, undefined, request);
  assert.equal(reply.status, 200); assert.ok(validMachineDay(reply.body));
  assert.deepEqual(reply.body.heya.tasks, []); assert.equal(reply.body.heya.otherTasks, 0);
  assert.equal(reply.body.heya.workMs, 120_000); assert.equal(reply.body.heya.main, false);
  b.store.prepare('INSERT INTO computer_retired(task,origin,originTask) VALUES(7,?,80)').run(A);
  reply = await b.local.handle(A, undefined, request);
  assert.ok(validMachineDay(reply.body)); assert.deepEqual(reply.body.heya.tasks, [80]);
  assert.equal(reply.body.heya.otherTasks, 0); assert.deepEqual(reply.body.rings[0].tasks[0], [80]);
  assert.equal((await b.local.read(win())).heya.otherTasks, 1);
  // 搬回再搬出产生另一副本：请求方任务与 otherTasks 都按原任务去重。
  const copy = b.store.createAgentSession({ logical: 'task:8', kind: 'codex', agentName: 'copy', cwd: b.home, tokenHash: '2'.repeat(64) }, FROM);
  const transcript = join(b.home, `${SID[0]}.jsonl`);
  writeFileSync(transcript, ['task_started', 'task_complete'].map((type, i) => JSON.stringify({ type: 'event_msg', timestamp: new Date(FROM + i * MIN).toISOString(), payload: { type } })).join('\n') + '\n');
  b.store.updateAgentSessionIds(copy.id, { sessionId: SID[0] }); b.store.setAgentTranscript(copy.id, transcript);
  b.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES(8,?,80,2,?)').run(A, FROM);
  const mapped = await b.local.read(win(), A), other = await b.local.read(win(), 'third');
  assert.deepEqual(mapped.heya.tasks, [80]); assert.equal(mapped.heya.otherTasks, 0);
  assert.equal(other.heya.otherTasks, 1); assert.equal(other.rings[0].otherTasks![0], 1);
});

test('今天跨机：无关同号与第三台托管只计 otherTasks，轮换会话不重复算任务', async t => {
  const a = fixture(t, SID[0], 80), b = fixture(t, SID[1], 80);
  for (const thirdParty of [false, true]) {
    if (thirdParty) {
      handoffTables(b.store);
      b.store.prepare('INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES(80,?,999,0,?)').run('third', FROM);
    }
    const local = await a.local.read(win()), remote = await b.local.read(win(), A);
    const view = mergeDays([local, remote]);
    assert.deepEqual(remote.heya.tasks, []); assert.equal(remote.heya.otherTasks, 1);
    assert.deepEqual(view.heya.tasks, [80]); assert.equal(view.heya.tasks.length + view.heya.otherTasks, 2);
    assert.equal(view.heya.workMs, 240_000); assert.equal(remote.heya.main, false);
    assert.deepEqual(view.rings[0].tasks[0], [80]); assert.equal(view.rings[0].otherTasks![0], 1);
  }
  b.store.prepare("UPDATE agent_sessions SET status='ended', endedAt=?").run(FROM + 120_000);
  const extra = b.store.createAgentSession({ logical: 'task:80', kind: 'codex', agentName: 'rotated', cwd: b.home, tokenHash: '1'.repeat(64) }, FROM + 3 * MIN);
  const transcript = join(b.home, `${SID[0]}.jsonl`);
  writeFileSync(transcript, ['task_started', 'task_complete'].map((type, i) => JSON.stringify({ type: 'event_msg', timestamp: new Date(FROM + (i + 3) * MIN).toISOString(), payload: { type } })).join('\n') + '\n');
  b.store.updateAgentSessionIds(extra.id, { sessionId: SID[0] }); b.store.setAgentTranscript(extra.id, transcript);
  assert.equal((await b.local.read(win(), A)).heya.otherTasks, 1);
});

test('今天跨机：个别非法任务号只剔除并报 issue，电脑仍在线且用时保留', async () => {
  const f = fake(() => win().to, async path => {
    const d = sample(requested(path)); d.heya.tasks.push(-7, 0, 1.5);
    d.rings[0].tasks[0].push(-7); d.rings[1].tasks[0].push(Number.MAX_SAFE_INTEGER + 1);
    return response(d);
  });
  f.overview.view(blank(), win()); await f.overview.settled();
  const view = f.overview.view(blank(), win());
  assert.equal(view.machines[1].ok, true); assert.equal(view.complete, false); assert.ok(view.issues.includes('invalid-task'));
  assert.deepEqual(view.heya.tasks, [80]); assert.deepEqual(view.rings[0].tasks[0], [80]);
  assert.deepEqual(view.rings[1].tasks[0], [80]); assert.equal(view.agents[0].ms, MIN);
});

test('今天读源：交替本机与 peer 窗口不清本机游标，两个读取器均增量读取', async t => {
  const f = fixture(t, SID[0], 80), readers: TodayReader[] = [];
  const read = TodayReader.prototype.read;
  t.mock.method(TodayReader.prototype, 'read', async function(this: TodayReader, ...args: Parameters<TodayReader['read']>) {
    readers.push(this); return read.apply(this, args);
  });
  await f.local.read(win()); const local = readers[0], bytes = local.files.stats().readBytes;
  assert.ok(bytes > 0);
  const peerWindow = { from: FROM + 100, to: win().to, dayEnd: FROM + DAY + 100 };
  await f.local.read(peerWindow, A); const peer = readers[1], peerBytes = peer.files.stats().readBytes;
  assert.notEqual(local, peer); assert.ok(peerBytes > 0);
  await f.local.read(win()); await f.local.read(peerWindow, A); await f.local.read(win());
  assert.equal(local.files.stats().readBytes, bytes); assert.equal(peer.files.stats().readBytes, peerBytes);
});

test('今天 peer：实时读取本机关闭/停用设置，403 且不读源；既有 status 不受影响', async t => {
  const f = fixture(t, SID[1], 7), me = device(A), peer = device(B), hostKey = generateKeyPairSync('x25519').privateKey;
  mkdirSync(join(f.home, 'computers'));
  writeFileSync(join(f.home, 'cloud-roster.json'), JSON.stringify({ v: 1, device: B, nodes: { cn: { seq: 1, at: 1,
    devices: [{ id: A, kind: 'host', name: 'origin', key: me.x963, revoked: false }] } } }));
  const directory = new Directory({ home: f.home, now: () => win().to, identity: () => ({ account: 'u_test', device: B,
    deviceKey: peer.der, hostKey: rawPublic(hostKey).toString('base64'), nodes: [] }) });
  t.after(() => directory.stop()); let reads = 0;
  const routes = new ComputerRoutes({ status, now: () => win().to, peerKey: id => directory.peerKey(id),
    todayAllowed: id => directory.todayAllowed(id), today: (...args) => { reads++; return f.local.handle(...args); } });
  const call = serve(routes), body = Buffer.alloc(0), path = `/api/computer/today?from=${FROM}&to=${win().to}`;
  const get = (path: string) => call({ method: 'GET', path, headers: signedHeaders(me.signer, 'GET', path, body, win().to) }, body);
  assert.equal((await get(path)).status, 200); assert.equal(reads, 1);
  for (const settings of [{ enabled: false }, { mode: { [A]: 'off' } }, { mode: { [A]: 'ssh' } }, { mode: { origin: 'off' } }]) {
    writeFileSync(join(f.home, 'computers/settings.json'), JSON.stringify(settings));
    assert.equal((await get(path)).status, 403); assert.equal(reads, 1);
    assert.equal((await get('/api/computer/status')).status, 200);
  }
  writeFileSync(join(f.home, 'computers/settings.json'), JSON.stringify({ enabled: true, mode: { [A]: 'peer', origin: 'off' } }));
  assert.equal((await get(path)).status, 200); assert.equal(reads, 2);
});

test('今天跨机：坏包不覆盖缓存，版本、非有限数、缺圈和重复家均不进入合并', async () => {
  assert.equal(validMachineDay(sample(win())), true);
  for (const mutate of [(d: MachineDay) => { d.rings[0].cells[0] = NaN; }, (d: MachineDay) => { d.rings = []; },
    (d: MachineDay) => { d.agents.push(d.agents[0]); }, (d: MachineDay) => { d.familyNames = undefined!; },
    (d: MachineDay) => { d.heya.otherTasks = -1; }, (d: MachineDay) => { d.rings[0].otherTasks = [1]; }]) {
    const d = sample(win()); mutate(d); assert.equal(validMachineDay(d), false);
  }
  let now = win().to, broken = false;
  const f = fake(() => now, async path => response(broken ? { schema: 2 } : sample(requested(path))));
  f.overview.view(blank(), win()); await f.overview.settled(); broken = true; now += MIN; f.rows[0].lastOk = now;
  f.overview.view(blank(win(now)), win(now)); await f.overview.settled();
  const view = f.overview.view(blank(win(now)), win(now)); assert.equal(view.agents[0].ms, MIN); assert.equal(view.machines[1].why, 'offline');
});


test('今天 App：真实签名 GET 首屏不等电脑，下一次请求在本机 30 秒缓存内也能合并新回包', async t => {
  const f = fixture(t, SID[0], 80), now = win().to;
  let release: (() => void) | undefined, requests = 0;
  const peer = fake(() => now, async path => {
    requests++; await new Promise<void>(resolve => { release = resolve; }); return response(sample(requested(path)));
  });
  const app = new AppChannel({ store: f.store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, log: () => {},
    computers: { routes: new ComputerRoutes({ status, peerKey: () => undefined }), directory: peer.directory, list: peer.directory.list } });
  const port = await app.start(); t.after(() => app.close());
  const key = deviceKey(), id = 't'.repeat(22), code = 'fake-today-pairing';
  f.store.createAppPairing(appCodeHash(code), now + 300_000, now);
  f.store.claimAppPairing(appCodeHash(code), { id, name: 'Test Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(id, 'active');
  const get = () => appCall(port, 'GET', '/app/today', appHeaders(key, 'GET', '/app/today', { device: id, timestamp: now }));
  const first = await get(); assert.equal(first.status, 200); assert.equal((first.json as { agents: unknown[] }).agents.length, 0);
  const firstView = first.json as ReturnType<ComputerToday['view']>;
  assert.equal(firstView.machines[1].why, 'pending'); assert.equal(firstView.complete, true);
  assert.equal(requests, 1); assert.ok(release); release(); await setImmediate();
  const second = await get(); assert.equal(second.status, 200);
  const view = second.json as ReturnType<ComputerToday['view']>;
  assert.equal(view.agents[0].ms, MIN); assert.equal(view.machines[1].ok, true); assert.equal(requests, 1);
});

test('今天 peer：午夜首次探测时 from 在对方未来，先回真实时钟再重问，不产生未来用时', async t => {
  const f = fixture(t, SID[1], 7), now = FROM + MIN, skew = -5 * MIN;
  const local = new LocalToday({ db: f.store.db, aiwState: f.aiwState, machine: 'remote' }, () => now + skew);
  const peer = fake(() => now, async path => {
    const result = await local.handle(A, undefined, { path } as AppRequest); return response(result.body, result.status);
  });
  const w = win(now); peer.overview.view(blank(w), w); await peer.overview.settled();
  const view = peer.overview.view(blank(w), w);
  assert.equal(view.machines[1].ok, true); assert.equal(view.heya.workMs, 0); assert.equal(view.machines[1].asOf, now);
});


test('今天跨机：会话打开也受 3 秒限制；超时后迟到的会话不再发送请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let open: ((session: Awaited<ReturnType<Directory['session']>>) => void) | undefined, requests = 0;
  const f = fake(() => win().to, async () => { requests++; return response(sample(win())); });
  const session = await f.directory.session(B);
  f.directory.session = () => new Promise(resolve => { open = resolve; });
  f.overview.view(blank(), win()); t.mock.timers.tick(3001); await f.overview.settled();
  open?.(session); await Promise.resolve(); await Promise.resolve();
  assert.equal(requests, 0); assert.equal(f.overview.view(blank(), win()).machines[1].why, 'offline');
});

test('今天跨机：小幅测量抖动保持请求原点，不反复让回答方清空增量读源', async () => {
  let now = win().to, skew = 30_000; const origins: number[] = [];
  const f = fake(() => now, async path => { const w = requested(path); origins.push(w.from); return response({ ...sample(w, 30_000), clockAt: now + skew }); });
  f.overview.view(blank(), win()); await f.overview.settled(); assert.equal(origins.length, 2);
  now += MIN; skew += 100; f.rows[0].lastOk = now;
  f.overview.view(blank(win(now)), win(now)); await f.overview.settled();
  assert.deepEqual(origins, [FROM, FROM + 30_000, FROM + 30_000]);
  assert.equal(f.overview.view(blank(win(now)), win(now)).machines[1].ok, true);
});


test('今天 App：本机读源跨午夜时不共用昨日在途结果，迟到昨日结果不覆盖今日缓存', async () => {
  const cache = new TodayCache<MachineDay>();
  let finish: ((day: MachineDay) => void) | undefined;
  const yesterday = cache.get(FROM + DAY - 1, () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  const w = todayWindow(FROM + DAY + MIN), today = await cache.get(w.to, async () => blank(w));
  finish!(blank(win(FROM + DAY - 1))); await yesterday;
  assert.equal(today.from, FROM + DAY);
  assert.equal(await cache.get(w.to + 1, async () => { throw new Error('缓存不应被昨日覆盖'); }), today);
});
