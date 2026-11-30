import { emptyAiwConfig, registeredAiwConfig } from './aiw-fixture.ts';
import { registerRoster } from '../src/team/context.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiwDisabled, AiwSeatsError, readAiwSeats, switchSeat, switchText, writeAiwSeat } from '../src/seats/aiw.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { personaText } from '../src/agent/persona.ts';
import { defaultTaskAllow, parseTaskStart } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { readConfig, type SeatRoles, type SeatTable } from '../src/config/index.ts';
import { Store, appCodeHash, requestProvenance } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { withoutMarker } from './delivery-fixtures.ts';

const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
  doubao: { adapter: 'aiw', label: '豆包', private: false, cost: 'free', canMain: false, canLead: false },
};
const roles: SeatRoles = { write: ['codex', 'qoder'], review: ['qoder', 'doubao'], draft: ['doubao'] };
// The real file's mixed layout: a compact line, nested objects, a trailing member.
const OVERRIDE = `{
  "forward": {"command": ["aiw-example-user"], "runner_hosts": ["mac"]},
  "seats": {
    "qoder": {
      "kind": "agent_use",
      "label": "Qoder · 免费",
      "free_only": true
    },
    "doubao": {"kind": "agent_use", "max_concurrency": 1},
    "codex": {
      "effort": "medium"
    },
    "pi": {}
  },
  "fallback": {"qoder": []}
}
`;

