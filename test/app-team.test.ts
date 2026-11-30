import { pickTeam } from '../src/team/pick.ts';
import { policy } from '../src/team/policy.ts';
import { currentRoster } from '../src/team/context.ts';
import { createReviewModel } from '../src/core/review.ts';
import { switchTaskSeat } from '../src/agent/tasks.ts';
import { taskPresentation } from '../src/channels/app/tasks.ts';
import { SEAT_FAULT_MS } from '../src/store/seat-faults.ts';
import { parsePickKey } from '../src/agents/catalog.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { catalogFixture } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { transportName } from '../src/agents/aiw-table.ts';

// The active catalog: a and b are codex seats with aiw rows; c is a Claude seat outside the
// dispatch table (it leads and chats, and cannot take handed-over work). a/b/c stay the names
// the App and the tests use, through seat aliases.
const pick = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
const pa = pick('codex', 'a', 'gpt-6.1-sol'), pb = pick('codex', 'b', 'gpt-6.1-sol'), pc = pick('claude-code', 'c', 'claude-opus-5-5');
const catalog: Catalog = {
  codex: { label: 'Codex', runner: 'codex', accounts: {
    a: { label: 'A', cost: 'subscription', private: true, models: [{ id: 'gpt-6.1-sol', label: 'Sol', efforts: ['low', 'high'] }] },
    b: { label: 'B', cost: 'subscription', private: true, models: [{ id: 'gpt-6.1-sol', label: 'Sol', efforts: ['low', 'high'] }] },
  } },
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    c: { label: 'C', cost: 'subscription', private: true, models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['low', 'high'] }] },
  } },
};
const row = (name: string, pick: Pick) => ({ kind: 'cli', adapter: 'codex', model: pick.model,
  agent_pick: pickKey(pick), argv_rw: ['write'], argv_ro: ['read'], label: name });
// One row per name the catalog generates (rw/ro/text) plus the old alias, so the page and the
// rules see a dispatchable model; c has no row in the effective table and cannot take work.
const aiwRows = (pick: Pick, name: string) => Object.fromEntries([
  [name, row(name, pick)],
  ...([undefined, 'low', 'high'] as const).flatMap(effort => (['rw', 'ro', 'text'] as const).map(mode =>
    [transportName({ ...pick, ...(effort ? { effort } : {}) }, mode), row(name, pick)])),
]);
function fixture(t: TestContext, active = true) {
  const f = catalogFixture(t, { catalog, main: pa,
    aliases: { a: pa, b: pb, c: pc },
    aiw: { seats: { ...aiwRows(pa, 'a'), ...aiwRows(pb, 'b') }, fallback: {} } });
  const { home, store, seats } = f, now = 1000000;
  const app = new AppChannel({ store, config: { port: 0 }, seats, seatRoles: { write: ['a'], review: ['b'], draft: [] }, now: () => now, log() {},
    taskStart: { defaultCwd: home, kinds: ['codex'], destination: () => 'app', poke() {}, classifier: {
      source: { id: 'tool:test', kind: 'tool', label: 'Test', vendor: 'test', trusted: true },
      model: createReviewModel({ provider: 'faux', responses: [JSON.stringify({ kind: '写代码', lane: 'write', seats: ['a'] })], tokensPerSecond: 10000 }),
    } } });
  const key = deviceKey(), device = 'd'.repeat(22);
  store.createAppPairing(appCodeHash('test'), now + 1000, now);
  store.claimAppPairing(appCodeHash('test'), { id: device, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  if (active) store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => app.stop());
  async function call(method: string, pathname: string, body?: unknown, remoteAddress = '127.0.0.1', forwarded = false) {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method, pathname, path: pathname, query: new URLSearchParams(), via: remoteAddress === '127.0.0.1' && !forwarded ? 'local' : 'proxy', remoteAddress, body: Buffer.from(text),
      headers: { ...signedHeaders(key, method, pathname, { device, timestamp: now, body: text }), ...(forwarded ? { 'x-forwarded-for': '127.0.0.1' } : {}) } }, response, new AbortController().signal);
    return result;
  }
  return { call, store, home, seats };
}

