import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentProgress, discordProgressText, type ProgressState } from '../src/agent/progress.ts';
import { Store } from '../src/store/index.ts';

const START = 1_000_000, OUTLET = '111';
const initial = (): ProgressState => ({ batchId: 'b1', outlet: OUTLET, startedAt: START, phase: 'working', relays: { first: [], total: 0 } });
// hold: what an edit waits for before Discord answers (by default nothing).
function fixture(t: TestContext, hold = () => Promise.resolve()) {
  const root = mkdtempSync(join(tmpdir(), 'heya-progress-state-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = root;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let now = START;
  const sends: string[] = [], edits: string[] = [], states: ProgressState[] = [];
  const progress = new AgentProgress({ store, now: () => now, log: () => {},
    send: async (_, text) => { sends.push(text); return 'm1'; },
    edit: async (_, __, text) => { edits.push(text); await hold(); } });
  progress.subscribe(state => states.push(state));
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-state', cwd: root, tokenHash: 'a'.repeat(64) });
  const begin = (id = 'r1', batchId = 'b1') => {
    store.enqueueAgentRequest({ requestId: id, logical: 'main', destination: OUTLET, replyTo: id, content: 'do it' }, now);
    store.transitionAgentRequests([id], 'sending', { batchId, sessionRow: session.id }, now);
    store.transitionAgentRequests([id], 'sent', undefined, now);
  };
  const end = (status = 'answered', id = 'r1') => { store.db.prepare('UPDATE agent_requests SET status=? WHERE requestId=?').run(status, id); };
  const tick = async (ms = 1_000) => { now += ms; await progress.tick(); };
  return { store, progress, states, sends, edits, begin, end, tick };
}

test('state: start, latest step, completion, and unsubscribe', async t => {
  const f = fixture(t);
  assert.equal(f.progress.current(), undefined);
  f.begin();
  assert.deepEqual(f.progress.current(), initial());
  assert.deepEqual(f.states, []);
  await f.tick();
  f.progress.note('other', { summary: 'ignored' });
  f.progress.note('main', { summary: '读取文件' });
  const working = { ...initial(), step: { summary: '读取文件', at: START + 1_000 } };
  assert.deepEqual(f.progress.current(), working);
  f.end();
  assert.equal(f.progress.current(), undefined);
  await f.tick();
  assert.deepEqual(f.states, [initial(), working, { ...working, phase: 'done', endedAt: START + 2_000 }]);
  const received: ProgressState[] = [];
  const off = f.progress.subscribe(state => received.push(state));
  off(); off();
  f.begin('r2', 'b2'); await f.tick();
  assert.deepEqual(received, []);
});

test('state: pending approval starts waiting and approval resumes working', async t => {
  const f = fixture(t); f.begin(); await f.tick();
  const approval = f.store.createApproval('call', 'Bash', {}, OUTLET, 60_000, START);
  f.progress.note('main', { summary: '等你批准', approvalId: approval.id });
  const step = { summary: '等你批准', at: START + 1_000 };
  const waiting: ProgressState = { ...initial(), phase: 'waiting', step, waiting: { summary: step.summary, approvalId: approval.id } };
  assert.deepEqual(f.progress.current(), waiting);
  f.store.decideApproval(approval.id, 'approve', OUTLET, OUTLET, START + 2_000);
  const working = { ...initial(), step };
  assert.deepEqual(f.progress.current(), working);
  await f.tick();
  assert.deepEqual(f.states, [initial(), waiting, working]);
});

test('state: pending question starts waiting and answering resumes working', async t => {
  const f = fixture(t); f.begin(); await f.tick();
  const question = f.store.createAgentQuestion({ callId: 'question', logical: 'main', destination: OUTLET, kind: 'ask',
    questions: [{ question: '选哪个', options: [{ label: '这个' }], multiSelect: false }] }, 60_000, START);
  f.progress.note('main', { summary: '等你回答', questionId: question.id });
  const step = { summary: '等你回答', at: START + 1_000 };
  const waiting: ProgressState = { ...initial(), phase: 'waiting', step, waiting: { summary: step.summary, questionId: question.id } };
  assert.deepEqual(f.progress.current(), waiting);
  f.store.questionAction(`q:${question.id}:0:0`, OUTLET, OUTLET, START + 2_000);
  await f.tick();
  assert.deepEqual(f.progress.current(), { ...initial(), step });
  assert.deepEqual(f.states, [initial(), waiting, { ...initial(), step }]);
});

test('state: relays keep first five, total, latest step, and independent snapshots', async t => {
  const f = fixture(t); f.begin();
  f.progress.note('main', { summary: '工作' });
  const base = { ...initial(), step: { summary: '工作', at: START } };
  const expected: ProgressState[] = [base];
  for (let n = 1; n <= 7; n++) {
    f.progress.note('main', { summary: `转告 ${n}`, relay: true });
    const state = { ...base, relays: { first: Array.from({ length: Math.min(n, 5) }, (_, i) => `转告 ${i + 1}`), total: n } };
    assert.deepEqual(f.progress.current(), state); expected.push(state);
  }
  assert.deepEqual(f.states, expected);
  f.progress.current()!.relays.first.push('external mutation');
  assert.deepEqual(f.progress.current(), expected.at(-1));
  f.end(); await f.tick();
  assert.deepEqual(f.states.at(-1), { ...expected.at(-1), phase: 'done', endedAt: START + 1_000 });
  assert.equal(f.progress.current(), undefined);
});

for (const [status, phase] of [['queued', 'paused'], ['uncertain', 'uncertain']] as const) {
  test(`state: ending ${phase} uses batch status and publishes once`, async t => {
    const f = fixture(t); f.begin(); await f.tick();
    f.end(status); await f.tick(); await f.tick();
    assert.equal(f.progress.current(), undefined);
    assert.deepEqual(f.states, [initial(), { ...initial(), phase, endedAt: START + 2_000 }]);
  });
}

test('state: time passing only updates Discord, never publishes', async t => {
  const f = fixture(t); f.begin(); await f.tick();
  for (let n = 0; n < 4; n++) await f.tick(30_000);
  assert.deepEqual(f.progress.current(), initial());
  assert.deepEqual(f.states, [initial()]);
  assert.equal(f.sends.length, 1); assert.equal(f.edits.length, 3);
});

test('state: throwing or mutating listener does not affect other subscribers or Discord', async t => {
  const f = fixture(t);
  f.progress.subscribe(state => { state.relays.first.push('corrupt'); throw new Error('consumer failed'); });
  const received: ProgressState[] = [];
  f.progress.subscribe(state => received.push(state));
  f.begin(); await f.tick(30_000);
  f.progress.note('main', { summary: '工作' }); await f.tick(10_000);
  f.end(); await f.tick();
  assert.deepEqual(received, f.states);
  assert.equal(f.sends[0], '⏳ 还在做（已 30 秒）');
  assert.deepEqual(f.edits, ['⏳ 还在做（已 40 秒）\n最近：工作', '✅ 完成，用时 41 秒']);
  assert.deepEqual(received.map(state => state.phase), ['working', 'working', 'done']);
});

for (const [phase, text] of [
  ['working', '⏳ 还在做（已 1 分 5 秒）\n最近：读取文件'],
  ['waiting', '⏸ 等你批准（已 1 分 5 秒）'],
  ['done', '✅ 完成，用时 1 分 0 秒'],
  ['paused', '⏸ 暂停了，消息还排着（已 1 分 0 秒）'],
  ['uncertain', '⚠️ 这一轮没有正常结束（用时 1 分 0 秒），详情见上面的提醒'],
] as const) {
  test(`Discord renderer: ${phase} wording, duration, and relay suffix`, () => {
    const state: ProgressState = { ...initial(), phase, step: { summary: '读取文件', at: START },
      ...(phase === 'waiting' ? { waiting: { summary: '等你批准', approvalId: 'a' } } : {}),
      ...(['done', 'paused', 'uncertain'].includes(phase) ? { endedAt: START + 60_000 } : {}),
      relays: { first: ['转告1', '转告2', '转告3', '转告4', '转告5'], total: 7 } };
    assert.equal(discordProgressText(state, START + 65_000), `${text}\n转告1\n转告2\n转告3\n转告4\n转告5\n…另有 2 条转告`);
  });
}

test('Discord renderer: working without step or relays, question wait, and unfolded relays', () => {
  assert.equal(discordProgressText(initial(), START + 500), '⏳ 还在做（已 1 秒）');
  assert.equal(discordProgressText({ ...initial(), phase: 'waiting', waiting: { summary: '等你回答', questionId: 'q' },
    relays: { first: ['转告'], total: 1 } }, START + 2_000), '⏸ 等你回答（已 2 秒）\n转告');
});

test('state: a relay before the first tick publishes and ends without creating a Discord turn', async t => {
  const f = fixture(t); f.begin();
  f.progress.note('main', { summary: '转告', relay: true });
  const state = { ...initial(), relays: { first: ['转告'], total: 1 } };
  assert.deepEqual(f.progress.current(), state);
  f.end(); await f.tick();
  assert.deepEqual(f.states, [state, { ...state, phase: 'done', endedAt: START + 1_000 }]);
  assert.equal(f.progress.current(), undefined);
  assert.deepEqual(f.sends, []);
});

test('state: a turn that ends is published at once, while Discord has not yet confirmed closing its message', async t => {
  let release: (() => void) | undefined;
  const f = fixture(t, () => release ? Promise.resolve() : new Promise<void>(resolve => { release = resolve; }));
  f.begin(); await f.tick(30_000);
  assert.deepEqual(f.sends, ['⏳ 还在做（已 30 秒）']);
  f.end(); f.begin('r2', 'b2');
  const ticking = f.tick();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(release, 'the closing edit is in flight');
  const ended = { ...initial(), phase: 'done', endedAt: START + 31_000 } as const;
  const next = { ...initial(), batchId: 'b2', startedAt: START + 30_000 };
  assert.deepEqual(f.states, [initial(), ended, next], 'the end and the next turn are out before Discord answers');
  // Both sides give the turn the same end.
  assert.deepEqual(f.edits, ['✅ 完成，用时 31 秒']);
  assert.equal(discordProgressText(f.states[1], START + 99_000), f.edits[0]);
  release!(); await ticking;
  await f.tick();
  assert.deepEqual(f.states, [initial(), ended, next], 'published once');
  assert.deepEqual(f.edits, ['✅ 完成，用时 31 秒']);
});

test('state: switching batches closes the old state before publishing the new one', async t => {
  const f = fixture(t); f.begin(); await f.tick();
  f.end(); f.begin('r2', 'b2'); await f.tick();
  const next = { ...initial(), batchId: 'b2', startedAt: START + 1_000 };
  assert.deepEqual(f.progress.current(), next);
  assert.deepEqual(f.states, [initial(), { ...initial(), phase: 'done', endedAt: START + 2_000 }, next]);
});

test('state: uncertain takes precedence over queued requests, even without a status message', async t => {
  const f = fixture(t); f.begin(); f.begin('r2'); await f.tick();
  f.end('queued'); f.end('uncertain', 'r2'); await f.tick();
  assert.equal(f.progress.current(), undefined);
  assert.deepEqual(f.states, [initial(), { ...initial(), phase: 'uncertain', endedAt: START + 2_000 }]);
  assert.deepEqual(f.sends, []);
});