function temp(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('seat switch text: only seats.<name>.disabled changes, the rest keeps its layout', () => {
  const off = switchText(OVERRIDE, 'qoder', true)!;
  assert.equal(off, OVERRIDE.replace('"qoder": {\n      "kind"', '"qoder": {\n      "disabled": true,\n      "kind"'));
  assert.equal(switchText(off, 'qoder', true), undefined);
  assert.equal(switchText(off, 'qoder', false), OVERRIDE);
  assert.equal(switchText(OVERRIDE, 'qoder', false), undefined);
  // A compact object, an empty one, and a value already there.
  const compact = switchText(OVERRIDE, 'doubao', true)!;
  assert.ok(compact.includes('"doubao": {"disabled": true, "kind": "agent_use", "max_concurrency": 1},'));
  assert.equal(switchText(compact, 'doubao', false), OVERRIDE);
  const empty = switchText(OVERRIDE, 'pi', true)!;
  assert.ok(empty.includes('"pi": {"disabled": true}'));
  assert.equal(switchText(empty, 'pi', false), OVERRIDE);
  const explicit = OVERRIDE.replace('"free_only": true', '"free_only": true,\n      "disabled": false');
  assert.equal(switchText(explicit, 'qoder', true), explicit.replace('"disabled": false', '"disabled": true'));
  assert.equal(switchText(explicit, 'qoder', false), OVERRIDE);
  // In the middle of the object: the member and its separator go.
  const middle = OVERRIDE.replace('"kind": "agent_use",\n      "label"', '"kind": "agent_use",\n      "disabled": true,\n      "label"');
  assert.equal(switchText(middle, 'qoder', false), OVERRIDE);
  for (const [name, disabled] of [['qoder', true], ['doubao', true], ['codex', true], ['pi', true]] as const)
    assert.deepEqual(JSON.parse(switchText(OVERRIDE, name, disabled)!).seats[name].disabled, true);
  assert.throws(() => switchText(OVERRIDE, 'claude-opus', true), (error: AiwSeatsError) => error.code === 'seat-switch');
  assert.throws(() => switchText('{"seats": [', 'qoder', true), (error: AiwSeatsError) => error.code === 'aiw-config');
  // Duplicate seats: the last one, as JSON.parse reads it.
  const duplicate = '{"seats": {"qoder": {"a": 1}, "qoder": {"b": 2}}}';
  assert.equal(switchText(duplicate, 'qoder', true), '{"seats": {"qoder": {"a": 1}, "qoder": {"disabled": true, "b": 2}}}');
  // A text edit that cannot be checked is refused, never rewritten from the parsed value (which rounds big numbers).
  const twice = '{"id":9007199254740993,"seats":{"codex":{"disabled":false,"disabled":true}}}';
  assert.throws(() => switchText(twice, 'codex', false), (error: AiwSeatsError) => error.code === 'aiw-config');
});

test('seat switch file: writes through a symlink atomically, keeps the mode, reads what is off', t => {
  const dir = temp(t, 'heya-seat-switch-'), repo = join(dir, 'private', 'config'), link = join(dir, 'aiw', 'seats.local.json');
  mkdirSync(repo, { recursive: true }); mkdirSync(join(dir, 'aiw'));
  writeFileSync(join(repo, 'seats.local.json'), OVERRIDE); chmodSync(join(repo, 'seats.local.json'), 0o644);
  symlinkSync(join(repo, 'seats.local.json'), link);
  assert.equal(writeAiwSeat(link, 'codex', true), true);
  assert.equal(writeAiwSeat(link, 'codex', true), false);
  assert.ok(lstatSync(link).isSymbolicLink()); assert.equal(readlinkSync(link), join(repo, 'seats.local.json'));
  assert.equal(statSync(join(repo, 'seats.local.json')).mode & 0o777, 0o644);
  assert.deepEqual([...readAiwSeats(link).disabled], ['codex']);
  assert.deepEqual([...readAiwSeats(link).listed], ['qoder', 'doubao', 'codex', 'pi']);
  assert.deepEqual([...aiwDisabled(link)], ['codex']);
  // Not configured, missing or broken: nothing is off (aiw itself refuses a broken file).
  assert.equal(aiwDisabled(undefined).size, 0); assert.equal(aiwDisabled(join(dir, 'missing')).size, 0);
  writeFileSync(join(dir, 'broken.json'), '{');
  assert.equal(aiwDisabled(join(dir, 'broken.json')).size, 0);
  assert.throws(() => writeAiwSeat(join(dir, 'missing'), 'codex', true), (error: AiwSeatsError) => error.code === 'aiw-config');
  assert.equal(writeAiwSeat(link, 'codex', false), true);
  assert.equal(readFileSync(link, 'utf8'), OVERRIDE);
});

test('seat switch: refuses seats aiw does not list, logs every switch and tells the main session', t => {
  const home = temp(t, 'heya-seat-switch-home-'), path = join(home, 'seats.local.json');
  writeFileSync(path, OVERRIDE);
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const deps = { seats, aiwConfig: path, home, now: 5000, by: 'cli' as const, markSwitched: (now: number) => store.markSeatSwitched(now) };
  const session = { id: 7, createdAt: 1000 };
  assert.equal(store.pendingSeatSwitchNotice(session), false);
  assert.deepEqual(switchSeat('qoder', true, deps), { changed: true });
  assert.equal(store.pendingSeatSwitchNotice(session), true);
  assert.equal(store.pendingSeatSwitchNotice({ id: 8, createdAt: 5000 }), false);
  store.markSeatRolesNotified(7);
  assert.equal(store.pendingSeatSwitchNotice(session), false);
  assert.deepEqual(switchSeat('qoder', true, { ...deps, now: 6000 }), { changed: false });
  assert.equal(store.pendingSeatSwitchNotice(session), false);
  assert.throws(() => switchSeat('claude-opus', true, deps), (error: AiwSeatsError) => error.code === 'seat-switch');
  assert.throws(() => switchSeat('missing', true, deps), (error: AiwSeatsError) => error.code === 'seat');
  assert.deepEqual(switchSeat('qoder', false, { ...deps, now: 7000, by: 'app' }), { changed: true });
  const log = readFileSync(join(home, 'logs', 'seats.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(log, [
    { at: new Date(5000).toISOString(), seat: 'qoder', disabled: true, changed: true, by: 'cli' },
    { at: new Date(6000).toISOString(), seat: 'qoder', disabled: true, changed: false, by: 'cli' },
    { at: new Date(7000).toISOString(), seat: 'qoder', disabled: false, changed: true, by: 'app' }]);
  assert.equal(statSync(join(home, 'logs', 'seats.log')).mode & 0o777, 0o600);
});

test('a switched-off seat leaves the persona lists, the task lists and the guard', async t => {
  const disabled = new Set(['qoder']);
  const persona = personaText('/repo', undefined, seats, roles, disabled);
  assert.match(persona, /- 写代码：codex（Codex）\n/);
  assert.match(persona, /- 评审：doubao（豆包）\n/);
  assert.match(persona, /- 已停用：qoder（Qoder）。用户自己在用或暂时不用，不要派给它们/);
  assert.equal(personaText('/repo', undefined, seats, roles), personaText('/repo', undefined, seats, roles, new Set()));
  assert.doesNotMatch(personaText('/repo', undefined, seats, roles), /已停用/);
  assert.deepEqual(defaultTaskAllow(roles, disabled), { write: 'codex', review: 'doubao', draft: 'doubao' });
  assert.deepEqual(defaultTaskAllow(roles, new Set(['codex', 'qoder', 'doubao'])), { write: null, review: null, draft: null });

  const home = temp(t, 'heya-seat-switch-task-');
  const parse = (payload: Record<string, unknown>, off: ReadonlySet<string>) => parseTaskStart({ title: 'T', prompt: 'P', ...payload }, home, ['claude', 'codex'], undefined, seats, roles, off);
  assert.deepEqual(parse({ seat: 'codex' }, new Set(['codex'])), { error: 'seat-disabled' });
  assert.deepEqual(parse({ allow: 'review=qoder' }, disabled), { error: 'seat-disabled' });
  const chosen = parse({ allow: 'write=none' }, disabled);
  assert.ok(!('error' in chosen)); assert.deepEqual(chosen.allow, { write: null, review: 'doubao', draft: 'doubao' });

  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const token = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'codex', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  let off = new Set<string>();
  // 任务说明里的名单只写本机 aiw 座位表登记了的：qoder 是能写的命令行座位，doubao 只评审和起草。
  const aiwConfig = registeredAiwConfig(t, home, { qoder: { kind: 'cli', adapter: 'qoder' }, doubao: { kind: 'agent_use', max_concurrency: 1 }, codex: { kind: 'cli', adapter: 'codex' } });
  registerRoster(store, { seats, seatRoles: roles, aiwConfig });
  const server = new AgentHookServer({ aiwConfig, store, seats, seatRoles: roles, disabledSeats: () => off, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} } });
  let serial = 0;
  const bash = (command: string) => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'main-id', tool_name: 'Bash', tool_use_id: `call-${++serial}`, tool_input: { command } } }, new AbortController().signal);
  assert.deepEqual(await bash('aiw codex . 30 f'), { decision: 'allow' });
  off = new Set(['codex']);
  const denied = await bash('aiw codex . 30 f');
  assert.equal(denied.decision, 'deny');
  assert.ok(JSON.stringify(denied).includes('codex 已被用户停用；这条没有执行'));
  const start = (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload: { action: 'start', title: 'T', prompt: 'P', ...payload } }, new AbortController().signal);
  assert.deepEqual(await start({ seat: 'codex' }), { ok: false, error: 'seat-disabled' });
  assert.deepEqual(await start({ seat: 'claude-opus' }), { ok: true, id: 1 });
  // Default work stores the whole usable order for each lane ('+' keeps the order): pick moves
  // down it and the hook admits every name in it, so the first name is not the only one.
  assert.deepEqual(JSON.parse(store.agentTask(1)!.allow!), { write: 'qoder', review: 'qoder+doubao', draft: 'doubao' });
  assert.match(store.queuedAgentRequests('task:1')[0]!.content, /这一单可以派给：写代码 qoder；评审 qoder、doubao；起草 doubao/);
  off = new Set();
  assert.deepEqual(await bash('aiw codex . 30 f'), { decision: 'allow' });
});

