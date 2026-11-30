import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRIVATE, SENSITIVE } from '../src/computers/borrow.ts';
import { environmentRules, environmentNeeds, deliveryTarget, unmetEnvironment, needsWorktree, gitPreflight } from '../src/team/work-preflight.ts';
import { pickWork, pickArgs } from '../src/team/pick-work.ts';
import type { ModelSeat, Roster } from '../src/team/types.ts';

test('git 工作区按元数据判定，agent_use 不带参数，非仓库和无 HEAD 均 unmet', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-worktree-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const needs = scan('执行 git commit');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home, stdio: 'pipe', timeout: 3000 });
  const check = (cwd = home, requirements = needs) => gitPreflight(requirements, cwd, false);
  const wants = (cwd = home, seatRow: Record<string, unknown> = row, requirements = needs) => needsWorktree(requirements, false, seatRow, check(cwd, requirements));
  for (const initialized of [false, true]) {
    if (initialized) git('init', '-q');
    const state = check(); assert.equal(state?.available, false); assert.equal(wants(), false);
    assert.equal(unmetEnvironment(needs, model('runner'), { ...row, capabilities: ['git'] }, { cwd: home, readonly: false, noNet: false, git: state }).length, 1);
  }
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'seed');
  assert.equal(wants(), true);
  assert.equal(wants(home, { kind: 'agent_use', workspace: true, capabilities: ['git'] }), false);
  assert.equal(gitPreflight(needs, home, true), undefined); assert.equal(gitPreflight([], home, false), undefined);
  for (const text of ['在当前分支上提交', '在分支 fix/example 上提交', '在 feature/example 分支上执行 git commit', '提交到 main', '提交到 fix/example', 'main 上直接提交', 'git commit on branch fix/example']) {
    const pinned = scan(text); assert.equal(pinned.find(n => n.kind === 'git')?.keepBranch, true, text);
    assert.equal(wants(home, row, pinned), false, text); assert.match(check(home, pinned)!.reason!, /指定提交分支/, text);
  }
  for (const text of ['不要在当前分支上提交；执行 git commit', '参考之前在 main 分支的失败；执行 git commit', '在 src/main.ts 修排序并 git commit']) {
    assert.equal(scan(text).find(n => n.kind === 'git')?.keepBranch, undefined, text);
  }
  writeFileSync(join(home, 'new.txt'), '未跟踪');
  assert.equal(wants(), false); assert.match(check()!.reason!, /未提交改动/);
  git('add', 'new.txt'); assert.equal(wants(), false);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'file');
  writeFileSync(join(home, 'new.txt'), '修改'); assert.equal(wants(), false);
  git('checkout', '--', 'new.txt');
  const existing = join(home, 'arbitrary-tree');
  git('worktree', 'add', '--detach', existing, 'HEAD');
  mkdirSync(join(existing, 'src')); symlinkSync(join(existing, 'src'), join(home, 'linked'));
  for (const dir of [existing, join(existing, 'src'), join(home, 'linked')]) {
    assert.equal(check(dir)?.linked, true); assert.equal(wants(dir), false);
  }
  // A path shaped like aiw's directory is still an ordinary repository.
  const fake = join(home, 'aiw/state/worktrees/not-linked'); mkdirSync(fake, { recursive: true });
  execFileSync('git', ['init', '-q', fake], { stdio: 'pipe', timeout: 3000 });
  execFileSync('git', ['-C', fake, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'seed'], { stdio: 'pipe', timeout: 3000 });
  assert.equal(wants(fake), true);
});

test('Git 超时或执行失败按不可用处理，不阻塞 pick', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-git-timeout-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const previous = process.env.PATH;
  t.after(() => { if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous; });
  process.env.PATH = home;
  const needs = scan('git commit');
  assert.equal(gitPreflight(needs, home, false)?.available, false);
  writeFileSync(join(home, 'git'), '#!/bin/sh\ntrap "" TERM\nwhile :; do :; done\n', { mode: 0o755 });
  const start = performance.now();
  assert.equal(gitPreflight(needs, home, false)?.available, false);
  assert.ok(performance.now() - start < 1500, '超时上限含调度余量');
});

