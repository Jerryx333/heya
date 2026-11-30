import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { feishuCli } from '../src/feishu/cli.ts';
import { validateFeishu } from '../src/feishu/config.ts';
import type { Lark } from '../src/feishu/lark.ts';
import { readState, setPause } from '../src/feishu/state.ts';
import { CHAT, config, fixture, GEMA, OUTLET, OWNER } from './feishu-fixture.ts';

const ADMIN = 'oc_admin', OTHER = 'oc_other', BOT = 'ou_bot';
const shared = { ownerOpenId: OWNER, botOpenId: BOT, lark: '/bin/lark-cli', quietMs: 1000 };
const h5 = { chatId: CHAT, name: 'H5', cwd: '/tmp/h5', dirs: ['/tmp/h5-docs'], instructions: 'H5 的 PRD', loop: 'H5 走查流程', autoSend: true };
const admin = { chatId: ADMIN, name: '后台管理系统', cwd: '/tmp/admin', instructions: '后台管理系统的 PRD' };
const other = { chatId: OTHER, cwd: '/tmp/other' };
const multi = validateFeishu({ ...shared, projects: [h5, admin], askChats: [other] })!;
const fact = { kind: 'fact', text: 'See PRD 2.1.' } as const;

test('feishu projects: config normalizes both forms and checks group IDs and fields', () => {
  const { name, ...legacy } = h5;
  assert.deepEqual(multi.projects, [h5, { ...admin, dirs: [], autoSend: false }]);
  assert.deepEqual(validateFeishu({ ...shared, ...legacy })!.projects, [legacy]);
  for (const [key, value] of Object.entries(legacy)) {
    assert.throws(() => validateFeishu({ ...shared, projects: [h5], [key]: value }), /projects cannot be combined/);
  }
  assert.throws(() => validateFeishu({ ...shared, projects: [] }), /1 to 10/);
  assert.throws(() => validateFeishu({ ...shared, projects: Array(11).fill(h5) }), /1 to 10/);
  assert.throws(() => validateFeishu({ ...shared, projects: [h5, { ...admin, cwd: 'admin' }] }), /projects\[1\]\.cwd/);
  assert.throws(() => validateFeishu({ ...shared, projects: [h5, { ...admin, name: ' ' }] }), /projects\[1\]\.name/);
  assert.throws(() => validateFeishu({ ...shared, projects: [h5, h5] }), /projects\[1\]\.chatId.*twice/);
  assert.throws(() => validateFeishu({ ...shared, projects: [h5, admin], askChats: [admin] }), /askChats\[0\]\.chatId/);
});

test('feishu projects: legacy state and issued approval survive migration to the first group', async t => {
  const f = fixture(t, multi);
  await f.round();
  const to = f.say(GEMA, 'When will it ship?');
  await f.round();
  f.watcher.card({ id: 'old', to, asked: 'When will it ship?', covers: [to], topic: to, kind: 'owner',
    text: 'The date is still open.', why: '', basis: '', createdAt: f.clock(), revision: 0 });
  const [draft] = f.cards();
  const { chat, ...oldDraft } = draft!;
  assert.equal(chat, CHAT);
  const position = 11, readAt = f.clock();
  const held = [{ topic: 'om_other', at: readAt }], loops = [{ topic: 'om_other', at: readAt, task: 123 }];
  const history = f.messages;
  mkdirSync(join(f.home, 'feishu'), { recursive: true });
  writeFileSync(join(f.home, 'feishu', 'state.json'), JSON.stringify({
    position, readAt, held, loops, drafts: [oldDraft], looseUntil: 0, history,
  }));
  f.restart();
  assert.deepEqual(readState(f.home, multi.projects)?.projects[CHAT],
    { position, readAt, held, loops, drafts: [draft], looseUntil: 0, history });
  assert.ok(f.store.decideApproval(draft!.approvalId, 'approve', OUTLET, OUTLET, f.clock(), undefined, 'app'));
  await f.watcher.settle();
  assert.deepEqual(f.sent.map(reply => reply.to), [to]);
  assert.deepEqual(f.reads.chats.slice(-1), [CHAT]);
});