test('A3: registered HTTP routes, concurrent old revision returns 409 and latest rule', async t => {
  const f = fixture(t);
  assert.equal((await f.call('GET', '/app/team')).status, 200);
  assert.equal((await f.call('GET', '/app/ais')).status, 200);
  const input = { kind: '写代码', lane: 'write', seats: ['a'], expectedRevision: null };
  const first = await f.call('POST', '/app/team/rules', input); assert.equal(first.status, 200); assert.equal(first.body.revision, 1);
  const updates = await Promise.all([f.call('POST', `/app/team/rules/${first.body.id}`, { ...input, seats: ['b'], expectedRevision: 1 }),
    f.call('POST', `/app/team/rules/${first.body.id}`, { ...input, expectedRevision: 1 })]);
  assert.deepEqual(updates.map(result => result.status).sort(), [200, 409]);
  const success = updates.find(result => result.status === 200)!, conflict = updates.find(result => result.status === 409)!;
  assert.deepEqual(conflict.body.conflict, success.body); assert.equal(success.body.revision, 2);
  assert.equal((await f.call('DELETE', `/app/team/rules/${first.body.id}`, { expectedRevision: 1 })).status, 409);
  assert.equal((await f.call('DELETE', `/app/team/rules/${first.body.id}`, { expectedRevision: 2 })).status, 200);
});

test('A3: from-task uses confirmed kind, updates instead of duplicates, and keeps revision conflict', async t => {
  const f = fixture(t), task = f.store.createAgentTask({ title: 'T', cwd: f.home, kind: 'codex', model: null, effort: null, outlet: 'owner' }, () => 'P', 1);
  const input = { taskId: task.id, kind: '调查', lane: 'review', seats: ['b'], expectedRevision: null };
  const first = await f.call('POST', '/app/team/rules/from-task', input); assert.equal(first.status, 200);
  const next = await f.call('POST', '/app/team/rules/from-task', { ...input, seats: ['a'], expectedRevision: 1 }); assert.equal(next.status, 200);
  assert.equal(next.body.id, first.body.id); assert.equal(next.body.revision, 2);
  assert.equal((await f.call('POST', '/app/team/rules/from-task', { ...input, expectedRevision: 1 })).status, 409);
  assert.equal((await f.call('GET', '/app/team')).body.rules.length, 1);
});

test('signed phones can draft rules and pause AI', async t => {
  const f = fixture(t);
  assert.equal((await f.call('GET', '/app/team', undefined, '192.0.2.1')).status, 200);
  assert.equal((await f.call('GET', '/app/team', undefined, '127.0.0.1', true)).status, 200);
  assert.equal((await f.call('GET', '/app/team')).body.draftOn, true);
  const draft = await f.call('POST', '/app/team/rules/draft', { text: '写代码先用 a' }, '192.0.2.1');
  assert.equal(draft.status, 200); assert.equal(draft.body.kind, '写代码');
  assert.equal((await f.call('GET', '/app/team')).body.rules.length, 0, 'draft is not saved');
  const saved = await f.call('POST', '/app/team/rules', { ...draft.body, expectedRevision: null }, '192.0.2.1');
  assert.equal(saved.status, 200);
  const edit = { kind: '写代码', lane: 'review', seats: ['b', 'a'], expectedRevision: saved.body.revision };
  assert.equal((await f.call('POST', `/app/team/rules/${saved.body.id}`, edit, '127.0.0.1', true)).status, 200);
  assert.equal((await f.call('POST', `/app/team/rules/${saved.body.id}`, edit, '192.0.2.1')).status, 409);
  assert.equal((await f.call('POST', '/app/ais/pause', { seat: 'a', paused: true }, '192.0.2.1')).status, 200);
  assert.equal((await f.call('POST', '/app/ais/pause', { seat: 'a', paused: true }, '127.0.0.1', true)).status, 200);
  assert.equal((await f.call('POST', '/app/ais/pause', { seat: 'a', paused: true })).status, 200);
  const remoteAis = await f.call('GET', '/app/ais', undefined, '192.0.2.1');
  assert.equal(remoteAis.status, 200);
  const ais = remoteAis.body;
  // One item a 号 beside the entries' sources, which keep their shape: every entry in exactly one.
  assert.ok(Array.isArray(ais.accounts) && ais.accounts.length > 0);
  assert.deepEqual(ais.accounts.flatMap((account: any) => account.entries).sort(), ais.sources.map((source: any) => source.id).sort());
  assert.equal(ais.sources.flatMap((source: any) => source.models).find((model: any) => String(model.seat).startsWith(`${pickKey(pa)}@`)).state, 'paused');
  assert.equal((await f.call('GET', '/api/seats/status')).body.seats.find((seat: any) => seat.name === 'a').disabled, true);
  assert.equal((await f.call('GET', '/api/seats/status')).body.seats.find((seat: any) => seat.name === 'a').state, 'paused');
  assert.equal((await f.call('POST', '/app/ais/pause', { source: 'codex/a', paused: true })).status, 200);
  assert.equal((await f.call('POST', '/app/ais/pause', { seat: 'a', paused: false })).status, 409);
});

