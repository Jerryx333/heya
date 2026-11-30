import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { SwitchPermits } from '../src/agent/switch-control.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { shadowWire } from '../src/agent/shadow-act.ts';
import { handsoffEvents } from '../src/store/task-handsoff.ts';
import { SETTINGS } from '../src/settings/items.ts';

function fixture(t: TestContext, logical = 'main') {
  const home = mkdtempSync('/tmp/heya-switch-review-'), store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const token = 'c'.repeat(64);
  const session = store.createAgentSession({ logical, kind: 'claude', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'session' });
  let clock = 1000, id = 0;
  const now = () => ++clock;
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now, log() {},
    herdr: { async prompt() {}, async getAgent() { return undefined; } },
    sessions: { async ensure() { throw new Error('本测试只入站'); } } });
  const owner = (content: string, queued = false) => {
    const requestId = `app:review-${++id}`;
    if (logical === 'main') router.admit({ id: requestId, requestId, authorId: 'owner', dm: true, content });
    else store.enqueueAgentRequest({ requestId, logical, destination: 'owner', replyTo: 'r', content, origin: 'owner', originalText: content }, now());
    if (!queued) store.prepare("UPDATE agent_requests SET status='sent',batchId='turn' WHERE requestId=?").run(requestId);
    return requestId;
  };
  const permits = new SwitchPermits(store, now);
  const approved = (name: 'handsoff' | 'privacy-mask' = 'handsoff', on = true) => permits.ownerApproved(session, { name, on });
  const report = (text: string, other = false, source = 'agent') => {
    if (logical === 'main') store.writeOutbox(`${source}:report-${++id}`, { to: 'owner', content: text, replyTo: 'r', chunk: 0, chunks: 1 }, now(), 'reply');
    else store.enqueueAgentRequest({ requestId: `task-report:${++id}`, logical: 'main', destination: 'owner', replyTo: other ? 'task:2' : logical,
      content: text, provenance: { kind: 'task', task: other ? 2 : Number(logical.slice(5)), event: 'report' } }, now());
  };
  const server = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 60_000), now, log() {}, destination: () => 'owner', pollMs: 1 });
  const pre = (tool_name: string, tool_input: Record<string, unknown>) => server.handle({ v: 1, op: 'pretool', token,
    payload: { session_id: 'session', tool_use_id: `tool-${++id}`, tool_name, tool_input, handsoff: true } }, new AbortController().signal);
  return { home, store, session, owner, approved, report, permits, pre };
}

test('P2-a：原生主聊天回报与多行要你定同样绑定泛同意', t => {
  const f = fixture(t);
  f.report('要你定：\n- 打开主导不动手。', false, 'native'); f.owner('按建议做');
  assert.equal(f.approved(), true);
  f.report('检查完成，是否继续修复？', false, 'native'); f.owner('继续');
  assert.equal(f.approved(), false);
});

test('P2-a：别的任务和老板说话之后的回报不能提供授权', t => {
  const f = fixture(t, 'task:1');
  f.report('要你定：打开主导不动手。', true); f.owner('继续');
  assert.equal(f.approved(), false);
  f.report('要你定：打开主导不动手。');
  assert.equal(f.approved(), false);
});

for (const logical of ['main', 'task:1']) test(`P2-a：${logical} 同毫秒后来回报不能倒填授权`, t => {
  const f = fixture(t, logical), id = f.owner('可以'), at = f.store.agentRequest(id)!.createdAt;
  f.report('要你定：打开主导不动手。');
  if (logical === 'main') f.store.prepare("UPDATE conversation_events SET createdAt=? WHERE kind='out'").run(at);
  else f.store.prepare("UPDATE agent_requests SET createdAt=? WHERE logical='main'").run(at);
  assert.equal(f.approved(), false);
});

test('P1-a：真实 admit 不传 origin，主聊天老板原话直接发许可', async t => {
  const f = fixture(t), id = f.owner('打开主导不动手');
  assert.equal(f.store.agentRequest(id)!.origin, 'heya');
  assert.equal(f.approved(), true);
  assert.equal((await f.pre('Bash', { command: 'heya handsoff on' })).decision, 'allow');
});

