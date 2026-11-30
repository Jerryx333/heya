import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { claudeStopRefusal, stopSource, trailReport, turnNotes, turnOutcome } from '../src/agent/transcript.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { TURN_123_STEPS, TURN_123_WORDS, turn123 } from './transcript-fixtures.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store } from '../src/store/index.ts';
import { submitted } from './delivery-fixtures.ts';

const OWNER = 'owner', HOME = 'home-channel', TOKEN = 'fake-transcript-token';
const T0 = Date.parse('2026-10-21T10:00:00Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();
const prompt = (promptId: string | undefined, content: string, seconds = 0) =>
  ({ type: 'user', ...(promptId ? { promptId } : {}), origin: { kind: 'human' }, timestamp: at(seconds), message: { role: 'user', content } });
const assistant = (id: string, stop: string, text: string, seconds: number, extra: object = {}) =>
  ({ type: 'assistant', timestamp: at(seconds), ...extra, message: { id, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } });
const toolResult = (promptId: string, seconds: number) =>
  ({ type: 'user', promptId, timestamp: at(seconds), message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } });
const interrupt = (promptId: string, seconds: number) =>
  ({ type: 'user', promptId, timestamp: at(seconds), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });

function transcript(root: string, entries: object[], name = 'session.jsonl'): string {
  const path = join(root, name);
  writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
  return path;
}

test('turnOutcome reads how a turn ended: finished, interrupted, still running, or too fresh', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-transcript-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const turn = { promptId: 'p1', prompt: 'hello' };
  const done = transcript(root, [prompt('p0', 'earlier'), assistant('m0', 'end_turn', 'OLD', 1),
    prompt('p1', 'hello', 2), assistant('m1', 'tool_use', 'checking', 3), toolResult('p1', 4),
    assistant('m2', 'end_turn', 'part one', 5), assistant('m2', 'end_turn', 'part two', 5),
    assistant('side', 'end_turn', 'SIDECHAIN', 6, { isSidechain: true }), { type: 'system', timestamp: at(7) }]);
  assert.deepEqual(turnOutcome(done, turn, T0 + 70_000), { state: 'complete', text: 'part one\npart two' });
  assert.deepEqual(turnOutcome(done, turn, T0 + 30_000), { state: 'unknown' }, 'a late Stop keeps its own path for 60 seconds');
  assert.deepEqual(turnOutcome(done, turn, T0 + 30_000, 0), { state: 'complete', text: 'part one\npart two' });
  const marker = `[heya-delivery:v1:${'1'.repeat(32)}]`;
  const marked = transcript(root, [prompt('p0', 'earlier', 1), prompt('p1', `hello\n\n${marker}`, 2),
    assistant('m1', 'end_turn', 'part one', 5)], 'marked.jsonl');
  assert.deepEqual(turnOutcome(marked, { promptId: null, prompt: 'hello', deliveries: [marker] }, T0 + 70_000), { state: 'complete', text: 'part one' },
    'without a prompt ID the delivery marker finds the turn');
  assert.deepEqual(turnOutcome(done, { promptId: null, prompt: ' hello ' }, T0 + 70_000), { state: 'unknown' },
    'without an ID or a marker there is nothing to find');

  const running = transcript(root, [prompt('p1', 'hello'), assistant('m1', 'tool_use', 'checking', 3), toolResult('p1', 4)], 'running.jsonl');
  assert.deepEqual(turnOutcome(running, turn, T0 + 999_000), { state: 'unknown' });
  const waiting = transcript(root, [prompt('p1', 'hello'), assistant('m1', 'end_turn', 'x', 3), toolResult('p1', 4)], 'waiting.jsonl');
  assert.deepEqual(turnOutcome(waiting, turn, T0 + 999_000), { state: 'unknown' }, 'a user entry after the last message means it went on');
  const stopped = transcript(root, [prompt('p1', 'hello'), assistant('m1', 'tool_use', 'checking', 3), interrupt('p1', 4)], 'stopped.jsonl');
  assert.deepEqual(turnOutcome(stopped, turn, T0 + 5_000), { state: 'interrupted' }, 'an interruption counts at once');
  const later = transcript(root, [prompt('p1', 'hello'), assistant('m1', 'tool_use', 'x', 3), prompt('p2', 'next', 4),
    assistant('m2', 'end_turn', 'NEXT TURN', 5)], 'later.jsonl');
  assert.deepEqual(turnOutcome(later, turn, T0 + 999_000), { state: 'unknown' }, 'the next prompt ends the turn region');
  assert.deepEqual(turnOutcome(later, { promptId: 'missing', prompt: 'x' }, T0 + 999_000), { state: 'unknown' });

  assert.deepEqual(turnOutcome('session.jsonl', turn, T0), { state: 'unknown' }, 'relative paths are refused');
  symlinkSync(done, join(root, 'link.jsonl'));
  assert.deepEqual(turnOutcome(join(root, 'link.jsonl'), turn, T0 + 70_000), { state: 'unknown' }, 'symlinks are not followed');
  assert.deepEqual(turnOutcome(done, turn, T0 + 70_000, 60_000, 200), { state: 'unknown' }, 'a tail that misses the prompt gives nothing');
});

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-reconcile-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  let clock = T0, serial = 0;
  const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main-x', cwd: home, tokenHash: hashAgentToken(TOKEN) }, clock);
  store.updateAgentSessionIds(row.id, { sessionId: 'session-1', paneId: 'pane', workspaceId: 'ws' });
  store.setAgentSessionStatus(row.id, 'active', clock);
  let agent: { pane_id: string; agent_status: 'idle' | 'working' } | undefined = { pane_id: 'pane', agent_status: 'working' };
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, homeChannelId: HOME, now: () => clock, log: () => {},
    herdr: { async prompt() {}, async getAgent() { return agent; } },
    sessions: { async ensure() { const session = store.currentAgentSession('main')!; return { state: 'ready', session, agentName: session.agentName }; } } });
  const spool = join(home, 'agent', 'spool');
  const hook = (event: string, payload: Record<string, unknown>) => {
    mkdirSync(spool, { recursive: true, mode: 0o700 });
    writeFileSync(join(spool, `${String(++serial).padStart(4, '0')}.json`), JSON.stringify({
      v: 1, event, token: TOKEN, receivedAt: clock, payload: { session_id: 'session-1', ...payload } }), { mode: 0o600 });
  };
  const path = join(home, 'session.jsonl');
  // Sends "hello" and confirms it as prompt p1, recording the transcript path.
  const send = async () => {
    const message: InboundMessage = { id: 'm1', requestId: 'discord:m1', authorId: OWNER, content: 'hello', dm: false, channelId: HOME };
    router.admit(message);
    await router.pump();
    hook('UserPromptSubmit', { prompt: submitted(store, 'main', 'hello'), prompt_id: 'p1', transcript_path: path });
    router.ingest();
    assert.equal(store.inFlightAgentRequests('main')[0].status, 'sent');
  };
  const said = () => store.list().map(item => ({ to: item.to, content: item.content }));
  return { store, router, hook, send, said, path, home, advance: (ms: number) => { clock += ms; },
    setAgent: (value: typeof agent) => { agent = value; } };
}

