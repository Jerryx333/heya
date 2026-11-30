import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { acceptMessage, allowMessage, isOwnerMessage } from '../src/channels/guard.ts';
import { APP_OUTLET, channelOf, chunkLimit, defaultOutlet, isOwnerPrivate, outletOf } from '../src/channels/outlet.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store } from '../src/store/index.ts';

const OWNER = '111', HOME = '999', OTHER = '555';
const withHome = { ownerUserId: OWNER, homeChannelId: HOME }, noHome = { ownerUserId: OWNER };
// As the App channel would hand it over: verified, with no Discord author or channel.
const app: InboundMessage = { id: 'a1', authorId: 'app-device-1', dm: false, content: '你好', requestId: 'app:a1', via: 'app' };

test('outletOf: the owner DM is the owner ID, a channel is channel:<id>, the App is app', () => {
  for (const context of [withHome, noHome]) {
    assert.equal(outletOf({ dm: true }, context), OWNER);
    assert.equal(outletOf({ dm: false, channelId: HOME }, context), `channel:${HOME}`);
    assert.equal(outletOf({ dm: false, channelId: OTHER }, context), `channel:${OTHER}`);
    assert.equal(outletOf(app, context), APP_OUTLET);
    assert.equal(outletOf({ dm: true, via: 'app' }, context), 'app');
    assert.equal(outletOf({ dm: false, channelId: HOME, via: 'app' }, context), 'app');
  }
});

test('defaultOutlet: the home channel when configured, otherwise the owner DM', () => {
  assert.equal(defaultOutlet(withHome), `channel:${HOME}`);
  assert.equal(defaultOutlet(noHome), OWNER);
  assert.equal(defaultOutlet({ ownerUserId: OWNER, homeChannelId: undefined }), OWNER);
});

test('isOwnerPrivate: only the owner DM, the home channel and the App', () => {
  for (const outlet of [OWNER, `channel:${HOME}`, 'app']) assert.equal(isOwnerPrivate(outlet, withHome), true, outlet);
  for (const outlet of [`channel:${OTHER}`, 'channel:undefined', 'channel:', '222', 'handoff', HOME, ''])
    assert.equal(isOwnerPrivate(outlet, withHome), false, outlet);
  // Without a home channel no channel is private.
  assert.equal(isOwnerPrivate(`channel:${HOME}`, noHome), false);
  assert.equal(isOwnerPrivate(OWNER, noHome), true);
  assert.equal(isOwnerPrivate('app', noHome), true);
  // An unset owner makes no outlet the owner DM.
  assert.equal(isOwnerPrivate('', { ownerUserId: '' }), false);
});

test('channelOf and chunkLimit: Discord outlets take 2000 characters, the App takes a message whole', () => {
  for (const outlet of [OWNER, `channel:${HOME}`, `channel:${OTHER}`]) {
    assert.equal(channelOf(outlet), 'discord', outlet);
    assert.equal(chunkLimit(outlet), 2000, outlet);
  }
  assert.equal(channelOf('app'), 'app');
  assert.equal(chunkLimit('app'), Infinity);
});

test('isOwnerMessage: verified App requests are the owner\'s; otherwise the author must be the configured owner', () => {
  assert.equal(isOwnerMessage({ authorId: OWNER }, OWNER), true);
  assert.equal(isOwnerMessage({ authorId: '222' }, OWNER), false);
  assert.equal(isOwnerMessage({}, OWNER), false);
  // No owner configured: nobody is the owner, not even an empty author.
  assert.equal(isOwnerMessage({ authorId: '' }, ''), false);
  for (const authorId of [OWNER, 'app-device-1', '']) assert.equal(isOwnerMessage({ authorId, via: 'app' }, OWNER), true, authorId);
  assert.equal(isOwnerMessage(app, ''), true);
});

test('allowMessage: App messages count as the owner\'s and skip the Discord channel allowlist; the other checks still apply', () => {
  const logs: string[] = [], log = (line: string) => { logs.push(line); };
  assert.equal(allowMessage(app, OWNER, log, []), true);
  assert.equal(allowMessage({ ...app, channelId: OTHER }, OWNER, log, [HOME]), true);
  assert.equal(allowMessage(app, '', log, []), true);
  assert.deepEqual(logs, []);
  // The same message without via is a stranger, wherever it comes from.
  const { via: _, ...plain } = app;
  assert.equal(allowMessage(plain, OWNER, log, []), false);
  assert.equal(allowMessage({ ...plain, channelId: HOME }, OWNER, log, [HOME]), false);
  assert.equal(allowMessage({ ...plain, dm: true }, OWNER, log, []), false);
  assert.equal(allowMessage({ ...app, content: ' ' }, OWNER, log, []), false);
  assert.equal(allowMessage({ ...app, bot: true }, OWNER, log, []), false);
  assert.deepEqual(logs.map(line => JSON.parse(line).reason), ['not-allowed-channel', 'not-owner', 'not-owner', 'empty', 'automated']);
});

function router(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'heya-outlet-'));
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  return { store, router: new AgentRouter({ home: root, store, herdr: { prompt: async () => {}, getAgent: async () => undefined },
    sessions: { ensure: async () => ({ state: 'offline' }) } as never, ownerUserId: OWNER, homeChannelId: HOME, now: () => Date.now(), log: () => {} }) };
}