for (const logical of ['main', 'task:1']) {
  test(`P2-a：${logical} 泛同意必须对应上一条回报的开关及方向`, t => {
    const f = fixture(t, logical);
    for (const text of ['继续', '可以', '嗯', '行', 'ok', '按建议做']) {
      f.owner(text);
      assert.equal(f.approved(), false, text);
      assert.equal(f.approved('privacy-mask'), false, text);
    }
    f.report('要你定：打开主导不动手。'); f.owner('继续');
    assert.equal(f.approved(), true);
    assert.equal(f.approved('handsoff', false), false);
    assert.equal(f.approved('privacy-mask'), false);
    f.report('测试完成，是否继续修复？'); f.owner('可以');
    assert.equal(f.approved(), false, '不能越过最近回报找旧建议');
    f.report('要你定：关闭隐私遮罩。'); f.owner('按建议做');
    assert.equal(f.approved('privacy-mask', false), true);
    assert.equal(f.approved('privacy-mask'), false);
  });

  test(`P2-b：${logical} 同批后一句、排队纠正、句内否定撤销授权`, t => {
    const f = fixture(t, logical);
    for (const text of ['不要', '先别改', '算了']) {
      f.owner('打开主导不动手'); f.owner(text, true);
      assert.equal(f.approved(), false, text);
    }
    f.owner('打开主导不动手，算了，先别改');
    assert.equal(f.approved(), false);
    f.owner('打开主导不动手');
    const turn = f.permits.turn(f.session);
    assert.equal(f.permits.permit(f.session, { name: 'handsoff', on: true }, turn, 'owner').decision, 'allow');
    f.owner('不要', true);
    assert.equal(f.permits.consume(f.session, { name: 'handsoff', on: true }).ok, false);
    f.store.prepare("UPDATE agent_requests SET status='answered'").run();
    assert.equal(f.approved(), false, '不复用历史轮次');
  });
}

test('路径保护：只拒绝标记写入和祖先目录破坏', t => {
  const f = fixture(t);
  const wire = (command: string, cwd = f.home) => shadowWire({ tool_name: 'Bash', tool_input: { command } }, { cwd, handsoffHome: f.home });
  for (const path of [`${f.home}/agent/handsoff-on`, '${HEYA_HOME}/agent/privacy-mask-on',
    '$HEYA_HOME/agent/handsoff-sessions/token', '~/.heya/agent/handsoff-on', '$HOME/.heya/agent/privacy-mask-on',
    '${HOME}/.heya/agent/handsoff-on', 'agent/handsoff-on', '$HEYA_HOME/agent/handsoff-*']) {
    for (const command of [`rm ${path}`, `unlink ${path}`, `mv ${path} /tmp/moved`, `touch ${path}`,
      `mkdir ${path}`, `ln -sf /dev/null ${path}`, `cp /tmp/source ${path}`, `echo on > ${path}`, `tee ${path}`]) {
      assert.equal(wire(command).protected, true, command);
    }
  }
  for (const path of ['$HEYA_HOME/agent', '$HEYA_HOME', '~/.heya', '${HOME}/.heya', 'agent', '.', '$HEYA_HOME/agent/*']) {
    for (const command of [`rm -rf ${path}`, `mv ${path} /tmp/moved`, `rmdir ${path}`, `unlink ${path}`])
      assert.equal(wire(command).protected, true, command);
  }
  assert.equal(wire('cd agent; unlink handsoff-on').protected, true);
  for (const command of ['ln -sf /tmp/handsoff-on $HEYA_HOME/agent', 'cp -t $HEYA_HOME/agent /tmp/handsoff-on',
    'mv --target-directory=$HEYA_HOME/agent /tmp/privacy-mask-on', 'env -u HEYA_AGENT_TOKEN unlink $HEYA_HOME/agent/handsoff-on',
    'bash -c "echo on > $HEYA_HOME/agent/privacy-mask-on"']) assert.equal(wire(command).protected, true, command);
  const spaced = `${f.home}/space home`;
  assert.equal(shadowWire({ tool_name: 'Bash', tool_input: { command: `mv "${spaced}/agent" /tmp/moved` } }, { handsoffHome: spaced }).protected, true);
  for (const tool_name of ['Write', 'Edit']) {
    assert.equal(shadowWire({ tool_name, tool_input: { file_path: 'agent/handsoff-on' } }, { cwd: f.home, handsoffHome: f.home }).protected, true);
  }
});

