import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentProgress, describeTool, elapsed } from '../src/agent/progress.ts';
import { Store } from '../src/store/index.ts';

const OWNER = '111', HOME = 'channel:999';

// sendFails: 'empty' when the platform returns no message ID, 'throw' when sending throws.
function fixture(t: TestContext, options: { edit?: boolean; sendFails?: 'empty' | 'throw' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heya-progress-'));
  const store = new Store(join(root, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let clock = 1_000_000;
  const sends: { to: string; content: string }[] = [], edits: { to: string; id: string; content: string }[] = [], typing: string[] = [];
  const progress = new AgentProgress({ store, now: () => clock, log: () => {},
    send: async (to, content) => {
      sends.push({ to, content });
      if (options.sendFails === 'throw') throw new Error('send failed');
      return options.sendFails === 'empty' ? undefined : `m${sends.length}`;
    },
    ...(options.edit === false ? {} : { edit: async (to: string, id: string, content: string) => { edits.push({ to, id, content }); } }),
    typing: async to => { typing.push(to); } });
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: root, tokenHash: 'a'.repeat(64) });
  const begin = (id = 'r1', destination = HOME, batchId = `b-${id}`) => {
    store.enqueueAgentRequest({ requestId: id, logical: 'main', destination, replyTo: id, content: 'do it' }, clock);
    store.transitionAgentRequests([id], 'sending', { batchId, sessionRow: session.id }, clock);
    store.transitionAgentRequests([id], 'sent', undefined, clock);
  };
  const end = (id = 'r1', status: 'answered' | 'uncertain' = 'answered') =>
    store.db.prepare('UPDATE agent_requests SET status=? WHERE requestId=?').run(status, id);
  const at = async (ms: number) => { clock += ms; await progress.tick(); };
  return { store, progress, sends, edits, typing, begin, end, at };
}

test('progress: typing while working, one status message after 30 s, throttled edits, closed when the turn ends', async t => {
  const f = fixture(t);
  await f.at(0);
  assert.deepEqual([f.sends, f.typing], [[], []], 'nothing to show without a batch in flight');
  f.begin();
  await f.at(1_000);
  assert.deepEqual(f.typing, [HOME]);
  await f.at(5_000);
  assert.equal(f.typing.length, 1, 'typing refreshes every 8 s, not every tick');
  await f.at(5_000);
  assert.equal(f.typing.length, 2);
  f.progress.note('main', { summary: '执行：git status' });
  f.progress.note('other', { summary: 'ignored' });
  await f.at(20_000);
  assert.deepEqual(f.sends, [{ to: HOME, content: '⏳ 还在做（已 31 秒）\n最近：执行：git status' }]);
  await f.at(5_000);
  assert.deepEqual(f.edits, [], 'edits wait at least 10 s');
  await f.at(5_000);
  assert.deepEqual(f.edits, [{ to: HOME, id: 'm1', content: '⏳ 还在做（已 41 秒）\n最近：执行：git status' }]);
  f.end();
  await f.at(19_000);
  assert.deepEqual(f.edits.at(-1), { to: HOME, id: 'm1', content: '✅ 完成，用时 1 分 0 秒' });
  assert.equal(f.sends.length, 1);
});

test('progress: a quick turn leaves no status message; waits for the owner show instead of typing', async t => {
  const f = fixture(t);
  f.begin('quick');
  await f.at(1_000);
  f.end('quick');
  await f.at(1_000);
  assert.deepEqual([f.sends, f.edits], [[], []]);
  f.begin('slow', OWNER);
  const approval = f.store.createApproval('agent:1:s:t', 'Bash', { command: 'git reset --hard' }, OWNER, 60_000, 1_000_000);
  f.progress.note('main', { summary: '等你批准：执行：git reset --hard', approvalId: approval.id });
  const typed = f.typing.length;
  await f.at(31_000);
  assert.equal(f.typing.length, typed, 'no typing while waiting for the owner');
  assert.deepEqual(f.sends, [{ to: OWNER, content: '⏸ 等你批准：执行：git reset --hard（已 31 秒）' }]);
  f.store.decideApproval(approval.id, 'approve', OWNER, OWNER, 1_000_000);
  await f.at(10_000);
  assert.match(f.edits.at(-1)!.content, /^⏳ 还在做（已 41 秒）\n最近：等你批准/);
  f.end('slow', 'uncertain');
  await f.at(1_000);
  assert.match(f.edits.at(-1)!.content, /^⚠️ 这一轮没有正常结束（用时 42 秒）/);
});

test('progress: without edit support only the first status message is sent', async t => {
  const f = fixture(t, { edit: false });
  f.begin();
  await f.at(31_000);
  await f.at(30_000);
  f.end();
  await f.at(1_000);
  assert.equal(f.sends.length, 1);
});

test('progress: a turn that relays to a task shows its status message at once and keeps the relay lines to the end', async t => {
  const f = fixture(t);
  f.progress.note('main', { summary: '已转告任务 #9：没有在跑的一轮', relay: true });
  f.begin();
  await f.at(1_000);
  assert.deepEqual(f.sends, [], 'a relay made outside a turn is dropped');
  f.progress.note('main', { summary: '执行：转告任务' });
  f.progress.note('main', { summary: '已转告任务 #1：再跑一次 typecheck', relay: true });
  await f.at(1_000);
  assert.deepEqual(f.sends, [{ to: HOME, content: '⏳ 还在做（已 2 秒）\n最近：执行：转告任务\n已转告任务 #1：再跑一次 typecheck' }],
    'no 30 s wait, and the relay does not replace the latest step');
  f.progress.note('main', { summary: '已转告任务 #2：看看日志', relay: true });
  await f.at(5_000);
  assert.deepEqual(f.edits, [], 'edits keep their 10 s pace');
  await f.at(5_000);
  assert.deepEqual(f.edits, [{ to: HOME, id: 'm1', content: '⏳ 还在做（已 12 秒）\n最近：执行：转告任务\n已转告任务 #1：再跑一次 typecheck\n已转告任务 #2：看看日志' }]);
  f.end();
  await f.at(1_000);
  assert.deepEqual(f.edits.at(-1), { to: HOME, id: 'm1', content: '✅ 完成，用时 13 秒\n已转告任务 #1：再跑一次 typecheck\n已转告任务 #2：看看日志' });
  assert.equal(f.sends.length, 1);
  // The next turn starts clean and waits the usual 30 s.
  f.begin('r2');
  await f.at(29_000);
  assert.equal(f.sends.length, 1);
  await f.at(2_000);
  assert.deepEqual(f.sends.at(-1), { to: HOME, content: '⏳ 还在做（已 31 秒）' });
});

test('progress: relays stay with the turn that made them, more than five are folded, and a waiting turn lists them too', async t => {
  const f = fixture(t);
  // This turn ends before any update sees it: its relay must not show in the next one.
  f.begin('a');
  f.progress.note('main', { summary: '已转告任务 #1：上一轮的话', relay: true });
  f.end('a');
  f.begin('b', OWNER);
  await f.at(1_000);
  assert.deepEqual(f.sends, []);
  const approval = f.store.createApproval('agent:1:s:t', 'Bash', { command: 'git push' }, OWNER, 60_000, 1_000_000);
  f.progress.note('main', { summary: '等你批准：执行：git push', approvalId: approval.id });
  for (let n = 1; n <= 7; n++) f.progress.note('main', { summary: `已转告任务 #${n}：第 ${n} 句`, relay: true });
  await f.at(1_000);
  const listed = [1, 2, 3, 4, 5].map(n => `已转告任务 #${n}：第 ${n} 句`);
  assert.deepEqual(f.sends, [{ to: OWNER, content: ['⏸ 等你批准：执行：git push（已 2 秒）', ...listed, '…另有 2 条转告'].join('\n') }]);
  f.end('b');
  await f.at(1_000);
  assert.deepEqual(f.edits.at(-1), { to: OWNER, id: 'm1', content: ['✅ 完成，用时 3 秒', ...listed, '…另有 2 条转告'].join('\n') });
  assert.doesNotMatch(JSON.stringify([f.sends, f.edits]), /上一轮的话/);
});

test('progress: a relay turn that ends before its status message still leaves one, sent once; a failed first send is not repeated', async t => {
  const f = fixture(t);
  f.begin();
  await f.at(1_000);
  f.progress.note('main', { summary: '已转告任务 #1：收尾', relay: true });
  f.end();
  await f.at(1_000);
  assert.deepEqual(f.sends, [{ to: HOME, content: '✅ 完成，用时 2 秒\n已转告任务 #1：收尾' }]);
  assert.deepEqual(f.edits, []);

  const empty = fixture(t, { sendFails: 'empty' });
  empty.begin();
  empty.progress.note('main', { summary: '已转告任务 #1：收尾', relay: true });
  await empty.at(1_000);
  assert.equal(empty.sends.length, 1, 'shown at once');
  empty.end();
  await empty.at(1_000);
  await empty.at(1_000);
  assert.equal(empty.sends.length, 1, 'a status message that failed is not sent again at the end');
  assert.deepEqual(empty.edits, []);

  const thrown = fixture(t, { sendFails: 'throw' });
  thrown.begin();
  await thrown.at(1_000);
  thrown.progress.note('main', { summary: '已转告任务 #1：收尾', relay: true });
  thrown.end();
  await thrown.at(1_000);
  await thrown.at(1_000);
  assert.equal(thrown.sends.length, 1, 'the final message is tried once');
});

test('progress: a status message whose send throws is tried once: not again on later ticks, and no final message', async t => {
  const f = fixture(t, { sendFails: 'throw' });
  f.begin();
  await f.at(31_000);
  assert.equal(f.sends.length, 1);
  for (let n = 0; n < 5; n++) await f.at(1_000);
  assert.equal(f.sends.length, 1, 'not sent again every second');
  f.end();
  await f.at(1_000);
  await f.at(1_000);
  assert.equal(f.sends.length, 1, 'no final message either');
  assert.deepEqual(f.edits, []);

  // A relay turn shows its status message at once; a throw there is not repeated either.
  const relay = fixture(t, { sendFails: 'throw' });
  relay.begin();
  relay.progress.note('main', { summary: '已转告任务 #1：再看看', relay: true });
  await relay.at(1_000);
  assert.equal(relay.sends.length, 1);
  for (let n = 0; n < 5; n++) await relay.at(1_000);
  relay.end();
  await relay.at(1_000);
  assert.equal(relay.sends.length, 1, 'the relay lines are not sent again at the end');
  assert.deepEqual(relay.edits, []);
});

test('progress: relays are counted per turn: sixty show the first five and 「另有 55 条」; a turn\'s count goes when it ends', async t => {
  const f = fixture(t);
  f.begin();
  for (let n = 1; n <= 60; n++) f.progress.note('main', { summary: `已转告任务 #${n}：第 ${n} 句`, relay: true });
  await f.at(1_000);
  const listed = [1, 2, 3, 4, 5].map(n => `已转告任务 #${n}：第 ${n} 句`);
  assert.deepEqual(f.sends, [{ to: HOME, content: ['⏳ 还在做（已 1 秒）', ...listed, '…另有 55 条转告'].join('\n') }]);
  f.end();
  await f.at(1_000);
  assert.deepEqual(f.edits.at(-1), { to: HOME, id: 'm1', content: ['✅ 完成，用时 2 秒', ...listed, '…另有 55 条转告'].join('\n') });
  // Cleared: a later batch under the same ID starts without relays and waits the usual 30 s.
  f.begin('r1-again', HOME, 'b-r1');
  await f.at(1_000);
  assert.equal(f.sends.length, 1);
  await f.at(30_000);
  assert.deepEqual(f.sends.at(-1), { to: HOME, content: '⏳ 还在做（已 31 秒）' });

  // Turns that end before any update sees them are never finished: only the newest 20 keep their relays.
  const g = fixture(t);
  for (let n = 1; n <= 21; n++) {
    g.begin(`gone-${n}`);
    g.progress.note('main', { summary: `已转告任务 #1：第 ${n} 轮`, relay: true });
    g.end(`gone-${n}`);
  }
  g.begin('again-1', HOME, 'b-gone-1');
  await g.at(1_000);
  assert.deepEqual(g.sends, [], 'the oldest was dropped');
  g.end('again-1');
  await g.at(1_000);
  g.begin('again-2', HOME, 'b-gone-2');
  await g.at(1_000);
  assert.deepEqual(g.sends, [{ to: HOME, content: '⏳ 还在做（已 1 秒）\n已转告任务 #1：第 2 轮' }]);
});

test('describeTool gives one short plain line and never the full input', () => {
  assert.equal(describeTool('Bash', { command: 'git status --short', description: '看看改动' }), '执行：看看改动');
  assert.equal(describeTool('Bash', { command: 'a b c d e f g h i j k' }), '执行：a b c d e f g h');
  assert.equal(describeTool('Read', { file_path: '/Users/x/secret/dir/notes.md' }), '读取 notes.md');
  assert.equal(describeTool('Edit', { file_path: '/a/b.ts' }), '修改 b.ts');
  assert.equal(describeTool('WebFetch', { url: 'https://example.com/private?token=1' }), '打开网页 example.com');
  assert.equal(describeTool('mcp__iphone-use__phone_tap', {}), '调用 iphone-use phone\\_tap');
  assert.equal(describeTool('Bash', { description: '`rm` *all* <@123> a_b' }), '执行：rm \\*all\\* @123 a\\_b');
  assert.ok(describeTool('Bash', { description: 'x'.repeat(500) }).length <= 120);
  assert.ok(describeTool('Bash', { description: '*'.repeat(500) }).length <= 240);
  assert.equal(elapsed(59_400), '59 秒');
  assert.equal(elapsed(125_000), '2 分 5 秒');
});

test('describeTool retains strip-before-truncate output for long markup and astral input', () => {
  assert.equal(describeTool('Bash', { description: '<'.repeat(130) + 'a_b *c*' }), '执行：a\\_b \\*c\\*');
  assert.equal(describeTool('Bash', { description: '😀'.repeat(100) }), ('执行：' + '😀'.repeat(100)).slice(0, 120));
});
