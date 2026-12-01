import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { policyField } from '../src/computers/handoff.ts';
import { Store } from '../src/store/index.ts';

test('t9: the actual hook preserves triage GitHub approval and guards outside repositories', async t => {
  const home = mkdtempSync('/tmp/heya-tg-');
  const path = process.env.PATH;
  process.env.PATH = `${home}:${path}`;
  t.after(() => { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; });
  writeFileSync(join(home, 'gh'), `#!/bin/sh
case "$*" in
  "api --hostname github.com user") echo '{"login":"Owner"}' ;;
  "api --hostname github.com repos/Owner/repo") echo '{"private":true,"fork":false,"owner":{"login":"Owner","type":"User"},"full_name":"Owner/repo","default_branch":"main"}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(home, 'git'), `#!/bin/sh
case "$*" in
  "symbolic-ref --short HEAD") echo topic ;;
  "remote get-url --push --all origin") echo 'https://github.com/Owner/repo.git' ;;
  "remote get-url --push --all work") echo 'https://gitlab.example/work/repo.git' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const store = new Store(join(home, 'heya.db'));
  const guard = buildGuard({}, [], 60_000);
  const server = new AgentHookServer({ store, ownerUserId: 'owner', guard, now: Date.now, log: () => {}, pollMs: 10, destination: () => 'owner' });
  writeGuard(home, guard);
  const listener = await listenHookSocket(home, () => {}, server.handle);
  t.after(async () => { await listener.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = () => store.createAgentTask({ title: 'Task', kind: 'claude', cwd: home, model: null, effort: null, outlet: 'owner' }, () => 'test').id;
  const triage = task(), ordinary = task(), outsideTask = task(), pushTask = task(), companyTask = task(), defaultPushTask = task(), now = Date.now();
  store.triageReceive([{ key: 'pr:owner/repo#7', source: 'github', kind: 'pr', repo: 'Owner/repo', url: 'https://github.com/Owner/repo/pull/7',
    title: 'PR', author: 'someone', authorIsBot: false, body: '', repoPrivate: true, repoFork: false, repoOwner: 'Owner', occurredAt: now }], 'search', { since: now }, now);
  const [e] = store.triageRecent(1);
  store.triageAdvance(e.id, 'received', { state: 'done', outcome: { kind: 'task', taskId: triage, role: 'review' } }, now);
  const runHook = (logical: string, flags: string[], command = 'gh pr merge 7 -R Owner/repo') => {
    const token = generateAgentToken();
    const session = store.createAgentSession({ logical, kind: 'claude', agentName: logical.replace(':', '-'), cwd: home, tokenHash: hashAgentToken(token) });
    store.updateAgentSessionIds(session.id, { sessionId: logical });
    const child = spawn(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), ['PreToolUse', '1', '2000', ...flags], {
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HEYA_HOME: home, HOME: home, HEYA_AGENT_TOKEN: token },
    });
    child.stdin.end(JSON.stringify({ session_id: logical, hook_event_name: 'PreToolUse', tool_name: 'Bash',
      tool_use_id: 'merge', tool_input: { command } }));
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    return new Promise<string>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', code => {
        assert.equal((stdout + stderr).includes(token), false);
        assert.equal(code, 0);
        resolve(stdout);
      });
    });
  };
  const cards = () => store.prepare("SELECT id FROM approvals WHERE status='pending'").all();
  for (const logical of [`task:${ordinary}`, 'main']) {
    let done = false;
    const call = runHook(logical, []).finally(() => { done = true; });
    for (let i = 0; i < 100 && !done; i++) {
      const [unexpected] = cards();
      if (unexpected) { store.decideApproval(String(unexpected.id), 'reject', 'owner', 'owner', Date.now()); break; }
      await delay(10);
    }
    assert.equal(await call, '', logical);
  }
  const guarded = runHook(`task:${triage}`, ['--triage']);
  for (let i = 0; i < 100 && !cards().length; i++) await delay(10);
  assert.equal(cards().length, 1);
  store.decideApproval(String(cards()[0].id), 'reject', 'owner', 'owner', Date.now());
  assert.match(await guarded, /"permissionDecision":"deny"/);
  assert.equal(await runHook(`task:${pushTask}`, [], 'git push origin HEAD'), '');
  assert.equal(cards().length, 0);
  for (const [id, command] of [[outsideTask, 'gh pr merge 7 -R Other/repo'], [companyTask, 'git push work HEAD'],
    [defaultPushTask, 'git push origin HEAD:main']] as const) {
    const outside = runHook(`task:${id}`, [], command);
    for (let i = 0; i < 100 && !cards().length; i++) await delay(10);
    assert.equal(cards().length, 1);
    store.decideApproval(String(cards()[0].id), 'reject', 'owner', 'owner', Date.now());
    assert.match(await outside, /"permissionDecision":"deny"/);
  }
  assert.equal(policyField(() => guard, store, ordinary).policy?.rules.some(rule => rule.id === 'github-write'), false);
  assert.equal(policyField(() => guard, store, triage).policy?.rules.some(rule => rule.id === 'github-write' && rule.triageTask), true);
  t.diagnostic('gh pr merge 审批卡：自有私库在分流任务仍需审批，普通会话的其他仓库也需审批');
});
