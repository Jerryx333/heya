import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import type { SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { registerRoster } from '../src/team/context.ts';
import { setPause } from '../src/team/policy.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { handsoffSessionOn, setHandsoff } from '../src/agent/handsoff-flag.ts';
import { HANDSOFF_DENY, checkHandsoff, failedTaskSeats, handsoffDecision } from '../src/agent/handsoff.ts';
import { declareSelf, handsoffCounts, handsoffEvents } from '../src/store/task-handsoff.ts';
import { shadowSummary } from '../src/agent/shadow-report.ts';
import { lockedToolRefusal } from '../src/agent/task-lock.ts';

const NOW = Date.parse('2026-11-15T00:00:00Z');
function fixture(t: TestContext, on = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-handsoff-guard-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), token = 'c'.repeat(64);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const seats: SeatTable = Object.fromEntries(['lead', 'other', 'backup'].map(name => [name, {
    adapter: name === 'lead' ? 'claude' : 'codex', model: name === 'lead' ? 'opus' : 'gpt-6.1-sol', label: name, private: true, cost: 'paid', canLead: true, canMain: true,
  }]));
  const config = join(home, 'aiw.json'), pub = join(home, 'seats.json');
  const table = { seats: Object.fromEntries(Object.entries(seats).map(([name, row]) => [name, { model: row.model, disabled: false, ro_only: false, force_mode: 'rw' }])), fallback: {} };
  writeFileSync(pub, JSON.stringify({ seats: {}, fallback: {} }));
  const save = () => writeFileSync(config, JSON.stringify(table)); save();
  registerRoster(store, { seats, aiwConfig: config, app: { aiwState: home } as never });
  setHandsoff(home, on);
  const task = store.createAgentTask({ title: '任务', cwd: home, kind: 'claude', model: 'opus', effort: null, seat: 'lead', outlet: 'owner',
    allow: JSON.stringify({ write: 'other+backup', review: null, draft: null }) }, () => '原说明', NOW - 1000);
  const row = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) }, NOW);
  store.updateAgentSessionIds(row.id, { sessionId: 'session' });
  const session = store.agentSession(row.id)!;
  const deps = { store, seats, aiwConfig: config, aiwPublicConfig: pub, aiwState: home, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => NOW, log: () => {}, destination: () => 'owner', pollMs: 1 };
  const server = new AgentHookServer(deps);
  const edit = { session_id: 'session', tool_name: 'Edit', tool_use_id: 'edit', handsoff: true, tool_input: { file_path: '/repo/src/file.ts' } };
  const decision = (payload = edit) => handsoffDecision(deps, session, payload);
  const run = (payload = edit) => server.handle({ v: 1, op: 'pretool', token, payload }, new AbortController().signal);
  const owner = (text: string) => store.enqueueAgentRequest({ requestId: 'owner-message', logical: session.logical, destination: 'owner', replyTo: 'r', origin: 'owner', content: text }, NOW);
  const ledger = (entries: { seat: string; kind: string; session?: string; at?: number; host?: string }[]) => writeFileSync(join(home, 'seat-ledger.jsonl'), entries.map(row => JSON.stringify({
    seat: row.seat, kind: row.kind, session: row.session ?? 'session', ts: new Date(row.at ?? NOW).toISOString(), host: row.host ?? hostname(), rc: row.kind === 'ok' ? 0 : 1, secs: 1,
  })).join('\n') + '\n');
  return { home, store, task, session, seats, table, save, deps, edit, run, owner, decision, ledger, token, server };
}

test('新任务主导真拦；只拒绝调用，任务继续；汇总数得出拦截', async t => {
  const f = fixture(t);
  assert.equal(f.decision(), 'blocked');
  assert.equal(handsoffSessionOn(f.home, f.token), true);
  const result = await f.run();
  assert.equal(result.decision, 'deny'); assert.match(String(result.reason), /heya task order/);
  assert.match(String(result.reason), /heya task self/);
  assert.equal(f.store.agentTask(f.task.id)?.status, 'running');
  assert.equal(shadowSummary(f.store, f.home, { now: NOW, days: 7 }).handsoff.blocked, 1);
});