test('a running main session hears about a switch once, with the seats that are off', async t => {
  const home = temp(t, 'heya-seat-switch-notice-'), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  let clock = 1000;
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken('fake-switch-token') }, clock);
  store.setAgentSessionStatus(session.id, 'active', clock);
  const prompts: string[] = [];
  let off = new Set(['qoder']);
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => clock, log() {}, seats, seatRoles: roles, disabledSeats: () => off,
    sessions: { async ensure(logical = 'main') { const current = store.currentAgentSession(logical)!; return { state: 'ready', session: current, agentName: current.agentName }; } },
    herdr: { async getAgent() { return { pane_id: 'pane', agent_status: 'idle' }; }, async prompt(_logical, text) { prompts.push(text); } } });
  const enqueue = (id: string) => store.enqueueAgentRequest({ requestId: id, content: id, logical: 'main', destination: 'owner', replyTo: id }, ++clock);
  store.markSeatSwitched(++clock);
  enqueue('one'); await router.pump();
  assert.equal(withoutMarker(prompts[0]!), '[heya 设置] 分工变了（座位开关）：写代码 codex；评审 doubao；起草 doubao。已停用、不要派：qoder。以后按这个顺序点名座位。\n\none');
  assert.equal(store.pendingSeatSwitchNotice(session), false);
  store.transitionAgentRequests(['one'], 'sent', undefined, ++clock); store.transitionAgentRequests(['one'], 'answered', undefined, ++clock);
  enqueue('two'); await router.pump();
  assert.equal(withoutMarker(prompts[1]!), 'two');
  store.transitionAgentRequests(['two'], 'sent', undefined, ++clock); store.transitionAgentRequests(['two'], 'answered', undefined, ++clock);
  off = new Set();
  store.markSeatSwitched(++clock);
  enqueue('three'); await router.pump();
  assert.equal(withoutMarker(prompts[2]!), '[heya 设置] 分工变了（座位开关）：写代码 codex → qoder；评审 qoder → doubao；起草 doubao。以后按这个顺序点名座位。\n\nthree');
});