const model = (seat: string): ModelSeat => ({ seat, label: seat, source: 'local', maker: 'openai', canWrite: true, cost: 'subscription', state: 'idle', paused: false });
const row = { kind: 'cli', adapter: 'codex' };
const scan = (acceptance: string) => environmentNeeds({ doing: '修改排序', context: 'src/sort.ts', acceptance });
const examples: Record<string, [string, string]> = {
  network: ['实际联网运行脚本', '无需实际联网运行脚本'],
  screenshot: ['提供截图证据', '不要提供截图证据'],
  browser: ['使用浏览器自动化验收', '不要使用浏览器自动化验收'],
  ios: ['xcodebuild test 通过', '不运行 xcodebuild test'],
  build: ['go build ./... 通过', '不运行 go build ./...'],
  git: ['git commit 提交', '不要运行 git commit'],
  socket: ['运行本地 socket 测试', '无需运行本地 socket 测试'],
  directory: ['写到 ~/Downloads/result.md', '不要写到 ~/Downloads/result.md'],
};
for (const rule of environmentRules) test(`预检规则表：${rule.kind} 肯定和否定`, () => {
  const [yes, no] = examples[rule.kind]!;
  assert.ok(scan(yes).some(need => need.kind === rule.kind));
  assert.ok(!scan(no).some(need => need.kind === rule.kind));
  const needs = scan(yes);
  assert.ok(unmetEnvironment(needs, model('runner'), row, { cwd: '/workspace', home: '/Users/example', heyaHome: '/Users/example/state', readonly: false, noNet: true }).some(need => need.kind === rule.kind));
  assert.deepEqual(unmetEnvironment(needs, model('runner'), { ...row, capabilities: [rule.kind === 'directory' ? 'outside' : rule.kind] }, { cwd: '/workspace', home: '/Users/example', heyaHome: '/Users/example/state', readonly: false, noNet: false }), []);
});
test('不把源码、否定或旧失败当环境要求', () => {
  assert.deepEqual(scan('修改 src/socket.ts 和 screenshot() 的排序；查看 apps/ios/Foo.swift；所有离线测试通过'), []);
  assert.deepEqual(scan('上次实际联网运行失败；若有验证码才使用浏览器自动化；无需保存到 ~/Downloads/'), []);
  assert.deepEqual(scan('不需要联网；不使用浏览器；不截图；不要 git 提交；不做本地构建'), []);
  assert.deepEqual(environmentNeeds({ doing: '排序', context: '读 /Users/example/Downloads/source.md', acceptance: '边界正确' }), []);
});
test('明确交付路径、shell 引号、scratch 与工作区边界', () => {
  const needs = scan('截图证据存到 ~/Downloads/证据/index.html；写到 "/outside/with spaces/"；保存到 $AIW_SCRATCH/result.md');
  assert.deepEqual(needs.filter(need => need.target).map(need => need.target), ['~/Downloads/证据', '/outside/with spaces/', '$AIW_SCRATCH']);
  const options = { cwd: '/workspace', home: '/Users/example', heyaHome: '/Users/example/state', readonly: false, noNet: false };
  assert.equal(deliveryTarget(needs, options.cwd, options.home), '/Users/example/Downloads/证据');
  assert.deepEqual(unmetEnvironment(needs, model('runner'), row, { ...options, deliver: '/Users/example/Downloads/证据' }).map(n => n.kind), ['screenshot', 'directory']);
  assert.equal(deliveryTarget(scan('写到 /workspace/result.md'), '/workspace', '/Users/example', '/Users/example/state'), undefined);
  assert.equal(deliveryTarget(scan('写到 /workspace-other/result.md'), '/workspace', '/Users/example', '/Users/example/state'), undefined);
  assert.equal(unmetEnvironment(scan('保存到 $AIW_SCRATCH/a.md'), model('runner'), { ...row, require_no_tools: true }, options).length, 1);
  assert.deepEqual(scan('保存到 $AIW_SCRATCH/../../outside/result.md'), []);
});
test('--no-net 覆盖显式联网能力，参数不可重复', () => {
  assert.deepEqual(pickArgs(['--order', '1', '--no-net']), { action: 'pick', order: 1, noNet: true });
  assert.equal(pickArgs(['--no-net', '--no-net']), undefined);
  assert.equal(unmetEnvironment(scan('需要联网'), model('runner'), { ...row, capabilities: ['network'] }, { cwd: '/workspace', home: '/Users/example', heyaHome: '/Users/example/state', readonly: false, noNet: true }).length, 1);
});
test('先按原过滤和历史划范围，再稳定优先全部满足者（含第四位）', () => {
  const roster: Roster = { models: ['a', 'b', 'c', 'd'].map(model), sources: [] };
  const input = { roster, lane: 'write' as const, order: ['a', 'b', 'c', 'd'], need: ['write'], review: false, crossVendor: false, capable: () => true };
  assert.deepEqual(pickWork(input).candidates.map(c => c.seat), ['a', 'b', 'c']);
  assert.deepEqual(pickWork({ ...input, environmentUnmet: seat => seat.seat === 'd' ? [] : ['截图'] }).candidates.map(c => c.seat), ['d', 'a', 'b']);
  assert.deepEqual(pickWork({ ...input, environmentUnmet: () => ['截图'] }).candidates, pickWork(input).candidates);
  assert.deepEqual(pickWork({ ...input, previous: { seat: 'b', failures: 2 }, environmentUnmet: seat => seat.seat === 'a' ? [] : ['截图'] }).candidates.map(c => c.seat), ['c', 'd']);
  assert.deepEqual(pickWork({ ...input, health: new Map([['d', '熔断']]), environmentUnmet: seat => seat.seat === 'd' ? [] : ['截图'] }).candidates.map(c => c.seat), ['a', 'b', 'c']);
});
test('五张真实失败工作单回放：分别识别对应失败环境，不借用失败原因做输入', () => {
  const fixtures = JSON.parse(readFileSync(new URL('./fixtures/work-preflight-orders.json', import.meta.url), 'utf8'));
  const expected = new Map([[67, 'network'], [80, 'ios'], [93, 'build'], [95, 'ios'], [96, 'screenshot']]);
  assert.equal(fixtures.length, 5);
  let correct = 0;
  for (const fixture of fixtures) {
    const needs = environmentNeeds(fixture);
    const unmet = unmetEnvironment(needs, model('runner'), row, { cwd: '/workspace/project', home: '/Users/example', heyaHome: '/Users/example/state', readonly: false, noNet: fixture.noNet });
    assert.ok(unmet.some(need => need.kind === expected.get(fixture.runId)), `运行 ${fixture.runId}: ${JSON.stringify(unmet)}`);
    correct++;
  }
  assert.ok(correct >= 4);
});