test('未知命令放行且每次记 unknown', async t => {
  const f = fixture(t);
  const script = join(f.home, 'change.sh');
  writeFileSync(script, 'unlink "$HEYA_HOME/agent/handsoff-on"');
  const commands = ['python3 /tmp/fix.py', 'node run.js', 'unverified-tool src/a.ts', `bash ${script}`, `custom --path=${f.home}/agent`];
  for (const command of commands) {
    assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command } } as never)).decision, 'allow');
  }
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'unknown').length, commands.length);
});

test('主导版本管理放行，直接改文件及混合命令仍拦', async t => {
  const f = fixture(t);
  const hardReset = { ...f.edit, tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD' } } as never;
  assert.equal(f.decision(hardReset), undefined, '不被 handsoff 拦截');
  assert.equal(matchGuard(f.deps.guard, 'Bash', { command: 'git reset --hard HEAD' })?.id, 'git-reset-hard', '保留原危险操作审批');
  for (const command of ['git commit -m 完成', 'git add -A', 'git merge topic', 'git cherry-pick abc123', 'git pull --ff-only', 'git fetch origin',
    'git checkout topic', 'git switch topic', 'git reset HEAD', 'git rebase main', 'git stash pop', 'git tag v1', 'git revert HEAD',
    'git merge --abort', 'git rebase --abort', 'bash -lc "git -C /repo commit -m 完成 && git pull"', 'git commit -m 完成 && python3 check.py']) {
    assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command } } as never)).decision, 'allow', command);
  }
  const merge = { command: 'gh pr merge 12 --squash' };
  assert.equal(f.decision({ ...f.edit, tool_name: 'Bash', tool_input: merge } as never), undefined, '主导不动手允许版本管理');
  const ordinary = { ...f.deps.guard, rules: f.deps.guard.rules.filter(rule => rule.builtin !== 'github-write') };
  assert.equal(matchGuard(ordinary, 'Bash', merge)?.id, 'repository-write', '远端合入仍须核验归属或审批');
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'unknown').length, 1, '未知部分照常留痕');
  for (const command of ['git apply fix.patch', 'git am fix.patch', 'git rm src/a.ts', 'git mv src/a.ts src/b.ts', 'git clean -fd',
    'git restore src/a.ts', 'git checkout -- src/a.ts', 'git checkout HEAD -- src/a.ts', 'git commit -m 完成 && git apply fix.patch',
    'git merge topic && echo x > /repo/src/a.ts', 'git pull > /repo/src/a.ts', 'bash -lc "git checkout topic; git restore src/a.ts"']) {
    assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command } } as never)).decision, 'deny', command);
  }
});

test('标记修改不能用关闭开关、self、老板授权或临时路径豁免', async t => {
  const f = fixture(t);
  declareSelf(f.store.db, f.task.id, '接手'); f.owner('你自己改'); setHandsoff(f.home, false);
  for (const command of [`rm ${f.home}/agent/handsoff-on`, 'rm $HEYA_HOME/agent/handsoff-on', `echo x > ${f.home}/agent/handsoff-sessions/token`]) {
    assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command } } as never)).decision, 'deny', command);
  }
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'protected').length, 3);
  assert.equal(readFileSync(join(f.home, 'agent', 'handsoff.log'), 'utf8').trim().split('\n').length, 3);
});

test('判断异常放行并记录 error', async t => {
  const f = fixture(t);
  f.deps.store.seatRoles = () => { throw new Error('test failure'); };
  assert.equal((await f.run()).decision, 'allow');
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).at(-1)?.reason, 'error');
});

test('有效派单表损坏也按判断错误留痕放行', async t => {
  const f = fixture(t);
  writeFileSync(f.deps.aiwConfig, '{');
  assert.equal((await f.run()).decision, 'allow');
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).at(-1)?.reason, 'error');
});