test('App: PUT /api/seats/disabled switches, logs and shows up in the seat status', async t => {
  const home = temp(t, 'heya-seat-switch-app-'), previous = process.env.HEYA_HOME, path = join(home, 'seats.local.json');
  process.env.HEYA_HOME = home;
  writeFileSync(path, OVERRIDE);
  const store = new Store(join(home, 'heya.db')), logs: string[] = [], now = 1_000_000;
  let aiwConfig: { path: string; home: string } | undefined = { path, home };
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, seatRoles: roles, mainSeat: 'claude-opus', log: line => { logs.push(line); },
    get aiwConfig() { return aiwConfig; } });
  const key = deviceKey(), device = 'w'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result!: { status: number; body: any };
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result;
  };
  const states = async () => (await call('GET', '/api/seats/status')).body.seats.map((seat: { name: string; disabled: boolean; switchable: boolean }) => [seat.name, seat.disabled, seat.switchable]);
  assert.deepEqual(await states(), [['claude-opus', false, false], ['codex', false, true], ['qoder', false, true], ['doubao', false, true]]);
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'codex', disabled: true }), { status: 200, body: { name: 'codex', disabled: true, changed: true } });
  assert.deepEqual(await states(), [['claude-opus', false, false], ['codex', true, true], ['qoder', false, true], ['doubao', false, true]]);
  assert.ok(store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get('seat:codex'));
  assert.equal(store.pendingSeatSwitchNotice({ id: 1, createdAt: 0 }), true);
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'codex', disabled: false }), { status: 200, body: { name: 'codex', disabled: false, changed: true } });
  assert.equal(store.db.prepare('SELECT 1 FROM pauses WHERE target=?').get('seat:codex'), undefined);
  for (const body of [{ name: 'codex' }, { name: 'codex', disabled: 'yes' }, { name: 1, disabled: true }, { name: 'codex', disabled: true, extra: 1 }])
    assert.deepEqual(await call('PUT', '/api/seats/disabled', body), { status: 400, body: { error: 'invalid' } });
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'missing', disabled: true }), { status: 400, body: { error: 'seat' } });
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'claude-opus', disabled: true }), { status: 200, body: { name: 'claude-opus', disabled: true, changed: true } });
  writeFileSync(path, '{');
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'codex', disabled: true }), { status: 200, body: { name: 'codex', disabled: true, changed: true } });
  assert.deepEqual(await states(), [['claude-opus', true, false], ['codex', true, false], ['qoder', false, false], ['doubao', false, false]]);
  aiwConfig = undefined;
  assert.deepEqual(await call('PUT', '/api/seats/disabled', { name: 'codex', disabled: true }), { status: 200, body: { name: 'codex', disabled: true, changed: false } });
  assert.deepEqual(logs.filter(line => line.includes('seat-switch')), [
    `app seat-switch device=${device} seat=codex disabled=true changed=true`,
    `app seat-switch device=${device} seat=codex disabled=false changed=true`,
    `app seat-switch device=${device} seat=claude-opus disabled=true changed=true`,
    `app seat-switch device=${device} seat=codex disabled=true changed=true`,
    `app seat-switch device=${device} seat=codex disabled=true changed=false`]);
  assert.equal(readFileSync(join(home, 'logs', 'seats.log'), 'utf8').trim().split('\n').length, 5);
  assert.ok(!logs.join('\n').includes(home));
});