test('a lost Stop: idle_prompt delivers the transcript reply under the Stop key, so a late Stop is a duplicate', async t => {
  const f = fixture(t);
  await f.send();
  transcript(f.home, [prompt('p1', 'hello'), assistant('m1', 'end_turn', 'THE ANSWER', 5)]);
  f.advance(10_000);
  f.hook('Notification', { notification_type: 'idle_prompt', prompt_id: 'p1' });
  f.router.ingest();
  assert.deepEqual(f.said(), [{ to: `channel:${HOME}`, content: 'THE ANSWER' }]);
  assert.equal(f.store.inFlightAgentRequests('main').length, 0);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'answered');
  assert.ok(f.store.hasReply(stopSource('session-1', 'p1', 'THE ANSWER')));
  f.hook('Stop', { last_assistant_message: 'THE ANSWER', prompt_id: 'p1' });
  f.router.ingest();
  assert.equal(f.said().length, 1, 'the late Stop deduplicates');
});

test('an idle agent: an Esc in the terminal releases the queue; a finished turn is delivered after 60 seconds', async t => {
  const f = fixture(t);
  await f.send();
  f.setAgent({ pane_id: 'pane', agent_status: 'idle' });
  transcript(f.home, [prompt('p1', 'hello'), assistant('m1', 'tool_use', 'x', 3), interrupt('p1', 4)]);
  await f.router.pump();
  assert.match(f.said()[0].content, /被打断了/);
  assert.equal(f.store.agentRequest('discord:m1')!.status, 'uncertain');

  const g = fixture(t);
  await g.send();
  g.setAgent({ pane_id: 'pane', agent_status: 'working' });
  transcript(g.home, [prompt('p1', 'hello'), assistant('m1', 'end_turn', 'DONE', 1)]);
  g.advance(61_000);
  await g.router.pump();
  assert.deepEqual(g.said(), [], 'a working agent is not checked');
  g.setAgent({ pane_id: 'pane', agent_status: 'idle' });
  g.advance(10_000);
  await g.router.pump();
  assert.deepEqual(g.said(), [], 'at most one check every 30 seconds');
  g.advance(21_000);
  await g.router.pump();
  assert.deepEqual(g.said(), [{ to: `channel:${HOME}`, content: 'DONE' }]);
});