test('policy timestamp conflict; the removed preference, fallback and source-preference routes are 404', async t => {
  const f = fixture(t), team = (await f.call('GET', '/app/team')).body;
  assert.equal(team.fallbackLabel, '默认分工');
  assert.equal(Object.hasOwn(team, 'preference'), false, 'the three-way preference is gone from the team snapshot');
  assert.equal((await f.call('POST', '/app/team/preference', { preference: 'quality', expectedUpdatedAt: team.updatedAt })).status, 404);
  assert.equal((await f.call('POST', '/app/team/fallback', { remove: true, expectedUpdatedAt: team.updatedAt })).status, 404);
  const next = await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: true, expectedUpdatedAt: team.updatedAt }); assert.equal(next.status, 200);
  assert.equal((await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: false, expectedUpdatedAt: team.updatedAt })).status, 409);
  assert.equal((await f.call('POST', '/app/ais/preferences', { source: 'codex/a', trusted: true })).status, 404);
});

test('POST /app/team/guard saves the owner guard toggle and validates it', async t => {
  const f = fixture(t), team = (await f.call('GET', '/app/team')).body;
  const on = await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: true, expectedUpdatedAt: team.updatedAt });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.guards['cross-vendor-review'], true);
  const read = (await f.call('GET', '/app/team')).body;
  assert.equal(read.guards['cross-vendor-review'], true);
  assert.ok(read.updatedAt > team.updatedAt);
  // An unknown guard, a non-boolean value and a missing timestamp are refused, not saved.
  assert.equal((await f.call('POST', '/app/team/guard', { guard: 'nope', enabled: true, expectedUpdatedAt: read.updatedAt })).status, 400);
  assert.equal((await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: 'yes', expectedUpdatedAt: read.updatedAt })).status, 400);
  assert.equal((await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: false })).status, 409);
  assert.equal((await f.call('GET', '/app/team')).body.guards['cross-vendor-review'], true);
  const off = await f.call('POST', '/app/team/guard', { guard: 'cross-vendor-review', enabled: false, expectedUpdatedAt: read.updatedAt });
  assert.equal(off.status, 200); assert.equal(off.body.guards['cross-vendor-review'], false);
});

test('rules reorder with revision checks and newly created rules append to that order', async t => {
  const f = fixture(t), create = async (kind: string) => (await f.call('POST', '/app/team/rules', { kind, lane: 'review', seats: ['b'], expectedRevision: null })).body;
  const a = await create('A'), b = await create('B');
  assert.equal((await f.call('POST', `/app/team/rules/${b.id}`, { before: a.id, expectedRevision: 1 })).status, 200);
  assert.equal((await f.call('POST', `/app/team/rules/${b.id}`, { before: null, expectedRevision: 1 })).status, 409);
  await create('C'); assert.deepEqual((await f.call('GET', '/app/team')).body.rules.map((rule: any) => rule.kind), ['B', 'A', 'C']);
});