test('App: PUT /api/dispatch turns dispatch off for a while or for good and back on, the way aiw off / on do', async t => {
  const home = temp(t, 'heya-dispatch-app-'), state = join(home, 'aiw-state'), file = join(state, 'dispatch.json');
  mkdirSync(state);
  const store = new Store(join(home, 'heya.db')), logs: string[] = [];
  const now = new Date(2026, 9, 29, 18, 30).getTime();
  let aiwState: string | undefined = state;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, seatRoles: roles, mainSeat: 'claude-opus', log: line => { logs.push(line); },
    get aiwState() { return aiwState; }, dispatchLogHome: home });
  const key = deviceKey(), device = 'd'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); });
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result!: { status: number; body: any };
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result;
  };
  const midnight = new Date(2026, 9, 30).getTime();
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: true }), { status: 200, body: { off: true, until: midnight } });
  const record = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([record.off, record.until, record.since, typeof record.host], [true, midnight / 1000, now / 1000, 'string'], 'dispatch.py writes seconds');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual((await call('GET', '/api/seats/status')).body.dispatch, { off: true, until: midnight });
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: true, for: '2h' }), { status: 200, body: { off: true, until: now + 2 * 3600_000 } });
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: true, for: 'forever' }), { status: 200, body: { off: true, until: null } });
  assert.deepEqual((await call('GET', '/api/seats/status')).body.dispatch, { off: true, until: null });
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: false }), { status: 200, body: { off: false, until: null } });
  assert.throws(() => statSync(file));
  assert.deepEqual((await call('GET', '/api/seats/status')).body.dispatch, { off: false, until: null });
  // Already on: still fine.
  assert.equal((await call('PUT', '/api/dispatch', { off: false })).status, 200);
  for (const body of [{}, { off: 'yes' }, { off: true, for: '3d' }, { off: false, for: '2h' }, { off: true, extra: 1 }])
    assert.deepEqual(await call('PUT', '/api/dispatch', body), { status: 400, body: { error: 'invalid' } }, JSON.stringify(body));
  rmSync(state, { recursive: true });
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: true }), { status: 503, body: { error: 'aiw-state' } });
  aiwState = undefined;
  assert.deepEqual(await call('PUT', '/api/dispatch', { off: true }), { status: 503, body: { error: 'aiw-state' } });
  assert.deepEqual(readFileSync(join(home, 'logs', 'seats.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line).dispatch), ['off', 'off', 'off', 'on', 'on']);
  assert.equal(logs.filter(line => line.startsWith('app dispatch-switch') && line.includes('failed')).length, 1);
  assert.ok(!logs.join('\n').includes(home));
});

test('heya seat list | off | on: from the terminal or a task, through the configured override', t => {
  const home = temp(t, 'heya-seat-cli-'), path = join(home, 'aiw', 'seats.local.json');
  mkdirSync(join(home, 'aiw'));
  writeFileSync(path, OVERRIDE);
  const config = (more: Record<string, unknown>) => writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') },
    agent: { seat: 'claude-opus', runtime: 'hc' }, seats: Object.fromEntries(Object.entries(seats).map(([name, { canMain, canLead, ...seat }]) => [name, seat])), ...more }));
  config({ aiwConfig: path });
  assert.equal(readConfig(home).aiwConfig, path);
  const env: NodeJS.ProcessEnv = { ...process.env, HEYA_HOME: home };
  delete env.HEYA_AGENT_TOKEN;
  const run = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ['src/cli.ts', 'seat', ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
  assert.deepEqual(run(['list']).stdout.trim().split('\n'), ['claude-opus\tOpus 5.5\t不归 aiw 派单', 'codex\tCodex\t在用', 'qoder\tQoder\t在用', 'doubao\t豆包\t在用']);
  const off = run(['off', 'qoder']);
  assert.equal(off.status, 0); assert.equal(off.stdout.trim(), 'qoder 已停用');
  assert.equal(run(['off', 'qoder']).stdout.trim(), 'qoder 本来就是停用的');
  assert.deepEqual(JSON.parse(run(['list', '--json']).stdout).seats[2], { name: 'qoder', label: 'Qoder', disabled: true, switchable: true });
  const store = new Store(join(home, 'heya.db'));
  assert.equal(store.pendingSeatSwitchNotice({ id: 1, createdAt: 0 }), true);
  store.close();
  // A task's AI switches seats too since #714 ().
  const inside = run(['on', 'qoder'], { HEYA_AGENT_TOKEN: 'fake-seat-cli-token' });
  assert.equal(inside.status, 0); assert.equal(inside.stdout.trim(), 'qoder 已启用');
  assert.equal(run(['list'], { HEYA_AGENT_TOKEN: 'fake-seat-cli-token' }).status, 0);
  assert.equal(run(['on', 'qoder']).stdout.trim(), 'qoder 本来就在用');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).seats, JSON.parse(OVERRIDE).seats);
  for (const [args, message] of [[['off', 'missing'], /没有这个座位/], [['off'], /用法/], [['toggle', 'qoder'], /用法/]] as const) {
    const result = run([...args]);
    assert.equal(result.status, 1); assert.match(result.stderr, message);
  }
  assert.equal(readFileSync(join(home, 'logs', 'seats.log'), 'utf8').trim().split('\n').length, 4);
  writeFileSync(path, '{ "seats": broken');
  const broken = run(['off', 'qoder']);
  assert.equal(broken.status, 0); assert.equal(broken.stdout.trim(), 'qoder 已停用');
  assert.ok(!broken.stderr.includes(home));
  config({});
  assert.match(run(['list']).stderr, /没有配置 aiwConfig/);
  config({ aiwConfig: 'relative/path' });
  assert.match(run(['list']).stderr, /Invalid config: aiwConfig/);
});

