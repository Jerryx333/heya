import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { mergeGuardMatch } from '../src/agent/shadow-act.ts';
import { taskDefaultPush } from '../src/agent/merge-guard.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { grantMerge, reserveMerge, mergeBinding } from '../src/merge/approval.ts';
import { repositoryId } from '../src/merge/identity.ts';
import { inspectMerge } from '../src/merge/local.ts';
import { Store } from '../src/store/index.ts';

test('任务只在提交合入时弹卡，许可一次性绑定提交、补丁和仓库', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-merge-guard-'));
  const cwd = join(home, 'work tree');
  mkdirSync(cwd);
  const tools = join(cwd, 'tools');
  mkdirSync(tools);
  const heya = join(tools, 'heya');
  writeFileSync(heya, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  symlinkSync(cwd, join(home, 'work-link'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' }).trim();
  const remote = join(home, 'remote.git');
  git('init', '-b', 'main');
  git('init', '--bare', '-b', 'trunk', remote);
  git('remote', 'add', 'origin', remote);
  git('commit', '--allow-empty', '-m', 'base');
  git('push', 'origin', 'main:trunk', 'main:main');
  git('switch', '-c', 'topic');
  writeFileSync(join(cwd, 'file'), 'approved\n');
  git('add', 'file');
  git('commit', '-m', 'approved');
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = store.createAgentTask({ title: '合入', cwd, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始');
  const token = generateAgentToken(), logical = `task:${task.id}`;
  const session = store.createAgentSession({ logical, kind: 'claude', cwd, agentName: 'fixture', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 's' });
  store.setAgentSessionStatus(session.id, 'active', Date.now());
  const server = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 60_000),
    mergeRepository: async () => repositoryId(realpathSync(remote)), homeChannelId: 'home', destination: () => 'app', now: Date.now, log: () => {} });
  let serial = 0;
  const bash = (command: string, start = cwd, shellPath?: string) => server.handle({ v: 1, op: 'pretool', token, payload: {
    session_id: 's', tool_name: 'Bash', cwd: start, shellPath, unjudged: true, tool_use_id: String(++serial), tool_input: { command },
  } }, AbortSignal.timeout(5000));
  const cards = () => store.list().filter(item => item.approvalId);
  for (const command of ['git push origin HEAD:trunk', 'git push origin HEAD:heads/trunk', 'git push origin +HEAD:refs/heads/trunk',
    'git push --repo=origin HEAD:trunk', `git -C "${cwd}" push origin HEAD:trunk`, 'git push origin :trunk', 'git push origin topic:HEAD',
    'git push --all origin', 'git push --mirror origin', 'git push -o -n origin HEAD:trunk', 'git push --push-option --dry-run origin HEAD:trunk',
    'git -c remote.origin.push=HEAD:heads/trunk push origin', 'git -c push.default=matching push origin',
    'true && git push origin HEAD:trunk', 'bash -c "git push origin HEAD:trunk"',
    `git push file://${remote} HEAD:trunk`, 'git push --dry-run --no-dry-run origin HEAD:trunk'])
    assert.match(String((await bash(command)).reason ?? ''), /改用 heya merge/, command);
  for (const command of ['git push origin HEAD:refs/heads/merge/topic-1', 'git push origin topic',
    'git push origin HEAD:main', 'git push -o ci.skip -n origin HEAD:trunk'])
    assert.equal(await taskDefaultPush('Bash', { command }, cwd), undefined, command);
  const other = join(home, 'other.git');
  git('init', '--bare', '-b', 'main', other);
  const otherPush = `git push "${other}" HEAD:heads/main`;
  assert.deepEqual(await taskDefaultPush('Bash', { command: otherPush }, cwd, async () => repositoryId(realpathSync(remote))),
    { approval: true, reason: undefined });
  for (const command of ['heya merge status 1 --json', 'heya merge --local topic']) {
    assert.equal(mergeGuardMatch('Bash', { command }), undefined);
    assert.equal((await bash(command)).decision, 'allow');
  }
  const mentions = ['grep -n "heya merge" docs/deploy.md', 'git commit -m "文档改用 heya merge"', 'rg "heya merge --from" src'];
  for (const command of mentions) {
    assert.equal(mergeGuardMatch('Bash', { command }), undefined);
    assert.equal((await bash(command)).decision, 'allow');
  }
  for (const wrapped of [
    'env -u HEYA_AGENT_TOKEN heya merge',
    'eval "heya merge"', 'bash -c "heya merge"', './wrapper',
    'cd work-link; heya merge', 'cd work-link || heya merge', 'cd work-link | heya merge',
    'heya merge && heya merge', 'cd work-link && true && heya merge',
    'cd work-link extra && heya merge', 'cd - && heya merge', 'cd -- work-link && heya merge', 'cd +1 && heya merge',
    'cd "" && heya merge', 'cd work-* && heya merge', 'cd "$PWD" && heya merge',
    'cd "$(pwd)" && heya merge', 'cd work-link && HEYA_AGENT_TOKEN=placeholder heya merge',
    'cd work-link && PATH="$PATH" heya merge', '"PATH"=tools heya merge',
    'script -q /dev/null env -u HEYA_AGENT_TOKEN -u CLAUDECODE heya merge',
    'script -q /dev/null heya merge',
    `python3 -c "import pty;pty.spawn(['heya','merge'])"`,
    String.raw`python3 -c "import pty;pty.spawn([\"heya\",\"merge\"])"`,
    'expect -c "spawn /usr/local/bin/heya merge; interact"',
    'unbuffer heya merge',
    'script -q /dev/null heya merge status; unbuffer heya merge',
    'cd work-link && heya merge && true', 'heya merge #comment', 'heya merge topic #x', 'cd ~ && heya merge',
    'cd ~other/x && heya merge', '~other/bin/heya merge', 'heya merge ~/topic', 'PATH=~/bin heya merge', "'~/bin/heya' merge", 'cd =heya && heya merge',
  ]) {
    assert.equal(mergeGuardMatch('Bash', { command: wrapped }), undefined, wrapped);
    assert.doesNotMatch(String((await bash(wrapped)).reason ?? ''), /单独运行一条 heya merge/, wrapped);
  }
  assert.equal(cards().length, 0);
  const emergency = await bash('HEYA_LESSON_OK=merge-queue git push origin HEAD:trunk');
  assert.match(String(emergency.reason), /已交老板审批/);
  assert.equal(cards().length, 1);

  const pending = () => store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get()?.n;
  const beforeMerge = pending();
  const args = ['topic', '--from', String(task.id), '--no-wait', '--json'];
  const suffix = ' merge ' + args.join(' ');
  const { head, patch, ...target } = await inspectMerge(cwd, 'topic');
  for (const command of ['heya merge fix#12', 'cd work-link && heya merge a~b']) assert.ok(mergeGuardMatch('Bash', { command }), command);
  await t.test('合入卡使用 cd 后的真实目录，接受字面前缀和 PATH 查找', async () => {
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    try { for (const command of [
      'cd ~/work-link && ~/work-link/tools/heya' + suffix,
      `cd "${cwd}" && HEYA_HOME="${home}" PATH=tools "${heya}"` + suffix,
      `cd work-link && PATH=tools HEYA_HOME="${home}" ./tools/heya` + suffix,
      'cd work-link && PATH=tools heya' + suffix,
      'cd work-link && heya' + suffix,
      `HEYA_HOME="${home}" heya` + suffix,
    ]) {
      const start = command.startsWith('cd ') ? home : cwd;
      const count = cards().length;
      assert.match(String((await bash(command, start, tools)).reason), /已交老板审批/, command);
      assert.equal(cards().length, count + 1);
      const approval = store.prepare("SELECT * FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1").get()!;
      const message = store.approvalMessage(String(approval.id)) ?? '';
      for (const value of ['topic', head, patch, remote, target.source]) assert.ok(message.includes(value), value);
      store.decideApproval(String(approval.id), 'approve', 'owner', 'owner', Date.now());
      if (command.includes(`"${heya}"`)) {
        chmodSync(heya, 0o600);
        assert.match(String((await bash(command, start, tools)).reason), /找不到可执行的 heya/);
        assert.equal(store.approval(String(approval.id))?.status, 'approved');
        chmodSync(heya, 0o700);
      }
      assert.equal((await bash(command, start, tools)).decision, 'allow', command);
      assert.equal(cards().length, count + 1);
    } } finally { process.env.HOME = savedHome; }
  });
  await t.test('heya 不存在、不可执行或为目录时拒绝且不出卡', async () => {
    const blocked = join(cwd, 'blocked');
    mkdirSync(blocked);
    writeFileSync(join(blocked, 'heya'), '#!/bin/sh\n');
    mkdirSync(join(cwd, 'directory', 'heya'), { recursive: true });
    const count = cards().length;
    for (const [program, path] of [
      ['PATH=missing heya', tools], ['heya', join(cwd, 'missing')], ['heya', undefined],
      [`"${join(cwd, 'missing', 'heya')}"`, tools], ['./blocked/heya', tools], ['./directory/heya', tools],
    ] as const) {
      const denied = await bash(`cd work-link && ${program}` + suffix, home, path);
      assert.equal(denied.decision, 'deny', program);
      assert.match(String(denied.reason), /找不到可执行的 heya，请用完整路径.*bin\/heya/, program);
      assert.equal(cards().length, count);
    }
    assert.equal(pending(), beforeMerge);
  });
  for (const changed of [{ head: 'f'.repeat(40), patch }, { head, patch: 'e'.repeat(40) }, { head, patch, repository: 'c'.repeat(64) }])
    assert.throws(() => reserveMerge(home, token, mergeBinding({ ...target, ...changed }, args)), /缺少对应版本/);
  const binding = mergeBinding({ ...target, head, patch }, args);
  const permit = reserveMerge(home, token, binding);
  assert.equal(permit.task, task.id);
  assert.throws(() => reserveMerge(home, token, binding), /正在提交/);
  permit.finish(false);
  reserveMerge(home, token, binding).finish(true);
  assert.throws(() => reserveMerge(home, token, binding), /缺少对应版本/);
  grantMerge(store, session.id, binding, task.id, Date.now() - 60_000);
  assert.throws(() => reserveMerge(home, token, binding), /缺少对应版本/);

  const key = `merge-permit:${session.id}:${binding}`;
  const clock = t.mock.method(Date, 'now', () => 10_000_000);
  const approvedAt = Date.now();
  grantMerge(store, session.id, binding, task.id, approvedAt);
  const stale = reserveMerge(home, token, binding);
  const locked = store.readMetadata(key) as { pid: number; reservedAt: number };
  assert.deepEqual([locked.pid, locked.reservedAt], [process.pid, approvedAt]);
  clock.mock.mockImplementation(() => approvedAt + 61_000);
  assert.throws(() => reserveMerge(home, token, binding), /正在提交/);
  const stored = store.readMetadata(key) as object;
  store.metadata(key, { ...stored, started: 'different start time' });
  grantMerge(store, session.id, binding, task.id, Date.now());
  const current = reserveMerge(home, token, binding);
  stale.finish(true);
  assert.throws(() => reserveMerge(home, token, binding), /正在提交/);
  clock.mock.mockImplementation(() => approvedAt + 122_000);
  current.finish(false);
  const returned = store.readMetadata(key) as { expires: number; approvedAt: number };
  assert.equal(returned.expires, Date.now() + 60_000);
  const final = reserveMerge(home, token, binding);
  const deadline = returned.approvedAt + 20 * 60_000;
  clock.mock.mockImplementation(() => deadline - 5_000);
  final.finish(false);
  assert.equal((store.readMetadata(key) as { expires: number }).expires, deadline);
  clock.mock.mockImplementation(() => deadline);
  assert.throws(() => reserveMerge(home, token, binding), /缺少对应版本/);
  clock.mock.restore();

  const rejectedArgs = ['topic', '--json'];
  const rejected = await bash('heya merge ' + rejectedArgs.join(' '), cwd, tools);
  assert.match(String(rejected.reason), /已交老板审批/);
  const toReject = store.prepare("SELECT id FROM approvals WHERE status='pending' ORDER BY rowid DESC LIMIT 1").get()!;
  assert.ok(store.decideApproval(String(toReject.id), 'reject', 'owner', 'owner', Date.now()));
  assert.throws(() => reserveMerge(home, token, mergeBinding({ ...target, head, patch }, rejectedArgs)), /缺少对应版本/);
});

test('非任务会话保留原私库推送免审批', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-merge-main-'));
  const store = new Store(join(home, 'heya.db'));
  const originalPath = process.env.PATH;
  t.after(() => { process.env.PATH = originalPath; store.close(); rmSync(home, { recursive: true, force: true }); });
  writeFileSync(join(home, 'git'), `#!/bin/sh
case "$1" in
  remote) echo 'https://github.com/fixture/merge-main.git' ;;
  config) exit 1 ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(home, 'gh'), `#!/bin/sh
case "$4" in
  user) echo '{"login":"fixture"}' ;;
  repos/fixture/merge-main) echo '{"default_branch":"main","private":true,"fork":false,"full_name":"fixture/merge-main","owner":{"type":"User","login":"fixture"}}' ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  process.env.PATH = `${home}:${originalPath ?? ''}`;
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', cwd: home, agentName: 'fixture', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 's' });
  store.setAgentSessionStatus(session.id, 'active', Date.now());
  const mergeRepository = t.mock.fn(async () => repositoryId('https://github.com/fixture/merge-main.git'));
  const server = new AgentHookServer({ store, ownerUserId: 'owner', githubLogin: 'fixture', guard: buildGuard({}, [], 60_000),
    mergeRepository, homeChannelId: 'home', destination: () => 'app', now: Date.now, log: () => {} });
  const result = await server.handle({ v: 1, op: 'pretool', token, payload: {
    session_id: 's', tool_name: 'Bash', cwd: home, tool_use_id: 'push', tool_input: { command: 'git push origin HEAD:main' },
  } }, AbortSignal.timeout(5000));
  assert.equal(result.decision, 'allow', JSON.stringify(result));
  for (const [i, command] of ['grep -n "heya merge" docs/deploy.md', 'git commit -m "文档改用 heya merge"', 'rg "heya merge --from" src'].entries()) {
    const read = await server.handle({ v: 1, op: 'pretool', token, payload: {
      session_id: 's', tool_name: 'Bash', cwd: home, unjudged: true, tool_use_id: `mention-${i}`, tool_input: { command },
    } }, AbortSignal.timeout(5000));
    assert.equal(read.decision, 'allow', command);
  }
  assert.equal(result.verifiedRepository, true);
  assert.equal(mergeRepository.mock.callCount(), 0);
  assert.equal(store.list().filter(item => item.approvalId).length, 0);
});
