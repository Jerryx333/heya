import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGuard, DEFAULT_RULES, parseGuard, ruleWhy, type GuardFile } from '../src/agent/guard.ts';
import { AgentHookServer, approvalWhy, cardSummary, ruleEffect, WHY_LIMIT } from '../src/agent/hook-server.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { eventJson } from '../src/channels/app/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { Store } from '../src/store/index.ts';

const OWNER = 'owner', SECRET = 'fake-approval-why-SECRET-81c2';
const DIARY = { label: '碰日记', tool: '.*', input: '日记\\.md', why: '会读出你的日记原文' };
function fixture(t: TestContext, guard: GuardFile = buildGuard({}, [], 60_000)) {
  const home = mkdtempSync(join(tmpdir(), 'pal-why-')), previous = process.env.PAL_HOME;
  process.env.PAL_HOME = home;
  const store = new Store(join(home, 'pal.db'));
  store.setEventOutlets({ ownerUserId: OWNER });
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'pal-main', cwd: home, tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 's-1' });
  const server = new AgentHookServer({ store, guard, ownerUserId: OWNER, destination: () => OWNER, now: () => Date.now(), log: () => {}, pollMs: 1 });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.PAL_HOME; else process.env.PAL_HOME = previous; });
  let serial = 0;
  // Ask for one tool call, read its card, then reject it so the hook returns.
  const card = async (tool: string, input: Record<string, unknown>) => {
    const pending = server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 's-1', tool_name: tool, tool_use_id: `u-${++serial}`, tool_input: input } }, new AbortController().signal);
    let row = store.list().filter(item => item.approvalId).at(-1);
    for (let n = 0; !row && n < 500; n++) { await new Promise(resolve => setTimeout(resolve, 2)); row = store.list().filter(item => item.approvalId).at(-1); }
    assert.ok(row, 'an approval card');
    assert.ok(store.decideApproval(row.approvalId!, 'reject', OWNER, OWNER));
    await pending;
    const event = store.eventsAfter(0, 1000).filter(e => e.kind === 'out' && e.data?.type === 'approval').at(-1)!;
    const app = eventJson(event).approval as Record<string, unknown>;
    store.db.prepare('DELETE FROM outbox').run();
    return { text: row.content, app };
  };
  return { store, card };
}
const whyLine = (text: string) => text.split('\n').find(line => line.startsWith('为什么要批：'));

test('rules: every built-in rule says what its step would do; others get their kind\'s sentence', () => {
  for (const rule of DEFAULT_RULES) assert.ok(rule.why && !/[\r\n]/.test(rule.why), rule.id);
  assert.equal(ruleWhy(DEFAULT_RULES.find(rule => rule.id === 'git-clean')!), '命中「git clean」，会删掉仓库里没被 git 跟踪的文件，这些文件不在 git 里，删了找不回来');
  const guard = buildGuard({ tweet: { argv: ['x-use', 'post', '{text}'], level: 'danger', description: 'd', parameters: { text: { type: 'string' } }, required: ['text'] } as never },
    [{ label: '碰账本', tool: '.*', input: '账本' }, { label: '跑部署', tool: '^Bash$', command: '^deploy\\b' }, DIARY], 60_000);
  const of = (id: string) => ruleWhy(guard.rules.find(rule => rule.id === id)!);
  assert.equal(of('tool:tweet'), '命中「tweet」，这是配置里标为危险的工具，执行后可能对外发出或改动收不回来的东西');
  assert.equal(of('config:0'), '命中「碰账本」，这一步碰到了这条规则保护的内容，下面「命中」一行是碰到的地方');
  assert.equal(of('config:1'), '命中「跑部署」，这是你加的守卫规则，执行后可能有收不回来的后果');
  assert.equal(of('config:2'), '命中「碰日记」，会读出你的日记原文');
  // guard.json round-trips the sentence; a malformed one makes the file unusable (deny everything).
  assert.equal(parseGuard(JSON.stringify(guard))!.rules.find(rule => rule.id === 'config:2')!.why, '会读出你的日记原文');
  assert.equal(parseGuard(JSON.stringify({ ...guard, rules: [{ ...guard.rules[0], why: 3 }] })), undefined);
  // Cards outside the rules.
  assert.match(approvalWhy(undefined, true, undefined, 'x'), /个人信息.*外部模型会看到/);
  assert.match(approvalWhy(undefined, false, 'script', '浏览器脚本'), /Chrome 里运行一段脚本/);
  assert.match(approvalWhy(undefined, false, 'review', '模型复核：高风险；要付款'), /复核后认为有风险.*理由见上一行/);
  assert.match(approvalWhy(undefined, false, 'review', '模型复核失败，请老板确认'), /没能给出结论/);
  assert.equal(approvalWhy('命中「强推」，x', true, undefined, ''), '命中「强推」，x；派单说明里有你的个人信息，派出去后免费座位背后的外部模型会看到这些内容');
  assert.equal(approvalWhy(undefined, false, undefined, '守卫规则'), '这一步命中了守卫规则，可能有收不回来的后果');
  // The longest rule name and why the config allows still fit, cut whole characters.
  const long = approvalWhy(ruleWhy({ id: 'config:0', label: '规'.repeat(100), why: '😀'.repeat(200) }), true, undefined, '');
  assert.ok(long.length <= WHY_LIMIT && long.endsWith('…') && !/[\uD800-\uDBFF]…$/.test(long));
});

