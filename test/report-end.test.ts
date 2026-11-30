import assert from 'node:assert/strict';
import test from 'node:test';
import { reportEnd } from '../src/agent/report-end.ts';

test('reportEnd : a 「收工」 line last comes off and says done', () => {
  assert.deepEqual(reportEnd('记下了。\n收工'), { text: '记下了。', done: true });
  assert.deepEqual(reportEnd('推好了。\n\n**收工**。\n'), { text: '推好了。', done: true });
  for (const text of [
    '收工了吗？', '```\n收工\n```', '正文\n> 收工', '收工\n后面还有话',
  ]) assert.equal(reportEnd(text).done, undefined, text);
  assert.deepEqual(reportEnd('```\n收工\n```'), { text: '```\n收工\n```' });
  // The blank lines of a command above stay as written (codex-sol 评审).
  const handoff = "交给 heya：\n```bash\ncat <<'X'\na\n\n\n\nb\nX\n```";
  assert.deepEqual(reportEnd(`${handoff}\n\n收工`), { text: handoff, done: true });
});

// nothing reads a 「念：」 line now, and nothing hands it on; one an old report
// (or a task still on the old words) ends with stays off the screen as before.
test('reportEnd : an old 「念：」 line last stays off the screen and goes nowhere', () => {
  assert.deepEqual(reportEnd('做完了。\n\n念：做完了，没问题。\n'), { text: '做完了。' });
  assert.deepEqual(reportEnd('结论。\n\n**念：** 能迁，半小时。'), { text: '结论。' });
  assert.deepEqual(reportEnd('已经上线了。\n\n念：上线了。\n收工'), { text: '已经上线了。', done: true });
  assert.deepEqual(reportEnd('念：旧的\n中间\n念:新的'), { text: '念：旧的\n中间' });
  assert.deepEqual(reportEnd('a\n```\n念：代码里的\n```\n念：外面的'), { text: 'a\n```\n念：代码里的\n```' });
  for (const text of [
    '念：', '先念：一句', '念：不在最后\n后面还有话', '正文\n> 念：被引用的原文',
    '```\n念：只在代码里\n```', '```text\n```不是结束围栏\n念：仍在代码块里', '````\n```\n念：还在里面', `念：${'字'.repeat(201)}`,
  ]) assert.deepEqual(reportEnd(text), { text }, text);
  assert.equal(reportEnd('今天先收工\n念：明天接着').done, undefined);
});
