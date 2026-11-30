import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { setHandsoff, handsoffOn, handsoffCli } from '../src/agent/handsoff-flag.ts';
import { privacyMaskOn, privacyMaskCli } from '../src/security/outbound.ts';
import { approvedSwitch } from '../src/agent/switch-cli.ts';
import { settingsRev } from '../src/store/settings-rev.ts';
import { handsoffEvents, handsoffCounts } from '../src/store/task-handsoff.ts';
import { handoffMessage } from '../src/agent/handoff.ts';

function fixture(t: TestContext, logical = 'main', on = false) {
  const home = mkdtempSync('/tmp/heya-switch-approval-'), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  setHandsoff(home, on);
  const token = 'a'.repeat(64);
  const session = store.createAgentSession({ logical, kind: 'claude', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'session' });
  let now = 1000, id = 0;
  const server = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 60_000), now: () => now,
    log: () => {}, destination: () => 'owner', pollMs: 1 });
  const call = (op: string, payload: Record<string, unknown>) => server.handle({ v: 1, op, token, payload }, new AbortController().signal);
  const pre = (command: string) => call('pretool', { session_id: 'session', tool_use_id: `tool-${++id}`, tool_name: 'Bash', tool_input: { command } });
  const consume = (name: string, on: boolean) => call('switch', { name, on });
  const owner = (text: string, origin: 'owner' | 'heya' = 'owner') => {
    const requestId = `request-${++id}`;
    store.enqueueAgentRequest({ requestId, logical, destination: 'owner', replyTo: 'r', origin, content: text }, ++now);
    return requestId;
  };
  const decide = (choice: 'approve' | 'reject') => {
    const row = store.prepare("SELECT id FROM approvals WHERE status='pending' ORDER BY createdAt DESC LIMIT 1").get();
    assert.ok(row, '必须等待审批卡');
    assert.ok(store.decideApproval(String(row.id), choice, 'owner', 'owner', now));
  };
  return { home, store, pre, consume, owner, decide, session, token, call, advance: () => { now += 120_001; } };
}

for (const logical of ['main', 'task:1']) for (const on of [false, true]) {
  test(`开关保护不依赖状态：${logical} handsoff=${on}`, async t => {
    const f = fixture(t, logical, on);
    for (const name of ['handsoff', 'privacy-mask']) {
      assert.equal((await f.consume(name, true)).ok, false, '无守卫许可不能直接调用');
      const held = f.pre(`heya ${name} on`);
      f.decide('reject');
      assert.equal((await held).decision, 'deny', 'AI 自己拿主意不能执行');
      assert.equal((await f.consume(name, true)).ok, false);
      f.owner(`打开${name === 'handsoff' ? '主导不动手' : '隐私遮罩'}`);
      assert.equal((await f.pre(`heya ${name} on`)).decision, 'allow');
      assert.equal((await f.consume(name, false)).ok, false, '换目标无许可');
      assert.equal((await f.consume(name, true)).ok, true);
      assert.equal((await f.consume(name, true)).ok, false, '许可只消费一次');
      assert.equal(name === 'handsoff' ? handsoffOn(f.home) : privacyMaskOn(f.home), true);
      f.owner('先看看');
    }
    for (const name of ['handsoff', 'privacy-mask']) for (const command of [
      `env -u HEYA_AGENT_TOKEN heya ${name} off`, `rm ${f.home}/agent/${name}-on`,
      `echo x > ${f.home}/agent/${name}-on`, `heya ${name} off; rm ${f.home}/agent/${name}-on`,
    ]) assert.equal((await f.pre(command)).decision, 'deny', command);
    const flag = join(f.home, 'agent', 'autopilot-default-on');
    assert.equal((await f.consume('autopilot-default', true)).ok, false);
    assert.equal((await f.pre(`touch "${flag}"`)).decision, 'deny');
    assert.equal((await f.pre(`rm "${flag}"`)).decision, 'deny');
    assert.equal((await f.call('pretool', { session_id: 'session', tool_use_id: 'write-default', tool_name: 'Write',
      tool_input: { file_path: flag, content: '' } })).decision, 'deny');
    assert.ok(handsoffEvents(f.store.db).some(e => e.detail.includes('老板批准')));
  });
}

test('按建议做与审批卡批准均发许可，隐私事件不进入 handsoff 计数', async t => {
  const f = fixture(t);
  f.store.setEventOutlets({ ownerUserId: 'owner' });
  f.store.writeOutbox('agent:proposal', { to: 'owner', content: '要你定：打开隐私遮罩。', replyTo: 'r', chunk: 0, chunks: 1 }, 1000, 'reply');
  f.owner('按建议做');
  assert.equal((await f.pre('heya privacy-mask on')).decision, 'allow');
  assert.equal((await f.consume('privacy-mask', true)).ok, true);
  assert.equal(handsoffCounts(f.store.db, 0)['switch-on'], 0);
  assert.deepEqual(handsoffEvents(f.store.db, 0, 1), []);
  f.owner('只分析');
  const held = f.pre('heya handsoff on');
  f.decide('approve');
  assert.equal((await held).decision, 'allow');
  assert.equal((await f.consume('handsoff', true)).ok, true);
  assert.ok(handsoffEvents(f.store.db).every(e => e.detail.includes('老板批准')));
});

