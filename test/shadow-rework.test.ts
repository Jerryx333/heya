import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { ownerWords, parseLabels, readLabels, reworkText, shadowReworkCli, type Classify } from '../src/agent/shadow-rework.ts';
import { shadowSummary } from '../src/agent/shadow-report.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { addShadowCall } from '../src/store/shadow.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { Store } from '../src/store/index.ts';

// 返工率：交回后老板在同一单里的下一句话交给模型归类，按自己做、派出去、加评审分组。
const SECRET = 'sk-ant-api03-FAKEfakeFAKEfakeFAKEfakeFAKEfake0123456789abcdef';
const NOW = 10 * 86_400_000;

function fixture(t: TestContext) {
  const root = mkdtempSync('/tmp/heya-rework-'), home = join(root, 'home');
  mkdirSync(join(home, 'agent'), { recursive: true });
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let n = 0;
  const request = (logical: string, at: number, content: string, extra: Record<string, unknown> = {}) => {
    const requestId = `r${++n}`;
    store.enqueueAgentRequest({ requestId, logical, destination: '111', replyTo: logical === 'main' ? (extra.replyTo as string) : requestId, content, ...extra });
    store.db.prepare('UPDATE agent_requests SET createdAt=? WHERE requestId=?').run(at, requestId);
    return requestId;
  };
  const call = (taskId: number, at: number, acts: string, target: string | null = null) => addShadowCall(store.db, {
    at, logical: `task:${taskId}`, taskId, sessionRow: 1, toolUseId: `t${++n}`, who: 'lead', via: 'hook', tool: 'Bash', act: acts.split(',')[0]!, acts,
    verdict: 'ok', said: '', exempt: false, unknown: false, target, seats: null, ran: true, summary: 'x' });
  const report = (taskId: number, at: number) => request('main', at, '回报', { replyTo: `task:${taskId}`, provenance: { kind: 'task', task: taskId, event: 'report' } });
  // 一件改动：说明 → 动手（可派单）→ 回报 → 老板下一句。
  const change = (taskId: number, base: number, reply: string | undefined, dispatch: string[] = []) => {
    request(`task:${taskId}`, base, '说明', { origin: 'owner' });
    dispatch.forEach((target, i) => call(taskId, base + 1 + i, 'dispatch', target));
    call(taskId, base + 10, 'edit');
    report(taskId, base + 20);
    if (reply !== undefined) request(`task:${taskId}`, base + 30, reply, { origin: 'owner' });
  };
  return { root, home, store, change };
}

test('返工按自己做、派出去、加评审分组；同意的不送模型，判过的不再送；锁定任务不送', async t => {
  const f = fixture(t), base = NOW - 86_400_000;
  f.change(1, base, '怎么用不了');
  f.change(2, base + 100, `按你的建议做`);
  f.change(3, base + 200, `界面太丑了 ${SECRET}`, ['executor']);
  f.change(4, base + 300, '下一步做什么', ['executor', 'reviewer']);
  f.change(5, base + 400, undefined);
  f.change(6, base + 500, '锁定任务里挑的问题');
  setTaskLock(f.store.db, 6, { makers: ['anthropic'] }, 1);

  const prompts: string[] = [];
  const classify: Classify = async prompt => {
    prompts.push(prompt);
    const data = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { id: number; text: string }[];
    return '```json\n' + JSON.stringify(data.map(({ id, text }) => ({ id, c: text.includes('用不了') ? 'fix' : text.includes('丑') ? 'polish' : 'other' }))) + '\n```';
  };
  const text = await shadowReworkCli(['--days', '7'], f.home, undefined, { now: NOW, classify });
  assert.equal(prompts.length, 1);
  // 同意那句、锁定任务那句没送；送出去的密钥已遮住。
  assert.doesNotMatch(prompts[0]!, /按你的建议做|锁定任务里/);
  assert.match(prompts[0]!, /怎么用不了/);
  assert.ok(!prompts[0]!.includes(SECRET));
  assert.ok(!text.includes(SECRET));
  assert.match(text, /主导自己做：3 件，交回后老板接着说话 2 件，要改 1 件（33%），其中明确返工 1 件（33%）/);
  assert.match(text, /派出去：1 件，交回后老板接着说话 1 件，要改 1 件（100%），其中明确返工 0 件（0%）/);
  assert.match(text, /派出去＋评审：1 件，交回后老板接着说话 1 件，要改 0 件/);
  assert.match(text, /合计：5 件/);
  // 缓存只存编号和类别，不存原话。
  const cache = readFileSync(join(f.home, 'agent', 'rework-labels.json'), 'utf8');
  assert.doesNotMatch(cache, /用不了|丑|按你的建议/);
  assert.equal(readLabels(f.home).size, 4);

  // 再跑一次：判过的不再送模型。
  const again = JSON.parse(await shadowReworkCli(['--json'], f.home, undefined, { now: NOW, classify }));
  assert.equal(prompts.length, 1);
  assert.deepEqual(again.groups.self, { changes: 3, spoke: 2, fix: 1, polish: 0 });
  assert.equal(again.unjudged, 0);

  // 汇总的改动件数和以前一样（锁定任务照旧算在基线二里）。
  assert.equal(shadowSummary(f.store, f.home, { now: NOW, days: 7 }).changes.count, 6);
});

