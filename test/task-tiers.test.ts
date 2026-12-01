import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store/index.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { taskTier, type TaskTier } from '../src/store/task-tiers.ts';
import { taskDetail, taskPresentation } from '../src/channels/app/tasks.ts';
import { highRiskTaskPath } from '../src/agent/task-risk-paths.ts';

const exec = promisify(execFile);
const cli = new URL('../src/cli.ts', import.meta.url).pathname;

test('tier 命令只报自己的任务，重报写入最新档位、理由和时间，App 只带档位', async t => {
  const home = mkdtempSync('/tmp/heya-tier-'), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = store.createAgentTask({ title: '改文案', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '说明', 100);
  const token = 'd'.repeat(64), main = 'a'.repeat(64);
  for (const [logical, value] of [[`task:${task.id}`, token], ['main', main]] as const) {
    store.createAgentSession({ logical, cwd: home, kind: 'claude', agentName: logical.replace(':', '-'), tokenHash: hashAgentToken(value) }, 100);
  }
  let at = 200;
  const hook = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 1000), now: () => at, log() {}, destination: () => 'app' });
  const socket = await listenHookSocket(home, () => {}, (request, signal) => hook.handle(request, signal));
  t.after(() => socket.close());
  const repo = join(home, 'checkout'), cwd = join(repo, 'nested');
  mkdirSync(cwd, { recursive: true });
  await exec('git', ['init', repo]);
  await exec('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'baseline']);
  const head = (await exec('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim();
  const run = (args: string[], agentToken = token) => exec(process.execPath, [cli, 'task', ...args], { cwd, env: { ...process.env, HEYA_HOME: home, HEYA_AGENT_TOKEN: agentToken } });
  assert.equal(taskTier(store.db, task.id), undefined);
  assert.ok(!Object.hasOwn(taskPresentation(store, task), 'tier'));
  await assert.rejects(run(['tier', 'small', '改文案'], ''), /only available/);
  await assert.rejects(run(['tier', 'small', '改文案'], main), /只有任务会话/);
  await assert.rejects(run(['tier', 'tiny', '无效']), /档位须为/);
  await assert.rejects(run(['tier', 'small', '两\n行']), /理由须为/);
  for (const [tier, reason, expected] of [
    ['small', '改文案', /自测.*免计划、证据页、评审/],
    ['simple', '普通改动', /3–5 步[\s\S]*一次评审[\s\S]*证据网页/],
    ['complex', '涉及鉴权', /要你定[\s\S]*design-twice[\s\S]*不同厂商[\s\S]*确认，再合入上线[\s\S]*证据网页/],
  ] as [TaskTier, string, RegExp][]) {
    at++;
    const { stdout, stderr } = await run(['tier', tier, reason]);
    assert.match(stdout, expected);
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    const { git, ...reported } = taskTier(store.db, task.id)!;
    assert.deepEqual(reported, { tier, reason, updatedAt: at });
    if (tier === 'small') assert.deepEqual({ ...git }, { root: realpathSync(repo), head, baseline: {} });
    else assert.equal(git, undefined);
    assert.equal(taskPresentation(store, task).tier, tier);
    assert.equal((taskDetail(store, task.id) as { task: { tier?: TaskTier } }).task.tier, tier);
    assert.ok(!JSON.stringify(taskDetail(store, task.id)).includes(reason) || reason === task.title);
  }
});

test('rules 命令无需会话，按主题输出，未知主题列出索引', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-rules-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (topic: string) => exec(process.execPath, [cli, 'task', 'rules', topic], { env: { ...process.env, HEYA_HOME: home, HEYA_AGENT_TOKEN: '' } });
  for (const [topic, pattern] of Object.entries({
    history: /history trace/, web: /task web/, where: /heya where/, start: /task start/, schedule: /schedule add/,
    send: /task send/, handoff: /交给 Heya/, redesign: /4–5 套/, research: /Markdown/, creative: /直接用/, plan: /--check.*--evidence.*--unverified/,
  })) assert.match((await run(topic)).stdout, pattern);
  await assert.rejects(run('toString'), /可用主题 report owner-report locked-report authorize work locked-work decision dispatch history web where start schedule send handoff redesign research creative plan/);
});

test('高风险按路径词和 heya 模块匹配，普通路径不误伤', () => {
  for (const path of ['lib/auth/session.ts', 'lib/oauth2-client.ts', 'apps/KeychainAccess.swift', 'db/migrations/003.ts',
    'lib/delete-account.ts', 'src/agent/hook-server.ts', 'src/store/agent-tasks.ts', 'src/computers/move.ts', 'src/security/scan.ts',
    'src/team/pick.ts', 'src/agent/shadow-act.ts', 'src/agent/task-paragraphs.ts', 'app\\permissions\\view.ts', 'src/agent/tasks.ts', 'src/agent/router.ts', 'src/seats/aiw.ts',
    'src/app/pairing.ts', 'src/config/key.ts', 'src/relay/routes.ts', 'src/cloud/users.ts', 'src/agents/accounts.ts',
    'src/store/task-takeovers.ts', 'src/store/task-handsoff.ts', 'src/agent/habits-permits.ts', 'src/store/outbox.ts',
    'apps/ios/Core/Relay/RelayCrypto.swift', 'apps/ios/Core/Crypto/DeviceKey.swift', 'settings/refresh_tokens.json']) assert.equal(highRiskTaskPath(path, true), true, path);
  for (const path of ['docs/author.md', 'src/async-loader.ts', 'src/monkey.ts', 'src/synchronize.ts', 'src/dispatchable.ts',
    'src/deleterious.ts', 'src/store/task-memo.ts', 'test/ordinary.ts', 'misc/src/computers/move.ts', 'docs/dispatch-reliability.md',
    'docs/auth.ts', 'auth/README.md', 'apps/desktop/internal/ui/kit/tokens_gen.go', 'apps/design/tokens.json',
    'apps/ios/Core/L10n/Texts/DispatchActivityText.swift', 'lib/locales/Account.ts']) {
    assert.equal(highRiskTaskPath(path, true), false, path);
  }
});

test('非 heya 仓库只匹配通用风险词', () => {
  for (const path of ['src/cli.ts', 'src/store/index.ts', 'src/agent/tasks.ts']) assert.equal(highRiskTaskPath(path), false);
  for (const path of ['lib/takeovers.ts', 'lib/handsoff.ts', 'lib/permits.ts', 'lib/pair.ts', 'lib/pairing.ts',
    'lib/account.ts', 'lib/accounts.ts', 'lib/relay.ts', 'lib/crypto.ts']) assert.equal(highRiskTaskPath(path), true);
});