function offeredTask(f: ReturnType<typeof fixture>) {
  const swap = () => {
    const task = f.store.createAgentTask({ title: 'habit', cwd: f.home, kind: 'codex', seat: 'a', model: null, effort: null,
      outlet: 'owner', pick: JSON.stringify({ kind: '写代码', by: 'auto', lanes: {} }) }, () => 'P', 1);
    assert.ok(!('error' in switchTaskSeat(f.store, task.id, { seat: 'b' }, f.seats)));
    return task;
  };
  swap(); return swap();
}
test('offer routes: signed phone accept creates task-origin rule and removes task data offer', async t => {
  const f = fixture(t), task = offeredTask(f);
  const offer = { kind: '写代码', lane: 'write', seat: 'b', label: 'Codex · B · Sol' };
  assert.deepEqual(taskPresentation(f.store, task).ruleOffer, offer);
  assert.deepEqual((await f.call('GET', `/api/tasks/${task.id}`)).body.task.ruleOffer, offer);
  const body = { taskId: task.id, expectedRevision: null };
  assert.equal((await f.call('POST', '/app/team/offers/accept', { taskId: task.id })).status, 400);
  const result = await f.call('POST', '/app/team/offers/accept', body, '192.0.2.1');
  assert.equal(result.status, 200); assert.deepEqual(result.body.seats, ['b']); assert.equal(result.body.origin, 'task');
  assert.equal(taskPresentation(f.store, task).ruleOffer, undefined);
  assert.equal((await f.call('GET', '/app/team')).body.rules.length, 1);
});
test('offer routes: concurrent rule edit conflicts; dismiss suppresses later offers', async t => {
  const f = fixture(t), task = offeredTask(f);
  await f.call('POST', '/app/team/rules', { kind: '写代码', lane: 'write', seats: ['a', 'b'], expectedRevision: null });
  const conflict = await f.call('POST', '/app/team/offers/accept', { taskId: task.id, expectedRevision: null });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.conflict.revision, 1);
  assert.ok(taskPresentation(f.store, task).ruleOffer);
  assert.equal((await f.call('POST', '/app/team/offers/dismiss', { taskId: task.id }, '127.0.0.1', true)).status, 200);
  assert.equal((await f.call('POST', '/app/team/offers/dismiss', { taskId: task.id })).status, 200);
  assert.equal((await f.call('POST', '/app/team/offers/dismiss', { taskId: task.id })).status, 200);
  assert.equal(taskPresentation(f.store, offeredTask(f)).ruleOffer, undefined);
  assert.equal((await f.call('POST', '/app/team/offers/accept', { taskId: task.id, expectedRevision: 1 })).status, 404);
});

test('phone team routes still reject pending and revoked devices', async t => {
  const f = fixture(t, false);
  for (const status of ['pending', 'revoked'] as const) {
    if (status === 'revoked') f.store.setAppDeviceStatus('d'.repeat(22), status);
    for (const [method, path, body] of [['GET', '/app/team', undefined], ['POST', '/app/ais/pause', { seat: 'a', paused: true }],
      ['POST', '/app/team/rules/draft', { text: '规则' }], ['POST', '/app/team/offers/dismiss', { taskId: 1 }],
      ['POST', '/app/team/rules/1', { kind: '写代码', lane: 'write', seats: ['a'], expectedRevision: 1 }]] as const) {
      const result = await f.call(method, path, body, '192.0.2.1');
      assert.equal(result.status, 403); assert.equal(result.body.error, status);
    }
  }
});


test('phone AI model menu uses the existing seat model endpoint', async t => {
  const f = fixture(t);
  const catalog = (await f.call('GET', '/api/seats', undefined, '192.0.2.1')).body.models;
  const option = catalog.seats.b.find((option: any) => option.efforts.length > 0);
  assert.ok(option);
  const result = await f.call('PUT', '/api/seats/model', { name: 'b', model: option.id, effort: option.efforts[0] }, '127.0.0.1', true);
  assert.equal(result.status, 200);
  assert.equal(result.body.model, option.id);
  assert.equal(result.body.effort, option.efforts[0]);
  // The pick is stored in the catalog's defaults and the page reads it back.
  const stored = f.store.prepare("SELECT value FROM agent_choice WHERE key='default:codex/b'").get();
  assert.equal(stored?.value, `${encodeURIComponent(option.id)}@${option.efforts[0]}`);
  const seat = (await f.call('GET', '/api/seats')).body.seats.find((row: { name: string }) => row.name === 'b');
  assert.equal(seat.model, option.id); assert.equal(seat.effort, option.efforts[0]);
});