test('评审补的边界：密钥跨截断边界、撤回的话、交回后才派的单、取不回的归档原文、两次同时跑', async t => {
  const f = fixture(t), base = NOW - 86_400_000;
  const fake = 'ghp_' + 'A'.repeat(36);
  f.change(1, base, 'x'.repeat(284) + ' ' + fake);
  // 撤回的那句不算，取下一句有效的。
  f.change(2, base + 100, '撤回的话');
  f.store.db.prepare("UPDATE agent_requests SET status='withdrawn' WHERE content LIKE '%撤回的话%'").run();
  // 交回后才派的评审不算这一件的。
  f.change(3, base + 200, '下一句');
  f.store.db.prepare("INSERT INTO shadow_calls(at,logical,taskId,sessionRow,toolUseId,who,via,tool,act,acts,verdict,said,exempt,unknown,target,seats,ran,failed,summary) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(base + 225, 'task:3', 3, 1, 'late', 'lead', 'hook', 'Bash', 'dispatch', 'dispatch', 'ok', '', 0, 0, 'reviewer', null, 1, 0, 'x');
  // 归档后取不回原文：留着不判。
  f.change(4, base + 300, '归档了');
  f.store.db.prepare("UPDATE agent_requests SET content='', archivedAt=1 WHERE content LIKE '%归档了%'").run();
  const prompts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const label = (prompt: string) => JSON.stringify((JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { id: number }[]).map(({ id }) => ({ id, c: 'other' })));
  const slow = shadowReworkCli(['--json'], f.home, undefined, { now: NOW, classify: async prompt => { prompts.push(prompt); await gate; return label(prompt); } });
  await new Promise(resolve => setTimeout(resolve, 20));
  // 等模型时，另一次运行写进了一条这一次不知道的；写回时不能把它冲掉。
  writeFileSync(join(f.home, 'agent', 'rework-labels.json'), JSON.stringify({ v: 1, labels: { 'other-run': 'fix' } }));
  release();
  const summary = JSON.parse(await slow);
  const sent = prompts[0]!;
  assert.ok(!sent.includes(fake.slice(0, 15)), '截断前先脱敏，半截密钥不出去');
  assert.doesNotMatch(sent, /撤回的话|归档了/);
  assert.deepEqual(summary.groups.selfReviewed, { changes: 0, spoke: 0, fix: 0, polish: 0 });
  assert.equal(summary.groups.self.changes, 4);
  assert.equal(summary.unjudged, 1);
  assert.equal(readLabels(f.home).get('other-run'), 'fix', '写回时合并了另一次新判的');
  assert.equal(readLabels(f.home).size, 3);
});

test('模型不可用时不报错，没判的句子说清楚、下次补判', async t => {
  const f = fixture(t);
  f.change(1, NOW - 1000, '怎么用不了');
  const text = await shadowReworkCli([], f.home, undefined, { now: NOW, classify: async () => { throw new Error('down'); } });
  assert.match(text, /还有 1 句没判成/);
  assert.match(text, /主导自己做：1 件，交回后老板接着说话 1 件，要改 0 件/);
  assert.equal(readLabels(f.home).size, 0);
});

test('任务会话能跑返工统计，频道会话不能；参数不对给用法', async t => {
  const f = fixture(t);
  const session = (logical: string) => {
    const token = generateAgentToken();
    f.store.createAgentSession({ logical, kind: 'claude', agentName: `heya-${logical.replace(/\W/g, '')}-x`, cwd: f.home, tokenHash: hashAgentToken(token) });
    return token;
  };
  assert.match(await shadowReworkCli([], f.home, session('task:9'), { now: NOW, classify: async () => '[]' }), /合计：0 件/);
  await assert.rejects(shadowReworkCli([], f.home, session('channel:42'), { now: NOW, classify: async () => '[]' }), /只有老板、主聊天和私密座位上的任务能跑/);
  await assert.rejects(shadowReworkCli(['--days', '0'], f.home, undefined, { now: NOW, classify: async () => '[]' }), /用法/);
});

test('模型的答复：只收编号在范围内、类别认得的', () => {
  assert.deepEqual([...parseLabels('好的 [{"id":0,"c":"fix"},{"id":5,"c":"fix"},{"id":1,"c":"maybe"},{"id":2,"c":"polish"}]', 3)], [[0, 'fix'], [2, 'polish']]);
  assert.equal(parseLabels('不是 JSON', 3).size, 0);
  // 转交标头和传输记号不算老板的话。
  assert.equal(ownerWords('[老板直接发来]\n按你的建议做\n（下一行是传输记号，不用回应，也不要复述）\n[heya-delivery:v1:abc]'), '按你的建议做');
  assert.match(reworkText({ days: 7, since: 0, host: 'h', judged: 0, unjudged: 0,
    groups: { self: { changes: 0, spoke: 0, fix: 0, polish: 0 }, selfReviewed: { changes: 0, spoke: 0, fix: 0, polish: 0 },
      executor: { changes: 0, spoke: 0, fix: 0, polish: 0 }, executorReviewed: { changes: 0, spoke: 0, fix: 0, polish: 0 } } }), /主导自己做：0 件[^\n]*（—）/);
});
