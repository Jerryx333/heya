// 换家评审（DeepSeek）提的几处问题：每条一个用例，场景取自评审的复现命令。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';
import { lockedPrompt } from '../src/agent/task-lock.ts';
import { configurePersonal } from '../src/agent/personal.ts';
import { taskPrompt } from '../src/agent/task-paragraphs.ts';
import { hostPrompt } from '../src/computers/handoff-prompt.ts';
import { registerRoster } from '../src/team/context.ts';
import { verifiedPromptAllow } from '../src/team/prompt-seats.ts';
import baseline from '../scripts/prompt-baseline.json' with { type: 'json' };

const temp = (t: { after: (fn: () => void) => void }, prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('旧格式任务的原话里碰巧有规矩分隔行，App 不截断', t => {
  const home = temp(t, 'heya-old-divider-');
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const body = '第一段\n\n—— 做事规矩 ——\n第二段';
  const content = '[heya 任务 #1] 这是用户在 Heya 里直接开的任务，下面是原话；最终回复原样给用户看。\n\n' + body;
  const task = store.createAgentTask({ title: '旧任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => content, 1000);
  assert.deepEqual(taskTimeline(store, task.id).map(entry => entry.text), [body]);
});

test('不派单的锁定任务即使带空名单也只说一次自己做', () => {
  const text = lockedPrompt(7, '老板原话', { makers: ['deepseek'] } as never, [], undefined, false, [], false, { write: null, review: null, draft: null });
  assert.doesNotMatch(text, /这一单可以派给/);
  assert.match(text, /这一单不派单，自己做。/);
});

test('老板亲开的名单写「开任务时选的派单」，空栏不写死自己做；开场统一称 Heya', t => {
  const home = temp(t, 'heya-owner-list-');
  process.env.HEYA_HOME = home;
  configurePersonal({ callName: '老板', personal: home }, home);
  t.after(() => configurePersonal({}, home));
  const owner = taskPrompt(1, '做一件事', { write: 'agent-a', review: null, draft: null }, undefined, false, true);
  const line = owner.split('\n').find(l => l.startsWith('开任务时老板选的派单'));
  assert.equal(line, '开任务时老板选的派单：写代码 agent-a；评审 没选，已登记未停用的座位都能点名派；起草 不用。');
  assert.doesNotMatch(owner, /这一单可以派给|本机无可派座位/);
  assert.match(owner, /统称 Heya，不说主会话、分身。/);
  const dispatched = taskPrompt(2, '做一件事', { write: null, review: null, draft: null }, undefined, false, false, [], true, 1);
  assert.match(dispatched, /这一单可以派给：写代码 本机无可派座位，自己做/);
});

test('评审、起草栏不比 heya task pick 多要能力：没声明 shell 的评审座位照样留在名单里', t => {
  const home = temp(t, 'heya-review-seat-');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const previous = process.env.HEYA_AIW_BIN;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = previous; });
  mkdirSync(join(home, 'bin'));
  const bin = join(home, 'bin', 'aiw');
  writeFileSync(bin, '');
  process.env.HEYA_AIW_BIN = bin;
  const local = join(home, 'local.json');
  writeFileSync(join(home, 'seats.json'), JSON.stringify({ seats: { writer: { kind: 'cli', adapter: 'codex' }, reviewer: { kind: 'agent_use', workspace: true, capabilities: ['image'] } }, fallback: {} }));
  writeFileSync(local, '{}');
  registerRoster(store, { aiwConfig: local });
  assert.deepEqual(verifiedPromptAllow(store, { write: 'writer', review: 'reviewer', draft: 'reviewer' }), { write: 'writer', review: 'reviewer', draft: 'reviewer' });
});

test('跨机交接：旧格式删掉发起端的规格行；发起端没给名单时不写名单行', t => {
  const home = temp(t, 'heya-host-prompt-');
  const repo = join(home, 'repo');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'spec.md'), 'x');
  mkdirSync(join(repo, '.git'));
  const legacy = '[heya 任务 #1] 这是 heya（老板的个人助手）的主会话派给你的后台任务。\n旧规矩\n\n做这件事\n\n这个仓库的规格在 `/origin/repo/docs/spec.md`：动手前先读；改了架构或约定，同步更新它；派 aiw 时把这个路径写进说明。';
  const out = hostPrompt({ task: 1, prompt: legacy, heyaBin: '/old/bin/heya', repoSync: '/old/bin/repo-sync' } as never, 'mac-a', join(home, 'inbox'), Date.now(), undefined, repo, false);
  const specs = out.split('\n').filter(l => l.startsWith('这个仓库的规格在'));
  assert.equal(specs.length, 1);
  assert.match(specs[0]!, new RegExp(repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(out, /这一单可以派给|本机无可派座位/);
});

test('提示词基线调高后一并提交，也比不过主线分叉点', t => {
  const root = temp(t, 'heya-prompt-raise-');
  mkdirSync(join(root, 'scripts'));
  const path = join(root, 'scripts/prompt-baseline.json');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: root, stdio: 'pipe' });
  writeFileSync(path, JSON.stringify(baseline));
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFileSync(path, JSON.stringify({ ...baseline, owner: 5000 }));
  git('commit', '-qam', 'raise');
  const run = spawnSync(process.execPath, ['scripts/prompt-limit.ts', '--root', root], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /owner 基线不得调高/);
});