test('a gone agent: a finished turn is delivered at once instead of "interrupted"; unknown still reports interrupted', async t => {
  const f = fixture(t);
  await f.send();
  transcript(f.home, [prompt('p1', 'hello'), assistant('m1', 'end_turn', 'FINAL', 1)]);
  f.setAgent(undefined);
  f.advance(31_000);
  await f.router.pump();
  assert.deepEqual(f.said(), [{ to: `channel:${HOME}`, content: 'FINAL' }]);

  const g = fixture(t);
  await g.send();
  transcript(g.home, [prompt('p1', 'hello'), assistant('m1', 'tool_use', 'x', 1)]);
  g.setAgent(undefined);
  await g.router.recover();
  assert.match(g.said()[0].content, /被中断，结果未知/);
});

test('a turn that ends with thinking only: its last words and its commands, or the placeholder when it did nothing', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-trail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const turn = { promptId: 'p1', prompt: '[老板直接发来]\n什么情况' };
  const trail = { text: TURN_123_WORDS, steps: TURN_123_STEPS };
  const path = transcript(root, [prompt('p0', 'earlier'), assistant('m0', 'end_turn', 'OLD WORDS', 1), ...turn123('p1', T0 + 2_000), prompt('p2', 'next', 200)]);
  assert.deepEqual(turnOutcome(path, turn, T0 + 999_000), { state: 'complete', text: '', trail });
  assert.deepEqual(turnNotes(path, turn, ''), { trail }, 'the Stop path reads the same');
  assert.deepEqual(turnNotes(path, turn, '写好的结论'), {}, 'a reply with words needs no trail');
  assert.deepEqual(turnNotes(path, { promptId: 'missing', prompt: 'x' }, ''), {});
  assert.deepEqual(turnNotes(join(root, 'missing.jsonl'), turn, ''), {});
  assert.equal(trailReport(trail), [
    '它这一轮没写最终回报。以下是 Heya 从会话记录里摘的：中途最后写的话和这一轮跑过的命令，不是它的结论。', '',
    '中途最后写的话：', TURN_123_WORDS, '',
    '跑过的命令（共 2 条）：', '- 执行：冒烟验证跨机通道并看 mac-a 的 aiw 组件版本', '- 执行：看 mac-b 的 aiw 组件版本'].join('\n'));

  // Thinking and nothing else: the placeholder stays, also when the next day's
  // resume adds Claude Code's own "No response requested." before a new prompt
  //.
  const empty = transcript(root, turn123('p1', T0, { empty: true }), 'empty.jsonl');
  assert.deepEqual(turnOutcome(empty, turn, T0 + 999_000), { state: 'complete', text: '' });
  assert.deepEqual(turnNotes(empty, turn, ''), {});
  const synthetic = { type: 'assistant', timestamp: at(80_000), message: { model: '<synthetic>', id: 'm9', role: 'assistant',
    stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'No response requested.' }] } };
  const resumed = transcript(root, [...turn123('p1', T0, { empty: true }), synthetic, prompt('p2', 'next', 80_002)], 'resumed.jsonl');
  assert.deepEqual(turnNotes(resumed, turn, ''), {});
  const said = transcript(root, [...turn123('p1', T0), synthetic, prompt('p2', 'next', 80_002)], 'said.jsonl');
  assert.deepEqual(turnNotes(said, turn, ''), { trail }, 'the words before it stay the last words');
  assert.equal(trailReport(undefined), '（Heya 这一轮没有文字回复）');
  assert.equal(trailReport({ text: ' ', steps: [] }), '（Heya 这一轮没有文字回复）');

  // Commands with no words; long words cut, the last 30 steps, secrets redacted.
  const secret = 'fake-trail-secret-7d1c09';
  rememberSecret(secret);
  const many = trailReport({ text: `${'长'.repeat(2500)}${secret}`, steps: Array.from({ length: 35 }, (_, i) => `执行：第 ${i + 1} 条 ${secret}`) });
  assert.ok(!many.includes(secret));
  assert.match(many, /\n中途最后写的话：\n长{2000}…\n/);
  assert.match(many, /跑过的命令（共 35 条，这里列最后 30 条）：\n- 执行：第 6 条 /);
  assert.match(trailReport({ text: '', steps: ['读取 a.ts'] }), /\n\n这一轮它一句话也没写。\n\n跑过的命令（共 1 条）：\n- 读取 a\.ts$/);

  // The safeguards' switch is told for the turn it happened in, with or without words.
  const switched = transcript(root, [...turn123('p1', T0, { switched: true }), ...turn123('p2', T0 + 200_000)], 'switched.jsonl');
  const change = { from: 'claude-opus-5-5', to: 'claude-opus-4-8' };
  assert.deepEqual(turnNotes(switched, turn, '写好的结论'), { switched: change });
  assert.deepEqual(turnOutcome(switched, turn, T0 + 999_000), { state: 'complete', text: '', trail, switched: change });
  assert.deepEqual(turnNotes(switched, { promptId: 'p2', prompt: 'x' }, '写好的结论'), {}, 'later turns do not repeat it');
});

