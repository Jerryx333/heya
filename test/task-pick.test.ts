import { pickIntent } from '../src/store/task-pick-intents.ts';
import { aiwCalls } from '../src/agent/guard.ts';
import { readAiwTable } from '../src/agent/aiw-config.ts';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTaskDirFree } from '../src/store/task-dir-lock.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, realpathSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pickWork, pickArgs, SELF_PICK } from '../src/team/pick-work.ts';
import { resolveLane, taskLaneChoice } from '../src/team/pick.ts';
import type { ModelSeat, Roster } from '../src/team/types.ts';
import { defaultPolicy, writePolicy, setPause } from '../src/team/policy.ts';
import { Store } from '../src/store/index.ts';
import { catalogFixture } from './catalog-fixture.ts';
import { pickKey } from '../src/agents/catalog.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { setHandsoff } from '../src/agent/handsoff-flag.ts';
import { keepNone, startTask } from '../src/agent/tasks.ts';
import { taskOrderCommand, dispatchOrders } from '../src/agent/task-orders.ts';
import { taskPickCommand } from '../src/team/task-pick.ts';
import { orderRuns, executionHistory } from '../src/store/task-order-runs.ts';
import { orderArgs, taskOrders } from '../src/store/task-orders.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import type { SeatTable } from '../src/config/index.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { taskDetail } from '../src/channels/app/tasks.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { workCapability } from '../src/team/work-capabilities.ts';
import { refusalReason } from '../src/agent/dispatch-refusal.ts';
import { homedir } from 'node:os';
import { bindOrderApproval, approvedOrder, orderDigest } from '../src/store/task-order-approvals.ts';

function model(seat: string, maker = 'other', extra: Partial<ModelSeat> = {}): ModelSeat {
  return { seat, label: seat, source: 'source', maker, cost: 'subscription', canWrite: true, state: 'idle', paused: false, ...extra };
}
function pure() {
  const roster: Roster = { models: [model('cheap'), model('steady'), model('strong'), model('peer', 'third')],
    sources: [{ id: 'source', label: 'source', kind: 'tool', vendor: 'other', trusted: true }] };
  return { roster, policy: defaultPolicy(), lane: 'write' as const, need: ['write'], review: false, crossVendor: false,
    capable: (seat: ModelSeat, need: string) => need === 'write' && seat.canWrite && !seat.readOnly };
}
test('选择顺序：任务名单 > 命中的规则 > Agent 页顺序；明说没有和空页都没有项', () => {
  const policy = { ...defaultPolicy(), fallback: { write: ['page'], review: [], draft: [] }, rules: [
    { id: 1, revision: 1, kind: '写代码', lane: 'write' as const, seats: ['rule'], origin: 'typed' as const, uses: 0, lastUsedAt: null, updatedAt: 1 }] };
  assert.deepEqual(resolveLane({ lane: 'write', kind: '写代码', policy, explicit: ['named'] }), { seats: ['named'], by: 'named' });
  assert.deepEqual(resolveLane({ lane: 'write', kind: '写代码', policy }), { seats: ['rule'], by: 'rule', ruleKind: '写代码' });
  assert.deepEqual(resolveLane({ lane: 'write', kind: '别的活', policy }), { seats: ['page'], by: 'page' });
  assert.deepEqual(resolveLane({ lane: 'write', kind: '写代码', policy, explicit: null }), { seats: [], by: 'named' },
    '明说这次不用，就不再往下找');
  assert.deepEqual(resolveLane({ lane: 'write', kind: null, policy: defaultPolicy() }), { seats: [], by: 'page' });
  assert.deepEqual(resolveLane({ lane: 'review', kind: '写代码', policy, dispatchOff: true }), { seats: [], by: 'off' });
  // 存下来的任务名单：没说的那一类（null）往下问，明说不用的（''，开单 write=none）到此为止。
  const stored = (write: string | null) => taskLaneChoice({ allow: JSON.stringify({ write, review: null, draft: null }), lane: 'write', kind: '别的活', policy });
  assert.deepEqual(stored(null), { seats: ['page'], by: 'page' });
  assert.deepEqual(stored(''), { seats: [], by: 'named' });
  assert.deepEqual(stored('a+b'), { seats: ['a', 'b'], by: 'named' });
  assert.deepEqual(keepNone('write=none,review=x', { write: null, review: 'x', draft: null }), { write: '', review: 'x', draft: null });
});
test('按顺序返回最多三个；不可用的往下换；全不可用回 self', () => {
  const input = pure(), order = ['cheap', 'steady', 'strong', 'peer'];
  assert.deepEqual(pickWork({ ...input, order }).candidates.map(item => item.seat), ['cheap', 'steady', 'strong']);
  const paused = { ...input, roster: { ...input.roster, models: input.roster.models.map(item => item.seat === 'cheap' ? { ...item, paused: true } : item) } };
  assert.deepEqual(pickWork({ ...paused, order }).candidates.map(item => item.seat), ['steady', 'strong', 'peer']);
  const none = pickWork({ ...input, order: ['cheap'], failed: new Set(['cheap']) });
  assert.equal(none.candidates.length, 0); assert.match(none.message, /额度或运行出错/); assert.match(none.message, new RegExp(SELF_PICK));
});
test('能力按实际模式判定：文本和无工作区不能运行命令，CLI 白名单不允许 Bash 时不推荐', () => {
  const seat = model('writer'), cli = { kind: 'cli', adapter: 'claude', argv_ro: ['--allowedTools', 'Read', 'Grep'] };
  assert.equal(workCapability(seat, cli, 'shell', true), false);
  assert.equal(workCapability(seat, { ...cli, argv_ro: ['--allowedTools', 'Read,Bash'] }, 'shell', true), true);
  assert.equal(workCapability(seat, { ...cli, require_no_tools: true }, 'shell', false), false);
  assert.equal(workCapability(seat, { kind: 'agent_use', workspace: false }, 'write', false), false);
  assert.equal(workCapability(seat, { ...cli, force_mode: 'ro' }, 'write', false), false);
  assert.equal(workCapability(seat, cli, 'image', false), false);
  assert.equal(workCapability(seat, { ...cli, capabilities: ['image'] }, 'image', false), true);
});
test('暂停、能力、隐私与锁定硬限制：顺序里跳过，不替换成名单外', () => {
  const input = pure(), order = ['cheap', 'backup'];
  for (const extra of [{ paused: true }, { dispatchable: false }, { canWrite: false }, { readOnly: true }]) {
    const result = pickWork({ ...input, order, roster: { ...input.roster, models: [model('cheap', 'other', extra), model('backup')] } });
    assert.deepEqual(result.candidates.map(item => item.seat), ['backup']);
  }
  for (const reason of ['未登记', '锁定不允许']) assert.match(pickWork({ ...input, order: ['cheap'], blocked: () => reason }).message, new RegExp(reason));
  const none = pickWork({ ...input, order: ['strong'], roster: { ...input.roster, models: [model('strong', 'other', { canWrite: false })] } });
  assert.equal(none.candidates.length, 0); assert.match(none.message, /所需能力不具备/); assert.match(none.message, /heya task self/);
});
test('评审底线开着时相对于工作单执行异厂商；关着时不比厂商；缺执行记录不能推荐', () => {
  const input = pure(), order = ['cheap', 'peer'];
  assert.equal(pickWork({ ...input, lane: 'review', review: true, crossVendor: true, order, writerMaker: 'other' }).candidates[0]?.seat, 'peer');
  assert.equal(pickWork({ ...input, lane: 'review', review: true, crossVendor: true, order, writerMaker: 'third' }).candidates.length, 1);
  assert.equal(pickWork({ ...input, lane: 'review', review: true, crossVendor: true, order, writerMaker: 'third' }).candidates[0]?.seat, 'cheap');
  assert.equal(pickWork({ ...input, lane: 'review', review: true, crossVendor: false, order, writerMaker: 'third' }).candidates[0]?.seat, 'cheap');
  assert.match(pickWork({ ...input, lane: 'review', review: true, crossVendor: true, order }).message, /评审要先 heya task order --run 登记执行座位/);
});
test('追加回原执行；同一条验收两次不过换顺序里的下一个；上次不可用也往下换', () => {
  const input = pure(), order = ['cheap', 'steady', 'strong'], previous = { seat: 'cheap', failures: 1 };
  const again = pickWork({ ...input, order, previous });
  assert.equal(again.candidates[0]?.seat, 'cheap'); assert.equal(again.continued, true); assert.match(again.message, /追加交回同一执行/);
  const next = pickWork({ ...input, order, previous: { ...previous, failures: 2 } });
  assert.equal(next.candidates[0]?.seat, 'steady'); assert.match(next.message, /顺序里的下一个/); assert.match(next.message, /笔记/);
  assert.match(pickWork({ ...input, order, previous: { seat: 'strong', failures: 2 } }).message, /heya task self/);
  // 上次执行现在用不了：只往后换，不退回它前面的（前面的可能正是这一单换下来的）。
  const broke = pickWork({ ...input, order, previous: { seat: 'steady', failures: 0 }, failed: new Set(['steady']) });
  assert.deepEqual(broke.candidates.map(item => item.seat), ['strong']); assert.match(broke.message, /上次执行不可用，换到顺序里的下一个/);
  const last = pickWork({ ...input, order, previous: { seat: 'strong', failures: 0 }, failed: new Set(['strong']) });
  assert.deepEqual(last.candidates, []); assert.match(last.message, /上次执行不可用，顺序里没有下一个可用座位/); assert.match(last.message, new RegExp(SELF_PICK));
  // 两次不过从 cheap 换到 steady 后 steady 又出错：给 strong，不回 cheap。
  assert.equal(pickWork({ ...input, order, previous: { seat: 'steady', failures: 1 }, failed: new Set(['steady']) }).candidates[0]?.seat, 'strong');
});
test('名录传输名与标准身份映射后，追加仍回同一个执行且不重复推荐旧别名', () => {
  const input = pure();
  const roster = { ...input.roster, models: [model('transport', 'other', { compatibilityOnly: true }),
    model('canonical', 'other', { dispatchNames: { write: 'transport' } }), model('strong')] };
  const result = pickWork({ ...input, roster, order: ['transport'], previous: { seat: 'transport', failures: 0 } });
  assert.equal(result.continued, true); assert.equal(result.candidates[0]?.seat, 'transport');
  assert.equal(result.candidates.filter(c => c.seat === 'transport').length, 1);
});
test('CLI 支持 need 列表、result/run；无效参数明确拒绝，--risk 已不再接受', () => {
  assert.deepEqual(pickArgs(['--order', '2', '--need', 'write,shell', '--review']), { action: 'pick', order: 2, need: ['write', 'shell'], review: true });
  for (const args of [['--order', '0'], ['--risk', 'high'], ['--review', '--review'], ['--need']]) assert.equal(pickArgs(args), undefined);
  assert.deepEqual(orderArgs(['--result', '2', 'fail', '排序边界']), { action: 'order', id: 2, result: 'fail', criterion: '排序边界' });
  assert.equal(orderArgs(['--result', '2', 'fail']), undefined);
  assert.deepEqual(orderArgs(['--run', '2', '--seat', 'cheap', '--run-id', '/runs/1']), { action: 'order', id: 2, registerRun: true, seat: 'cheap', run: '/runs/1' });
  assert.deepEqual(orderArgs(['--run', '2', '--seat', 'cheap', '--run-id', '/runs/1', '--dir', '/work tree', '--review']),
    { action: 'order', id: 2, registerRun: true, seat: 'cheap', run: '/runs/1', dir: '/work tree', review: true });
  assert.equal(orderArgs(['--run', '2', '--seat', 'cheap', '--run-id', '/runs/1', '--dir', 'relative']), undefined);
});