test('feishu projects: old global loops follow migrated and remaining askChats', t => {
  const f = fixture(t, multi);
  const loops = [{ topic: 'om_legacy', at: f.clock(), task: 123 }];
  const ownLoops = [{ topic: 'om_local', at: f.clock(), task: 456 }];
  const ask = { position: 11, readAt: f.clock(), history: [] };
  mkdirSync(join(f.home, 'feishu'), { recursive: true });
  writeFileSync(join(f.home, 'feishu', 'state.json'), JSON.stringify({
    position: 10, loops, asks: { [ADMIN]: ask, [OTHER]: ask, oc_saved: { ...ask, loops: ownLoops } },
  }));
  const state = readState(f.home, multi.projects)!;
  assert.deepEqual(state.projects[CHAT]?.loops, loops);
  assert.deepEqual(state.projects[ADMIN]?.loops, loops);
  assert.deepEqual(state.asks?.[OTHER]?.loops, loops);
  assert.deepEqual(state.asks?.oc_saved?.loops, ownLoops);
  assert.equal(state.asks?.[ADMIN], undefined);
  assert.notStrictEqual(state.projects[ADMIN]?.loops, state.asks?.[OTHER]?.loops);
});

test('feishu projects: concurrent reads, group-local holds, review, tasks and global pause', async t => {
  const f = fixture(t, multi);
  await f.round();
  assert.deepEqual(f.watched[0], [CHAT, ADMIN, OTHER]);
  let unblock!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  f.hooks.judge = project => project.chatId === CHAT ? blocked : Promise.resolve();
  const a = f.say(GEMA, 'H5 config question');
  const b = f.say(GEMA, 'Admin config question', undefined, undefined, ADMIN);
  f.verdicts[a] = fact;
  f.verdicts[b] = fact;
  const round = f.round();
  try {
    await setImmediate();
    assert.equal(f.cards(ADMIN)[0]?.to, b, 'B cards while A is still judging');
    assert.equal(f.sent.length, 0);
    assert.deepEqual(f.judged.map(p => [p.chatId, p.cwd, p.dirs]), [[CHAT, h5.cwd, h5.dirs], [ADMIN, admin.cwd, []]]);
    assert.match(f.prompts.find(p => p.includes('H5 的 PRD'))!, /H5 config question/);
    assert.match(f.prompts.find(p => p.includes('后台管理系统的 PRD'))!, /Admin config question/);
    assert.ok(!f.prompts.some(p => p.includes('H5 config question') && p.includes('Admin config question')));
  } finally {
    unblock();
    await round;
  }
  const [draft] = f.cards(ADMIN);
  assert.equal(draft!.chat, ADMIN);
  assert.match(f.store.list().find(row => row.approvalId === draft!.approvalId)!.content, /^「后台管理系统」/);
  assert.deepEqual(f.sent.map(reply => reply.to), [a]);
  const fix = f.say(GEMA, 'Fix the H5 banner', a);
  f.verdicts[fix] = { kind: 'fix', text: 'Fix banner.', repo: admin.cwd };
  await f.round();
  assert.equal(f.tasks[0]?.cwd, h5.cwd);
  assert.match(f.tasks[0]!.prompt, /H5 走查流程/);
  assert.doesNotMatch(f.tasks[0]!.prompt, /H5 的 PRD/);
  f.say(OWNER, '我来处理');
  const ask = f.say(OWNER, '@Bot 检查后台', b, [{ id: BOT, name: 'Bot' }], ADMIN);
  assert.ok(f.store.decideApproval(draft!.approvalId, 'approve', OUTLET, OUTLET, f.clock(), undefined, 'app'));
  await f.watcher.settle();
  assert.deepEqual(f.reads.chats.slice(-1), [ADMIN], 'approval checks only the sending group');
  assert.deepEqual(f.sent.map(reply => reply.to), [a, b]);
  await f.round();
  assert.equal(f.tasks[1]?.cwd, admin.cwd);
  assert.match(f.tasks[1]!.prompt, /后台管理系统的 PRD/);
  const aHeld = f.say(GEMA, 'Another H5 question');
  const bFree = f.say(GEMA, 'Another admin question', undefined, undefined, ADMIN);
  f.verdicts[aHeld] = fact;
  f.verdicts[bFree] = fact;
  await f.round();
  assert.deepEqual(f.sent.map(reply => reply.to), [a, b]);
  assert.equal(f.cards(ADMIN).at(-1)?.to, bFree);
  setPause(f.home, true, 'cli', f.clock());
  const pa = f.say(GEMA, 'Paused H5 question', fix), pb = f.say(GEMA, 'Paused admin question', ask, undefined, ADMIN);
  f.verdicts[pa] = fact;
  f.verdicts[pb] = fact;
  const before = f.judged.length;
  await f.round();
  assert.equal(f.judged.length, before);
  const names = new Map([[CHAT, h5.name], [ADMIN, admin.name]]);
  for (const entry of f.log().filter(e => e.event !== 'pause' && e.chat !== OTHER)) {
    assert.ok(names.has(String(entry.chat)), JSON.stringify(entry));
    assert.equal(entry.group, names.get(String(entry.chat)));
  }
});

