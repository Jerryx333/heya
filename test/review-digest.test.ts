import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDigest, digestParts } from '../src/review/digest.ts';
import { claudeParser, codexParser, chatgptParse } from '../src/review/parse.ts';
import type { ReviewSession } from '../src/review/parse.ts';
const at = Date.parse('2026-10-20T06:31:00Z');
const session = (overrides: Partial<ReviewSession> = {}): ReviewSession => ({ tool: 'Claude Code', file: 'fake.jsonl', cwd: '/Users/u/code/x', branch: 'main', title: null, turns: [{ at, prompt: 'ask', reply: 'answer', failed: false, commands: ['npm test', 'git push'] }], ...overrides });
const input = { source: 'mac-a', date: '2026-10-20', timezone: 'Asia/Shanghai' };
test('digest format, sort, empty sessions, branch omission, titles and counts', () => {
  const r = renderDigest({ ...input, sessions: [session({ tool: 'ChatGPT', title: 'My title', file: 'id', turns: [{ at: at + 60000, prompt: 'q', reply: '', commands: [], failed: true }] }), session(), session({ turns: [] }), session({ branch: null, turns: [{ at: at + 120000, prompt: 'q', reply: 'r', failed: false, commands: [] }] })] });
  assert.ok(r.text.startsWith('# mac-a 2026-10-20 工作摘要（时间为 Asia/Shanghai）\n\n'));
  assert.ok(r.text.includes('## Claude Code · ~/code/x · main · 14:31–14:31 · 1 轮\n<!-- fake.jsonl -->'));
  assert.ok(r.text.includes('## ChatGPT · My title · 14:32–14:32 · 1 轮'));
  assert.ok(r.text.includes('## Claude Code · ~/code/x · 14:33–14:33 · 1 轮'));
  assert.ok(r.text.includes('**14:31 用户**：ask\n\n关键命令：npm test；git push\n\n**回复**：answer'));
  assert.ok(r.text.includes('**回复（中断/出错）**：（无文字回复）'));
  assert.equal(r.sessions, 3); assert.equal(r.turns, 3);
  assert.ok(r.text.indexOf('~/code/x · main') < r.text.indexOf('My title'));
  const empty = renderDigest({ ...input, sessions: [] }); assert.equal(empty.turns, 0); assert.equal(empty.parts[0].to, empty.text.split('\n').length - 1);
});
test('codepoint truncation, heading demotion, whitespace and command limit', () => {
  const prompt = '😀'.repeat(701), reply = '😀'.repeat(1401);
  const r = renderDigest({ ...input, sessions: [session({ turns: [{ at, prompt: '  ### ' + prompt + '\n\n\n\n', reply: '# ' + reply, failed: false, commands: ['git push ' + 'x'.repeat(1000)] }] })] });
  assert.ok(r.text.includes('😀'.repeat(700) + '…[截断，原长 701]'));
  assert.ok(r.text.includes('😀'.repeat(1400) + '…[截断，原长 1401]'));
  assert.ok(!r.text.includes('\ud83d…')); assert.ok(!r.text.includes('### '));
  assert.equal([...r.text.split('\n').find(l => l.startsWith('关键命令：'))!].length, 900);
});
test('parts cover final redacted lines, prefer sections, split big section at turns', () => {
  const turns = Array.from({ length: 100 }, (_, i) => ({ at: at + i * 1000, prompt: '问'.repeat(700), reply: '答'.repeat(1400), failed: false, commands: [] }));
  const r = renderDigest({ ...input, sessions: [session(), session({ file: 'large.jsonl', turns }), session({ file: 'last.jsonl', turns: [{ ...turns[0], at: at + 200000 }] })] });
  assert.deepEqual(digestParts(r.text), r.parts);
  const lines = r.text.split('\n');
  assert.ok(r.parts.length > 2);
  let next = 1;
  for (const p of r.parts) {
    assert.equal(p.from, next); assert.ok(p.to >= p.from);
    const segment = lines.slice(p.from - 1, p.to).join('\n') + (p.to < lines.length ? '\n' : '');
    assert.ok(Buffer.byteLength(segment) <= 122880);
    if (p.from > 1) assert.match(lines[p.from - 1], /^(## |\*\*\d\d:\d\d 用户)/);
    next = p.to + 1;
  }
  assert.equal(next, lines.length);
  assert.ok(r.parts.some(p => lines[p.from - 1]?.includes('## Claude Code')));
});
test('fake secrets absent from all archive forms and digest prompt/reply/tool input', () => {
  const secrets = ['sk-fakeReviewKey123', 'fakeBearerReview', 'fakeQueryReview'];
  const value = `${secrets[0]}\nAuthorization: Bearer ${secrets[1]}\nhttps://example.test/?token=${secrets[2]}`;
  const ctx = { file: 'projects/p/id.jsonl', timezone: input.timezone, days: new Set([input.date]) };
  const c = claudeParser(ctx);
  for (const row of [
    { type: 'user', timestamp: new Date(at).toISOString(), origin: { kind: 'human' }, message: { content: value } },
    { type: 'assistant', message: { content: [{ type: 'text', text: value }, { type: 'tool_use', name: 'Bash', input: { command: `git push ${value}` } }] } },
  ]) c.push(JSON.stringify(row));
  const x = codexParser(ctx);
  for (const row of [
    { timestamp: new Date(at).toISOString(), type: 'session_meta', payload: { source: 'cli' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: value }] } },
    { type: 'response_item', payload: { type: 'function_call', arguments: JSON.stringify({ command: `git push ${value}` }) } },
    { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: value } },
  ]) x.push(JSON.stringify(row));
  const g = chatgptParse({ id: 'fake', title: value, messages: [{ role: 'user', created: at, text: value }, { role: 'assistant', created: at, text: value }] }, ctx);
  for (const r of [c.end(), x.end(), g]) {
    const digest = renderDigest({ ...input, sessions: [...r.sessions.values()] }).text;
    const archive = [...r.archive.values()].flat().join('\n');
    for (const secret of secrets) { assert.ok(!digest.includes(secret)); assert.ok(!archive.includes(secret)); }
  }
});

test('HEAD branch is omitted', () => {
  const r = renderDigest({ ...input, sessions: [session({ branch: 'HEAD' })] });
  assert.ok(!r.text.includes('HEAD'));
  assert.deepEqual(digestParts(r.text), r.parts);
});


test('final digest part ends at wc -l line count, with identical rendered parts', () => {
  const r = renderDigest({ ...input, sessions: [session()] });
  const lineCount = (r.text.match(/\n/g) ?? []).length;
  assert.equal(r.parts.at(-1)!.to, lineCount);
  assert.deepEqual(digestParts(r.text), r.parts);
  assert.equal(digestParts(r.text + '\n').at(-1)!.to, lineCount + 1);
});