test('heya task allow: the main session changes an open task\'s dispatch list', async t => {
  const home = temp(t, 'heya-task-allow-');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const token = generateAgentToken(), taskToken = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  let off = new Set(['codex', 'qoder', 'doubao']);
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, disabledSeats: () => off, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} } });
  const call = (tok: string, payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token: tok, payload }, new AbortController().signal);
  // Started while every dispatch seat was off: nothing on its list.
  assert.deepEqual(await call(token, { action: 'start', title: 'T', prompt: 'P' }), { ok: true, id: 1 });
  assert.deepEqual(JSON.parse(store.agentTask(1)!.allow!), { write: null, review: null, draft: null });
  const ts = store.createAgentSession({ logical: 'task:1', kind: 'claude', cwd: home, agentName: 'task', tokenHash: hashAgentToken(taskToken) });
  store.updateAgentSessionIds(ts.id, { sessionId: 'task-id' });
  const bash = (command: string) => server.handle({ v: 1, op: 'pretool', token: taskToken, payload: { session_id: 'task-id', tool_name: 'Bash', tool_use_id: `c-${command.length}-${Math.random()}`, tool_input: { command } } }, new AbortController().signal);
  off = new Set();
  const emptyList = await bash('aiw codex . 30 f');
  assert.equal(emptyList.decision, 'deny');
  assert.match(JSON.stringify(emptyList), /权限超过|能用的是：无/);
  // A task cannot widen its own list.
  assert.deepEqual(await call(taskToken, { action: 'allow', id: 1, allow: 'write=codex' }), { ok: false, error: 'not-main' });
  assert.deepEqual(await call(token, { action: 'allow', id: 1, allow: 'write=nobody' }), { ok: false, error: 'allow' });
  assert.deepEqual(await call(token, { action: 'allow', id: 9, allow: 'write=codex' }), { ok: false, error: 'no-task' });
  off = new Set(['qoder']);
  assert.deepEqual(await call(token, { action: 'allow', id: 1, allow: 'review=qoder' }), { ok: false, error: 'seat-disabled' });
  assert.deepEqual(await call(token, { action: 'allow', id: 1, allow: 'write=codex+doubao' }),
    { ok: true, id: 1, allow: { write: 'codex+doubao', review: null, draft: null } });
  assert.deepEqual(await bash('aiw codex . 30 f'), { decision: 'allow' });
  // Past the list check; the free-seat file check comes next.
  assert.doesNotMatch(JSON.stringify(await bash('aiw doubao . 30 f')), /不能派给/);
  const blocked = await bash('aiw qoder . 30 f');
  assert.equal(blocked.decision, 'deny');
  assert.match(JSON.stringify(blocked), /权限超过|已被用户停用/);
  assert.match(store.queuedAgentRequests('task:1').at(-1)!.content, /派单名单改了，以后按这个来：写代码 codex、doubao；评审 不用；起草不用/);
  // In a turn of the owner's, what heya sends names the owner's message.
  store.enqueueAgentRequest({ requestId: 'discord:o1', logical: 'main', destination: 'owner', replyTo: 'o1', content: '放行评审', provenance: { kind: 'owner' } }, 1700);
  store.transitionAgentRequests(['discord:o1'], 'sending', { batchId: 'b2', sessionRow: main.id }, 1700);
  assert.equal((await call(token, { action: 'allow', id: 1, allow: 'review=doubao' })).ok, true);
  assert.deepEqual(requestProvenance(store.queuedAgentRequests('task:1').at(-1)!), { kind: 'dispatch', task: 1, event: 'relay', note: 'allow', cause: 'discord:o1' });
  store.setAgentTaskStatus(1, 'closed', 2000);
  assert.deepEqual(await call(token, { action: 'allow', id: 1, allow: 'draft=doubao' }), { ok: false, error: 'closed' });
});