test('feishu projects: an askChats cursor and outstanding wait carry over, then new waits use the project cursor', async t => {
  const old = validateFeishu({ ...shared, projects: [h5], askChats: [admin] })!;
  const f = fixture(t, old);
  await f.round();
  const oldMessage = f.say(GEMA, 'Old admin message', undefined, undefined, ADMIN);
  await f.round();
  const previous = readState(f.home)?.asks?.[ADMIN];
  const task = f.store.createAgentTask({ title: '等后台回复', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OUTLET }, () => '开始').id;
  const register = async () => {
    const commit = await f.watcher.prepareWait(`lark-cli im +messages-reply --as bot --message-id ${oldMessage} --text '请确认编号'`, {});
    assert.ok(commit);
    assert.match(commit(task)[0]!, /后台管理系统/);
  };
  await register();
  f.restart(multi);
  const migrated = readState(f.home, multi.projects);
  const cursor = migrated?.projects[ADMIN];
  assert.deepEqual(cursor?.history, previous?.history);
  assert.equal(cursor?.position, previous?.position);
  assert.equal(cursor?.readAt, previous?.readAt);
  assert.equal(migrated?.asks?.[ADMIN], undefined);
  assert.equal(migrated?.waits?.[0]?.task, task);
  f.advance(1);
  f.say(GEMA, '第一个编号是 42', oldMessage, undefined, ADMIN);
  f.say('ou_colleague', 'Independent admin question', undefined, undefined, ADMIN);
  await f.round();
  await f.round();
  const deliveries = () => f.store.queuedAgentRequests(`task:${task}`).filter(item => item.requestId.startsWith('feishu:wait:'));
  assert.equal(deliveries().length, 1);
  assert.match(deliveries()[0]!.content, /第一个编号是 42/);
  assert.doesNotMatch(f.prompts.join('\n').split('要判的新消息：')[1]!, /Old admin message/);
  assert.ok(!f.log().some(e => e.event === 'wait-dropped' && e.why === '群已移除'));
  await register();
  assert.equal(readState(f.home)?.waits?.[0]?.position, readState(f.home)?.projects[ADMIN]?.position);
  f.advance(1);
  f.say(GEMA, '第二个编号是 43', undefined, undefined, ADMIN);
  await f.round();
  await f.round();
  assert.equal(deliveries().length, 2);
  assert.match(deliveries()[1]!.content, /第二个编号是 43/);
  assert.deepEqual(readState(f.home)?.waits, []);
});