test('a command or an answer on an owner outlet is recorded as an in event before heya\'s notice in reply', async t => {
  const { store, router: agent } = router(t);
  store.setEventOutlets(withHome);
  const core = { async submit() { assert.fail('owner messages belong to the agent main session'); } };
  const accept = (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [HOME], HOME, agent);
  // /status in the owner DM.
  await accept({ id: '1300000000000000001', requestId: 'discord:1300000000000000001', authorId: OWNER, dm: true, content: '/status' });
  // A quoted 批准 in the App: the App's typed words decide nothing, so it is a new message.
  const approval = store.createApproval('agent:1:s:1', 'Bash', { command: 'git reset --hard' }, 'app', 60_000);
  store.db.prepare("UPDATE outbox SET status='sent', platformId='app-msg-1' WHERE approvalId=?").run(approval.id);
  await accept({ ...app, id: 'a2', requestId: 'app:a2', content: '批准', replyToId: 'app-msg-1' });
  // A typed answer to the one question waiting in the home channel.
  const question = store.createAgentQuestion({ callId: 'agent:1:s:q', logical: 'main', destination: `channel:${HOME}`, kind: 'ask',
    questions: [{ question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, 60_000);
  await accept({ id: '1300000000000000003', requestId: 'discord:1300000000000000003', authorId: OWNER, dm: false, channelId: HOME,
    content: '都行，sk-abcdef1234567890' });
  assert.equal(store.approval(approval.id)!.status, 'pending');
  assert.equal(store.agentQuestion(question.id)!.status, 'answered');
  assert.deepEqual(store.queuedAgentRequests('main').map(request => request.requestId), ['app:a2']);
  for (const id of ['discord:1300000000000000001', 'app:a2', 'discord:1300000000000000003']) assert.equal(store.hasRequest(id), true, id);
  // Each in event comes before the notice the router writes while answering it, and says what answering did.
  assert.deepEqual(store.eventsAfter(0, 20).map(event => [event.kind, event.outlet, event.requestId, event.text.split('\n')[0], event.data]), [
    ['in', OWNER, 'discord:1300000000000000001', '/status', { via: 'discord', handled: 'command' }],
    ['out', OWNER, null, '**heya 状态**', { type: 'notice', category: 'receipt' }],
    ['out', 'app', null, store.approvalMessage(approval.id)!.split('\n')[0],
      { type: 'approval', category: 'approval', approval: { id: approval.id, tool: 'Bash', preview: '{"command":"git reset --hard"}', command: 'git reset --hard',
        full: { fields: [{ name: 'command', value: 'git reset --hard' }] }, expiresAt: approval.expiresAt } }],
    // Written as it was queued; nothing decided, no notice.
    ['in', 'app', 'app:a2', '批准', { via: 'app' }],
    ['out', `channel:${HOME}`, null, 'heya 提问：选哪个？', { type: 'question', category: 'question', question: { id: question.id, index: 0, kind: 'ask',
      item: { question: '选哪个？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }, expiresAt: question.expiresAt } }],
    // As it reached the store: the Discord channel masks secrets before that (redactValue, #295).
    ['in', `channel:${HOME}`, 'discord:1300000000000000003', '都行，sk-abcdef1234567890', { via: 'discord', handled: 'question' }],
    ['decision', `channel:${HOME}`, null, '✅ 已回答：都行，***',
      { target: 'question', targetId: question.id, index: 0, status: 'answered', via: 'discord', answer: '都行，***' }],
    ['out', `channel:${HOME}`, null, '✅ 已把你这句话作为提问的回答', { type: 'notice', category: 'receipt' }],
  ]);
  // A message for the main session gets its in event as it is queued; the one
  // written as it arrived was rolled back and used up no ID.
  await accept({ id: '1300000000000000004', requestId: 'discord:1300000000000000004', authorId: OWNER, dm: true, content: '帮我查下' });
  assert.deepEqual(store.queuedAgentRequests('main').map(request => request.requestId), ['app:a2', 'discord:1300000000000000004']);
  assert.deepEqual(store.eventsAfter(8, 20).map(event => [event.id, event.kind, event.requestId]), [[9, 'in', 'discord:1300000000000000004']]);
  assert.deepEqual(store.eventBounds(), { oldest: 1, watermark: 9 });
});

test('an App message goes to the main session and is answered in the App; it runs commands as the owner, its typed words decide nothing', async t => {
  const { store, router: agent } = router(t);
  const core = { async submit() { assert.fail('App messages belong to the agent main session'); } };
  assert.equal(agent.rootBound(app), true);
  await acceptMessage(app, OWNER, store, core, () => {}, [HOME], HOME, agent);
  assert.equal(store.destination(app.requestId), 'app');
  assert.deepEqual(store.queuedAgentRequests('main').map(request => [request.requestId, request.destination, request.content]),
    [['app:a1', 'app', '你好']]);
  // A quoted 「批准」 from the App decides nothing: only the card's buttons do (owner decision 2026-10-22).
  const approval = store.createApproval('agent:1:s:1', 'Bash', { command: 'git reset --hard' }, 'app', 60_000);
  store.db.prepare("UPDATE outbox SET status='sent', platformId='app-msg-1' WHERE approvalId=?").run(approval.id);
  assert.equal(agent.answer({ ...app, id: 'a2', requestId: 'app:a2', content: '批准', replyToId: 'app-msg-1' }), false);
  assert.equal(store.approval(approval.id)!.status, 'pending');
  assert.equal(agent.answer({ ...app, id: 'a3', requestId: 'app:a3', content: '/status' }), 'command');
  assert.deepEqual(store.list().filter(row => !row.approvalId).map(row => [row.to, row.content.split('\n')[0]]),
    [['app', '**heya 状态**']]);
  // Without via the same words are a stranger's: nothing is decided or run.
  const { via: _, ...plain } = app;
  assert.equal(agent.rootBound(plain), false);
  assert.equal(agent.answer({ ...plain, id: 'a4', requestId: 'app:a4', content: '/status' }), false);
});