test('a write dispatch into a directory an open task works in is refused', async t => {
  const home = temp(t, 'heya-dispatch-busy-');
  const shared = join(home, 'tasks'), repo = join(home, 'repo'), other = join(home, 'other');
  for (const dir of [shared, join(repo, 'sub'), other]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, 'brief.md'), '画面升级');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const token = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'main', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, disabledSeats: () => new Set(), ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log() {}, destination: () => 'owner', tasks: { defaultCwd: shared, kinds: ['claude', 'codex'], poke() {} } });
  const call = (tok: string, payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token: tok, payload }, new AbortController().signal);
  let serial = 0;
  const bash = (tok: string, sid: string, command: string) => server.handle({ v: 1, op: 'pretool', token: tok, payload: { session_id: sid, cwd: home, tool_name: 'Bash', tool_use_id: `b-${++serial}`, tool_input: { command } } }, new AbortController().signal);
  assert.deepEqual(await call(token, { action: 'start', title: '画面', prompt: 'P', cwd: repo }), { ok: true, id: 1 });
  assert.deepEqual(await call(token, { action: 'start', title: '杂事', prompt: 'P' }), { ok: true, id: 2 });
  const busy = await bash(token, 'main-id', `aiw codex ${repo} 600 brief.md`);
  assert.equal(busy.decision, 'deny');
  assert.match(JSON.stringify(busy), /任务 #1（画面）正在 .*repo 里干活/);
  assert.equal((await bash(token, 'main-id', `aiw codex ${join(repo, 'sub')} 600 brief.md`)).decision, 'deny');
  // Read-only, isolated, elsewhere, or the shared task directory: no clash.
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${repo} 600 brief.md --ro`), { decision: 'allow' });
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${repo} 600 brief.md --worktree`), { decision: 'allow' });
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${other} 600 brief.md`), { decision: 'allow' });
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${shared} 600 brief.md`), { decision: 'allow' });
  // The task itself may hand its own directory out.
  const taskToken = generateAgentToken();
  const ts = store.createAgentSession({ logical: 'task:1', kind: 'claude', cwd: repo, agentName: 'task', tokenHash: hashAgentToken(taskToken) });
  store.updateAgentSessionIds(ts.id, { sessionId: 'task-id' });
  assert.deepEqual(await bash(taskToken, 'task-id', `aiw codex ${repo} 600 brief.md`), { decision: 'allow' });
  store.setAgentTaskStatus(1, 'closed', 2000);
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${repo} 600 brief.md`), { decision: 'allow' });
  // A task that only reads there, or works in a worktree of its own, changes nothing there.
  assert.deepEqual(await call(token, { action: 'start', title: '看看', prompt: 'P', cwd: repo, dirFree: 'ro' }), { ok: true, id: 3 });
  assert.deepEqual(await call(token, { action: 'start', title: '旁边改', prompt: 'P', cwd: repo, dirFree: 'worktree' }), { ok: true, id: 4 });
  assert.deepEqual(await bash(token, 'main-id', `aiw codex ${repo} 600 brief.md`), { decision: 'allow' });
});