test('feishu projects: wait replies go only to the task, including in a mixed batch', async t => {
  const f = fixture(t, multi);
  await f.round();
  const task = f.store.createAgentTask({ title: '等 Gema 回复', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OUTLET }, () => '开始').id;
  const register = async () => {
    const commit = await f.watcher.prepareWait(
      `lark-cli im +messages-send --as bot --chat-id ${CHAT} --text '<at user_id="${GEMA}">Gema</at> 请确认编号'`, {});
    assert.ok(commit);
    commit(task);
    f.advance(1);
  };
  const deliveries = () => f.store.queuedAgentRequests(`task:${task}`).filter(item => item.requestId.startsWith('feishu:wait:'));
  await register();
  const first = f.say(GEMA, '编号是 42');
  f.verdicts[first] = fact;
  await f.round();
  await f.round();
  assert.equal(f.judged.length, 0);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.cards(), []);
  assert.equal(deliveries().length, 1);
  assert.match(deliveries()[0]!.content, /编号是 42/);

  await register();
  const second = f.say(GEMA, '编号改成 43');
  f.verdicts[second] = { ...fact, project: false };
  const peer = f.say('ou_colleague', 'Where is the H5 config?');
  f.verdicts[peer] = fact;
  await f.round();
  await f.round();
  assert.equal(f.judged.length, 1);
  assert.deepEqual(f.sent.map(reply => reply.to), [peer]);
  assert.deepEqual(f.cards(), []);
  assert.equal(deliveries().length, 2);
  assert.match(deliveries()[1]!.content, /编号改成 43/);
  const skipped = f.log().filter(e => e.event === 'received' && e.decision === 'skip');
  assert.deepEqual(skipped.map(e => [(e.message as { id: string }).id, e.chat, e.group, e.why]),
    [first, second].map(id => [id, CHAT, h5.name, '有任务在等这个人回复，交给那个任务']));
});

test('feishu projects: omitted wait replies skip judgment and paused waits still deliver', async t => {
  const f = fixture(t, multi);
  await f.round();
  const task = f.store.createAgentTask({ title: '等 Gema 回复', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OUTLET }, () => '开始').id;
  const commit = await f.watcher.prepareWait(
    `lark-cli im +messages-send --as bot --chat-id ${CHAT} --text '<at user_id="${GEMA}">Gema</at> 请确认编号'`, {});
  assert.ok(commit);
  commit(task);
  f.advance(1);
  setPause(f.home, true, 'cli', f.clock());
  for (let i = 0; i < 21; i++) f.say(GEMA, `编号 ${i}`);
  await f.round();
  assert.equal(readState(f.home)?.waits?.[0]?.omitted, 1);
  assert.equal(f.judged.length, 0);
  await f.round();
  const deliveries = f.store.queuedAgentRequests(`task:${task}`).filter(item => item.requestId.startsWith('feishu:wait:'));
  assert.equal(deliveries.length, 1);
  assert.match(deliveries[0]!.content, /另有 1 条没放进来/);
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.cards(), []);
});

test('feishu projects: the guard reviews H5 and checks acknowledgment mentions against each group', async t => {
  const f = fixture(t, multi);
  await f.round();
  f.say(GEMA, 'Admin history', undefined, undefined, ADMIN);
  await f.round();
  const review: string[] = [];
  const { feishuSend, feishuWait } = f.watcher.hookDeps({ timeoutMs: 1000,
    model: async (_policy, prompt) => { review.push(prompt()); return '{"project":true}'; } });
  assert.equal(typeof feishuSend, 'function');
  assert.equal(typeof feishuWait, 'function');
  const check = (chat: string, text: string) => feishuSend(`lark-cli im +messages-send --as bot --chat-id ${chat} --text '${text}'`,
    'task:1', new AbortController().signal);
  assert.deepEqual(await check(ADMIN, '<at user_id="ou_gema">Gema</at> 收到'), { ok: true, summary: '确认短句，直接发' });
  assert.equal((await check(ADMIN, '后台配置已更新'))?.ok, false);
  assert.equal((await check(OTHER, '<at user_id="ou_gema">Gema</at> 收到'))?.ok, false);
  assert.equal((await check(OTHER, '收到'))?.ok, true);
  assert.equal(review.length, 0);
  assert.equal((await check(CHAT, '收到'))?.ok, true);
  assert.equal(review.length, 1);
  assert.match(review[0]!, /H5 的 PRD/);
  assert.ok(f.log().some(e => e.event === 'guard' && e.chat === ADMIN && e.group === admin.name && e.decision === 'card'));
});