const pick = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
const pLead = pick('codex', 'lead', 'gpt-6.1-sol'), pCheap = pick('claude-code', 'cheap', 'claude-haiku-5');
const pSteady = pick('claude-code', 'steady', 'claude-sonnet-5'), pStrong = pick('claude-code', 'strong', 'claude-opus-5');
const catalog: Catalog = {
  codex: { label: 'Codex', runner: 'codex', accounts: { lead: { label: 'Lead', cost: 'subscription', private: true,
    models: [{ id: 'gpt-6.1-sol', label: 'Sol', maker: 'openai' }] } } },
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    cheap: { label: 'Cheap', cost: 'free', private: true, models: [{ id: 'claude-haiku-5', label: 'Haiku', maker: 'anthropic' }] },
    steady: { label: 'Steady', cost: 'subscription', private: true, models: [{ id: 'claude-sonnet-5', label: 'Sonnet', maker: 'anthropic' }] },
    strong: { label: 'Strong', cost: 'subscription', private: true, models: [{ id: 'claude-opus-5', label: 'Opus', maker: 'anthropic' }] },
  } },
};
const picks = { lead: pLead, cheap: pCheap, steady: pSteady, strong: pStrong } as const;
const transport = (name: keyof typeof picks) => transportName(picks[name], 'rw');
const roleTransport = (name: keyof typeof picks, use: 'rw' | 'ro' | 'text') => transportName(picks[name], use);
const aiwRow = (name: keyof typeof picks, p: Pick) => ({ kind: 'cli', adapter: p.agent === 'codex' ? 'codex' : 'claude', model: p.model,
  agent_pick: pickKey(p), argv_rw: ['write'], argv_ro: ['read'], capabilities: name === 'steady' ? ['image'] : [] });
function taskAiw() {
  return { seats: Object.fromEntries(Object.entries(picks).flatMap(([name, p]) => [
    [name, aiwRow(name as keyof typeof picks, p)],
    ...(['rw', 'ro', 'text'] as const).map(use => [transportName(p, use), aiwRow(name as keyof typeof picks, p)]),
  ])), fallback: {} };
}