test('turnOutcome without a prompt ID finds the turn by its delivery marker', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-transcript-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sent = '[老板直接发来]\n深入查', marker = `[heya-delivery:v1:${'2'.repeat(32)}]`;
  const wrapped = `\n\n<pasted_content id="8b77">\n[heya 换了会话] 交接\n\n${sent}\n\n${marker}\n</pasted_content id="8b77">`;
  const path = transcript(root, [prompt('p1', wrapped, 0), assistant('m1', 'end_turn', '查完了', 1)]);
  assert.deepEqual(turnOutcome(path, { promptId: null, prompt: sent, deliveries: [marker] }, T0 + 70_000), { state: 'complete', text: '查完了' });
  // The words alone, without the marker, no longer find the turn.
  const other = transcript(root, [prompt('p1', `[heya 换了会话] 引用旧要求：\n不要${sent}`, 0), assistant('m1', 'end_turn', '别的', 1)], 'other.jsonl');
  assert.deepEqual(turnOutcome(other, { promptId: null, prompt: sent, deliveries: [marker] }, T0 + 70_000), { state: 'unknown' });
  // A marker quoted mid-line is not the independent marker line heya typed.
  const quoted = transcript(root, [prompt('p1', `请看 ${marker} 这句`, 0), assistant('m1', 'end_turn', '别的', 1)], 'quoted.jsonl');
  assert.deepEqual(turnOutcome(quoted, { promptId: null, prompt: sent, deliveries: [marker] }, T0 + 70_000), { state: 'unknown' });
  // Nor does a tool result quoting the marker become the turn's prompt.
  const tool = { type: 'user', isSidechain: false, timestamp: at(0), message: { role: 'user', content: [{ type: 'tool_result', content: `输出里有\n${marker}` }] } };
  const fromTool = transcript(root, [tool, prompt('p1', wrapped, 1), assistant('m1', 'end_turn', '查完了', 2)], 'tool.jsonl');
  assert.deepEqual(turnOutcome(fromTool, { promptId: null, prompt: sent, deliveries: [marker] }, T0 + 70_000), { state: 'complete', text: '查完了' });
});

test('无提示 ID 的 Stop 只读取后台通知唤起的新一轮', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-transcript-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const earlier = prompt('old', '上一轮');
  const notification = prompt(undefined, '<task-notification>后台任务回报</task-notification>', 2);
  const refusal = assistant('refusal', 'stop_sequence', 'Cyber safeguards flagged', 1, { isApiErrorMessage: true });
  const done = assistant('done', 'end_turn', '收到', 3);
  const ended = transcript(root, [earlier, refusal, notification, done]);
  assert.equal(claudeStopRefusal({ transcript_path: ended }), undefined);
  assert.equal(claudeStopRefusal({ transcript_path: ended }, false, { promptId: 'old', prompt: '' }), undefined);
  const refused = transcript(root, [earlier, notification, refusal], 'refused.jsonl');
  assert.deepEqual(claudeStopRefusal({ transcript_path: refused }), { cyber: true, explanation: 'Cyber safeguards flagged' });
  const general = transcript(root, [earlier, { ...refusal, apiRefusalCategory: 'general' }], 'general.jsonl');
  assert.equal(claudeStopRefusal({ prompt_id: 'old', transcript_path: general })?.cyber, false);
});