test('feishu projects: a tick voids removed-group drafts and preserves the rest of its state', async t => {
  const f = fixture(t, multi);
  await f.round();
  const question = f.say(GEMA, 'When is the admin release?', undefined, undefined, ADMIN);
  f.verdicts[question] = fact;
  await f.round();
  const state = readState(f.home)!.projects[ADMIN]!;
  const [draft] = state.drafts;
  assert.equal(f.store.approval(draft!.approvalId)?.status, 'pending');
  f.restart(config);
  f.advance(300_000);
  f.watcher.tick(f.clock());
  await f.watcher.settled();
  assert.deepEqual(f.watched.at(-1), [CHAT]);
  assert.deepEqual(f.reads.chats, [ADMIN, CHAT]);
  assert.equal(f.store.approval(draft!.approvalId)?.status, 'expired');
  assert.deepEqual(readState(f.home)?.projects[ADMIN], { ...state, drafts: [] });
  assert.deepEqual(f.log().filter(e => e.event === 'voided').map(e => [e.chat, e.approval, e.why]),
    [[ADMIN, draft!.approvalId, '群已从配置移除，草稿作废']]);
  assert.deepEqual(f.sent, []);
});

test('feishu projects: a single manual project without askChats installs the send guard', async t => {
  const f = fixture(t);
  const { feishuSend } = f.watcher.hookDeps();
  assert.equal(typeof feishuSend, 'function');
  assert.deepEqual(await feishuSend(`lark-cli im +messages-send --as bot --chat-id ${CHAT} --text 收到`,
    'task:1', new AbortController().signal), { ok: true, summary: '确认短句，直接发' });
});

test('feishu projects: private status and CLI status list each project', async t => {
  const f = fixture(t, multi);
  await f.round();
  const question = f.say(GEMA, 'When is the admin release?', undefined, undefined, ADMIN);
  f.verdicts[question] = fact;
  await f.round();
  f.watcher.event({ chatId: 'oc_dm', chatType: 'p2p', sender: OWNER, id: 'om_status', content: '状态' });
  assert.match(f.sent.at(-1)!.text, /H5：直接发，0 条草稿等你批/);
  assert.match(f.sent.at(-1)!.text, /后台管理系统：先审批，1 条草稿等你批/);

  writeFileSync(join(f.home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['hello'] },
    discord: { transport: 'file', ownerUserId: 'u', inbox: '/tmp/i', outbox: '/tmp/o' },
    agent: { kind: 'claude', runtime: 'hc' },
    feishu: multi,
  }));
  const lines: string[] = [];
  assert.equal(await feishuCli(f.home, ['status'], {}, line => lines.push(line)), 0);
  assert.match(lines[0]!, /开着/);
  assert.match(lines[1]!, /H5：直接发；等你批的草稿 0 条；位置 10；上次读 .+；在等的回复 0 条/);
  assert.match(lines[2]!, /后台管理系统：先审批；等你批的草稿 1 条；位置 11/);
  const errors: string[] = [];
  assert.equal(await feishuCli(f.home, ['try', 'om_example', '--chat', '不存在'], {}, () => {}, line => errors.push(line)), 1);
  assert.match(errors[0]!, /找不到 --chat 指定的项目群/);

  writeFileSync(join(f.home, 'config.json'), '{');
  setPause(f.home, true, 'cli', f.clock());
  const fallback: string[] = [];
  assert.equal(await feishuCli(f.home, ['status'], {}, line => fallback.push(line)), 0);
  assert.equal(fallback.length, 4);
  assert.match(fallback[0]!, /暂停中/);
  assert.ok(fallback.some(line => line.startsWith(`${ADMIN}：等你批的草稿 1 条；位置 11`)));
  assert.ok(fallback.some(line => line.startsWith(`${CHAT}：等你批的草稿 0 条；位置 10`)));
  assert.ok(fallback.some(line => line.startsWith(`${OTHER}：等你批的草稿 0 条；位置 10`)));
});