async function fixture(t: TestContext, on = true, allow?: string) {
  const f = catalogFixture(t, { catalog, main: pLead, aliases: { lead: pLead, cheap: pCheap, steady: pSteady, strong: pStrong }, aiw: taskAiw(), stateInSubdir: true });
  const { home, heyaHome, store, seats } = f, token = '8'.repeat(64);
  const aiwConfig = f.aiwConfig, aiwPublicConfig = join(home, 'public.json');
  const table = taskAiw();
  writeFileSync(aiwPublicConfig, JSON.stringify({ seats: {}, fallback: {} }));
  const roles = { write: ['cheap', 'steady', 'strong'], review: ['lead', 'strong'], draft: ['cheap'] };
  writePolicy(store, { ...defaultPolicy(), fallback: roles }, 1);
  setHandsoff(heyaHome, on);
  let classified = 0;
  const created = await startTask({ title: '排序', prompt: '修排序', seat: 'lead', ...(allow ? { allow } : {}) }, {
    store, seats, seatRoles: roles, defaultCwd: home, kinds: ['claude', 'codex'], now: () => 1, poke() {}, destination: () => 'owner',
    classifier: { model: async () => { classified++; return '写代码'; } },
  });
  assert.ok('id' in created);
  const task = store.agentTask(created.id)!;
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) }, 2);
  store.updateAgentSessionIds(session.id, { sessionId: 'test-session' });
  const deps = { store, seats, aiwConfig, aiwPublicConfig, aiwState: home, now: () => 3, ownerUserId: 'owner',
    guard: buildGuard({}, [], 1000, { seats: true }), disabledSeats: () => new Set<string>(), log() {}, destination: () => 'owner' };
  const server = new AgentHookServer(deps);
  const call = (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal);
  const order = taskOrderCommand(store, session, { action: 'order', doing: '排序', notDoing: '只改排序', context: '排序模块', acceptance: '排序边界正确', risk: 'low' }, 3);
  assert.equal(order.ok, true);
  const pick = (extra: Record<string, unknown> = {}) => taskPickCommand(deps, session, { action: 'pick', order: order.id, ...extra });
  // A run is registered under the row pick returned (the generated transport), not the old alias.
  const runSeat = (seat: string, review: boolean) => Object.hasOwn(picks, seat) ? roleTransport(seat as keyof typeof picks, review ? 'ro' : 'rw') : seat;
  const run = (seat: string, run: string, review = false) => { mkdirSync(join(home, run), { recursive: true }); writeFileSync(join(home, run, 'output.md'), '执行输出');
    return call({ action: 'order', id: order.id, registerRun: true, seat: runSeat(seat, review), run: join(home, run), review }); };
  const result = (result: string, criterion = '', review = false) => call({ action: 'order', id: order.id, result, criterion, review });
  const dispatch = (seat: string, suffix = '--no-fallback') => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'test-session', tool_name: 'Bash', tool_use_id: 'dispatch', cwd: home,
    tool_input: { command: `aiw ${seat} ${home} 30 ${order.path} ${suffix}` } } }, new AbortController().signal);
  const dispatchCommand = (command: string) => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'test-session', tool_name: 'Bash', tool_use_id: 'dispatch', cwd: home,
    tool_input: { command } } }, new AbortController().signal);
  return { home, heyaHome, store, task, session, seats, deps, table, order, pick, run, result, dispatch, dispatchCommand, call, classified: () => classified };
}
test('开关打开不预选、不分类；关闭保留旧分工；手动只记点名那一栏', async t => {
  const f = await fixture(t);
  assert.deepEqual(JSON.parse(f.task.allow!), { write: null, review: null, draft: null });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.classified(), 0); assert.equal(f.task.pick, null);
  const content = String(f.store.prepare('SELECT content FROM agent_requests WHERE logical=?').get(f.session.logical)?.content);
  assert.match(content, /heya task pick --order <编号>（跨工作区加 --dir <绝对路径>）/);
  assert.doesNotMatch(content, /这一单可以派给|开任务时.*选的派单/);
  const old = await fixture(t, false);
  assert.equal(JSON.parse(old.task.allow!).write.split('+')[0], transport('cheap')); assert.equal(old.pick().error, 'pick-inactive');
  const named = await fixture(t, true, 'write=strong');
  assert.deepEqual(JSON.parse(named.task.allow!), { write: 'strong', review: null, draft: null });
  assert.equal((named.pick().candidates as { seat: string }[])[0]?.seat, 'strong');
  // 开单明说写代码这次不用：存成 ''，pick 不回落到规则或 Agent 页；没说的评审照常按页给。
  const none = await fixture(t, true, 'write=none');
  assert.deepEqual(JSON.parse(none.task.allow!), { write: '', review: null, draft: null });
  const refused = none.pick();
  assert.deepEqual(refused.candidates, []); assert.match(String(refused.message), new RegExp(SELF_PICK));
  assert.equal((none.pick({ need: ['shell'] }).candidates as unknown[]).length > 0, true);
});
test('真守卫：无预选能派名单外；关闭开关恢复限制；暂停、停用、锁定仍拒绝', async t => {
  const f = await fixture(t);
  assert.equal((await f.dispatch('steady')).decision, 'allow');
  setHandsoff(f.heyaHome, false); assert.equal((await f.dispatch('steady')).decision, 'deny');
  setHandsoff(f.heyaHome, true);
  setPause(f.store, `model:${pickKey(pSteady)}`, true, 3); assert.equal((await f.dispatch('steady')).decision, 'deny');
  setPause(f.store, `model:${pickKey(pSteady)}`, false, 3);
  const changed = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8')); changed.seats.steady.disabled = true;
  writeFileSync(f.deps.aiwConfig, JSON.stringify(changed)); assert.equal((await f.dispatch('steady')).decision, 'deny');
  writeFileSync(f.deps.aiwConfig, JSON.stringify(f.table));
  setTaskLock(f.store.db, f.task.id, { makers: ['openai', 'anthropic'] }, 3);
  assert.equal((await f.dispatch('steady', '--no-fallback --no-findings')).decision, 'allow', '锁定内未预选仍可点名');
  const restricted = await fixture(t);
  setTaskLock(restricted.store.db, restricted.task.id, { makers: ['openai'] }, 3);
  assert.equal((await restricted.dispatch('steady', '--no-fallback --no-findings')).decision, 'deny');
  const old = await fixture(t, false); setHandsoff(old.heyaHome, true);
  // It is not registered, so its own list still limits it (a task from before handsoff on).
  old.store.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify({ write: transport('cheap'), review: null, draft: null }), old.task.id);
  assert.equal((await old.dispatch('steady')).decision, 'deny', '开启不追溯旧任务');
});
test('工作单端到端：登记实际运行、持久化、同条两次 fail 升档，pass 清零；评审不覆盖执行', async t => {
  const f = await fixture(t);
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('cheap'));
  assert.equal((await f.result('fail', '边界')).error, 'run-required');
  assert.equal((await f.run('cheap', 'r1')).ok, true);
  assert.equal((await f.result('fail', '边界')).ok, true);
  assert.equal((await f.result('fail', '边界')).ok, true, '重发幂等不重复算');
  assert.equal((await f.result('pass')).error, 'result-conflict');
  assert.equal(f.pick().continued, true);
  assert.match(JSON.stringify(f.pick().commands), /--attach/);
  assert.equal((await f.run('cheap', 'r2')).ok, true); await f.result('fail', '边界');
  const up = f.pick(); assert.equal((up.candidates as { seat: string }[])[0]?.seat, transport('steady')); assert.match(String(up.message), /笔记/);
  assert.equal((await f.run('steady', 'r3')).ok, true); await f.result('pass');
  assert.equal((f.pick({ review: true }).candidates as { seat: string }[])[0]?.seat, roleTransport('lead', 'ro'), '与执行异厂商，允许主导厂商评审');
  await f.run('lead', 'review', true); await f.result('fail', '边界', true);
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('steady'));
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap'], review: ['lead'], draft: ['cheap'] }, guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  f.store.replaceSeatRoles({ write: ['cheap'], review: ['lead'], draft: ['cheap'] }, 3);
  assert.equal((await f.dispatch('lead', '--ro --no-fallback')).decision, 'allow', '原有异厂商守卫也以工作单执行为准');
  const order = taskOrders(f.store.db, f.task.id)[0]!;
  assert.equal(executionHistory(f.store.db, order).failures, 0);
  assert.equal(orderRuns(f.store.db, order.id).length, 4);
  const again = new Store(join(f.heyaHome, 'heya.db'));
  try { assert.equal(orderRuns(again.db, order.id).length, 4); } finally { again.close(); }
  assert.equal(taskPickCommand(f.deps, { ...f.session, logical: 'main' }, { action: 'pick' }).error, 'not-task');
  const listed = taskOrderCommand(f.store, f.session, { action: 'order', list: true }, 3);
  assert.match(JSON.stringify(listed), /review/);
  const detail = JSON.stringify(taskDetail(f.store, f.task.id, undefined, 3));
  assert.match(detail, /"result":"pass"/); assert.ok(!detail.includes(join(f.home, 'r3')), 'API 不公开运行目录');
});
test('评审顺序不受执行失败历史影响：执行方两次不过，评审仍从评审栏第一个起', async t => {
  const f = await fixture(t);
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap', 'steady', 'strong'], review: ['lead', 'cheap', 'strong'], draft: ['cheap'] },
    guards: { 'cross-vendor-review': false, 'private-to-trusted': false } }, 3);
  f.store.replaceSeatRoles({ write: ['cheap', 'steady', 'strong'], review: ['lead', 'cheap', 'strong'], draft: ['cheap'] }, 3);
  assert.equal((await f.run('cheap', 'r1')).ok, true); await f.result('fail', '边界');
  assert.equal((await f.run('cheap', 'r2')).ok, true); await f.result('fail', '边界');
  const review = f.pick({ review: true });
  assert.deepEqual((review.candidates as { seat: string }[]).map(item => item.seat),
    [roleTransport('lead', 'ro'), roleTransport('cheap', 'ro'), roleTransport('strong', 'ro')]);
  assert.notEqual(review.continued, true);
});
test('评审底线开着时，缺执行记录明确报出来，不静默给空', async t => {
  const f = await fixture(t);
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap', 'steady', 'strong'], review: ['lead', 'strong'], draft: ['cheap'] },
    guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  const withOrder = f.pick({ review: true });
  assert.equal((withOrder.candidates as unknown[]).length, 0);
  assert.match(String(withOrder.message), /缺执行记录/); assert.match(String(withOrder.message), /--order/);
  const noOrder = taskPickCommand(f.deps, f.session, { action: 'pick', review: true });
  assert.match(String(noOrder.message), /缺执行记录，用 --order <执行单号> --review/);
});

test('shell-only 调查无执行记录仍可挑人，使用调查名单并生成 --ro', async t => {
  const f = await fixture(t, true, 'draft=strong');
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap'], review: ['lead'], draft: ['strong'] },
    guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  const picked = f.pick({ need: ['shell'] });
  assert.deepEqual((picked.candidates as { seat: string }[]).map(item => item.seat), ['strong']);
  assert.match(String((picked.commands as string[])[0]), / --ro --no-fallback/);
  assert.equal(orderRuns(f.store.db, Number(f.order.id)).length, 0);
  const review = f.pick({ need: ['shell'], review: true });
  assert.deepEqual(review.candidates, []);
  assert.match(String(review.message), /缺执行记录/);
});

test('不同验收项不凑两次；改验收契约重算；能力、点名不合硬限制明确说明', async t => {
  const f = await fixture(t);
  await f.run('cheap', 'r1'); await f.result('fail', '边界'); await f.run('cheap', 'r2'); await f.result('fail', '排序');
  assert.equal(f.pick().continued, true);
  const order = taskOrders(f.store.db, f.task.id)[0]!;
  taskOrderCommand(f.store, f.session, { ...order, action: 'order', acceptance: '新验收' }, 4);
  assert.equal(executionHistory(f.store.db, taskOrders(f.store.db, f.task.id)[0]!).failures, 0);
  assert.equal((await f.result('pass')).error, 'run-required');
  // claude/codex CLI 上的 anthropic/openai 模型没声明 image 也视为具备，cheap 更便宜。
  assert.equal((f.pick({ need: ['write', 'image', 'shell'] }).candidates as { seat: string }[])[0]?.seat, transport('cheap'));
  f.store.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify({ write: 'cheap' }), f.task.id);
  const named = f.pick({ need: ['write', 'socket'] });
  assert.deepEqual(named.candidates, [], '点名的座位做不了就不替换');
  assert.match(String(named.message), /没有座位声明能跑本地 socket 测试/);
});

test('单张工作单跨座位累计六次失败才停派，列出每次失败并要求报 ask', async t => {
  const f = await fixture(t);
  const recommended = (pick = f.pick()) => assert.ok((pick.commands as string[]).length > 0);
  assert.equal(f.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_order_runs'").get(), undefined);
  recommended();
  const seats = ['cheap', 'cheap', 'steady', 'steady', 'strong', 'strong'] as const;
  const criteria = ['排序边界', '排序边界', '空数组', '空数组', '验收项 5', '验收项 6'];
  for (const [i, seat] of seats.entries()) {
    if (i === 5) {
      assert.equal((await f.run('strong', 'review', true)).ok, true);
      recommended();
      assert.equal((await f.result('fail', '评审未过', true)).ok, true);
      recommended();
    }
    assert.equal((await f.run(seat, `cap-${i}`)).ok, true);
    if (i === 5) recommended();
    assert.equal((await f.result('fail', criteria[i]!)).ok, true);
  }
  const stopped = f.pick();
  assert.equal(stopped.ok, true);
  assert.deepEqual(stopped.candidates, []);
  assert.deepEqual(stopped.commands, []);
  const message = String(stopped.message);
  assert.match(message, /累计 6 次.*验收失败/);
  assert.match(message, /heya task end ask --item/);
  assert.match(message, /需要你/);
  assert.doesNotMatch(message, /评审未过/);
  const lines = message.split('\n');
  for (const [i, seat] of seats.entries()) {
    assert.ok(lines[i + 1]?.includes(roleTransport(seat, 'rw')));
    assert.ok(lines[i + 1]?.includes(criteria[i]!));
  }
  assert.doesNotMatch(String(f.pick({ review: true }).message), /累计 6 次/);

  const oldOrder = taskOrders(f.store.db, f.task.id)[0]!;
  assert.equal(taskOrderCommand(f.store, f.session, { ...oldOrder, action: 'order', acceptance: '新验收' }, 4).ok, true);
  recommended();
  assert.equal((await f.run('cheap', 'new-contract')).ok, true);
  assert.equal((await f.result('fail', '新验收未过')).ok, true);
  recommended();
  f.store.db.prepare('DELETE FROM task_order_runs WHERE orderId=?').run(Number(f.order.id));
  recommended();
});

test('工作单累计上限在执行 pass 后重新计数，评审 pass 不清零', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 7; i++) {
    if (i === 3) {
      assert.equal((await f.run('cheap', 'passed')).ok, true);
      assert.equal((await f.result('pass')).ok, true);
    }
    if (i === 6) {
      assert.equal((await f.run('strong', 'review-pass', true)).ok, true);
      assert.equal((await f.result('pass', '', true)).ok, true);
    }
    assert.equal((await f.run('cheap', `attempt-${i}`)).ok, true);
    assert.equal((await f.result('fail', `第 ${i} 项`)).ok, true);
  }
  assert.ok((f.pick().commands as string[]).length > 0);
  for (let i = 0; i < 2; i++) {
    assert.equal((await f.run('cheap', `more-${i}`)).ok, true);
    assert.equal((await f.result('fail', `追加项 ${i}`)).ok, true);
  }
  const stopped = f.pick();
  assert.deepEqual(stopped.commands, []);
  assert.match(String(stopped.message), /累计 6 次/);
  assert.doesNotMatch(String(stopped.message), /第 [012] 项/);
});

