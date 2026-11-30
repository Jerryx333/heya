import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, requestProvenance } from '../src/store/index.ts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-handoff-result-')), path = join(dir, 'heya.db');
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = dir;
  const store = new Store(path);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const task = store.createAgentTask({ title: '复盘', cwd: dir, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', 100);
  store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
  store.setAgentTaskStatus(task.id, 'idle', 101);
  const id = 'app:handoff', command = 'heya task start --title 复盘 全量复盘';
  store.addHandoff(id, task.id, command, 102);
  store.enqueueAgentRequest({ requestId: id, logical: 'main', destination: 'app', replyTo: id, content: command, origin: 'owner', provenance: { kind: 'owner' } }, 102);
  store.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(id);
  const reply = (text: string, source = 'reply:handoff') => store.enqueueAgentReply(source, { to: 'app', replyTo: id, content: text, chunk: 0, chunks: 1 }, [id], 200);
  const notes = () => store.queuedAgentRequests(`task:${task.id}`);
  return { store, task, id, command, reply, notes, path };
}

test('交接成功回传命令和限长结果，标明系统来源且不成为老板授权', t => {
  const f = fixture(t);
  f.store.useHandoff([f.id], f.command, 150);
  const key = 'ghp_FAKEfake0123456789abcdefghijklmnop';
  f.reply(`已开任务 #1128。${key}\n${'结果'.repeat(1000)}`);
  assert.equal(f.notes().length, 1);
  const note = f.notes()[0]!;
  assert.match(note.content, /系统通知，不是用户的话/);
  assert.match(note.content, /用户已点.*交给 Heya/);
  assert.ok(note.content.includes(f.command));
  assert.match(note.content, /已开任务 #1128/);
  assert.ok(note.content.length < 1600);
  assert.ok(!note.content.includes(key));
  assert.equal(note.origin, 'heya');
  assert.equal(requestProvenance(note)?.kind, 'dispatch');
  assert.equal(note.originalText, null);
});

test('主聊天出错回传没办成与原因', t => {
  const f = fixture(t);
  f.store.enqueueAgentReply('failed', { to: 'app', replyTo: f.id, content: '主聊天执行失败：离线模型出错', chunk: 0, chunks: 1 }, [f.id], 200, 'uncertain', undefined, 'execution');
  assert.match(f.notes()[0]!.content, /没办成/);
  assert.match(f.notes()[0]!.content, /离线模型出错/);
});

test('主聊天拒绝的结果原样回传，不宣称命令成功', t => {
  const f = fixture(t);
  f.reply('没办成：守卫拒绝了这条命令，目标任务锁定。');
  assert.match(f.notes()[0]!.content, /没办成：守卫拒绝/);
  assert.doesNotMatch(f.notes()[0]!.content, /命令成功|执行成功/);
});

for (const status of ['closing', 'stopping', 'closed', 'stopped'] as const) test(`原任务 ${status} 不送、不报错、重开不补旧结果`, t => {
  const f = fixture(t);
  f.store.setAgentTaskStatus(f.task.id, status, 150);
  assert.doesNotThrow(() => f.reply('已办理'));
  assert.equal(f.notes().length, 0);
  f.store.prepare("UPDATE agent_tasks SET status='idle' WHERE id=?").run(f.task.id);
  f.store.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(f.id);
  f.reply('迟到的回报', 'late');
  assert.equal(f.notes().length, 0);
});

test('交接重复收尾和重开数据库只回传一次', t => {
  const f = fixture(t);
  f.reply('已开 #1128');
  assert.equal(f.reply('重复'), false);
  const reopened = new Store(f.path);
  try {
    reopened.prepare("UPDATE agent_requests SET status='sent' WHERE requestId=?").run(f.id);
    reopened.enqueueAgentReply('other-source', { to: 'app', replyTo: f.id, content: '又一次回报', chunk: 0, chunks: 1 }, [f.id], 300);
  } finally { reopened.close(); }
  assert.equal(f.notes().length, 1);
});

test('通知落库失败回滚主聊天收尾，重试后只送一次', t => {
  const f = fixture(t), original = f.store.sendAgentTask.bind(f.store);
  f.store.sendAgentTask = () => { throw new Error('模拟落库失败'); };
  assert.throws(() => f.reply('已办理'), /模拟落库失败/);
  assert.equal(f.store.agentRequest(f.id)!.status, 'sent');
  assert.equal(f.store.hasReply('reply:handoff'), false);
  f.store.sendAgentTask = original;
  f.reply('已办理');
  assert.equal(f.notes().length, 1);
});

for (const ending of ['stopped', 'interrupted', 'withdrawn', 'quiet'] as const) test(`主聊天 ${ending} 回传没办成`, t => {
  const f = fixture(t);
  if (ending === 'stopped') f.store.markAgentRequestsUncertain([f.id], 'stop', undefined, 200, 'stopped');
  else if (ending === 'interrupted') f.store.endInterruptedTurn([f.id], 'interrupt', 200);
  else if (ending === 'quiet') f.store.settleQuietReply('quiet', [f.id], 200);
  else {
    f.store.prepare("UPDATE agent_requests SET status='queued' WHERE requestId=?").run(f.id);
    assert.equal(f.store.withdrawAgentRequest(f.id, 200), 'withdrawn');
  }
  assert.match(f.notes()[0]!.content, /没办成/);
});

test('普通主聊天请求不触发交接通知', t => {
  const f = fixture(t);
  f.store.prepare('DELETE FROM task_handoffs WHERE requestId=?').run(f.id);
  f.reply('普通回复');
  assert.equal(f.notes().length, 0);
});