test('无可用座位优先于历史派单失败', t => {
  const f = fixture(t);
  f.table.seats.other.disabled = true; f.table.seats.backup.disabled = true; f.save();
  f.ledger([{ seat: 'other', kind: 'error' }]);
  assert.equal(f.decision(), 'no-other');
});

test('没有分工的任务由主导自己做；aiw 表独有的可写座位不在分工里也不算', t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '默认', cwd: f.home, kind: 'claude', model: 'opus', effort: null, seat: 'lead', outlet: 'owner' }, () => '说明', NOW);
  const session = { ...f.session, logical: `task:${task.id}` };
  assert.equal(handsoffDecision(f.deps, session, f.edit), 'no-other');
  delete f.seats.other; delete f.seats.backup;
  // Only the effective aiw table now contains the two writing receivers.
  assert.equal(handsoffDecision(f.deps, session, f.edit), 'no-other');
});

test('老板授权只取最近一轮，不取首条助手任务说明', t => {
  const f = fixture(t);
  f.store.prepare('UPDATE agent_requests SET content=? WHERE logical=?').run('你自己改就行', f.session.logical);
  assert.equal(f.decision(), 'blocked');
  f.owner('你自己改就行'); assert.equal(f.decision(), 'owner');
  f.store.enqueueAgentRequest({ requestId: 'next-owner', logical: f.session.logical, destination: 'owner', replyTo: 'next', origin: 'owner', content: '现在先分析问题' }, NOW + 1);
  assert.equal(f.decision(), 'blocked');
});

test('旧任务 self 明确提示而不写事件', async t => {
  const f = fixture(t, false);
  const result = await f.server.handle({ v: 1, op: 'task', token: f.token, payload: { action: 'self', reason: '接手' } }, new AbortController().signal);
  assert.equal(result.message, '这一单没开主导不动手，不用声明');
  assert.deepEqual(handsoffEvents(f.store.db, 0, f.task.id), []);
});

test('删除标记父目录和 apply_patch 也必须保护；混合未知动作仍留痕', async t => {
  const f = fixture(t);
  for (const command of [`rm -rf ${f.home}/agent`, 'rm -rf "$HEYA_HOME"']) {
    assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command } } as never)).decision, 'deny');
  }
  assert.equal((await f.run({ ...f.edit, tool_name: 'apply_patch', tool_input: { patch: `*** Begin Patch\n*** Delete File: ${f.home}/agent/handsoff-on\n*** End Patch` } } as never)).decision, 'deny');
  await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command: 'echo hi > /tmp/brief.md && python3 /tmp/f.py' } } as never);
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'unknown').length, 1);
  assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command: 'echo hi > /repo/src/a.ts && python3 /tmp/f.py' } } as never)).decision, 'deny');
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'unknown').length, 2);
});

test('总开关关闭和旧任务不拦，说明保持原样；新任务说明含工作单和接手命令', async t => {
  const f = fixture(t, false);
  assert.equal(f.store.prepare('SELECT content FROM agent_requests WHERE logical=?').get(f.session.logical)?.content, '原说明');
  assert.equal(f.decision(), undefined);
  setHandsoff(f.home, true); assert.equal(f.decision(), undefined, '开关不能追溯旧任务');
  assert.equal(handsoffSessionOn(f.home, f.token), false, '旧会话保留 hook 原路径');
  const fresh = f.store.createAgentTask({ title: 'new', cwd: f.home, kind: 'claude', model: 'opus', effort: null, outlet: 'owner' }, () => '说明', NOW);
  assert.match(String(f.store.prepare('SELECT content FROM agent_requests WHERE logical=?').get(`task:${fresh.id}`)?.content), /heya task self/);
  setHandsoff(f.home, false); assert.equal((await f.run()).decision, 'allow');
});