test('私人约束不再拦点名派单；备用停用也拒绝；运行结果不泄露已知假密钥；跨单写入拒绝', async t => {
  const f = await fixture(t);
  // the private-to-trusted guard no longer refuses a named private task at admission.
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap', 'steady', 'strong'], review: ['lead', 'strong'], draft: ['cheap'] },
    guards: { 'private-to-trusted': true, 'cross-vendor-review': true } }, 3);
  assert.equal((f.pick().candidates as { seat: string }[]).length > 0, true);
  assert.equal((await f.dispatch('cheap')).decision, 'allow');
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap', 'steady', 'strong'], review: ['lead', 'strong'], draft: ['cheap'] } }, 3);
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8')); table.seats.strong.disabled = true; table.fallback.cheap = ['strong'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  assert.equal((await f.dispatch('cheap', '')).decision, 'deny');
  const other = f.store.createAgentTask({ title: '另一单', cwd: f.home, kind: 'codex', model: null, effort: null, outlet: 'owner' }, () => '说明', 3);
  assert.equal(taskPickCommand(f.deps, { ...f.session, logical: `task:${other.id}` }, { action: 'order', id: f.order.id, result: 'pass', criterion: '' }).error, 'order-not-found');
  const secret = 'fake-pick-secret-949'; rememberSecret(secret);
  await f.run('cheap', 'r1'); await f.result('fail', secret);
  assert.ok(!JSON.stringify(orderRuns(f.store.db, Number(f.order.id))).includes(secret));
  writeFileSync(join(f.home, 'dispatch.json'), JSON.stringify({ off: true, until: null }));
  assert.match(String(f.pick().message), /派单已关闭/);
});

test('第二轮 1：daemon 导出上次输出，pick 直接返回可用附件', async t => {
  const f = await fixture(t);
  await f.run('cheap', 'r1');
  const picked = f.pick();
  assert.equal(picked.prepare, undefined);
  const command = (picked.commands as string[])[0]!;
  const attachment = /--attach '([^']+)'/.exec(command)?.[1];
  assert.ok(attachment);
  assert.equal(readFileSync(attachment, 'utf8'), '执行输出');
  assert.deepEqual(f.pick().commands, picked.commands, '重复调用幂等');
});
test('跨工作区 pick --dir 导出附件，生成的命令通过真实守卫', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree with space');
  mkdirSync(dir); await f.run('cheap', 'r1');
  f.seats.cheap!.private = false;
  const picked = f.pick({ dir });
  assert.equal(picked.ok, true);
  assert.equal(String(picked.attachment), join(dir, `.heya-order-${f.order.id}-run-1.md`));
  assert.equal(readFileSync(String(picked.attachment), 'utf8'), '执行输出');
  const command = (picked.commands as string[])[0]!;
  assert.ok(command.includes(`'${dir}'`));
  assert.equal((await f.dispatchCommand(command)).decision, 'allow');
  assert.deepEqual(f.pick({ dir }).commands, picked.commands);
});
test('pick --dir 参数必须是已有绝对目录，CLI 和 hook 均校验', async t => {
  const f = await fixture(t);
  assert.deepEqual(pickArgs(['--dir', f.home]), { action: 'pick', dir: f.home });
  for (const args of [['--dir'], ['--dir', 'relative'], ['--dir', '/a', '--dir', '/b'], ['--dir', '/bad\npath']])
    assert.equal(pickArgs(args), undefined);
  for (const dir of ['', 'relative', 42, null, join(f.home, 'missing'), f.order.path])
    assert.equal(f.pick({ dir }).error, 'pick-dir-invalid');
});
test('漏传 --dir 后改派单目录：可信导出自动复制，修正路径后守卫通过', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree');
  mkdirSync(dir); await f.run('cheap', 'r1'); f.seats.cheap!.private = false;
  const picked = f.pick(), source = String(picked.attachment);
  const command = (picked.commands as string[])[0]!.replace(`'${f.home}'`, `'${dir}'`);
  const response = await f.dispatchCommand(command);
  assert.equal(response.result, 'dispatch-shape');
  assert.equal(response.executed, false);
  assert.deepEqual(response.repair, { scope: 'exported-attachment-path-only', maxRetries: 1 });
  const target = join(dir, `.heya-order-${f.order.id}-run-1.md`);
  assert.equal(readFileSync(target, 'utf8'), '执行输出');
  assert.match(refusalReason(response, ''), /--dir/);
  assert.doesNotMatch(refusalReason(response, ''), /不授予重试|不许重试|立即停止/);
  const repaired = command.replace(source, target);
  assert.equal((await f.dispatchCommand(repaired)).decision, 'allow');
  assert.deepEqual((await f.dispatchCommand(command)).attachments, response.attachments, '重复复制幂等');
  f.deps.disabledSeats = () => new Set([transport('cheap')]);
  assert.equal((await f.dispatchCommand(repaired)).result, 'dispatch-admission', '修路径不绕过停用');
});
test('附件仅认本任务的导出记录和摘要，伪造、改写、符号链接和目标冲突不复制', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree');
  mkdirSync(dir); await f.run('cheap', 'r1'); f.seats.cheap!.private = false;
  const picked = f.pick(), source = String(picked.attachment), target = join(dir, `.heya-order-${f.order.id}-run-1.md`);
  const command = (picked.commands as string[])[0]!.replace(`'${f.home}'`, `'${dir}'`);
  const refused = async () => assert.equal((await f.dispatchCommand(command)).result, 'dispatch-unreadable');
  writeFileSync(source, '改过'); await refused();
  writeFileSync(source, '执行输出'); writeFileSync(target, '已有内容'); await refused();
  assert.equal(readFileSync(target, 'utf8'), '已有内容');
  rmSync(target); symlinkSync(source, target); await refused(); rmSync(target);
  rmSync(source); symlinkSync(join(f.home, 'r1', 'output.md'), source); await refused(); rmSync(source);
  writeFileSync(source, '执行输出');
  f.store.prepare('UPDATE task_order_attachments SET taskId=?').run(f.task.id + 100);
  await refused();
  assert.equal((await f.dispatchCommand(command.replace(source, join(f.home, '.heya-order-999-run-1.md')))).decision, 'deny');
});
test('复制后的附件仍扫描密钥，未给 --dir 不放宽内容门禁', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree');
  mkdirSync(dir); await f.run('cheap', 'r1'); f.seats.cheap!.private = false;
  const secret = 'fake-export-secret-949'; rememberSecret(secret);
  writeFileSync(join(f.home, 'r1', 'output.md'), secret);
  const picked = f.pick(), source = String(picked.attachment);
  const command = (picked.commands as string[])[0]!.replace(`'${f.home}'`, `'${dir}'`);
  const response = await f.dispatchCommand(command);
  const target = (response.attachments as { to: string }[])[0]!.to;
  const denied = await f.dispatchCommand(command.replace(source, target));
  assert.equal(denied.result, 'dispatch-secret');
  assert.ok(!JSON.stringify(denied).includes(secret));
});
test('第二轮 4：pick 和运行登记均支持有效表独有的可写座位', async t => {
  const f = await fixture(t);
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('cheap'));
  assert.equal((await f.run('cheap', 'r1')).ok, true);
  // The seats live only in the effective table's generated rows: mark those, as aiw would.
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  for (const use of ['rw', 'ro', 'text'] as const) {
    table.seats[transportName(pCheap, use)].ro_only = true;
    table.seats[transportName(pSteady, use)].disabled = true;
    table.seats[transportName(pStrong, use)].disabled = true;
  }
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  assert.match(String(f.pick().message), /heya task self/);
});
test('第二轮 7：执行验收跨过评审行，评审验收显式选择', async t => {
  const f = await fixture(t);
  await f.run('cheap', 'r1'); await f.run('lead', 'review', true);
  assert.equal((await f.result('fail', '边界')).ok, true);
  const order = taskOrders(f.store.db, f.task.id)[0]!;
  assert.equal(executionHistory(f.store.db, order).failures, 1);
  assert.equal(orderRuns(f.store.db, order.id)[1]?.result, null);
  assert.equal((await f.result('pass', '', true)).ok, true);
  assert.equal(orderRuns(f.store.db, order.id)[1]?.result, 'pass');
  assert.deepEqual(orderArgs(['--result', '2', 'fail', '边界', '--review']),
    { action: 'order', id: 2, result: 'fail', criterion: '边界', review: true });
});