test('cards: the longest label and why the config allows, with a full body, stay within Discord\'s 2000', async t => {
  const f = fixture(t, buildGuard({}, [{ label: '规'.repeat(100), tool: '^Bash$', command: '^echo\\b', why: '😀'.repeat(200) }], 60_000));
  const card = await f.card('Bash', { command: `echo ${'x'.repeat(1600)}` });
  assert.ok(card.text.length <= 2000, String(card.text.length));
  const full = await f.card('Bash', { description: '😀'.repeat(300), command: `echo ${'x'.repeat(1600)}; rm -rf ${Array.from({ length: 12 }, (_, i) => `/very/long/${'p'.repeat(100)}/${i}`).join(' ')}` });
  assert.ok(full.text.startsWith('pal：😀') && full.text.includes('要删除（删了找不回来）：') && full.text.includes('```bash'));
  assert.ok(full.text.length <= 2000, String(full.text.length));
});

test('cards: Discord names the rule; the App, headed by it, says only what the step would do; neither echoes the command', async t => {
  rememberSecret(SECRET);
  const f = fixture(t, buildGuard({}, [DIARY], 60_000));
  const rm = await f.card('Bash', { command: `rm -rf ~/old-project && git push -f # token ${SECRET}` });
  const lines = rm.text.split('\n');
  assert.deepEqual(lines.slice(0, 4), ['pal 请求执行（强推）：', '要删除（删了找不回来）：', '- \\~/old-project', '为什么要批：命中「强推」，会用本地分支覆盖远端分支，远端上已有的提交可能被冲掉']);
  // 老板 2026-11-06 #475「车轱辘话，做小点」: the App's title is the rule, its why starts after the name.
  assert.equal(rm.app.label, '强推');
  assert.equal(rm.app.why, '会用本地分支覆盖远端分支，远端上已有的提交可能被冲掉');
  assert.equal(rm.app.summary, 'rm -rf ~/old-project && git push -f #', 'no description: the command\'s first words, without 执行：');
  for (const text of [rm.text, JSON.stringify(rm.app)]) assert.ok(!text.includes(SECRET));
  assert.ok(!String(rm.app.why).includes('old-project'));
  // The buttons stay where they were: one approval message, the last line unchanged.
  assert.match(lines.at(-1)!, /^1 分钟内有效，过期自动拒绝。点按钮，或引用回复这条消息写「批准」\/「拒绝，理由」。$/);

  const read = await f.card('Read', { file_path: '/Users/x/notes/日记.md' });
  assert.equal(whyLine(read.text), '为什么要批：命中「碰日记」，会读出你的日记原文');
  assert.equal(read.app.why, '会读出你的日记原文');
  assert.equal(read.app.summary, '读取 日记.md');

  const schedule = await f.card('Bash', { command: "pal schedule add --title 查航班 --daily 08:00 '查一下明天的航班'" });
  assert.equal(whyLine(schedule.text), '为什么要批：命中「排定时事项」，批准后 pal 到点会自己去做这件事，不用你再发话');
  assert.match(schedule.text, /为什么要批：.*\n1 分钟内有效，过期算不同意。/);
  assert.equal(schedule.app.why, '批准后 pal 到点会自己去做这件事，不用你再发话');
  // Under the title 排定时事项: which one and when, not the rule's name again.
  assert.equal(schedule.app.label, '排定时事项');
  assert.equal(schedule.app.summary, '查航班 · 每天 08:00');

  const odd = await f.card('Bash', { description: '看看', command: 'echo $(( 1 + ' });
  // The title already says it could not be read; the why says what that means, and there is no command to look at.
  assert.equal(whyLine(odd.text), '为什么要批：看不出它会做什么，拿不准就拒绝');
  assert.deepEqual([odd.app.label, odd.app.summary, odd.app.why, odd.app.command], ['命令无法解析', '看看', '看不出它会做什么，拿不准就拒绝', undefined]);
});