test('路径保护：读、普通 heya 命令和其他文件读写照常', t => {
  const f = fixture(t);
  for (const command of ['ls ~/.heya', 'cat ~/.heya/agent/x.log', 'cat $HEYA_HOME/agent/handsoff-on',
    'grep handsoff-on $HEYA_HOME/agent/x.log', 'ls $HEYA_HOME/agent/*', 'mkdir -p $HEYA_HOME/agent',
    'echo on > $HEYA_HOME/agent/x.log', 'touch $HEYA_HOME/agent/other-*', 'rm $HEYA_HOME/agent/other-*',
    'cp $HEYA_HOME/agent/handsoff-on /tmp/backup', 'ln -s $HEYA_HOME/agent/handsoff-on /tmp/link',
    'mv /tmp/x.log $HEYA_HOME/agent', 'heya task list', 'heya task close 1 完成',
    `${new URL('../bin/heya', import.meta.url).pathname} task close 1 完成`]) {
    assert.notEqual(shadowWire({ tool_name: 'Bash', tool_input: { command } }, { handsoffHome: f.home }).protected, true, command);
  }
  for (const tool_name of ['Write', 'Edit']) {
    assert.notEqual(shadowWire({ tool_name, tool_input: { file_path: `${f.home}/agent/x.log`, content: 'unlink $HEYA_HOME/agent/handsoff-on', new_string: '~/.heya' } }, { handsoffHome: f.home }).protected, true);
  }
  assert.notEqual(shadowWire({ tool_name: 'apply_patch', tool_input: { patch: `*** Begin Patch\n*** Add File: ${f.home}/notes.md\n+rm $HEYA_HOME/agent/handsoff-on\n*** End Patch` } }, { handsoffHome: f.home }).protected, true);
});

test('路径保护：不读取脚本，未知脚本仍标 unknown', t => {
  const f = fixture(t);
  for (const name of ['change.sh', 'change', 'large.sh']) {
    const script = join(f.home, name);
    writeFileSync(script, '#!/bin/sh\n' + '#'.repeat(300 * 1024) + '\nunlink "$HEYA_HOME/agent/handsoff-on"');
    for (const command of [`bash ${script}`, script, `node ${script}`]) {
      const wire = shadowWire({ tool_name: 'Bash', tool_input: { command } }, { handsoffHome: f.home });
      assert.notEqual(wire.protected, true, command);
      assert.equal(wire.unknown, true, command);
    }
  }
});

test('路径保护：未参加 handsoff 的会话仍拒绝标记删除并记事件', async t => {
  const f = fixture(t);
  assert.equal((await f.pre('Bash', { command: `unlink ${f.home}/agent/handsoff-on` })).decision, 'deny');
  assert.ok(handsoffEvents(f.store.db).some(e => e.reason === 'protected'));
});

test('路径保护：真实 bin/heya task close 仍产生审批卡', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '正常任务', cwd: f.home, kind: 'claude', model: 'opus', effort: null, outlet: 'owner' }, () => '做完后关闭', 900);
  const command = `${new URL('../bin/heya', import.meta.url).pathname} task close ${task.id} 完成`;
  const held = f.pre('Bash', { command });
  const card = f.store.list().find(row => row.approvalId);
  assert.ok(card, '开关路径检查不能抢先拒绝正常关闭审批');
  assert.match(card.content, /允许关掉任务/);
  assert.equal(f.store.decideApproval(card.approvalId!, 'approve', 'owner', 'owner', 1100), true);
  const result = await held;
  assert.equal(result.decision, 'allow', JSON.stringify(result));
  assert.equal(handsoffEvents(f.store.db).filter(e => e.reason === 'protected').length, 0);
});

test('P2-c：唯一设置清单允许批准后代拨，没有 personOnly', () => {
  const item = SETTINGS.find(item => item.id === 'switches')!;
  assert.equal(item.personOnly, undefined);
  assert.match(item.command!, /heya handsoff.*heya privacy-mask/);
  assert.match(item.command!, /AI 要你批准才代拨/);
});

test('P3-a：审批卡按开关显示标题', async t => {
  const f = fixture(t);
  for (const [name, label] of [['handsoff', '主导不动手'], ['privacy-mask', '隐私遮罩']]) {
    const held = f.pre('Bash', { command: `heya ${name} on` });
    const row = f.store.prepare("SELECT * FROM approvals WHERE status='pending' LIMIT 1").get()!;
    f.store.decideApproval(String(row.id), 'reject', 'owner', 'owner');
    await held;
    const event = f.store.prepare('SELECT data FROM conversation_events WHERE key=?').get(`out:approval:${row.id}`)!;
    assert.match(JSON.parse(String(event.data)).approval.label, new RegExp(label!));
  }
});