test('附件导出失败保留候选和不带附件的命令，不覆盖已有文件或符号链接', async t => {
  const f = await fixture(t);
  await f.run('cheap', 'r1');
  const output = join(f.home, 'r1', 'output.md');
  const withoutAttachment = () => {
    const result = f.pick();
    assert.equal(result.ok, true);
    assert.ok((result.candidates as unknown[]).length);
    assert.ok((result.commands as string[]).length);
    assert.doesNotMatch((result.commands as string[]).join(' '), /--attach/);
    assert.match(String(result.note), /附件未带上/);
    return result.attachmentError;
  };
  rmSync(output);
  assert.equal(withoutAttachment(), 'order-attachment-write');

  writeFileSync(output, '执行输出');
  const picked = f.pick(), path = String(picked.attachment);
  writeFileSync(path, '用户修改');
  assert.equal(withoutAttachment(), 'order-attachment-write');
  assert.equal(readFileSync(path, 'utf8'), '用户修改');
  rmSync(path); symlinkSync(output, path);
  assert.equal(withoutAttachment(), 'order-attachment-write');
  assert.equal(readFileSync(output, 'utf8'), '执行输出');
  rmSync(path); writeFileSync(output, 'x'.repeat(200 * 1024 + 1));
  assert.equal(withoutAttachment(), 'order-attachment-write');
  writeFileSync(output, 'x'.repeat(200_001));
  assert.equal(withoutAttachment(), 'order-attachment-write', 'aiw 是 200,000 字节上限');
  for (const body of [Buffer.from([0xff]), Buffer.from('binary\0text')]) {
    writeFileSync(output, body); assert.equal(withoutAttachment(), 'order-attachment-write');
  }
});

test('导出写入 git common info/exclude，重复导出不重复追加', async t => {
  const f = await fixture(t);
  const git = (...args: string[]) => execFileSync('git', ['-C', f.home, ...args], { encoding: 'utf8' });
  git('init', '-q');
  const exclude = join(f.home, '.git', 'info', 'exclude');
  mkdirSync(join(f.home, '.git', 'info'), { recursive: true }); // git init 不一定建 info（模板目录因机器而异）
  writeFileSync(exclude, '# 保留原内容');
  await f.run('cheap', 'r1');
  const picked = f.pick(); f.pick();
  assert.equal(readFileSync(exclude, 'utf8'), '# 保留原内容\n.heya-order-*\n');
  assert.ok(git('check-ignore', String(picked.attachment)).trim());
});
test('pick 提示占用任务与工作树或只读建议，只读和自由任务不误报', async t => {
  const f = await fixture(t), dir = join(f.home, 'busy'); mkdirSync(dir);
  const other = f.store.createAgentTask({ title: '正在修改', cwd: dir, kind: 'codex', model: null, effort: null, outlet: 'owner' }, () => '说明', 3);
  const picked = f.pick({ dir });
  assert.match(String(picked.message), new RegExp(`#${other.id}`));
  assert.match(String(picked.message), /工作树.*--ro/);
  assert.doesNotMatch(String(f.pick({ dir, need: ['shell'] }).message), /正在修改/);
  setTaskDirFree(f.store.db, other.id, 'ro');
  assert.doesNotMatch(String(f.pick({ dir }).message), /正在修改/);
});
test('相对派单工作目录的附件路径也能复制修复', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree'); mkdirSync(dir); f.seats.cheap!.private = false;
  await f.run('cheap', 'r1');
  const picked = f.pick(), source = String(picked.attachment);
  const command = (picked.commands as string[])[0]!.replace(`'${f.home}'`, `'${dir}'`).replace(source, relative(dir, source));
  const response = await f.dispatchCommand(command);
  assert.equal(response.result, 'dispatch-shape');
  assert.equal((response.attachments as { from: string }[])[0]!.from, relative(dir, source));
});
test('导出记录绑定 orderId/runId，改名的相同内容不能由守卫代拷', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree'); mkdirSync(dir); f.seats.cheap!.private = false;
  await f.run('cheap', 'r1');
  const picked = f.pick(), source = String(picked.attachment);
  const fake = join(f.home, '.heya-order-999-run-999.md'); writeFileSync(fake, '执行输出');
  f.store.db.prepare('UPDATE task_order_attachments SET path=?').run(fake);
  const command = (picked.commands as string[])[0]!.replace(`'${f.home}'`, `'${dir}'`).replace(source, fake);
  assert.equal((await f.dispatchCommand(command)).result, 'dispatch-unreadable');
});
test('旧摘要记录不为任意同名文件提供复制资格', async t => {
  const f = await fixture(t), dir = join(f.home, 'worktree'); mkdirSync(dir); f.seats.cheap!.private = false;
  const source = join(f.home, '.heya-order-99-run-99.md'); writeFileSync(source, '任意内容');
  f.store.db.exec('CREATE TABLE task_order_attachments (taskId INTEGER, path TEXT, digest TEXT, PRIMARY KEY(taskId,path))');
  f.store.db.prepare('INSERT INTO task_order_attachments VALUES(?,?,?)').run(f.task.id, source, createHash('sha256').update('任意内容').digest('hex'));
  const response = await f.dispatchCommand(`aiw cheap '${dir}' 1200 '${f.order.path}' --attach '${source}' --no-fallback`);
  assert.equal(response.result, 'dispatch-unreadable');
});
test('pick --dir 拒绝 HEYA_HOME、子目录及指向它的链接，允许相似前缀', async t => {
  const f = await fixture(t), heya = join(f.home, '.heya'), link = join(f.home, 'alias');
  symlinkSync(heya, link);
  for (const dir of [heya, join(heya, 'agent'), link]) assert.equal(f.pick({ dir }).error, 'pick-dir-private');
  const dir = join(f.home, '.heya-other'); mkdirSync(dir);
  assert.equal(f.pick({ dir }).ok, true);
});

test('旧表经重新导出补齐编号；已有摘要不被覆盖', async t => {
  const f = await fixture(t); await f.run('cheap', 'r1');
  f.store.db.exec('CREATE TABLE task_order_attachments (taskId INTEGER, path TEXT, digest TEXT, PRIMARY KEY(taskId,path))');
  const source = join(f.home, `.heya-order-${f.order.id}-run-1.md`), digest = createHash('sha256').update('执行输出').digest('hex');
  writeFileSync(source, '执行输出');
  f.store.db.prepare('INSERT INTO task_order_attachments VALUES(?,?,?)').run(f.task.id, source, digest);
  assert.equal(f.pick().attachment, source);
  const row = f.store.db.prepare('SELECT orderId,runId,digest FROM task_order_attachments').get()!;
  assert.equal(row.orderId, f.order.id); assert.equal(row.runId, 1); assert.equal(row.digest, digest);
});
test('显式私有目录被拒，默认目录仍沿用任务登记目录', async t => {
  const f = await fixture(t), dir = join(f.home, '.heya', 'agent');
  f.store.db.prepare('UPDATE agent_tasks SET cwd=? WHERE id=?').run(dir, f.task.id);
  assert.equal(f.pick({ dir }).error, 'pick-dir-private');
  assert.equal(f.pick().ok, true);
});

// 座位健康：别的任务刚失败过的座位也不能排第一。
test('别的任务里连续没做成的座位被跳过并带原因；一次 ok 或超过 30 分钟恢复', async t => {
  const f = await fixture(t);
  const ledger = (rows: { seat: string; kind: string; minutes: number }[]) => writeFileSync(join(f.home, 'seat-ledger.jsonl'),
    rows.map(row => JSON.stringify({ seat: row.seat, kind: row.kind, session: 'someone-else', host: hostname(),
      rc: row.kind === 'ok' ? 0 : 1, secs: 1, ts: new Date(f.deps.now() - row.minutes * 60_000).toISOString() })).join('\n') + '\n');
  // The Agent page's order here is cheap, steady, strong: the first is skipped, the next one is offered.
  // aiw records the transport row it ran (agent-<hash>), not the old alias.
  ledger([{ seat: transport('cheap'), kind: 'other', minutes: 3 }, { seat: transport('cheap'), kind: 'other', minutes: 2 }]);
  const picked = f.pick();
  assert.equal((picked.candidates as { seat: string }[])[0]?.seat, transport('steady'));
  const excluded = picked.excluded as { seat: string; label: string; reason: string }[];
  assert.match(excluded.find(item => item.seat === transport('cheap'))?.reason ?? '', /最近连续 2 次没开工（other），跳过到 \d{2}:\d{2}/);
  assert.match(String(picked.message), /已排除 \d+ 个座位/);
  ledger([{ seat: transport('cheap'), kind: 'other', minutes: 3 }, { seat: transport('cheap'), kind: 'other', minutes: 2 },
    { seat: transport('cheap'), kind: 'ok', minutes: 1 }]);
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('cheap'), '一次 ok 即恢复');
  ledger([{ seat: transport('cheap'), kind: 'other', minutes: 33 }, { seat: transport('cheap'), kind: 'other', minutes: 32 }]);
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('cheap'), '最后一次失败超过 30 分钟即恢复');
});

