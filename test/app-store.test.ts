import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appCodeHash, Store, type ConversationEvent } from '../src/store/index.ts';
import { hashAgentToken, generateAgentToken } from '../src/agent/token.ts';
import { rememberSecret } from '../src/security/redact.ts';

const OWNER = '111', HOME = '222', SECRET = 'fake-app-store-SECRET-4f1a';
const DAY = 86_400_000;
const outlets = { ownerUserId: OWNER, homeChannelId: HOME };

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-store-'));
  const path = join(home, 'heya.db');
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store = new Store(path);
  t.after(() => {
    store.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  return { home, path, get store() { return store; }, reopen() { store.close(); store = new Store(path); return store; } };
}
const session = (store: Store, logical = 'main', name = 'heya-main', now = 10) => store.createAgentSession({ logical, kind: 'claude',
  agentName: name, cwd: '/tmp/agent', tokenHash: hashAgentToken(generateAgentToken()) }, now);
const events = (store: Store) => store.eventsAfter(0, 1000);
const brief = (event: ConversationEvent) => [event.kind, event.outlet, event.requestId, event.text, event.data];
const key = (store: Store) => store.db.prepare('SELECT key FROM conversation_events ORDER BY id').all().map(row => String(row.key));
const device = (id: string, publicKey = `fake-key-${id}`) => ({ id, name: `phone ${id}`, publicKey, fingerprint: `FP-${id}` });

test('conversation events: nothing is recorded before setEventOutlets', t => {
  const { store } = fixture(t);
  session(store);
  store.enqueueAgentRequest({ requestId: 'discord:1', logical: 'main', destination: OWNER, replyTo: '1', content: 'hi' }, 20);
  store.enqueue('agent-notice:x', { to: OWNER, content: 'notice', replyTo: 'agent-notice:x', chunk: 0, chunks: 1 });
  store.createApproval('agent:1:s:u1', 'Bash', { command: 'rm -r x' }, OWNER, 60_000, 30);
  assert.deepEqual(events(store), []);
  assert.deepEqual(store.eventBounds(), { oldest: 0, watermark: 0 });
});

test('conversation events: inbound requests of the main session on owner outlets, once each, as the owner wrote them', t => {
  const { store } = fixture(t);
  rememberSecret(SECRET);
  store.setEventOutlets(outlets);
  const enqueue = (requestId: string, destination: string, content: string, logical = 'main') =>
    store.enqueueAgentRequest({ requestId, logical, destination, replyTo: requestId, content }, 100);
  enqueue('discord:1', OWNER, `hello ${SECRET} sk-abcdef123`);
  enqueue('app:6f1c', 'app', 'from the app');
  enqueue('cron:daily:2026-10-23', `channel:${HOME}`, '[定时任务 daily] 看日程');
  // Not recorded: another channel, task reports, handoffs, tasks, and a repeated request ID.
  enqueue('discord:2', 'channel:333', 'public channel');
  enqueue('task-report:abc', OWNER, 'report');
  enqueue('handoff:1', 'handoff', 'write a handoff');
  enqueue('task:1:1', OWNER, 'task prompt', 'task:1');
  enqueue('discord:1', OWNER, 'changed later');
  assert.deepEqual(events(store).map(brief), [
    ['in', OWNER, 'discord:1', 'hello fake-app-store-SECRET-4f1a sk-abcdef123', { via: 'discord' }],
    ['in', 'app', 'app:6f1c', 'from the app', { via: 'app' }],
    ['in', `channel:${HOME}`, 'cron:daily:2026-10-23', '[定时任务 daily] 看日程', { via: 'schedule' }],
  ]);
  assert.deepEqual(key(store), ['in:discord:1', 'in:app:6f1c', 'in:cron:daily:2026-10-23']);
  assert.equal(store.agentRequest('discord:1')!.content, `hello ${SECRET} sk-abcdef123`, 'the request itself is unchanged');
  assert.equal(events(store)[0].createdAt, 100);
  // The request and its event share one transaction: an outer rollback drops both.
  store.db.exec('BEGIN IMMEDIATE');
  enqueue('discord:3', OWNER, 'rolled back');
  store.db.exec('ROLLBACK');
  assert.equal(store.agentRequest('discord:3'), undefined);
  assert.equal(events(store).length, 3);
  // Inside a caller's transaction the savepoint commits with it.
  store.db.exec('BEGIN IMMEDIATE');
  enqueue('discord:4', OWNER, 'committed');
  store.db.exec('COMMIT');
  assert.deepEqual(key(store).at(-1), 'in:discord:4');
});

test('conversation events: an owner message is recorded as it arrives, by the rules of the main session\'s requests', t => {
  const { store } = fixture(t);
  rememberSecret(SECRET);
  store.recordInEvent('discord:0', OWNER, 'before setEventOutlets', 50);
  assert.deepEqual(events(store), []);
  store.setEventOutlets(outlets);
  store.recordInEvent('discord:1', OWNER, `/status ${SECRET} sk-abcdef123`, 100);
  store.recordInEvent('app:6f1c', 'app', '批准', 110);
  store.recordInEvent('discord:2', `channel:${HOME}`, '选 A', 120);
  // Not recorded: another channel, a source that is not the owner's typing, and the same request again.
  store.recordInEvent('discord:3', 'channel:333', '/status', 130);
  store.recordInEvent('handoff:1', OWNER, 'write a handoff', 140);
  store.recordInEvent('discord:1', OWNER, 'changed later', 150);
  assert.deepEqual(events(store).map(brief), [
    ['in', OWNER, 'discord:1', '/status fake-app-store-SECRET-4f1a sk-abcdef123', { via: 'discord' }],
    ['in', 'app', 'app:6f1c', '批准', { via: 'app' }],
    ['in', `channel:${HOME}`, 'discord:2', '选 A', { via: 'discord' }],
  ]);
  assert.deepEqual(key(store), ['in:discord:1', 'in:app:6f1c', 'in:discord:2']);
  assert.deepEqual(events(store).map(event => event.createdAt), [100, 110, 120]);
  assert.deepEqual(store.eventBounds(), { oldest: 1, watermark: 3 });
  // An event is not an acceptance.
  for (const id of ['discord:0', 'discord:1', 'app:6f1c', 'discord:3']) assert.equal(store.hasRequest(id), false, id);
  // The message then entering the main session keeps the event it arrived with, and uses up no ID.
  store.enqueueAgentRequest({ requestId: 'app:6f1c', logical: 'main', destination: 'app', replyTo: 'app:6f1c', content: '批准' }, 200);
  assert.equal(store.agentRequest('app:6f1c')!.status, 'queued');
  assert.deepEqual(key(store), ['in:discord:1', 'in:app:6f1c', 'in:discord:2']);
  assert.deepEqual(store.eventBounds(), { oldest: 1, watermark: 3 });
});

test('conversation events: a new main session is recorded; tasks and failed creations are not', t => {
  const { store } = fixture(t);
  const first = session(store, 'main', 'heya-main-a', 5);
  store.setEventOutlets({ ownerUserId: OWNER });
  assert.throws(() => session(store, 'main', 'heya-main-b'), /UNIQUE/);
  assert.deepEqual(events(store), []);
  store.setAgentSessionStatus(first.id, 'ended', 20);
  const second = session(store, 'main', 'heya-main-c', 30);
  session(store, 'task:1', 'heya-task-a', 40);
  assert.deepEqual(events(store).map(event => ({ ...event })), [
    { id: 1, kind: 'session', outlet: '', requestId: null, text: '', data: null, createdAt: 30 },
  ]);
  assert.deepEqual(key(store), [`session:${second.id}`]);
});

test('conversation events: outbound messages on owner outlets with their type, whole and redacted', t => {
  const { store, home } = fixture(t);
  rememberSecret(SECRET);
  store.setEventOutlets(outlets);
  const row = session(store);
  const request = (id: string, destination = OWNER) =>
    store.enqueueAgentRequest({ requestId: `discord:${id}`, logical: 'main', destination, replyTo: id, content: id }, 10);
  for (const id of ['r1', 'r2', 'r3']) request(id);
  // A reply longer than Discord's limit: three outbox rows, one whole event.
  const long = `${'甲'.repeat(1990)}\n${SECRET}\n${'乙'.repeat(2500)}`;
  store.transitionAgentRequests(['discord:r1'], 'sending', { batchId: 'b1', sessionRow: row.id }, 20);
  assert.equal(store.enqueueAgentReply('stop:1', { to: OWNER, content: long, replyTo: 'r1', chunk: 0, chunks: 1 }, ['discord:r1'], 30), true);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM outbox WHERE sourceReplyId='stop:1'").get()!.n, 3);
  // A turn that ended without a reply closes with heya's notice.
  store.transitionAgentRequests(['discord:r2'], 'sending', { batchId: 'b2', sessionRow: row.id }, 40);
  store.enqueueAgentReply('failure:1', { to: OWNER, content: 'API 出错', replyTo: 'r2', chunk: 0, chunks: 1 }, ['discord:r2'], 50, 'uncertain');
  store.enqueue('agent-notice:rotated', { to: `channel:${HOME}`, content: '换了新会话', replyTo: 'agent-notice:rotated', chunk: 0, chunks: 1 });
  store.enqueue('agent-notice:public', { to: 'channel:333', content: 'not the owner outlet', replyTo: 'x', chunk: 0, chunks: 1 });
  store.createApproval('agent:1:s:u1', 'Bash', { command: 'rm -r x' }, OWNER, 60_000, 60, preview => `批准吗？${preview}`);
  store.createAgentQuestion({ callId: 'agent:1:s:q1', logical: 'main', destination: 'app', kind: 'ask',
    questions: [{ question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, 60_000, 70);
  store.createAgentQuestion({ callId: 'agent:1:s:q2', logical: 'main', destination: 'app', kind: 'plan',
    questions: [{ question: '计划正文', options: [], multiSelect: false }] }, 60_000, 75);
  const image = join(home, 'shot.png');
  writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  store.enqueueImage('agent-image:1', 'app', image, '截图说明', 80);
  store.transitionAgentRequests(['discord:r3'], 'sending', { batchId: 'b3', sessionRow: row.id }, 85);
  store.markAgentRequestsUncertain(['discord:r3'], 'agent-notice:uncertain:b3',
    { to: OWNER, content: '不确定有没有送到', replyTo: 'agent-notice:uncertain:b3', chunk: 0, chunks: 1 }, 90);
  // Already sent: no second event.
  store.enqueue('agent-notice:rotated', { to: `channel:${HOME}`, content: 'again', replyTo: 'agent-notice:rotated', chunk: 0, chunks: 1 });
  const out = events(store).filter(event => event.kind === 'out');
  assert.deepEqual(out.map(event => [event.outlet, event.data!.type]), [
    [OWNER, 'reply'], [OWNER, 'notice'], [`channel:${HOME}`, 'notice'], [OWNER, 'approval'], ['app', 'question'], ['app', 'question'],
    ['app', 'image'], [OWNER, 'notice'],
  ]);
  assert.equal(out[0].text, long.replace(SECRET, '***'));
  assert.equal(out[0].requestId, null);
  assert.equal(out[0].createdAt, 30);
  const approvalRow = store.db.prepare('SELECT content FROM outbox WHERE approvalId IS NOT NULL').get()!;
  assert.equal(out[3].text, String(approvalRow.content));
  assert.match(out[4].text, /^heya 提问：选哪个？/);
  assert.equal(out[6].text, '截图说明');
  assert.ok(key(store).filter(item => item.startsWith('out:')).every(item =>
    store.db.prepare('SELECT 1 FROM outbox WHERE sourceReplyId=?').get(item.slice(4)) !== undefined), 'the key names the outbox source');
  assert.ok(!JSON.stringify(events(store)).includes(SECRET));
});

test('conversation events: IDs are never reused and the watermark never goes down', t => {
  const f = fixture(t);
  f.store.setEventOutlets(outlets);
  const add = (id: string, at: number) => f.store.enqueueAgentRequest({ requestId: `discord:${id}`, logical: 'main', destination: OWNER, replyTo: id, content: id }, at);
  add('a', 1); add('b', 2); add('c', 3);
  assert.deepEqual(f.store.eventBounds(), { oldest: 1, watermark: 3 });
  f.store.cleanup(100 * DAY, '2026-10-23');
  assert.deepEqual(events(f.store), []);
  assert.deepEqual(f.store.eventBounds(), { oldest: 0, watermark: 3 });
  const store = f.reopen();
  store.setEventOutlets(outlets);
  add('d', 100 * DAY);
  assert.deepEqual(events(store).map(event => event.id), [4]);
  assert.deepEqual(store.eventBounds(), { oldest: 4, watermark: 4 });
  // A repeated request writes nothing and uses up no ID.
  add('d', 100 * DAY);
  assert.deepEqual(store.eventBounds(), { oldest: 4, watermark: 4 });
});

test('conversation events: pages after an ID ascend, pages before an ID descend', t => {
  const { store } = fixture(t);
  store.setEventOutlets(outlets);
  for (let i = 1; i <= 5; i++) store.enqueueAgentRequest({ requestId: `app:c${i}`, logical: 'main', destination: 'app', replyTo: `app:c${i}`, content: `m${i}` }, i);
  const ids = (list: ConversationEvent[]) => list.map(event => event.id);
  assert.deepEqual(ids(store.eventsAfter(0, 2)), [1, 2]);
  assert.deepEqual(ids(store.eventsAfter(2, 10)), [3, 4, 5]);
  assert.deepEqual(store.eventsAfter(5, 10), []);
  assert.deepEqual(ids(store.eventsBefore(undefined, 2)), [5, 4]);
  assert.deepEqual(ids(store.eventsBefore(4, 2)), [3, 2]);
  assert.deepEqual(ids(store.eventsBefore(2, 10)), [1]);
  assert.deepEqual(store.eventsBefore(1, 10), []);
  assert.deepEqual({ ...store.eventsBefore(undefined, 1)[0] }, { id: 5, kind: 'in', outlet: 'app', requestId: 'app:c5', text: 'm5', data: { via: 'app' }, createdAt: 5 });
  for (const [cursor, limit] of [[-1, 1], [1.5, 1], [0, -1], [0, Number.NaN]]) {
    assert.throws(() => store.eventsAfter(cursor, limit), /^Error: Invalid conversation event page$/);
    assert.throws(() => store.eventsBefore(cursor, limit), /^Error: Invalid conversation event page$/);
  }
});

test('app pairing: a code is used once, before it expires, for a key no device has used', t => {
  const f = fixture(t), store = f.store, code = 'fake-pairing-code-SECRET', hash = appCodeHash(code);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.throws(() => store.createAppPairing(code, 1000, 0), (error: Error) => {
    assert.equal(error.message, 'Invalid app pairing code hash');
    return true;
  });
  const id = store.createAppPairing(hash, 1000, 0);
  assert.deepEqual({ ...store.appPairing(id) }, { id, expiresAt: 1000, usedAt: null, deviceId: null, createdAt: 0 });
  assert.equal(store.claimAppPairing(appCodeHash('wrong'), device('d0'), 10), undefined);
  // Expired at the deadline: nothing changes.
  assert.equal(store.claimAppPairing(hash, device('d0'), 1000), undefined);
  assert.equal(store.appPairing(id)!.usedAt, null);
  assert.equal(store.appPairingDevice(id), undefined);
  const claimed = store.claimAppPairing(hash, device('d1'), 500);
  assert.deepEqual(claimed, { id: 'd1', name: 'phone d1', publicKey: 'fake-key-d1', fingerprint: 'FP-d1', status: 'pending', pairingId: id,
    createdAt: 500, lastUsedAt: null, revokedAt: null });
  assert.deepEqual({ ...store.appPairing(id) }, { id, expiresAt: 1000, usedAt: 500, deviceId: 'd1', createdAt: 0 });
  assert.deepEqual(store.appPairingDevice(id), claimed);
  // Used once: a second claim, from another connection too, fails.
  const other = new Store(f.path);
  try { assert.equal(other.claimAppPairing(hash, device('d2'), 600), undefined); } finally { other.close(); }
  assert.equal(store.appDevice('d2'), undefined);
  // A key already used by a device, even a revoked one, cannot pair again.
  store.setAppDeviceStatus('d1', 'revoked', 700);
  const again = store.createAppPairing(appCodeHash('second code'), 2000, 700);
  assert.equal(store.claimAppPairing(appCodeHash('second code'), device('d3', 'fake-key-d1'), 800), undefined);
  assert.equal(store.appPairing(again)!.usedAt, null, 'a refused claim leaves the code unused');
  assert.equal(store.claimAppPairing(appCodeHash('second code'), device('d3'), 800)!.pairingId, again);
  // The terminal cancelling: an unused code stops working at once.
  const third = store.createAppPairing(appCodeHash('third code'), 5000, 900);
  store.endAppPairing(third, 950);
  assert.equal(store.appPairing(third)!.expiresAt, 950);
  assert.equal(store.claimAppPairing(appCodeHash('third code'), device('d4'), 960), undefined);
  store.endAppPairing(again, 950);
  assert.equal(store.appPairing(again)!.expiresAt, 2000, 'a used code keeps its record');
  assert.deepEqual(store.appDevices().map(item => item.id), ['d1', 'd3']);
});

test('app pairing: after cleanup a new pairing gets a new ID and finds only the device claimed with its own code', t => {
  const { store } = fixture(t), now = 10 * DAY;
  // Paired once and never confirmed: the device stays pending.
  const first = store.createAppPairing(appCodeHash('first code'), now + 300_000, now);
  assert.equal(store.claimAppPairing(appCodeHash('first code'), device('old'), now + 1000)!.pairingId, first);
  // A day past its expiry cleanup removes the pairing; the device still names it.
  store.cleanup(now + 300_000 + DAY + 1, '2026-10-23');
  assert.equal(store.appPairing(first), undefined);
  assert.deepEqual([store.appDevice('old')!.status, store.appDevice('old')!.pairingId], ['pending', first]);
  // `heya app pair` again.
  const at = now + 2 * DAY, second = store.createAppPairing(appCodeHash('second code'), at + 300_000, at);
  assert.ok(second > first, 'the cleaned-up ID is not used again');
  assert.equal(store.appPairingDevice(second), undefined, 'nothing claimed yet');
  // A table made before AUTOINCREMENT reused IDs: a device naming the new ID still is not this pairing's.
  store.db.prepare("UPDATE app_devices SET pairingId=? WHERE id='old'").run(second);
  assert.equal(store.appPairingDevice(second), undefined, 'only the device claimed with this code counts');
  const claimed = store.claimAppPairing(appCodeHash('second code'), device('new'), at + 1000)!;
  assert.deepEqual(store.appPairingDevice(second), claimed);
  assert.equal(store.appPairingDevice(second)!.fingerprint, 'FP-new');
});

test('app devices: pending becomes active, pending or active becomes revoked, nothing else', t => {
  const { store } = fixture(t);
  for (const [id, at] of [['a', 10], ['b', 20], ['c', 30]] as const) {
    const pairing = store.createAppPairing(appCodeHash(id), 1000, 0);
    assert.equal(store.claimAppPairing(appCodeHash(id), device(id), at)!.pairingId, pairing);
  }
  assert.equal(store.setAppDeviceStatus('a', 'active', 40), true);
  assert.equal(store.setAppDeviceStatus('a', 'active', 41), false);
  assert.equal(store.setAppDeviceStatus('a', 'revoked', 50), true);
  assert.equal(store.setAppDeviceStatus('a', 'revoked', 51), false);
  assert.equal(store.setAppDeviceStatus('a', 'active', 52), false);
  assert.equal(store.setAppDeviceStatus('b', 'revoked', 60), true);
  assert.equal(store.setAppDeviceStatus('b', 'active', 61), false);
  assert.equal(store.setAppDeviceStatus('missing', 'active', 62), false);
  assert.throws(() => store.setAppDeviceStatus('c', 'pending' as 'active'), /^Error: Invalid app device status$/);
  store.touchAppDevice('c', 70);
  assert.deepEqual(store.appDevices().map(item => [item.id, item.status, item.revokedAt, item.lastUsedAt]), [
    ['a', 'revoked', 50, null], ['b', 'revoked', 60, null], ['c', 'pending', null, 70],
  ]);
});

test('cleanup: events after 90 days, pairings a day past expiry; devices stay', t => {
  const { store } = fixture(t), now = 200 * DAY;
  store.setEventOutlets(outlets);
  for (const age of [91, 90, 89]) store.enqueueAgentRequest({ requestId: `discord:${age}`, logical: 'main', destination: OWNER, replyTo: String(age), content: String(age) }, now - age * DAY);
  const pairings = [DAY + 1, DAY, 1].map(age => store.createAppPairing(appCodeHash(`code ${age}`), now - age, now - age - 300_000));
  store.claimAppPairing(appCodeHash(`code ${DAY}`), device('kept'), now - DAY - 1000);
  store.setAppDeviceStatus('kept', 'revoked', now - 50 * DAY);
  const old = store.createAppPairing(appCodeHash('old used'), now - 2 * DAY, now - 3 * DAY);
  store.claimAppPairing(appCodeHash('old used'), device('active'), now - 2 * DAY - 1000);
  store.setAppDeviceStatus('active', 'active');
  store.cleanup(now, '2026-10-23');
  assert.deepEqual(events(store).map(event => event.requestId), ['discord:90', 'discord:89']);
  assert.deepEqual(store.eventBounds(), { oldest: 2, watermark: 3 });
  assert.deepEqual([...pairings, old].map(id => store.appPairing(id) !== undefined), [false, true, true, false]);
  assert.deepEqual(store.appDevices().map(item => [item.id, item.status]), [['active', 'active'], ['kept', 'revoked']]);
});

test('app tables: an older database gains them without its existing tables changing', t => {
  const f = fixture(t);
  const schema = () => f.store.db.prepare("SELECT name, sql FROM sqlite_master WHERE name NOT IN ('app_devices','app_pairings','conversation_events','sqlite_sequence') ORDER BY name").all()
    .map(row => ({ ...row }));
  const before = schema();
  f.store.db.exec('DROP TABLE app_devices; DROP TABLE app_pairings; DROP TABLE conversation_events;');
  const store = f.reopen();
  assert.deepEqual(schema(), before);
  for (const table of ['app_devices', 'app_pairings', 'conversation_events'])
    assert.ok(store.db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(table), table);
});

test('decision lookup chooses latest item/all key including interruption and excludes unrelated keys', t => {
  const { store } = fixture(t); store.setEventOutlets(outlets);
  const question = store.createAgentQuestion({ callId: 'latest', logical: 'main', destination: 'app', kind: 'ask',
    questions: [0, 1].map(() => ({ question: 'ask', options: [], multiSelect: false })) }, 60000);
  assert.equal(store.answerAppQuestion(question.id, 0, { text: 'yes' }, question.createdAt), true);
  assert.deepEqual(store.appDecisionText('question', question.id, 0), { text: '✅ 已回答：yes' });
  store.interruptAgentTurn({ requestId: 'interrupt-latest', logical: 'main', destination: 'app', replyTo: 'interrupt-latest', content: 'next' }, 'old', question.createdAt);
  assert.deepEqual(store.appDecisionText('question', question.id, 0), { text: '这轮已经结束，现在回答会作为新消息发给 heya' });
  assert.deepEqual(store.appDecisionText('question', '0'.repeat(32), 0), {});
});

test('approval metadata redacts before code point truncation and omits absent fields', t => {
  const { store } = fixture(t); store.setEventOutlets(outlets); rememberSecret(SECRET);
  store.createApproval('metadata-length', 'Bash', {}, 'app', 60000, 0, undefined,
    { summary: SECRET + '😀'.repeat(140), label: SECRET + '字'.repeat(140) });
  store.createApproval('metadata-legacy', 'Bash', {}, 'app', 60000, 0);
  const cards = events(store).map(event => event.data?.approval as Record<string, unknown>);
  assert.equal(Array.from(String(cards[0].summary)).length, 120);
  assert.equal(Array.from(String(cards[0].label)).length, 120);
  assert.ok(String(cards[0].summary).startsWith('***'));
  assert.ok(!JSON.stringify(cards).includes(SECRET));
  assert.equal('summary' in cards[1], false); assert.equal('label' in cards[1], false);
});