test('A：拒绝私密、自动执行、home 和 home 外目标，拒绝项不被 outside 能力抵消', () => {
  const home = '/Users/example', options = { cwd: `${home}/project`, home, heyaHome: `${home}/state`, readonly: false, noNet: false };
  for (const target of [home, '/dev/null', '/tmp/result.md', `${home}-other/report.log`, `${home}/state/report.md`,
    ...[...PRIVATE, ...SENSITIVE, 'Library/LaunchAgents', '.config/autostart', '.local/bin', '.bashrc', '.zshrc', '.profile', '.config/fish/config.fish']
      .map(path => `${home}/${path}/`)]) {
    const needs = scan(`把成果写到 "${target}"`);
    assert.equal(needs.length, 1, target);
    assert.equal(deliveryTarget(needs, options.cwd, home, options.heyaHome), undefined, target);
    assert.equal(unmetEnvironment(needs, model('runner'), { ...row, capabilities: ['outside'] }, options).length, 1, target);
  }
  // Check the original filename as well as its inferred delivery directory.
  for (const target of ['~/.docker/config.json', '~/.ssh/', '~/.heya/x.md', '~/.zshrc', '~/Library/LaunchAgents/a.plist']) {
    assert.equal(deliveryTarget(scan(`写到 ${target}`), options.cwd, home, options.heyaHome), undefined, target);
    assert.equal(unmetEnvironment(scan(`写到 ${target}`), model('runner'), row, options).length, 1, target);
  }
  const needs = scan('写到 ~/.ssh/；写到 ~/Downloads/report.log');
  assert.equal(deliveryTarget(needs, options.cwd, home, options.heyaHome), `${home}/Downloads`);
  assert.equal(deliveryTarget(scan('写到 ~/Downloads/.ssh-not-private/'), options.cwd, home, options.heyaHome), `${home}/Downloads/.ssh-not-private`);
});
test('A：已有祖先的符号链接、HEYA_HOME 别名和坏链接均不可用来交付', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-deliver-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const dir of ['Downloads', '.ssh', 'state']) mkdirSync(join(home, dir));
  symlinkSync(join(home, '.ssh'), join(home, 'Downloads/secret'));
  symlinkSync(join(home, 'state'), join(home, 'Downloads/state'));
  symlinkSync('/dev', join(home, 'Downloads/device'));
  symlinkSync(join(home, 'absent'), join(home, 'Downloads/dangling'));
  symlinkSync('loop', join(home, 'Downloads/loop'));
  symlinkSync(join(home, 'Downloads'), join(home, '.aws'));
  assert.equal(deliveryTarget(scan(`写到 ${home}/.aws/new/report.log`), join(home, 'project'), home, join(home, 'state')), undefined);
  for (const name of ['secret', 'state', 'device', 'dangling', 'loop']) {
    const needs = scan(`写到 ${home}/Downloads/${name}/new/report.log`);
    assert.equal(deliveryTarget(needs, join(home, 'project'), home, join(home, 'state')), undefined, name);
  }
  assert.equal(deliveryTarget(scan(`写到 ${home}/Downloads/new/report.log`), join(home, 'project'), home, join(home, 'state')), join(home, 'Downloads/new'));
});
test('B：任何含点末段取父目录，明确尾斜线目录保留', () => {
  for (const filename of ['report.log', 'archive.tar.zst', 'data.unknown', '.hidden']) {
    assert.equal(scan(`写到 /Users/example/Downloads/x/${filename}`)[0]!.target, '/Users/example/Downloads/x');
  }
  assert.equal(scan('写到 /Users/example/Downloads/v1.2/')[0]!.target, '/Users/example/Downloads/v1.2/');
});
test('C：不需、无需、不用、不必、不要求、禁止及同句后续肯定动作', () => {
  for (const word of ['不需', '无需', '不用', '不必', '不要求', '禁止']) {
    assert.deepEqual(scan(`这单${word}联网；${word}运行 git commit；${word}写到 ~/Downloads/`), [], word);
  }
  assert.deepEqual(scan('不需联网，但需要联网').map(need => need.kind), ['network']);
});
test('D：git 只认提交动作，引用 hash 和 git log 不算动作', () => {
  for (const text of ['参考 git commit abc123 引入的改动修一下文案', '见 git commit abc123',
    '参考此前的 git commit: abc123 的改动', '见 `git commit abc123`',
    'git commit abc123 引入的排序需要修复', '参考提交号 abc123', 'HEAD a61e847e（合并提交）', 'git log 有提交']) assert.deepEqual(scan(text), [], text);
  for (const text of ['执行 git commit', 'git commit -m "修复"', '改完并提交', '提交到 main', '推送',
    '参考 git commit abc123，然后执行 git commit']) assert.ok(scan(text).some(need => need.kind === 'git'), text);
});
test('G：环境换人追加理由，保留两次失败理由并写明原候选缺项', () => {
  const input = { roster: { models: ['a', 'b', 'c'].map(model), sources: [] }, lane: 'write' as const,
    order: ['a', 'b', 'c'], need: ['write'], review: false, crossVendor: false, capable: () => true,
    environmentUnmet: (seat: ModelSeat) => seat.seat === 'c' ? [] : ['截图', '本地 socket'] };
  const swapped = pickWork({ ...input, previous: { seat: 'a', failures: 2 } });
  assert.equal(swapped.candidates[0]!.seat, 'c');
  assert.match(swapped.message, /同一条验收两次不过/);
  assert.match(swapped.candidates[0]!.reason, /b 缺少验收环境：截图、本地 socket/);
  const continued = pickWork({ ...input, previous: { seat: 'a', failures: 1 } });
  assert.equal(continued.continued, false);
  assert.match(continued.message, /a 缺少验收环境：截图、本地 socket/);
});