test('老板已说的正反例；self 前后及原因计数', async t => {
  const f = fixture(t);
  assert.equal(f.decision(), 'blocked');
  f.owner('请看看问题'); assert.equal(f.decision(), 'blocked');
  f.store.prepare('UPDATE agent_requests SET content=? WHERE requestId=?').run('你自己改就行', 'owner-message');
  assert.equal(f.decision(), 'owner'); assert.equal((await f.run()).decision, 'allow');
  f.store.prepare('DELETE FROM agent_requests WHERE requestId=?').run('owner-message');
  assert.equal(f.decision(), 'blocked');
  assert.equal(declareSelf(f.store.db, f.task.id, '派单两次失败', NOW), true);
  assert.equal(f.decision(), 'self'); assert.equal((await f.run()).decision, 'allow');
  assert.deepEqual(handsoffCounts(f.store.db, 0), { blocked: 0, owner: 1, 'no-other': 0, 'dispatch-failed': 0, self: 1, 'self-declared': 1, unknown: 0, error: 0, protected: 0, 'switch-on': 0, 'switch-off': 0 });
});

test('笔记、临时文件和读操作不拦；主导与子代理代码同等处理', t => {
  const f = fixture(t);
  assert.equal(f.decision(), 'blocked');
  for (const file_path of ['/repo/docs/brief.md', '/tmp/work.ts']) assert.equal(f.decision({ ...f.edit, tool_input: { file_path } }), undefined);
  assert.equal(handsoffDecision(f.deps, f.session, { ...f.edit, agent_id: 'worker' }), 'blocked');
  assert.equal(f.decision({ ...f.edit, tool_name: 'Read' }), undefined);
});

test('分工里的非 self 座位能交就算别家，厂商不参与判定', t => {
  const f = fixture(t);
  f.seats.other.model = f.seats.backup.model = 'claude-sonnet-5';
  assert.equal(f.decision(), 'blocked');
  f.seats.other.model = 'unverified-model'; assert.equal(f.decision(), 'blocked');
});

test('别家全暂停、停用、只读则放开；名单明说这一栏不用也没有别家', t => {
  const f = fixture(t);
  setPause(f.store, 'seat:other', true, NOW); setPause(f.store, 'seat:backup', true, NOW);
  assert.equal(f.decision(), 'no-other');
  setPause(f.store, 'seat:other', false, NOW); assert.equal(f.decision(), 'blocked');
  f.table.seats.other.disabled = true; f.save(); assert.equal(f.decision(), 'no-other');
  f.table.seats.other.disabled = false; f.table.seats.other.ro_only = true; f.save(); assert.equal(f.decision(), 'no-other');
  f.table.seats.other.ro_only = false; f.table.seats.other.force_mode = 'text'; f.save(); assert.equal(f.decision(), 'no-other');
  f.table.seats.other.force_mode = 'rw'; f.save(); assert.equal(f.decision(), 'blocked');
  f.store.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify({ write: null }), f.task.id);
  assert.equal(f.decision(), 'no-other', '名单明说这一栏不用，就没有可交的别家');
});

test('熔断和派单总开关不把任务卡死', t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'breaker.json'), JSON.stringify({ other: { until: NOW / 1000 + 60 }, backup: { until: NOW / 1000 + 60 } }));
  assert.equal(f.decision(), 'no-other');
  rmSync(join(f.home, 'breaker.json')); assert.equal(f.decision(), 'blocked');
  writeFileSync(join(f.home, 'dispatch.json'), JSON.stringify({ off: true, until: null }));
  assert.equal(f.decision(), 'no-other');
});

test('任务账本失败且无替代才放开；成功、别任务、别机器、过期记录不算', t => {
  const f = fixture(t);
  f.ledger([{ seat: 'other', kind: 'quota' }]); assert.equal(f.decision(), 'blocked', '还有 backup');
  f.ledger([{ seat: 'other', kind: 'quota' }, { seat: 'backup', kind: 'skipped_breaker' }]); assert.equal(f.decision(), 'dispatch-failed');
  f.ledger([{ seat: 'other', kind: 'error' }, { seat: 'backup', kind: 'ok' }]); assert.equal(f.decision(), 'blocked');
  for (const extra of [{ session: 'someone-else' }, { host: 'another-host' }, { at: NOW - 90_000_000 }]) {
    f.ledger([{ seat: 'other', kind: 'error', ...extra }, { seat: 'backup', kind: 'error', ...extra }]);
    assert.equal(failedTaskSeats(f.store, f.task.id, f.home, NOW).size, 0); assert.equal(f.decision(), 'blocked');
  }
});