test('breaker.json 熔断中的座位被跳过并写原因，过期熔断不算', async t => {
  const f = await fixture(t);
  writeFileSync(join(f.home, 'breaker.json'), JSON.stringify({ [transport('cheap')]: { reason: 'verify', until: (f.deps.now() + 60_000) / 1000 } }));
  const picked = f.pick();
  assert.equal((picked.candidates as { seat: string }[])[0]?.seat, transport('steady'));
  const excluded = picked.excluded as { seat: string; reason: string }[];
  assert.match(excluded.find(item => item.seat === transport('cheap'))?.reason ?? '', /aiw 熔断中（verify），跳过到 \d{2}:\d{2}/);
  writeFileSync(join(f.home, 'breaker.json'), JSON.stringify({ [transport('cheap')]: { reason: 'verify', until: 0.001 } }));
  assert.equal((f.pick().candidates as { seat: string }[])[0]?.seat, transport('cheap'));
});

test('同一 provider 的不同座位连续失败合计 3 次时整个来源跳过', async t => {
  const f = await fixture(t);
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  // The provider lives on every effective row of that pick: the alias and the
  // generated transport rows that pick and the ledger actually name.
  for (const name of ['cheap', 'strong'] as const)
    for (const key of [name, ...(['rw', 'ro', 'text'] as const).map(use => roleTransport(name, use))])
      table.seats[key].provider = 'workbuddy';
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  writeFileSync(join(f.home, 'seat-ledger.jsonl'), [
    { seat: transport('cheap'), kind: 'transient', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 4 * 60_000).toISOString() },
    { seat: transport('strong'), kind: 'timeout', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 3 * 60_000).toISOString() },
    { seat: transport('strong'), kind: 'error', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 2 * 60_000).toISOString() },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const picked = f.pick({ risk: 'medium' });
  assert.equal((picked.candidates as { seat: string }[])[0]?.seat, transport('steady'));
  const excluded = picked.excluded as { seat: string; reason: string }[];
  for (const seat of [transport('cheap'), transport('strong')])
    assert.match(excluded.find(item => item.seat === seat)?.reason ?? '', /来源 workbuddy 最近连续 3 次没开工（error），跳过到 \d{2}:\d{2}/);
});

test('来源里最后一次失败后有 ok 时整个来源不跳过；只算最近一次 ok 之后的失败', async t => {
  const f = await fixture(t);
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  for (const name of ['cheap', 'steady', 'strong'] as const)
    for (const key of [name, ...(['rw', 'ro', 'text'] as const).map(use => roleTransport(name, use))])
      table.seats[key].provider = 'workbuddy';
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  const rows = [
    { seat: transport('cheap'), kind: 'transient', minutes: 6 },
    { seat: transport('cheap'), kind: 'transient', minutes: 5 },
    { seat: transport('strong'), kind: 'timeout', minutes: 4 },
    { seat: transport('steady'), kind: 'ok', minutes: 1 },
  ];
  writeFileSync(join(f.home, 'seat-ledger.jsonl'), rows.map(row => JSON.stringify({ ...row, session: 'someone-else', host: hostname(),
    rc: row.kind === 'ok' ? 0 : 1, secs: 1, ts: new Date(f.deps.now() - row.minutes * 60_000).toISOString() })).join('\n') + '\n');
  const picked = f.pick({ risk: 'medium' });
  const excluded = picked.excluded as { seat: string; reason: string }[];
  for (const seat of [transport('cheap'), transport('steady'), transport('strong')])
    assert.doesNotMatch(excluded.find(item => item.seat === seat)?.reason ?? '', /来源 workbuddy/, `${seat} 不该被整来源跳过`);
  assert.equal((picked.candidates as { seat: string }[])[0]?.seat, transport('steady'), 'ok 之后来源已恢复');
});

test('表行没写 provider 的座位不参与整来源跳过', async t => {
  const f = await fixture(t);
  // fixture 的 aiw 行没有 provider；名录来源是 tool:claude，不能按工具 vendor 把
  // cheap / strong 合成一个来源。
  writeFileSync(join(f.home, 'seat-ledger.jsonl'), [
    { seat: transport('cheap'), kind: 'transient', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 4 * 60_000).toISOString() },
    { seat: transport('cheap'), kind: 'transient', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 3 * 60_000).toISOString() },
    { seat: transport('strong'), kind: 'timeout', session: 'someone-else', host: hostname(), rc: 1, secs: 1, ts: new Date(f.deps.now() - 2 * 60_000).toISOString() },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const picked = f.pick({ risk: 'medium' });
  const excluded = picked.excluded as { seat: string; reason: string }[];
  for (const seat of [transport('cheap'), transport('strong')])
    assert.doesNotMatch(excluded.find(item => item.seat === seat)?.reason ?? '', /来源/, `${seat} 没有显式 provider，不该整来源跳过`);
  assert.equal((picked.candidates as { seat: string }[])[0]?.seat, transport('steady'));
});

test('点名座位不通过时不替换，excluded 写明每个点名的原因', () => {
  const input = pure();
  const roster: Roster = { ...input.roster, models: [
    model('cheap', 'other', { paused: true }), model('steady'), model('strong'), model('peer', 'third'),
    model('transport', 'other', { compatibilityOnly: true }),
  ] };
  const result = pickWork({ ...input, roster, order: ['cheap'], by: 'named' });
  assert.equal(result.candidates.length, 0, '名单外的座位不自动顶上');
  assert.deepEqual(result.excluded.map(item => [item.seat, item.reason]), [['cheap', '已暂停或停用']]);
  assert.match(result.message, /已暂停或停用 1 个（cheap）/);
  assert.match(result.message, new RegExp(SELF_PICK));
  // 第二个点名没登记时也不在第一个失败处丢掉后面的原因。
  const multi = pickWork({ ...input, roster, order: ['cheap', 'missing'], by: 'named' });
  const multiReasons = new Map(multi.excluded.map(item => [item.seat, item.reason]));
  assert.equal(multi.candidates.length, 0);
  assert.equal(multiReasons.get('missing'), '未登记');
  assert.equal(multiReasons.get('cheap'), '已暂停或停用');
  assert.match(multi.message, /未登记 1 个（missing）/);
});

test('空结果按原因归并写标签和座位数；候选非空只写排除计数摘要', () => {
  const input = pure();
  const roster: Roster = { ...input.roster, models: [
    model('paused', 'other', { label: '暂停座', paused: true }),
    model('nowrite', 'other', { label: '只读座', canWrite: false }),
    model('fine', 'other', { label: '好座' }),
  ] };
  const empty = pickWork({ ...input, roster, order: ['paused', 'nowrite'] });
  const reasons = new Map(empty.excluded.map(item => [item.seat, item.reason]));
  assert.match(reasons.get('paused')!, /已暂停/);
  assert.match(reasons.get('nowrite')!, /能力/);
  assert.match(empty.message, /排除原因：/);
  assert.match(empty.message, /已暂停或停用 1 个（暂停座（paused））/);
  const partial = pickWork({ ...input, roster, order: ['paused', 'fine'] });
  assert.equal(partial.candidates[0]?.seat, 'fine');
  assert.equal(partial.excluded.length, 1);
  assert.match(partial.message, /已排除 1 个座位（已暂停或停用 1）/);
  assert.doesNotMatch(partial.message, /暂停座/);
});

test('底线开时评审缺执行记录提示先登记；同厂商单独写明；底线关不管厂商', () => {
  const input = { ...pure(), lane: 'review' as const, need: [], review: true, order: ['cheap', 'peer'] };
  const missing = pickWork({ ...input, crossVendor: true });
  assert.equal(missing.candidates.length, 0);
  assert.match(missing.message, /评审要先 heya task order --run 登记执行座位/);
  const same = pickWork({ ...input, crossVendor: true, writerMaker: 'other' });
  assert.ok(same.excluded.some(item => item.seat === 'cheap' && /同厂商/.test(item.reason)));
  assert.deepEqual(same.candidates.map(item => item.seat), ['peer']);
  assert.deepEqual(pickWork({ ...input, writerMaker: 'other' }).candidates.map(item => item.seat), ['cheap', 'peer']);
});

test('image 由 codex/claude CLI 与厂商推断；socket/screenshot 只认显式声明', () => {
  const claude = model('claude', 'anthropic'), codex = model('codex', 'openai'), qwen = model('qwen', 'qwen');
  assert.equal(workCapability(claude, { kind: 'cli', adapter: 'claude' }, 'image', false), true);
  assert.equal(workCapability(codex, { kind: 'cli', adapter: 'codex' }, 'image', false), true);
  assert.equal(workCapability(claude, { kind: 'cli', bin_env: 'CLAUDE_BIN' }, 'image', false), true);
  assert.equal(workCapability(claude, { kind: 'cli', bin: '/usr/local/bin/claude' }, 'image', false), true);
  assert.equal(workCapability(qwen, { kind: 'cli', adapter: 'claude' }, 'image', false), false, '别家模型不猜');
  assert.equal(workCapability(claude, { kind: 'agent_use', workspace: true }, 'image', false), false);
  assert.equal(workCapability(claude, { kind: 'cli', adapter: 'claude', capabilities: ['socket'] }, 'socket', false), true);
  assert.equal(workCapability(claude, { kind: 'cli', adapter: 'claude' }, 'socket', false), false);
  assert.equal(workCapability(claude, { kind: 'cli', adapter: 'claude', capabilities: ['screenshot'] }, 'screenshot', false), true);
  assert.equal(workCapability(claude, { kind: 'cli', adapter: 'claude' }, 'screenshot', false), false);
  const input = { ...pure(), order: ['cheap', 'steady'] }, row = { kind: 'cli', adapter: 'claude', capabilities: [] };
  assert.match(pickWork({ ...input, need: ['socket'], capable: (seat, need) => workCapability(seat, row, need, false) }).message,
    /没有座位声明能跑本地 socket 测试/);
  assert.match(pickWork({ ...input, need: ['screenshot'], capable: (seat, need) => workCapability(seat, row, need, false) }).message,
    /没有座位声明能截图/);
});

