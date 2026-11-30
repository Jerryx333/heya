import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { closeTurn, firstSentence, replyLine, taskReplyPart } from '../src/agent/tasks.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { eventJson, replyExcerpt } from '../src/channels/app/index.ts';
import type { Provenance } from '../src/agent/provenance.ts';
import { taskDetail } from '../src/channels/app/tasks.ts';
import { legacyReportQueue, legacyTaskReply, replyTasks, taskReplyLine } from './legacy-task-reply.ts';

// pal's replies to task reports, from before #166 stopped them, show in the tasks,
// not the chat (老板 2026-10-30「聊天上下文的消息太多了」「discord 也一起动」).
function fixture(t: TestContext, destination: string, replyTos: string[], jobs: { requestId: string; provenance: Provenance }[] = []) {
  const home = mkdtempSync(join(tmpdir(), 'pal-task-replies-')), store = new Store(join(home, 'pal.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  store.setEventOutlets({ ownerUserId: '111' });
  for (const title of ['仿做网站并部署', '修登录']) {
    store.db.prepare("INSERT INTO agent_tasks(title,status,outlet,createdAt,updatedAt,cwd,kind) VALUES (?,'idle',?,1000,1000,?,'claude')").run(title, destination, home);
  }
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'pal-main-r', cwd: home, tokenHash: hashAgentToken('fake-reply-token') });
  // A scheduled job's request replies to itself, as the router queues it.
  for (const { requestId, replyTo, provenance } of [...replyTos.map((replyTo, i) => ({ requestId: `r${i}`, replyTo, provenance: undefined })),
    ...jobs.map(job => ({ ...job, replyTo: job.requestId }))]) {
    store.enqueueAgentRequest({ requestId, logical: 'main', destination, replyTo, content: '[pal 任务 #1 回报] …', provenance }, 1000);
    legacyReportQueue(store);
    store.transitionAgentRequests([requestId], 'sending', { batchId: 'batch', sessionRow: session.id }, 1000);
    store.transitionAgentRequests([requestId], 'sent', undefined, 1000);
  }
  const outEvents = () => (store.db.prepare("SELECT * FROM conversation_events WHERE kind='out'").all() as { text: string; data: string }[])
    .map(row => ({ text: row.text, data: JSON.parse(row.data) as Record<string, unknown> }));
  return { home, store, batch: store.inFlightAgentRequests('main'), outEvents };
}

const REPLY = '## 结论\n\n**部署好了**，链接能打开。还有两处要你定。\n\n- 一\n- 二';

test('an earlier reply to one task report: the event names the task, Discord got one line, the task shows it', t => {
  const f = fixture(t, '111', ['task:1']);
  assert.equal(legacyTaskReply(f.store, f.batch, 'stop-1', REPLY, 2000), true);
  const [event] = f.outEvents();
  assert.equal(event!.text, REPLY, 'the event keeps the whole reply');
  assert.deepEqual(event!.data, { type: 'reply', tasks: [1], took: 1000, category: 'chatter' });
  assert.deepEqual(f.store.list().map(row => row.content), ['#1 仿做网站并部署：部署好了，链接能打开。\n（全文在 Heya 的任务 #1里）']);
  const stored = f.store.taskReplyEvents(1);
  assert.equal(stored.length, 1);
  assert.deepEqual(eventJson(stored[0]!).tasks, [1]);
  assert.deepEqual(eventJson(stored[0]!).taskLines, [{ task: 1, line: '部署好了，链接能打开。' }], 'the chat\'s line about the task');
  const timeline = (taskDetail(f.store, 1) as { timeline: { kind: string; text: string }[] }).timeline;
  assert.deepEqual(timeline.map(entry => entry.kind), ['report', 'review'], 'the report, then pal\'s reply to it');
  assert.equal(timeline[1]!.text, REPLY);
  assert.deepEqual(f.store.taskReplyEvents(2), []);
});

