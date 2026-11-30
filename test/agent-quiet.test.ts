import { ingestSpool } from '../src/agent/ingest.ts';
import { settleTurn, stopSource } from '../src/agent/transcript.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { closeTurn, QUIET_REPLY } from '../src/agent/tasks.ts';
import { AgentProgress } from '../src/agent/progress.ts';

function fixture(t: TestContext, quiet: boolean[], scheduled = false) {
  const home = mkdtempSync(join(tmpdir(), 'heya-quiet-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  store.setEventOutlets({ ownerUserId: '111' });
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-q', cwd: home, tokenHash: hashAgentToken('fake-quiet-token') });
  for (const [i, q] of quiet.entries()) {
    const requestId = q || scheduled ? `cron:review${i}:2026-10-23` : `discord:${i}`;
    store.enqueueAgentRequest({ requestId, logical: 'main', destination: '111', replyTo: requestId, content: 'ask', quiet: q }, 1000);
    store.transitionAgentRequests([requestId], 'sending', { batchId: 'batch', sessionRow: session.id }, 1000);
    store.transitionAgentRequests([requestId], 'sent', undefined, 1000);
  }
  store.updateAgentSessionIds(session.id, { sessionId: 'quiet-session' });
  return { home, session, store, batch: store.inFlightAgentRequests('main'),
    events: (kind: string) => store.db.prepare('SELECT * FROM conversation_events WHERE kind=?').all(kind) };
}

test('quiet batch closes atomically without input/output events or outbox, tombstone rejects late replay', t => {
  const f = fixture(t, [true, true]);
  assert.equal(f.events('in').length, 0);
  assert.equal(closeTurn(f.store, f.home, f.batch, 'main', 'stop-key', ` \n${QUIET_REPLY}\t`, 'answered', 2000), true);
  assert.equal(f.store.list().length, 0); assert.equal(f.events('out').length, 0);
  assert.ok(f.store.hasReply('stop-key'));
  assert.equal(f.store.db.prepare('SELECT * FROM reply_tombstones WHERE sourceReplyId=?').all('stop-key').length, 1);
  for (const r of f.batch) assert.equal(f.store.agentRequest(r.requestId)!.status, 'answered');
  assert.equal(closeTurn(f.store, f.home, f.batch, 'main', 'stop-key', 'late transcript', 'answered', 3000), false);
  assert.equal(f.store.list().length, 0);
});

for (const [name, quiet, content, status] of [
  ['other reply', [true], '有变化', 'answered'],
  ['uncertain', [true], '异常提醒', 'uncertain'],
  ['mixed owner', [true, false], QUIET_REPLY, 'answered'],
  ['ordinary schedule', [false], QUIET_REPLY, 'answered'],
] as const) test(name + ' is delivered normally', t => {
  const f = fixture(t, [...quiet], name === 'ordinary schedule');
  closeTurn(f.store, f.home, f.batch, 'main', 'reply', content, status, 2000);
  assert.equal(f.store.list()[0].content, content);
  assert.equal(f.events('out').length, 1);
  assert.equal(f.events('in').length, quiet.filter(q => !q).length);
});

test('quiet request insertion is idempotent and invalid settlement rolls back', t => {
  const f = fixture(t, [true]);
  assert.throws(() => f.store.settleQuietReply('invalid', [f.batch[0].requestId, 'missing'], 2000));
  assert.equal(f.store.hasReply('invalid'), false);
  assert.equal(f.store.agentRequest(f.batch[0].requestId)!.status, 'sent');
  f.store.enqueueAgentRequest({ ...f.batch[0], quiet: false });
  assert.ok(f.store.isQuietRequest(f.batch[0].requestId)); assert.equal(f.events('in').length, 0);
});

test('quiet progress hides current, subscribers, typing and status; mixed batches show normally', async t => {
  for (const quiet of [[true, true], [true, false], [false]]) {
    const f = fixture(t, quiet), sends: string[] = [], typing: string[] = [], states: unknown[] = [];
    const progress = new AgentProgress({ store: f.store, now: () => 40000, log() {},
      send: async (_to, content) => { sends.push(content); return 'id'; }, typing: async to => { typing.push(to); } });
    progress.subscribe(state => states.push(state));
    await progress.tick();
    if (quiet.every(Boolean)) {
      assert.equal(progress.current(), undefined);
      closeTurn(f.store, f.home, f.batch, 'main', 'stop', QUIET_REPLY, 'answered', 41000);
      progress.note('main', { summary: 'end' });
      assert.deepEqual([sends, typing, states], [[], [], []]);
    } else { assert.ok(progress.current()); assert.equal(sends.length, 1); assert.equal(typing.length, 1); assert.equal(states.length, 1); }
  }
});


test('Stop silently settles, transcript replay and late Stop cannot deliver it again', t => {
  const f = fixture(t, [true]);
  // Stop must name the submitted turn; anonymous pre-#1014 batches no longer claim it.
  f.store.prepare('UPDATE agent_requests SET promptId=? WHERE batchId=?').run('quiet-turn', 'batch');
  f.batch = f.store.inFlightAgentRequests('main');
  const spool = join(f.home, 'agent', 'spool'); mkdirSync(spool, { recursive: true });
  const body = `  ${QUIET_REPLY}\n`;
  const stop = (name: string) => writeFileSync(join(spool, name + '.json'), JSON.stringify({ v: 1, event: 'Stop',
    token: 'fake-quiet-token', receivedAt: 2000,
    payload: { session_id: 'quiet-session', prompt_id: 'quiet-turn', last_assistant_message: body } }));
  const deps = { now: () => 2000, log() {}, defaultDestination: () => '111' };
  stop('one'); ingestSpool(f.home, f.store, deps);
  assert.ok(f.store.hasReply(stopSource('quiet-session', 'quiet-turn', body)));
  assert.equal(f.store.agentRequest(f.batch[0].requestId)!.status, 'answered');
  settleTurn(f.store, f.home, { id: f.session.id, sessionId: 'quiet-session' }, f.batch, { state: 'complete', text: body }, 3000);
  stop('two'); ingestSpool(f.home, f.store, deps);
  assert.equal(f.store.list().length, 0); assert.equal(f.events('out').length, 0);
});

test('a late [静默] that matches no batch says nothing; other late words still reach the owner', t => {
  const f = fixture(t, [false]);
  assert.equal(closeTurn(f.store, f.home, [], 'main', 'late-quiet', ` ${QUIET_REPLY}\n`, 'answered', 2000, '111'), true);
  assert.equal(f.store.list().length, 0); assert.ok(f.store.hasReply('late-quiet'));
  assert.equal(f.store.agentRequest(f.batch[0].requestId)!.status, 'sent');
  closeTurn(f.store, f.home, [], 'main', 'late-words', '迟到的回复', 'answered', 2000, '111');
  assert.equal(f.store.list()[0].content, '迟到的回复');
});