test('预检：Downloads 交付、缺项写新版本、旧文件保留、重复 pick 不升版', async t => {
  const f = await fixture(t);
  const updated = taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序并提交到 main',
    notDoing: '不推送', context: '排序模块', acceptance: '截图证据存到 ~/Downloads/验收/；运行本地 socket 测试', risk: 'low' }, 4);
  const old = taskOrders(f.store.db, f.task.id)[0]!, before = readFileSync(old.path, 'utf8');
  const result = f.pick();
  assert.equal(result.ok, true);
  const next = taskOrders(f.store.db, f.task.id)[0]!;
  assert.equal(next.version, Number(updated.version) + 1);
  assert.equal(next.acceptance, old.acceptance); assert.equal(next.risk, 'low');
  assert.equal(readFileSync(old.path, 'utf8'), before);
  assert.match(next.body, /以下验收项执行方做不到，由主导补做：.*截图.*git 提交.*本地 socket/);
  assert.deepEqual(result.order, { id: next.id, version: next.version, path: next.path });
  for (const command of result.commands as string[]) {
    assert.ok(command.includes(`--deliver '${join(homedir(), 'Downloads/验收')}'`));
    assert.ok(command.includes(next.path)); assert.ok(!command.includes(old.path));
  }
  const preflight = result.preflight as { seat: string; unmet: { kind: string }[] }[];
  assert.equal(preflight.length, (result.candidates as unknown[]).length);
  assert.ok(preflight.every(item => !item.unmet.some(need => need.kind === 'directory')));
  const command = (result.commands as string[])[0]!;
  assert.equal(dispatchOrders(f.store, f.task.id, command, f.home, true).orders.length, 1);
  assert.match(dispatchOrders(f.store, f.task.id, command.replace(next.path, old.path), f.home, true).error!, /已修改/);
  assert.deepEqual(f.pick().order, result.order);
  // A changed environment must not leave a stale instruction to skip work.
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  table.seats[transport('cheap')].capabilities = ['screenshot', 'git', 'socket'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  assert.ok((f.pick().preflight as { unmet: { kind: string }[] }[]).every(p => p.unmet.some(n => n.kind === 'git')));
  // A capability declaration alone cannot turn a plain directory into a repo.
  execFileSync('git', ['init', '-q'], { cwd: f.home, stdio: 'pipe', timeout: 3000 });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'seed'], { cwd: f.home, stdio: 'pipe', timeout: 3000 });
  const ready = f.pick(), latest = taskOrders(f.store.db, f.task.id)[0]!;
  assert.equal(latest.version, next.version + 1);
  assert.ok(!latest.body.includes('以下验收项执行方做不到'));
  assert.deepEqual(f.pick().order, ready.order);
  assert.equal(readFileSync(next.path, 'utf8'), next.body);
});
test('预检：普通单不改变选择；满足者优先且不产生补做版本；只读不继承执行要求', async t => {
  const f = await fixture(t), baseline = f.pick();
  assert.deepEqual(baseline.preflight, []);
  assert.deepEqual((baseline.candidates as { seat: string }[]).map(c => c.seat), ['cheap', 'steady', 'strong'].map(n => transport(n as 'cheap')));
  const updated = taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序',
    notDoing: '不推送', context: '排序模块', acceptance: '截图证据存到 ~/Downloads/证据/', risk: 'low' }, 4);
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  for (const name of ['strong', transport('strong')]) table.seats[name].capabilities = ['screenshot'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  const result = f.pick();
  assert.equal((result.candidates as { seat: string }[])[0]!.seat, transport('strong'));
  assert.equal(taskOrders(f.store.db, f.task.id)[0]!.version, updated.version);
  assert.deepEqual((result.preflight as { unmet: unknown[] }[])[0]!.unmet, []);
  const ro = f.pick({ need: ['shell'] });
  assert.deepEqual(ro.preflight, []);
  assert.ok((ro.commands as string[]).every(c => c.includes('--ro') && !c.includes('--deliver')));
});
test('预检：--no-net 透传、补做不重置同条失败、无法写版本不返回 commands', async t => {
  const f = await fixture(t);
  taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序', notDoing: '不推送', context: '排序模块', acceptance: '实际联网运行脚本', risk: 'low' }, 4);
  const order = taskOrders(f.store.db, f.task.id)[0]!;
  for (const run of ['/runs/preflight-1', '/runs/preflight-2']) {
    assert.equal(taskPickCommand(f.deps, f.session, { action: 'order', id: order.id, registerRun: true, seat: transport('cheap'), run }).ok, true);
    assert.equal(taskPickCommand(f.deps, f.session, { action: 'order', id: order.id, result: 'fail', criterion: '联网失败' }).ok, true);
  }
  const result = f.pick({ noNet: true });
  assert.ok((result.commands as string[]).every(c => c.includes('--no-net')));
  assert.equal((result.candidates as { seat: string }[])[0]!.seat, transport('steady'));
  assert.equal(executionHistory(f.store.db, taskOrders(f.store.db, f.task.id)[0]!).failures, 2);
  assert.equal(f.pick({ noNet: 'true' }).ok, false);
  const other = await fixture(t);
  taskOrderCommand(other.store, other.session, { action: 'order', id: other.order.id, doing: '修排序', notDoing: '不推送', context: '排序模块', acceptance: '需要联网', risk: 'low' }, 4);
  const before = taskOrders(other.store.db, other.task.id)[0]!;
  other.store.db.exec('PRAGMA query_only=ON');
  const failed = other.pick({ noNet: true });
  assert.equal(failed.error, 'order-preflight-write'); assert.equal(failed.commands, undefined);
  assert.equal(taskOrders(other.store.db, other.task.id)[0]!.version, before.version);
  other.store.db.exec('PRAGMA query_only=OFF');
});

test('A：pick 对私密路径和实际 HEYA_HOME 不带 deliver，保留补做项', async t => {
  const f = await fixture(t);
  for (const target of ['~/.ssh/', '~/.heya/x.md', '/dev/null', `${f.heyaHome}/new/report.log`, '~/.local/bin/tool']) {
    taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序', notDoing: '不推送',
      context: '排序模块', acceptance: `把成果写到 ${target}`, risk: 'low' }, 4);
    const result = f.pick();
    assert.equal(result.ok, true);
    assert.ok((result.commands as string[]).every(command => !command.includes('--deliver')), target);
    assert.ok((result.preflight as { unmet: { kind: string }[] }[]).every(item => item.unmet.some(need => need.kind === 'directory')), target);
    assert.match(taskOrders(f.store.db, f.task.id)[0]!.body, /由主导补做：写入目录/);
  }
});
test('E：候选缺项顺序交换后，补做说明仍按规则表顺序且不升版', async t => {
  const f = await fixture(t);
  taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序', notDoing: '不推送',
    context: '排序模块', acceptance: '截图证据；运行本地 socket 测试', risk: 'low' }, 4);
  const table = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  table.seats[transport('cheap')].capabilities = ['screenshot'];
  table.seats[transport('steady')].capabilities = ['socket'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  const first = f.pick(), order = taskOrders(f.store.db, f.task.id)[0]!;
  assert.match(order.body, /由主导补做：截图；本地 socket/);
  table.seats[transport('cheap')].capabilities = ['socket'];
  table.seats[transport('steady')].capabilities = ['screenshot'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(table));
  assert.deepEqual(f.pick().order, first.order);
  assert.equal(taskOrders(f.store.db, f.task.id)[0]!.body, order.body);
});
test('F：高风险含风险下调待批准的工作单不升版，保留批准身份，仅 preflight 提示', async t => {
  const f = await fixture(t);
  for (const risk of ['high', 'low']) {
    taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序', notDoing: '不推送',
      context: '排序模块', acceptance: '截图证据', risk }, 4);
    const before = taskOrders(f.store.db, f.task.id)[0]!, body = readFileSync(before.path, 'utf8');
    const dispatchOrder = { ...before, dispatchCwd: f.home, dispatchPath: before.path };
    if (risk === 'high') {
      bindOrderApproval(f.store.db, [dispatchOrder], 'test-approval');
      f.store.db.prepare('UPDATE task_order_approvals SET granted=1').run();
    }
    const result = f.pick(), after = taskOrders(f.store.db, f.task.id)[0]!;
    assert.equal(result.ok, true);
    assert.deepEqual(after, before);
    assert.equal(orderDigest(after), orderDigest(before));
    assert.equal(readFileSync(after.path, 'utf8'), body);
    assert.equal(approvedOrder(f.store.db, { ...after, dispatchCwd: f.home, dispatchPath: after.path }), risk === 'high' ? 'test-approval' : undefined);
    assert.deepEqual(result.order, { id: before.id, version: before.version, path: before.path });
    assert.ok((result.commands as string[]).every(command => command.includes(before.path)));
    assert.ok((result.preflight as { message: string }[]).every(item => /高风险工作单保留原版本.*主导补做：截图/.test(item.message)));
    assert.deepEqual(f.pick().order, result.order);
  }
});