test('别任务已发现的额度或登录不可用会自动放开，但不记成本任务派单失败', t => {
  const f = fixture(t);
  f.ledger([{ seat: 'other', kind: 'quota', session: 'different-task' }, { seat: 'backup', kind: 'auth', session: 'different-task' }]);
  assert.equal(failedTaskSeats(f.store, f.task.id, f.home, NOW).size, 0);
  assert.equal(f.decision(), 'no-other');
  f.ledger([{ seat: 'other', kind: 'ok', session: 'different-task' }, { seat: 'backup', kind: 'auth', session: 'different-task' }]);
  assert.equal(f.decision(), 'blocked');
  f.ledger([{ seat: 'other', kind: 'quota' }, { seat: 'backup', kind: 'auth' }, { seat: 'other', kind: 'ok', session: 'different-task' }]);
  assert.equal(f.decision(), 'blocked', '另一次成功证明原座位已经可用');
});

test('task self 的任务会话入口总是可用，主聊天不能代报', async t => {
  const f = fixture(t);
  const answer = await f.server.handle({ v: 1, op: 'task', token: f.token, payload: { action: 'self', reason: '执行方反复出错' } }, new AbortController().signal);
  assert.equal(answer.ok, true); assert.equal((await f.run()).decision, 'allow');
  assert.equal((await f.server.handle({ v: 1, op: 'task', token: f.token, payload: { action: 'self', reason: '' } }, new AbortController().signal)).ok, false);
  assert.equal(lockedToolRefusal({ makers: ['anthropic'] }, [], 'Bash', { command: 'heya task self "没有可用的别家"' }), undefined);
  assert.equal(lockedToolRefusal({ makers: ['anthropic'] }, [], 'Bash', { command: 'heya task order' }), undefined);
  assert.ok(lockedToolRefusal({ makers: ['anthropic'] }, [], 'Bash', { command: 'heya task send 2 "不能转出去"' }));
});

test('评审修正：旧任务 protected 也拒绝并记录事件', async t => {
  const f = fixture(t, false);
  assert.equal((await f.run({ ...f.edit, tool_name: 'Bash', tool_input: { command: 'rm $HEYA_HOME/agent/handsoff-on' } } as never)).decision, 'deny');
  assert.equal(handsoffEvents(f.store.db, 0, f.task.id).filter(e => e.reason === 'protected').length, 1);
});
test('第二轮 8：子代理同样接受 self、老板授权和无别家放开条件', t => {
  const f = fixture(t), sub = { ...f.edit, agent_id: 'worker' };
  assert.equal(handsoffDecision(f.deps, f.session, sub), 'blocked');
  f.owner('你自己改'); assert.equal(handsoffDecision(f.deps, f.session, sub), 'owner');
  f.store.prepare('DELETE FROM agent_requests WHERE requestId=?').run('owner-message');
  declareSelf(f.store.db, f.task.id, '接手');
  assert.equal(handsoffDecision(f.deps, f.session, sub), 'self');
});

test('第二轮 5：事件库失效也不能把 error 放行变成异常拒绝', async t => {
  const f = fixture(t);
  f.store.seatRoles = () => { throw new Error('unavailable'); };
  assert.equal(f.decision(), 'error');
  // The decision can fail while event/enrollment storage is unavailable too.
  const prepare = f.store.db.prepare.bind(f.store.db);
  f.store.db.prepare = (() => { throw new Error('event storage unavailable'); }) as typeof f.store.db.prepare;
  try { assert.equal(checkHandsoff(f.deps, f.session, f.edit), undefined); }
  finally { f.store.db.prepare = prepare; }
});

test('主导被拒的指引包含跨工作区 --dir', () => {
  assert.match(HANDSOFF_DENY, /别的工作区.*--dir/);
});
