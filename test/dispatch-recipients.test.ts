import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { setTaskLock } from '../src/store/task-locks.ts';
import { registerRoster } from '../src/team/context.ts';
import type { SeatTable } from '../src/config/index.ts';
import { setTimeout as delay } from 'node:timers/promises';

function fixture(t: TestContext, extraGuard = false) {
  const home = mkdtempSync(join(tmpdir(), 'heya-recipients-')), store = new Store(join(home, 'test.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const seats: SeatTable = {
    alpha: { adapter: 'codex', label: 'A', model: 'gpt-test', maker: 'openai', private: true, cost: 'paid', canLead: true, canMain: true },
    beta: { adapter: 'claude', label: 'B', model: 'claude-test', maker: 'anthropic', private: false, cost: 'free', canLead: true, canMain: false },
  };
  const aiwConfig = join(home, 'local.json'), aiwPublicConfig = join(home, 'public.json'), prompt = join(home, 'prompt');
  writeFileSync(aiwPublicConfig, JSON.stringify({ seats: { alpha: {}, beta: {} }, fallback: { alpha: ['beta'] } }));
  writeFileSync(aiwConfig, '{}'); writeFileSync(prompt, '只读检查公共示例代码。');
  const roles = { write: ['alpha'], review: ['beta'], draft: [] }, disabled = new Set<string>();
  registerRoster(store, { seats, seatRoles: roles, aiwConfig });
  const task = store.createAgentTask({ title: '检查', kind: 'codex', cwd: home, model: null, effort: null, outlet: 'app', ownerText: '检查', allow: JSON.stringify({ write: 'alpha', review: 'beta', draft: null }) }, () => '检查');
  const token = 'a'.repeat(64), session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: home, agentName: 'fake', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'fake-id' });
  const server = new AgentHookServer({ store, seats, seatRoles: roles, aiwConfig, aiwPublicConfig, disabledSeats: () => disabled,
    ownerUserId: 'owner', guard: buildGuard({}, extraGuard ? [{ label: '测试审批', tool: '^Bash$', input: 'aiw' }] : [], 1000, { seats: true }), now: () => 1000, pollMs: 1, log() {}, destination: () => 'owner' });
  let seq = 0;
  const run = (flags = '', prefix = '', mode = '--ro') => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'fake-id', tool_name: 'Bash',
    tool_use_id: `call-${++seq}`, cwd: home, tool_input: { command: `aiw ${prefix} alpha ${home} 30 ${prompt} ${mode} ${flags}` } } }, new AbortController().signal);
  return { store, task, run, disabled, prompt, aiwConfig, home };
}
test('实际默认和显式备用均查暂停与隐私，no-fallback 只查首项', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).decision, 'allow');
  f.disabled.add('beta');
  const paused = await f.run();
  assert.equal(paused.decision, 'deny');
  assert.match(String(paused.reason), /alpha 的备用.*--no-fallback.*不授权改参数重试/);
  assert.equal((await f.run('--chain alpha,beta')).decision, 'deny');
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
  f.disabled.clear(); writeFileSync(f.prompt, 'API_KEY=ghp_' + 'A'.repeat(36));
  assert.equal((await f.run()).decision, 'deny');
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
});
test('显式链不能替换点名首项，前置参数不能逃过锁定和准入', async t => {
  const f = fixture(t);
  assert.equal((await f.run('--chain beta --no-fallback')).decision, 'deny');
  setTaskLock(f.store.db, f.task.id, { makers: ['openai'] }, 1000);
  assert.equal((await f.run('--chain beta --no-fallback --no-findings', '--ro')).decision, 'deny');
  assert.equal((await f.run('--no-fallback --no-findings', '--ro')).decision, 'allow');
});
test('写单也保留远端可能执行的只读备用，环境变化不能漏检', async t => {
  const f = fixture(t);
  writeFileSync(f.aiwConfig, JSON.stringify({ seats: { beta: { ro_only: true } } }));
  f.disabled.add('beta');
  assert.equal((await f.run('', '', '')).decision, 'deny');
  assert.equal((await f.run('--no-fallback', '', '')).decision, 'allow');
});
test('备用配置缺失不能猜测放行，查询不要求配置', async t => {
  const f = fixture(t);
  writeFileSync(f.aiwConfig, '{invalid');
  assert.equal((await f.run()).decision, 'deny');
});
test('审批前干净的内容、接收者配置或暂停状态变化都重新拦下', async t => {
  for (const change of ['prompt', 'config', 'pause']) {
    const f = fixture(t, true), pending = f.run();
    let approval: { id: string } | undefined;
    for (let n = 0; n < 30 && !approval; n++) {
      approval = f.store.db.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
      if (!approval) await delay(1);
    }
    assert.ok(approval);
    if (change === 'prompt') writeFileSync(f.prompt, 'API_KEY=ghp_' + 'A'.repeat(36));
    if (change === 'config') writeFileSync(f.aiwConfig, JSON.stringify({ fallback: { alpha: [] } }));
    if (change === 'pause') f.disabled.add('beta');
    assert.ok(f.store.decideApproval(approval.id, 'approve', 'owner', 'owner', 1000));
    const result = await pending;
    assert.equal(result.decision, 'deny', change); assert.equal(result.result, 'dispatch-changed', change);
  }
});