test('交给 Heya 按钮只批准当前轮次原样命令一次', async t => {
  const f = fixture(t), command = 'heya handsoff on';
  const id = f.owner(handoffMessage(2, command));
  f.store.addHandoff(id, 2, command, 1000);
  f.store.prepare("UPDATE agent_requests SET status='sent',batchId='turn' WHERE requestId=?").run(id);
  assert.equal((await f.pre(command)).decision, 'allow');
  assert.equal((await f.consume('handsoff', true)).ok, true);
  for (const again of [command, 'heya privacy-mask on', 'heya handsoff off']) {
    const held = f.pre(again); f.decide('reject');
    assert.equal((await held).decision, 'deny', '转交正文不能复用为口头授权');
  }
});

test('旧轮次、到期、自动通知不能复用老板批准', async t => {
  const f = fixture(t);
  f.owner('打开主导不动手');
  assert.equal((await f.pre('heya handsoff on')).decision, 'allow');
  f.advance(); assert.equal((await f.consume('handsoff', true)).ok, false);
  assert.equal((await f.pre('heya handsoff on')).decision, 'allow');
  f.owner('只分析'); assert.equal((await f.consume('handsoff', true)).ok, false);
  f.owner('打开主导不动手'); f.owner('任务结束', 'heya');
  const held = f.pre('heya handsoff on'); f.decide('reject');
  assert.equal((await held).decision, 'deny');
  assert.equal(handsoffOn(f.home), false);
});

test('CLI 使用同一 daemon 消费批准，状态变化和事件只写一次；没有批准不能执行', async t => {
  const f = fixture(t), previous = process.env.HEYA_AGENT_TOKEN;
  process.env.HEYA_AGENT_TOKEN = f.token;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_AGENT_TOKEN; else process.env.HEYA_AGENT_TOKEN = previous; });
  const ask: Parameters<typeof approvedSwitch>[3] = async (home, request) => {
    assert.equal(home, f.home); assert.equal(request.token, f.token);
    return f.call(request.op, request.payload);
  };
  const approve: typeof approvedSwitch = (home, name, on) => approvedSwitch(home, name, on, ask);
  await assert.rejects(approvedSwitch(f.home, 'privacy-mask', true, ask), /老板批准/);
  f.owner('打开隐私遮罩');
  assert.equal((await f.pre('heya privacy-mask on')).decision, 'allow');
  const before = settingsRev(f.store.db).rev;
  assert.match(await privacyMaskCli(['on'], f.home, () => true, approve), /已开启/);
  assert.equal(privacyMaskOn(f.home), true);
  assert.equal(settingsRev(f.store.db).rev, before + 1);
  await assert.rejects(approvedSwitch(f.home, 'privacy-mask', true, ask), /老板批准/);
  assert.equal((await f.pre('heya privacy-mask on')).decision, 'allow');
  await approvedSwitch(f.home, 'privacy-mask', true, ask);
  assert.equal(handsoffEvents(f.store.db).length, 1);
  assert.equal(settingsRev(f.store.db).rev, before + 1);
  await assert.rejects(async () => privacyMaskCli(['off'], f.home), /老板批准/, '真实 CLI 在无 daemon 时不落地修改');
  delete process.env.HEYA_AGENT_TOKEN;
  assert.throws(() => privacyMaskCli(['off'], f.home, () => true), /任务会话/, 'env -u 后祖先检查仍拒绝');
  assert.equal(privacyMaskOn(f.home), true);
  process.env.HEYA_AGENT_TOKEN = f.token;
  f.owner('打开主导不动手');
  assert.equal((await f.pre('heya handsoff on')).decision, 'allow');
  assert.match(await handsoffCli(['on'], f.home, () => true, approve), /已打开/);
});

test('原话须点到对应开关及目标值，不能拿另一个开关或否定句授权', async t => {
  const f = fixture(t);
  for (const words of ['打开主导不动手', '不要打开隐私遮罩', '隐私遮罩是不是要打开？', '打开主导不动手，关闭隐私遮罩']) {
    f.owner(words);
    const held = f.pre('heya privacy-mask on'); f.decide('reject');
    assert.equal((await held).decision, 'deny', words);
  }
});

test('审批期间换轮次不发许可；审计写入失败恢复标记，不能重放许可', async t => {
  const f = fixture(t);
  const held = f.pre('heya privacy-mask on');
  f.owner('先不要改'); f.decide('approve');
  assert.equal((await held).decision, 'deny');
  assert.equal((await f.consume('privacy-mask', true)).ok, false);
  f.owner('打开隐私遮罩');
  assert.equal((await f.pre('heya privacy-mask on')).decision, 'allow');
  f.store.db.exec("CREATE TRIGGER fail_settings BEFORE INSERT ON settings_rev BEGIN SELECT RAISE(ABORT, 'test-only'); END");
  await assert.rejects(f.consume('privacy-mask', true), /test-only/);
  assert.equal(privacyMaskOn(f.home), false);
  assert.deepEqual(handsoffEvents(f.store.db), []);
  f.store.db.exec('DROP TRIGGER fail_settings');
  assert.equal((await f.consume('privacy-mask', true)).ok, false);
});