test('未配置 aiwState 时从启动器软链找到熔断，并报告来源', async t => {
  const previous = process.env.AIW_STATE; delete process.env.AIW_STATE;
  t.after(() => { if (previous === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = previous; });
  const f = await fixture(t), root = join(f.home, 'aiw');
  mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(join(root, 'state'));
  writeFileSync(join(root, 'bin/aiw'), '#!/bin/sh\n'); writeFileSync(join(root, 'seats.json'), '{}');
  const bin = join(f.home, 'aiw-link'); symlinkSync(join(root, 'bin/aiw'), bin);
  writeFileSync(join(root, 'state/breaker.json'), JSON.stringify({ [transport('cheap')]: { reason: 'quota', until: 3600 } }));
  const result = taskPickCommand({ ...f.deps, aiwState: undefined, aiwBin: bin }, f.session, { action: 'pick', order: f.order.id });
  assert.equal((result.candidates as { seat: string }[])[0]?.seat, transport('steady'));
  assert.match((result.excluded as { seat: string; reason: string }[]).find(s => s.seat === transport('cheap'))!.reason, /quota/);
  assert.deepEqual(result.healthSource, { kind: 'aiwBin', stateDir: realpathSync(join(root, 'state')) });
  assert.match(String(result.message), /健康数据来源：.*aiwState 未配置，自动定位/);
  process.env.AIW_STATE = join(root, 'state');
  const envResult = taskPickCommand({ ...f.deps, aiwState: undefined, aiwBin: bin }, f.session, { action: 'pick', order: f.order.id });
  assert.deepEqual(envResult.healthSource, { kind: 'AIW_STATE', stateDir: process.env.AIW_STATE });
  assert.match(String(envResult.message), /AIW_STATE 环境变量/);
  assert.equal((envResult.candidates as { seat: string }[])[0]?.seat, transport('steady'));
});

test('git 提交写单命令加 worktree，已有树、只读单和评审不加', async t => {
  const f = await fixture(t);
  const commands = (result: ReturnType<typeof f.pick>) => {
    assert.equal(result.ok, true); assert.ok((result.commands as string[]).length);
    return result.commands as string[];
  };
  assert.ok(commands(f.pick()).every(c => !c.includes(' --worktree')));
  taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '修排序并执行 git commit',
    notDoing: '不推送', context: '排序模块', acceptance: '相关测试通过', risk: 'high' }, 4);
  const repo = join(f.home, 'repo'); mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', timeout: 3000 });
  git('init', '-q'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'seed');
  const changed = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8'));
  changed.seats[transport('steady')] = { ...changed.seats[transport('steady')], kind: 'agent_use', adapter: null, workspace: true };
  writeFileSync(f.deps.aiwConfig, JSON.stringify(changed));
  const mixed = f.pick({ dir: repo });
  assert.ok(commands(mixed).some(c => c.includes(' --worktree')));
  assert.ok(commands(mixed).some(c => c.includes(transport('steady'))));
  assert.ok(commands(mixed).filter(c => c.includes(transport('steady'))).every(c => !c.includes(' --worktree')));
  assert.match(JSON.stringify(mixed.preflight), /agent_use 座位不支持/);
  const dir = join(f.home, 'any-tree'); git('worktree', 'add', '--detach', dir, 'HEAD');
  assert.ok(commands(f.pick({ dir })).every(c => !c.includes(' --worktree')));
  const invalid = f.pick();
  assert.ok(commands(invalid).every(c => !c.includes(' --worktree')));
  assert.ok((invalid.preflight as { unmet: { kind: string }[] }[]).every(p => p.unmet.some(n => n.kind === 'git')));
  writeFileSync(join(repo, 'pending.txt'), 'pending');
  const dirty = f.pick({ dir: repo });
  assert.ok(commands(dirty).every(c => !c.includes(' --worktree'))); assert.match(JSON.stringify(dirty.preflight), /未提交改动/);
  rmSync(join(repo, 'pending.txt'));
  taskOrderCommand(f.store, f.session, { action: 'order', id: f.order.id, doing: '在当前分支上执行 git commit',
    notDoing: '不推送', context: '排序模块', acceptance: '相关测试通过', risk: 'high' }, 5);
  const pinned = f.pick({ dir: repo });
  assert.ok(commands(pinned).every(c => !c.includes(' --worktree'))); assert.match(JSON.stringify(pinned.preflight), /指定提交分支/);
  assert.ok(commands(f.pick({ need: ['shell'] })).every(c => c.includes(' --ro') && !c.includes(' --worktree')));
  assert.ok(commands(f.pick({ need: ['image'] })).every(c => c.includes(' --text') && !c.includes(' --worktree')));
  await f.run('cheap', 'writer-run');
  assert.ok(commands(f.pick({ review: true })).every(c => c.includes(' --ro') && !c.includes(' --worktree')));
});

test('pick → command → gate：shell 调查不冒充评审，旧命令仍查厂商', async t => {
  const f = await fixture(t);
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] },
    guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  f.store.replaceSeatRoles({ write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] }, 3);
  const picked = f.pick({ need: ['shell'] });
  assert.equal(picked.ok, true);
  const commands = picked.commands as string[];
  assert.ok(commands.length);
  for (const command of commands) {
    assert.match(command, / --ro /);
    assert.equal((await f.dispatchCommand(command)).decision, 'allow');
  }
  assert.equal(orderRuns(f.store.db, Number(f.order.id)).length, 0, '推荐不是执行记录');
  const command = commands[0]!;
  const reopened = new Store(join(f.heyaHome, 'heya.db'));
  try {
    const argv = aiwCalls(command)!.calls[0]!.argv;
    const seat = (picked.candidates as { seat: string }[])[0]!.seat;
    assert.equal(pickIntent(reopened.db, taskOrders(reopened.db, f.task.id)[0]!, f.home, seat,
      readAiwTable(f.deps.aiwConfig, f.deps.aiwPublicConfig).digest, argv), false, '重新开库保留意图');
  } finally { reopened.close(); }
  // An alias, another directory, added fallback, or changed mode is not the picked command.
  const elsewhere = join(f.home, 'elsewhere'); mkdirSync(elsewhere);
  for (const changed of [command.replace(/aiw '[^']+'/, 'aiw lead'), command.replace(`'${f.home}'`, `'${elsewhere}'`),
    command.replace('--no-fallback', '--chain lead,strong'), command.replace('--ro', '--text')]) {
    assert.equal((await f.dispatchCommand(changed)).decision, 'deny', changed);
  }
  assert.match(String((await f.dispatch('lead', '--ro --no-fallback')).reason), /把关要换一家/);
  setPause(f.store, `model:${pickKey(pLead)}`, true, 3);
  assert.equal((await f.dispatchCommand(command)).decision, 'deny', '登记意图不能跳过暂停');
  setPause(f.store, `model:${pickKey(pLead)}`, false, 3);
  const changed = JSON.parse(readFileSync(f.deps.aiwConfig, 'utf8')); changed.seats.lead.capabilities = ['shell'];
  writeFileSync(f.deps.aiwConfig, JSON.stringify(changed));
  assert.match(String((await f.dispatchCommand(command)).reason), /把关要换一家/, '运行表变化失效');
  writeFileSync(f.deps.aiwConfig, JSON.stringify(f.table));
  assert.equal((await f.dispatchCommand(command)).decision, 'allow');
  const review = f.pick({ review: true });
  assert.deepEqual(review.candidates, []);
  assert.match(String(review.message), /缺执行记录/);
  assert.match(String((await f.dispatchCommand(command)).reason), /把关要换一家/, '失败的评审 pick 也撤销旧调查意图');
});

test('真评审登记后仍拒绝缺执行记录、同厂商', async t => {
  const f = await fixture(t);
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] },
    guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  f.store.replaceSeatRoles({ write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] }, 3);
  await f.run('cheap', 'writer');
  const picked = f.pick({ review: true });
  const command = (picked.commands as string[])[0]!;
  assert.ok(command);
  assert.equal((await f.dispatchCommand(command)).decision, 'allow');
  f.store.prepare("UPDATE agent_choice SET value=? WHERE key='lane:check'").run(JSON.stringify({ primary: 'self', backups: [] }));
  f.store.prepare('UPDATE task_order_runs SET maker=? WHERE orderId=?').run('openai', Number(f.order.id));
  assert.match(String((await f.dispatchCommand(command)).reason), /把关要换一家/);
  f.store.prepare('DELETE FROM task_order_runs WHERE orderId=?').run(Number(f.order.id));
  assert.match(String((await f.dispatchCommand(command)).reason), /把关要换一家/);
});

test('工作单升版失效；意图写入失败不输出命令', async t => {
  const f = await fixture(t);
  writePolicy(f.store, { ...defaultPolicy(), fallback: { write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] },
    guards: { 'cross-vendor-review': true, 'private-to-trusted': false } }, 3);
  f.store.replaceSeatRoles({ write: ['cheap'], review: ['lead', 'strong'], draft: ['lead'] }, 3);
  const command = (f.pick({ need: ['shell'] }).commands as string[])[0]!;
  f.store.prepare('UPDATE task_orders SET version=version+1 WHERE id=?').run(Number(f.order.id));
  assert.match(String((await f.dispatchCommand(command)).reason), /把关要换一家/);
  f.store.db.exec(`CREATE TRIGGER reject_pick BEFORE INSERT ON task_pick_intents BEGIN SELECT RAISE(ABORT, 'test'); END`);
  const failed = f.pick({ need: ['shell'] });
  assert.equal(failed.ok, false); assert.equal(failed.error, 'pick-intent-write'); assert.equal(failed.commands, undefined);
  assert.equal(f.store.prepare('SELECT count(*) AS n FROM task_pick_intents').get()?.n, 0);
});
