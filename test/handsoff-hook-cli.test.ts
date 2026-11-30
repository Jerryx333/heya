import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';
import { setHandsoff } from '../src/agent/handsoff-flag.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';

function fixture(t: TestContext, on: boolean) {
  const home = mkdtempSync('/tmp/heya-handsoff-cli-'), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  setHandsoff(home, on); writeGuard(home, buildGuard({}, [], 1000));
  const task = store.createAgentTask({ title: 'T', kind: 'claude', cwd: home, model: 'opus', effort: null, outlet: 'owner' }, () => '说明');
  const token = 'e'.repeat(64);
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'session' });
  const hook = (extra: Record<string, unknown> = {}) => new Promise<string>((resolve, reject) => {
    const child = spawn(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), ['PreToolUse'], {
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, HEYA_HOME: home, HEYA_AGENT_TOKEN: token, HEYA_NODE: process.execPath, HEYA_TEST_PRETOOL_RESTART_MS: '0' },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; }); child.on('error', reject);
    child.stdin.end(JSON.stringify({ session_id: 'session', tool_use_id: 'edit', tool_name: 'Edit', tool_input: { file_path: '/repo/src/code.ts' }, ...extra }));
    child.on('close', code => { assert.equal(code, 0, stderr); assert.ok(!stdout.includes(token) && !stderr.includes(token)); resolve(stdout); });
  });
  return { home, hook };
}

test('真实 hook：老任务在打开开关且无 daemon 时仍走原放行路径', async t => {
  const f = fixture(t, false); setHandsoff(f.home, true);
  assert.equal(await f.hook(), '');
});

test('真实 hook：新任务 daemon 不可达放行并记录 error，豁免和关开关仍放行', async t => {
  const f = fixture(t, true);
  assert.equal(await f.hook(), '', 'daemon 不可达时放行');
  assert.match(readFileSync(join(f.home, 'agent', 'handsoff.log'), 'utf8'), /error/);
  assert.equal(await f.hook({ agent_id: 'executor' }), '');
  assert.equal(readFileSync(join(f.home, 'agent', 'handsoff.log'), 'utf8').trim().split('\n').length, 2, '子代理也问守卫，离线同样记 error');
  assert.equal(await f.hook({ tool_input: { file_path: '/repo/docs/brief.md' } }), '');
  setHandsoff(f.home, false);
  assert.equal(await f.hook(), '');
});

test('真实 hook：开关打开且无 daemon 时版本管理和文件修改均放行', async t => {
  const f = fixture(t, true);
  for (const command of ['git commit -m 完成', 'git merge topic', 'git pull', 'git checkout topic', 'git commit -m 完成 && python3 check.py'])
    assert.equal(await f.hook({ tool_name: 'Bash', tool_input: { command } }), '', command);
  const merge = await f.hook({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 12' } });
  assert.equal(JSON.parse(merge).hookSpecificOutput.permissionDecision, 'deny', '新增仓库规则离线拒绝');
  for (const command of ['git apply fix.patch', 'git rm src/a.ts', 'git restore src/a.ts', 'git checkout HEAD -- src/a.ts', 'git commit -m 完成 && git rm src/a.ts'])
    assert.equal(await f.hook({ tool_name: 'Bash', tool_input: { command } }), '', command);
});

test('第二轮 6：无 daemon 仍拒绝两个开关的命令和标记写入，包括开关关闭时', async t => {
  for (const on of [true, false]) {
    const f = fixture(t, on);
    for (const name of ['handsoff', 'privacy-mask']) for (const command of [
      `env -u HEYA_AGENT_TOKEN heya ${name} off`, `heya ${name} on`,
      `rm ${f.home}/agent/${name}-on`, `echo x > ${f.home}/agent/${name}-on`,
    ]) assert.equal(JSON.parse(await f.hook({ tool_name: 'Bash', tool_input: { command } })).hookSpecificOutput.permissionDecision, 'deny');
  }
});

test('路径保护：无 daemon 仍拒绝标记目标及祖先目录删除并记录', async t => {
  const f = fixture(t, false);
  for (const extra of [
    { tool_name: 'Bash', tool_input: { command: 'unlink "$HEYA_HOME/agent/privacy-mask-on"' } },
    { tool_name: 'Bash', tool_input: { command: `rm -rf "${f.home}/agent"` } },
    { tool_name: 'Write', tool_input: { file_path: '$HEYA_HOME/agent/handsoff-on', content: 'on' } },
    { tool_name: 'Edit', tool_input: { file_path: '~/.heya/agent/privacy-mask-on', new_string: 'on' } },
  ]) assert.equal(JSON.parse(await f.hook(extra)).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(readFileSync(join(f.home, 'agent', 'handsoff.log'), 'utf8').trim().split('\n').filter(line => JSON.parse(line).reason === 'protected').length, 4);
});