// 老板 2026-11-02 #161「这里面怎么还有 pal on the report？」, #166「哪里也不说，
// 我们压根不需要 pal 插话啊」: whatever pal answers to task reports goes nowhere:
// no event, no Discord, no review.
test('an older database: task messages still queued for the main session are settled when it opens', t => {
  const home = mkdtempSync(join(tmpdir(), 'pal-old-queue-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let store = new Store(join(home, 'pal.db'));
  store.enqueueAgentRequest({ requestId: 'task-report:old', logical: 'main', destination: 'app', replyTo: 'task:7', content: '[pal 任务 #7 回报] 旧' }, 1000);
  store.enqueueAgentRequest({ requestId: 'discord:owner-1', logical: 'main', destination: 'app', replyTo: 'owner-1', content: '老板的话' }, 1000);
  legacyReportQueue(store);
  assert.deepEqual(store.queuedAgentRequests('main').map(request => request.requestId), ['task-report:old', 'discord:owner-1']);
  store.close();
  store = new Store(join(home, 'pal.db'));
  t.after(() => store.close());
  assert.equal(store.agentRequest('task-report:old')!.status, 'answered');
  assert.deepEqual(store.queuedAgentRequests('main').map(request => request.requestId), ['discord:owner-1'], 'the owner\'s words stay queued');
});

test('an earlier reply to two tasks\' reports: both named; the App outlet got the whole reply', t => {
  const f = fixture(t, 'app', ['task:1', 'task:2', 'task:1']);
  legacyTaskReply(f.store, f.batch, 'stop-2', REPLY, 2000);
  assert.deepEqual(f.outEvents()[0]!.data, { type: 'reply', tasks: [1, 2], took: 1000, category: 'chatter' });
  assert.deepEqual(f.store.list().map(row => row.content), [REPLY]);
  assert.equal(f.store.taskReplyEvents(2).length, 1);
});

// 老板 2026-10-31「这个会话是 #118 但是混入了 #97」: one reply to two tasks'
// reports shows in each only what is about it.
const SECTIONS = [
  '#1 的备案已经提交；#2 做完了，要你定一件事。',
  '',
  '**#1 仿做网站**',
  '- 备案在审核中。',
  '- 截图已发。',
  '',
  '**#2 修登录**',
  '- 「按推荐来」包括两件事：',
  '  - 补跑一次',
  '  - 推送 `abc123`',
  '```',
  '#1 这行在代码块里',
  '',
  '```',
  '',
  '你两分钟内能做的：回「#2 按推荐来」。',
].join('\n');
const PART_1 = '#1 的备案已经提交。\n\n**#1 仿做网站**\n- 备案在审核中。\n- 截图已发。';
const PART_2 = '#2 做完了，要你定一件事。\n\n**#2 修登录**\n- 「按推荐来」包括两件事：\n  - 补跑一次\n  - 推送 `abc123`\n```\n#1 这行在代码块里\n\n```\n\n你两分钟内能做的：回「#2 按推荐来」。';

test('a reply to several tasks: each task\'s detail shows its own part', t => {
  const f = fixture(t, 'app', ['task:1', 'task:2']);
  legacyTaskReply(f.store, f.batch, 'stop-5', SECTIONS, 2000);
  assert.equal(f.outEvents()[0]!.text, SECTIONS, 'the event keeps the whole reply');
  const review = (id: number) => (taskDetail(f.store, id) as { timeline: { kind: string; text: string }[] }).timeline.find(entry => entry.kind === 'review')!.text;
  assert.equal(review(1), PART_1);
  assert.equal(review(2), PART_2);
});

// 老板 2026-10-31「主会话现在我都不想看了」: the chat's line about each task says
// what the reply says about it, not 「有新回报」.
test('the App event has a sentence per task, past a topic heading and a bare 收到', t => {
  const f = fixture(t, 'app', ['task:1', 'task:2']);
  legacyTaskReply(f.store, f.batch, 'stop-6', SECTIONS, 2000);
  assert.deepEqual(eventJson(f.store.taskReplyEvents(1)[0]!).taskLines, [{ task: 1, line: '#1 的备案已经提交。' }, { task: 2, line: '#2 做完了，要你定一件事。' }]);
  assert.equal(replyLine('**核对结果**\n- #123「ikaga」：v0 已在 mac-b 上跑通。之后补了开关。'), '#123「ikaga」：v0 已在 mac-b 上跑通。');
  assert.equal(replyLine('收到。#128 写项目档案：已经关了，没有要接着处理的事。'), '#128 写项目档案：已经关了，没有要接着处理的事。');
  assert.equal(replyLine('收到。'), '收到。', 'nothing after it');
  assert.equal(replyLine('**核对结果**'), '核对结果', 'only a heading: the heading');
});

test('taskReplyPart: sections, items led by a task, lead-ins, other tasks\' sentences and nothing found', () => {
  assert.equal(taskReplyPart(SECTIONS, [1], 1), SECTIONS, 'a reply to one task stays whole');
  assert.equal(taskReplyPart(SECTIONS, [1, 2], 3), SECTIONS);
  const topics = [
    '这批回报都核过了，要你定的只有 #2。',
    '',
    '#3 最后问的两件事，我按推荐处理了：',
    '- 留着第一个。',
    '- 删了第二个。',
    '',
    '**核对结果**',
    '- #1 仿做网站：部署好了，顺带看了 #2 的截图。',
    '- 守卫：规则文件更新过（#2 的 `9baae89`）。',
    '- 机器负载现在 30。',
    '',
    '**要你定的**',
    '- #2 修登录：要不要加验证码。',
  ].join('\n');
  assert.equal(taskReplyPart(topics, [1, 2, 3], 1), '**核对结果**\n- #1 仿做网站：部署好了，顺带看了 #2 的截图。', 'what the label names, not what the item mentions');
  assert.equal(taskReplyPart(topics, [1, 2, 3], 2),
    '这批回报都核过了，要你定的只有 #2。\n\n**核对结果**\n- 守卫：规则文件更新过（#2 的 `9baae89`）。\n\n**要你定的**\n- #2 修登录：要不要加验证码。');
  assert.equal(taskReplyPart(topics, [1, 2, 3], 3), '#3 最后问的两件事，我按推荐处理了：\n- 留着第一个。\n- 删了第二个。');
  const closing = '**#1 仿做网站**\n- 好了。\n\n**#2 修登录**\n- 也好了。\n\n你两分钟内能做的：等 #1 给出证书路径。';
  assert.equal(taskReplyPart(closing, [1, 2], 1), '**#1 仿做网站**\n- 好了。\n\n你两分钟内能做的：等 #1 给出证书路径。', 'a closing line about another task');
  assert.equal(taskReplyPart(closing, [1, 2], 2), '**#2 修登录**\n- 也好了。');
  // 老板 2026-10-31「很多会话里都有不属于自己的任务回复」: outside a section, a
  // sentence naming only other tasks is theirs, even in a line naming this one.
  const mixed = [
    '这批回报都核过了。#1 和 #2 都过时了，不用管；#3 要你定一件事，回「按推荐来」就行。',
    '',
    '- #1 草稿不丢、#2 搜索页：等装完再收尾。#2 做完我发截图给你。',
    '- 查了 a1、b2（#2 的接口）和 c3（#1 草稿），都在 main 上。#3 已经关了。',
  ].join('\n');
  assert.equal(taskReplyPart(mixed, [1, 2, 3], 1), '#1 和 #2 都过时了，不用管。\n\n- #1 草稿不丢、#2 搜索页：等装完再收尾。\n- 查了 a1、b2（#2 的接口）和 c3（#1 草稿），都在 main 上。');
  assert.equal(taskReplyPart(mixed, [1, 2, 3], 2),
    '#1 和 #2 都过时了，不用管。\n\n- #1 草稿不丢、#2 搜索页：等装完再收尾。#2 做完我发截图给你。\n- 查了 a1、b2（#2 的接口）和 c3（#1 草稿），都在 main 上。');
  assert.equal(taskReplyPart(mixed, [1, 2, 3], 3), '#3 要你定一件事，回「按推荐来」就行。\n\n- #3 已经关了。', 'a sentence naming none goes with the one before');
  assert.equal(taskReplyPart('- #1 好了。\n  #2 也好了。', [1, 2], 2), '- #2 也好了。', 'the item\'s mark stays on what is kept');
  assert.equal(taskReplyPart('**#1 仿做网站**\n- 好了。', [1, 2], 2), '（Heya 这条一起回了 #1、#2，没有单独说这个任务）', 'nothing found: only a line, no other task\'s words');
  assert.equal(taskReplyPart('好了。', [1, 2, 3, 4], 4), '（Heya 这条一起回了 4 个任务，没有单独说这个任务）');
});

test('a batch with the owner\'s words, or a turn that ended without a reply, stays in the chat', t => {
  const mixed = fixture(t, '111', ['task:1', 'discord:9']);
  closeTurn(mixed.store, mixed.home, mixed.batch, 'main', 'stop-3', REPLY, 'answered', 2000);
  assert.deepEqual(mixed.outEvents()[0]!.data, { type: 'reply', took: 1000, category: 'chatter' });
  assert.equal(mixed.store.list()[0]!.content.startsWith('## 结论'), true);
  const failed = fixture(t, '111', ['task:1']);
  closeTurn(failed.store, failed.home, failed.batch, 'main', 'stop-4', '这一轮没有回复', 'uncertain', 2000);
  assert.deepEqual(failed.outEvents()[0]!.data, { type: 'notice', category: 'chatter' });
});

test('replyTasks, firstSentence and taskReplyLine', () => {
  assert.deepEqual(replyTasks([{ replyTo: 'task:3' }, { replyTo: 'task:3' }, { replyTo: 'task:12' }]), [3, 12]);
  assert.deepEqual(replyTasks([]), []);
  assert.deepEqual(replyTasks([{ replyTo: 'task:3' }, { replyTo: 'cron:x' }]), []);
  assert.equal(firstSentence('```\n代码。\n```\n> - [链接](http://x) `能用`。后面'), '链接 能用。');
  assert.equal(firstSentence('# 只有标题'), '只有标题');
  assert.equal(firstSentence('#102 做完了：删掉了。后面'), '#102 做完了：删掉了。', 'a task number is not a heading');
  assert.equal(firstSentence('---\n'), '');
  assert.equal(Array.from(firstSentence('长'.repeat(100))).length, 80);
  const store = { agentTask: (id: number) => id === 1 ? { title: '修登录' } : undefined } as never;
  assert.equal(taskReplyLine(store, [1], ''), '#1 修登录：有新回报\n（全文在 Heya 的任务 #1里）');
  assert.equal(taskReplyLine(store, [1, 2], '好了。'), '#1、#2 有新回报：好了。\n（全文在 Heya 的各任务里）');
});

// 老板 2026-10-31「按你的建议做」: only replies to scheduled jobs fold in the App.
const DIGEST = ['**GitHub 精选 2026-10-31**', '**和你相关**',
  'lightpanda-io/browser（Zig，今日 +626★）\n给 AI 自动化用的无界面浏览器，比 Chromium 轻\nhttps://github.com/lightpanda-io/browser',
  ...Array.from({ length: 5 }, (_, i) => `x/repo-${i}（Rust）\n第 ${i} 个仓库是做什么的\nhttps://github.com/x/repo-${i}`)].join('\n\n');
const JOBS = [{ requestId: 'cron:github_daily:2026-10-31', provenance: { kind: 'schedule', job: 'github_daily' } as const },
  { requestId: 'later:2:2026-10-31', provenance: { kind: 'later', id: 2 } as const }];

test('a reply to scheduled jobs only: the event says so, and the App gets the start of a long one', t => {
  const f = fixture(t, '111', [], JOBS);
  assert.equal(closeTurn(f.store, f.home, f.batch, 'main', 'agent:stop-s', DIGEST, 'answered', 2000), true);
  // A digest on the 要事 page, named by its first job.
  assert.deepEqual(f.outEvents()[0]!.data, { type: 'reply', scheduled: true, took: 1000, category: 'digest', job: 'cron:github_daily:2026-10-31' });
  assert.deepEqual(f.store.list().map(row => row.content), [DIGEST], 'Discord gets the whole');
  const [event] = f.store.eventsAfter(0, 10).filter(row => row.kind === 'out');
  assert.equal(eventJson(event!).text, DIGEST, 'the text stays whole');
  assert.equal(eventJson(event!).excerpt, DIGEST.split('\n\n').slice(0, 3).join('\n\n'), 'the titles and the first item');

  const short = fixture(t, '111', [], JOBS.slice(0, 1));
  closeTurn(short.store, short.home, short.batch, 'main', 'stop-t', '今天没有新东西。', 'answered', 2000);
  const [quiet] = short.store.eventsAfter(0, 10).filter(row => row.kind === 'out');
  assert.equal(quiet!.data?.scheduled, true);
  assert.equal(eventJson(quiet!).excerpt, undefined, 'a short one is shown whole');
});

test('a batch with the owner\'s words or a task report in it is not folded', t => {
  for (const replyTos of [['discord:1'], ['task:1']]) {
    const f = fixture(t, '111', replyTos, JOBS);
    closeTurn(f.store, f.home, f.batch, 'main', 'stop-m', DIGEST, 'answered', 2000);
    const [event] = f.store.eventsAfter(0, 10).filter(row => row.kind === 'out');
    assert.equal(event!.data?.scheduled, undefined, replyTos[0]);
    assert.equal(eventJson(event!).excerpt, undefined);
  }
  const ended = fixture(t, '111', [], JOBS);
  closeTurn(ended.store, ended.home, ended.batch, 'main', 'stop-u', DIGEST, 'uncertain', 2000);
  assert.deepEqual(ended.outEvents()[0]!.data, { type: 'notice', category: 'chatter' }, 'a turn that ended without a reply is pal\'s notice');
  // Folding is for the App's chat; an older event without the mark stays whole.
  assert.equal(eventJson({ id: 1, kind: 'out', outlet: 'app', requestId: null, text: DIGEST, data: { type: 'reply' }, createdAt: 1 }).excerpt, undefined);
});

test('the start of a long reply: whole paragraphs past the titles, or the first lines of one long paragraph', () => {
  const lines = (n: number, word = '一行字') => Array.from({ length: n }, (_, i) => `${word} ${i}。`).join('\n');
  // A summary first: that paragraph alone.
  const gate = `今早签到成功了，但有两处不对：报名弹出「账号异常」；跑完也没退出 Chrome。\n\n${lines(6, '- **签到：** 07:11 第一次报错，07:23 重试成功')}`;
  assert.equal(replyExcerpt(gate), '今早签到成功了，但有两处不对：报名弹出「账号异常」；跑完也没退出 Chrome。');
  // One paragraph of many lines: its first lines, while they fit.
  const style = `**A股风格 2026-10-29：普跌防守，题材退潮。**\n${lines(9, '**情绪**：涨停 39、跌停 41、炸板 25，跌停比涨停多，昨天涨停的股今天平均跌 0.94%，接力亏钱')}`;
  assert.equal(replyExcerpt(style), style.split('\n').slice(0, 3).join('\n'));
  // A title and then one long line: cut at a full stop, the bold closed.
  const long = `**安全速报**\n\n**和你有关：** ${'Chrome 有内存破坏漏洞，打开恶意网页就可能在沙箱外执行代码。'.repeat(8)}\n\n${lines(6)}`;
  const cut = replyExcerpt(long)!;
  assert.match(cut, /^\*\*安全速报\*\*\n\n\*\*和你有关：\*\* Chrome 有内存破坏漏洞.*。$/s);
  assert.ok(Array.from(cut).length <= 200, String(Array.from(cut).length));
  // A code block is never cut; titles alone are not a start.
  assert.equal(replyExcerpt(`**命令**\n\n\`\`\`\n${lines(8)}\n\`\`\`\n\n${lines(6)}`), undefined);
  // Short, or little left out: shown whole.
  assert.equal(replyExcerpt(lines(5)), undefined);
  assert.equal(replyExcerpt(`${lines(4)}\n\n${lines(2)}`), undefined);
  assert.equal(replyExcerpt(`开头一句。\n\n${lines(5)}`), '开头一句。');
});

// 老板 2026-11-02 #170: each reply in the chat says how long its turn took.
test('a reply carries how long its turn took, from when the batch went in; a notice and an older reply do not', t => {
  const f = fixture(t, '111', ['discord:1']);
  assert.equal(closeTurn(f.store, f.home, f.batch, 'main', 'stop-took', '嘿，有什么要帮忙的？', 'answered', 12_000), true);
  assert.equal(f.outEvents()[0]!.data.took, 11_000);
  // Read back from the file as the App reads it, as after a restart.
  const again = new Store(join(f.home, 'pal.db'));
  t.after(() => again.close());
  const [event] = again.eventsAfter(0, 10).filter(row => row.kind === 'out');
  assert.equal(eventJson(event!).took, 11_000);

  const ended = fixture(t, '111', ['discord:1']);
  closeTurn(ended.store, ended.home, ended.batch, 'main', 'stop-u', '…', 'uncertain', 12_000);
  assert.equal(ended.outEvents()[0]!.data.took, undefined, 'a turn that ended without a reply has no time');
  const old = { id: 1, kind: 'out' as const, outlet: 'app', requestId: null, text: '好', createdAt: 1 };
  assert.equal(eventJson({ ...old, data: { type: 'reply' } }).took, undefined);
  assert.equal(eventJson({ ...old, data: { type: 'notice', took: 5 } }).took, undefined, 'only a reply says it');
});