test(': a rule cannot name an AI that takes no handed-over work', async t => {
  const f = fixture(t);
  for (const lane of ['write', 'review', 'draft']) {
    const refused = await f.call('POST', '/app/team/rules', { kind: '做图', lane, seats: ['a', 'c'], expectedRevision: null });
    assert.equal(refused.status, 400); assert.equal(refused.body.error, 'seats');
  }
  assert.equal((await f.call('GET', '/app/team')).body.rules.length, 0);
  const saved = await f.call('POST', '/app/team/rules', { kind: '做图', lane: 'write', seats: ['a'], expectedRevision: null });
  assert.equal(saved.status, 200);
  const edit = await f.call('POST', `/app/team/rules/${saved.body.id}`, { kind: '做图', lane: 'write', seats: ['c'], expectedRevision: saved.body.revision });
  assert.equal(edit.status, 400); assert.deepEqual((await f.call('GET', '/app/team')).body.rules[0].seats, ['a']);
  const ais = (await f.call('GET', '/app/ais')).body.sources.flatMap((source: any) => source.models);
  assert.equal(ais.find((model: any) => String(model.seat).startsWith(`${pickKey(pc)}@`)).dispatchable, false);
  assert.equal(ais.find((model: any) => String(model.seat).startsWith(`${pickKey(pa)}@`)).dispatchable, true);
});

test(': switching to an AI that takes no handed-over work offers no rule; a rule naming one moves on to the next', async t => {
  const f = fixture(t);
  for (let round = 0; round < 2; round++) {
    const task = f.store.createAgentTask({ title: 'habit', cwd: f.home, kind: 'codex', seat: 'a', model: null, effort: null,
      outlet: 'owner', pick: JSON.stringify({ kind: '写代码', by: 'auto', lanes: {} }) }, () => 'P', 1);
    assert.ok(!('error' in switchTaskSeat(f.store, task.id, { seat: 'c' }, f.seats)));
    assert.equal(taskPresentation(f.store, task).ruleOffer, undefined);
  }
  // A rule saved before the check: c is skipped, b takes the work.
  f.store.db.prepare("INSERT INTO team_rules(kind,lane,seats,origin,updatedAt,position) VALUES('做图','write','[\"c\",\"b\"]','typed',1,1)").run();
  const roster = currentRoster(f.store, f.seats);
  const picked = pickTeam({ kind: '做图', policy: policy(f.store), roster, dispatchOff: false });
  assert.equal(picked.allow.write, 'b'); assert.equal(picked.why.by, 'rule');
  f.store.db.prepare("UPDATE team_rules SET seats='[\"c\"]'").run();
  const none = pickTeam({ kind: '做图', policy: policy(f.store), roster, dispatchOff: false });
  assert.equal(none.allow.write, null); assert.equal(none.why.lanes.write.reason, '规则里的 AI 接不了这类活');
});

// /app/ais says a 号's last fault — a seat's, folded by the catalog entry the seat is — until 24 hours pass.
test('/app/ais: a 号 carries its last fault (上次使用时发现)', async t => {
  const f = fixture(t), now = 1000000;
  const [seat, row] = Object.entries(f.seats as Record<string, { source?: string }>).find(([, s]) => s.source)!;
  const pick = parsePickKey(row.source!)!, entry = `${pick.agent}/${pick.account}`;
  f.store.metadata(`seat-fault:${seat}`, { kind: 'quota', at: now - 5 });
  const accounts = (await f.call('GET', '/app/ais')).body.accounts as { entries: string[]; fault?: unknown }[];
  for (const account of accounts) assert.deepEqual(account.fault, account.entries.includes(entry) ? { kind: 'quota', at: now - 5 } : undefined);
  assert.equal(accounts.filter(account => account.fault).length, 1);
  f.store.metadata(`seat-fault:${seat}`, { kind: 'auth', at: now - SEAT_FAULT_MS });
  assert.ok(((await f.call('GET', '/app/ais')).body.accounts as { fault?: unknown }[]).every(account => account.fault === undefined), '24 hours on: none');
});