test('feishu projects: try searches all projects by default and accepts a chat ID or name', async t => {
  const f = fixture(t, multi);
  writeFileSync(join(f.home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['hello'] },
    discord: { transport: 'file', ownerUserId: 'u', inbox: '/tmp/i', outbox: '/tmp/o' },
    agent: { kind: 'claude', runtime: 'hc' },
    feishu: multi,
  }));
  const id = f.say(GEMA, 'When is the admin release?', undefined, undefined, ADMIN);
  const reads: string[] = [], judged: string[] = [], errors: string[] = [];
  const lark: Lark = {
    list: async chat => { reads.push(chat); return chat === ADMIN ? f.messages : []; },
    latest: async () => undefined, chatOf: async () => undefined, download: async () => undefined,
    consume: () => { assert.fail('trial must never subscribe'); },
    reply: async () => { assert.fail('trial must never send'); },
    replyImage: async () => { assert.fail('trial must never send images'); },
  };
  const deps = { larkCli: () => lark, claudeJudge: () => async (prompt: string, project: typeof multi.projects[number]) => {
    assert.match(prompt, /后台管理系统的 PRD/);
    assert.match(prompt, /When is the admin release/);
    judged.push(project.chatId);
    return JSON.stringify({ replies: [], skipped: [{ id, why: '试跑' }] });
  } };
  for (const [options, expected] of [[[], [CHAT, ADMIN]], [['--chat', ADMIN], [ADMIN]], [['--chat', admin.name], [ADMIN]]] as const) {
    reads.length = 0;
    assert.equal(await feishuCli(f.home, ['try', id, ...options], {}, () => {}, line => errors.push(line), deps), 0);
    assert.deepEqual(reads, expected);
  }
  assert.deepEqual(judged, [ADMIN, ADMIN, ADMIN]);
  assert.deepEqual(errors, []);
});

// (owner, 2026-11-27): when a colleague says we got it wrong, find the source first:
// own up when it proves us wrong, show the dated version when it does not, ask the owner
// when nothing can be found; never apologise without a source.
test('judge prompt looks the source up before answering "you got it wrong"', async () => {
  const { judgePrompt } = await import('../src/feishu/judge.ts');
  const feishu = { ...config, projects: [{ ...config.projects[0]!, loop: '走查' }] };
  const prompt = judgePrompt(feishu, feishu.projects[0]!, [], [{ id: 'om_1', position: 1, at: '2026-11-25 15:22', sender: GEMA, name: 'Lynn', senderType: 'user', content: '原型里之前就没有删除按钮，你看错了' } as never]);
  assert.match(prompt, /先查原始出处再回话/);
  assert.match(prompt, /证据证明我们错了：直接承认并改（走查反馈判 fix），不用等.+审/);
  assert.match(prompt, /要求去掉或改掉已做的东西/);
  assert.match(prompt, /几份出处说法不一时以最新发的那份为准/);
  assert.match(prompt, /或要改掉的正是最新一版原型里画的：客气说明那一版是谁什么时候发的/);
  assert.match(prompt, /要改掉的正是群里最新一版原型里画的、对方记的和最新一版不同、或查不到出处的不算 fix/);
  assert.match(prompt, /查不到出处：草稿只写「我核对一下」，不道歉也不否认，判 owner、project 写 false/);
  assert.match(prompt, /没有出处的认错一律不写/);
  assert.match(prompt, /有出处证明确实错了才算 fix/);
  assert.doesNotMatch(prompt, /以对方为准/);
  const plain = judgePrompt(feishu, { ...feishu.projects[0]!, loop: undefined }, [], []);
  assert.doesNotMatch(plain, /才算 fix/);
  assert.match(plain, /先查原始出处再回话/);
});