test('cards: a guarded step that also deletes names what it deletes and keeps the why; only the message keeps the command', async t => {
  const f = fixture(t);
  // The deletion is listed; the message still has the whole command, the App card none (老板 2026-11-06 #475「把命令那行去掉」).
  const pushed = await f.card('Bash', { description: '清理并推送', command: 'rm -rf /srv/old && git push --force origin main' });
  assert.match(pushed.text, /^pal：清理并推送\n要删除（删了找不回来）：\n- \/srv\/old\n为什么要批：.*\n```bash\nrm -rf \/srv\/old && git push --force origin main\n```/);
  assert.deepEqual([pushed.app.summary, pushed.app.detail, pushed.app.command], ['清理并推送', '要删除（删了找不回来）：\n- /srv/old', undefined]);
});

test('cards: a post to approve shows its words in the App, where there is no command', async t => {
  const f = fixture(t, buildGuard({}, [{ label: '发布调研报告并发推', tool: '^Bash$', command: '^research\\s+ship\\b(?=.*\\s--tweet\\b)', why: '用你的 X 账号公开发出，收不回' }], 60_000));
  const command = "research ship heeler --tweet '查了 Heeler：\n\n1/ 只走 SSH\n\n#AI'";
  const ship = await f.card('Bash', { description: '「Heeler 手机看 agent」', command });
  assert.deepEqual([ship.app.label, ship.app.summary, ship.app.why, ship.app.detail, ship.app.command],
    ['发布调研报告并发推', '「Heeler 手机看 agent」', '用你的 X 账号公开发出，收不回', '推文：查了 Heeler：\n1/ 只走 SSH\n#AI', undefined]);
  assert.ok(ship.text.includes(command), 'the message keeps the command');
  // Words the shell would fill in cannot be shown: the card says so instead of guessing.
  const hidden = await f.card('Bash', { description: '「Heeler」', command: 'research ship heeler --tweet "$(cat tweet.txt)"' });
  assert.equal(hidden.app.detail, '推文：读不出来，先别批');
});

test('cards: the App\'s summary and why, one by one', () => {
  assert.equal(cardSummary('Bash', { description: '发布 research「题目」', command: 'research ship x' }), '发布 research「题目」');
  assert.equal(cardSummary('Bash', { command: 'git push --force origin main' }), 'git push --force origin main');
  // A description that itself starts with 执行： loses only the card's own prefix.
  assert.equal(cardSummary('Bash', { description: '执行：迁移', command: 'x' }), '执行：迁移');
  assert.equal(cardSummary('Read', { file_path: '/a/b.md' }), '读取 b.md');
  assert.equal(cardSummary('mcp__pal__x_post', { text: 'hi' }), '调用 pal x_post');
  const guard = buildGuard({ tweet: { argv: ['x-use', 'post', '{text}'], level: 'danger', description: 'd', parameters: { text: { type: 'string' } }, required: ['text'] } as never },
    [{ label: '碰账本', tool: '.*', input: '账本' }, { label: '跑部署', tool: '^Bash$', command: '^deploy\\b' }, DIARY], 60_000);
  const of = (id: string) => ruleEffect(guard.rules.find(rule => rule.id === id)!);
  assert.equal(of('git-force-push'), '会用本地分支覆盖远端分支，远端上已有的提交可能被冲掉');
  assert.equal(of('tool:tweet'), '这是配置里标为危险的工具，执行后可能对外发出或改动收不回来的东西');
  assert.equal(of('config:1'), '这是你加的守卫规则，执行后可能有收不回来的后果');
  assert.equal(of('config:2'), '会读出你的日记原文');
});