test('feishu projects : with autoSend a sourced reply owning up goes out directly; an unsourced one cards', async t => {
  const f = fixture(t, multi);
  await f.round();
  const said = f.say(GEMA, '原型里之前就没有删除按钮，你看错了');
  f.verdicts[said] = { kind: 'fact', text: '对了 git 记录，是我们看错了，谢谢指出，马上改。' };
  await f.round();
  const unsourced = f.say(GEMA, '原型里本来就有导出按钮');
  f.verdicts[unsourced] = { kind: 'owner', text: '我核对一下。', project: false };
  await f.round();
  assert.deepEqual(f.cards().map(card => card.to), [unsourced]);
  assert.deepEqual(f.sent.map(reply => reply.to), [said]);
});

test('feishu projects : every picture in a group with protoDir is kept before judging, then labelled; a failed labelling loses nothing and is tried again', async t => {
  const protoDir = mkdtempSync(join(tmpdir(), 'heya-proto-dir-'));
  const f = fixture(t, validateFeishu({ ...shared, projects: [h5, { ...admin, protoDir }], askChats: [other] })!);
  await f.round();
  let keptBeforeJudging = false, fail = true;
  f.hooks.judge = async project => { if (project.chatId === ADMIN && !keptBeforeJudging) keptBeforeJudging = existsSync(join(protoDir, '收件箱', '索引.md')); };
  const labelled: string[] = [];
  f.hooks.label = async prompt => {
    const ids = [...prompt.matchAll(/消息ID=(om_\w+)/g)].map(m => m[1]!);
    labelled.push(...ids);
    if (fail) throw new Error('timed out');
    return JSON.stringify({ labels: [{ id: proto, prototype: true, requirement: '会员管理', why: '整页线框' }, { id: shot, prototype: false, why: '测试环境截图' }] });
  };
  const proto = f.say(GEMA, '[Image: img_v3_member]', undefined, undefined, ADMIN); // no 原型 anywhere in the caption
  const shot = f.say(GEMA, '[Image: img_v3_shot]', undefined, undefined, ADMIN);
  f.say(GEMA, '[Image: img_v3_h5]', undefined, undefined, CHAT);
  await f.round();
  assert.ok(keptBeforeJudging);
  const inbox = () => readFileSync(join(protoDir, '收件箱', '索引.md'), 'utf8');
  assert.equal(inbox().split('\n').filter(line => /^\| \d/.test(line)).length, 2, 'both admin pictures, nothing from the group without protoDir');
  assert.equal((inbox().match(/\| 待标（标了 1 次没结果） \|/g) ?? []).length, 2, 'the failed labelling keeps them waiting');
  assert.ok(!existsSync(join(protoDir, '原型索引.md')));
  fail = false;
  f.advance(5 * 60_000);
  await f.round();
  assert.deepEqual(labelled, [proto, shot, proto, shot]);
  const index = readFileSync(join(protoDir, '原型索引.md'), 'utf8');
  assert.match(index, new RegExp(`\\| Gema \\| ${proto} \\| 会员管理 \\|`));
  assert.doesNotMatch(index, new RegExp(`${shot} `));
  assert.match(inbox(), new RegExp(`${shot} \\|.*\\| 不是原型 \\|`));
  assert.ok(f.log().some(e => e.event === 'prototype'));
});
