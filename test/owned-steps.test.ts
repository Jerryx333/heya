import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { ownWorktreeReset, privateBranchPush, resetDirectories } from '../src/agent/owned-steps.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

// A repository with three linked worktrees: one in the task's directory, one named for the
// task (<repo>-wt-77), and one like the live checkout that belongs to nobody's task.
function repos(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-wt-reset-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = join(root, 'repo'), taskDir = join(root, 'tasks', 'Sv4x0R4x-77');
  mkdirSync(main, { recursive: true }); mkdirSync(taskDir, { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init');
  const inTask = join(taskDir, 'wt'), named = join(root, 'repo-wt-77'), live = join(root, 'repo-live'), other = join(root, 'repo-wt-78');
  for (const [dir, branch] of [[inTask, 'a'], [named, 'b'], [live, 'c'], [other, 'd']]) git(main, 'worktree', 'add', '-q', '-b', branch, dir);
  return { root, main, taskDir, inTask, named, live, other };
}

test('reset directories: one certain cd, git -C, anything unclear is undefined', () => {
  assert.deepEqual(resetDirectories('git reset --hard', '/a'), ['/a']);
  assert.deepEqual(resetDirectories('cd /w && git fetch -q && git reset -q --hard origin/main && git clean -qfd', '/a'), ['/w', '/w']);
  assert.deepEqual(resetDirectories('git -C /w reset --hard; git -C /w/sub clean -fd', '/a'), ['/w', '/w/sub']);
  assert.deepEqual(resetDirectories('R=/r/$(ls -t /r | head -1); ls $R; cd /w && git fetch -q && git reset -q --hard', '/a'), ['/w'], 'assignments and substitutions before cd');
  assert.deepEqual(resetDirectories('git status; cd /w && git reset --hard', '/a'), ['/w']);
  assert.deepEqual(resetDirectories('echo "cd /w && " ; git reset --hard', '/a'), ['/a'], 'quoted text is not a cd');
  assert.deepEqual(resetDirectories('git reset --hard; cd /w && git clean -fd', '/a'), ['/a', '/w'], 'a reset before the cd runs where the call started');
  for (const command of ['cd /w && cd /x && git reset --hard', 'false || cd /w && git reset --hard', '(cd /w && true); git reset --hard', 'X=$(cd /w && pwd); git reset --hard',
    '{ cd /w; } && git reset --hard', 'cd /w; git reset --hard', 'x | cd /w && git reset --hard', 'cd w && git reset --hard', 'pushd /w && git reset --hard',
    'GIT_DIR=/x git reset --hard', 'git --git-dir=/x reset --hard', 'git --work-tree /x reset --hard', 'git -c core.x=1 reset --hard',
    'sh -c "git reset --hard"', 'git reset --hard $(echo x', 'git status', 'sudo git reset --hard',
    'git -C sub reset --hard', 'git -C /w/../x reset --hard', 'cd /w/.. && git reset --hard', 'cd /w/./x && git reset --hard', 'x=`cd /w && pwd`; git reset --hard'])
    assert.equal(resetDirectories(command, '/a'), undefined, command);
});

test('own worktree: in the task directory, registered or named for the task; never the main checkout or another worktree', async t => {
  const r = repos(t), guard = buildGuard({}, [], 60_000), own = { taskDir: r.taskDir };
  const ok = (command: string, cwd = r.root, owned: { taskDir: string; registered?: string } = own) => ownWorktreeReset(guard, 'Bash', { command }, cwd, owned);
  assert.equal(await ok(`cd ${r.inTask} && git reset --hard && git clean -fd`), true);
  assert.equal(await ok('git reset --hard', join(r.inTask)), true, 'cwd is the worktree');
  assert.equal(await ok(`git -C ${r.named} reset --hard`), true, 'named <repo>-wt-77');
  assert.equal(await ok(`cd ${r.live} && git reset --hard`, r.root, { taskDir: r.taskDir, registered: r.live }), true, 'registered for this task');
  assert.equal(await ok(`cd ${r.live} && git reset --hard`), false, 'a live-like linked worktree is not the task\'s');
  assert.equal(await ok(`cd ${r.other} && git reset --hard`), false, 'another task\'s worktree');
  assert.equal(await ok(`cd ${r.main} && git reset --hard`), false, 'the main checkout');
  assert.equal(await ok(`cd ${r.taskDir} && git reset --hard`), false, 'not a repository');
  assert.equal(await ok(`git -C ${r.inTask} reset --hard; git -C ${r.main} reset --hard`), false, 'every reset must be owned');
  assert.equal(await ok(`cd ${r.inTask} && git reset --hard && git push origin main`), false, 'another guarded step keeps the card');
  assert.equal(await ok(`cd ${r.inTask} && git reset --hard && security find-generic-password -s x -w`), false);
  assert.equal(await ok(`cd ${r.inTask} && git push --force origin a && git reset --hard`), false);
  const link = join(r.taskDir, 'link'); symlinkSync(r.main, link);
  assert.equal(await ok(`cd ${link} && git reset --hard`), false, 'a symlink in the task directory to the main checkout');
  assert.equal(await ok(`cd ${r.inTask}/.. && git reset --hard`), false, '.. out of the worktree');
  const running = realpathSync(join(import.meta.dirname, '..'));
  assert.equal(await ok(`cd ${running} && git reset --hard`, r.root, { taskDir: r.taskDir, registered: running }), false, 'the running checkout, even if registered');
  assert.equal(await ok(`cd ${r.inTask} && git reset --hard`, 'relative'), false);
});

test('hook: a task\'s reset in its own worktree runs without a card; elsewhere it is carded', async t => {
  const r = repos(t), home = mkdtempSync(join(tmpdir(), 'heya-wt-hook-'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), now = Date.now();
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const task = store.createAgentTask({ title: '重置', cwd: r.taskDir, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '开始', now);
  const logical = `task:${task.id}`, token = generateAgentToken();
  const row = store.createAgentSession({ logical, kind: 'claude', agentName: 'heya-task', cwd: r.taskDir, tokenHash: hashAgentToken(token) }, now);
  store.updateAgentSessionIds(row.id, { sessionId: 's-1' }); store.setAgentSessionStatus(row.id, 'active', now);
  const server = new AgentHookServer({ store, guard: buildGuard({}, [], 60_000), ownerUserId: 'owner', homeChannelId: 'home', destination: () => 'app', now: () => now, log: () => {}, pollMs: 1 });
  let serial = 0;
  const bash = (command: string) => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 's-1', tool_name: 'Bash', tool_use_id: `u-${++serial}`, cwd: r.taskDir, tool_input: { command } } }, new AbortController().signal);
  assert.deepEqual(await bash(`cd ${r.inTask} && git reset -q --hard && git clean -qfd`), { decision: 'allow' });
  assert.equal(store.list().filter(item => item.approvalId).length, 0, 'no card');
  const carded = bash(`cd ${r.main} && git reset -q --hard`);
  let card; for (let i = 0; i < 200 && !(card = store.list().find(item => item.approvalId)); i++) await new Promise(done => setTimeout(done, 5));
  assert.ok(card, 'the main checkout is carded');
  store.decideApproval(card.approvalId!, 'reject', 'owner', 'owner', now);
  assert.equal((await carded).decision, 'deny');
});

test('private branch push: cd && push of a named non-default branch to a verified private repository; anything else keeps the card', async t => {
  const r = repos(t), guard = buildGuard({}, [], 60_000);
  // A fake GitHub: default branch main, branch b exists unprotected, everything else absent.
  const read = async (file: string, args: string[]) => {
    if (file === 'git' && args[0] === 'remote') return 'https://github.com/owner/private.git';
    if (file === 'git' && args[0] === 'rev-parse') return `refs/heads/${args.at(-1)}`;
    if (args.at(-1) === 'repos/owner/private') return JSON.stringify({ default_branch: 'main' });
    if (args.at(-1)?.endsWith('/branches/b')) return JSON.stringify({ name: 'b', protected: false });
    if (args.at(-1)?.endsWith('/branches/locked')) return JSON.stringify({ name: 'locked', protected: true });
    if (args.at(-1)?.includes('matching-refs') || args.at(-1)?.includes('/rules/branches/')) return '[]';
    if (args.includes('graphql')) return JSON.stringify({ data: { repository: { branchProtectionRules: { nodes: [{ pattern: 'release/*' }], pageInfo: { hasNextPage: false } } } } });
    throw Object.assign(new Error('missing'), { stderr: 'gh: Not Found (HTTP 404)' });
  };
  let verified: string[] = [];
  const verify = async (command: unknown, cwd: string) => { verified.push(`${cwd}: ${String(command)}`); return true; };
  const push = (command: string, check = verify, ssh = false) => privateBranchPush(guard, 'Bash', { command }, r.root, 'owner', ssh, read, check);
  assert.equal(await push(`cd ${r.inTask} && git push -q -u origin b 2>&1 | tail -3`), true);
  assert.deepEqual(verified, [`${r.inTask}: git push -u origin b`]);
  assert.equal(await push(`git -C ${r.inTask} push origin new-branch`), true, 'a new branch');
  assert.equal(await push(`cd ${r.inTask} && git push origin b`, async () => false), false, 'not the owner\'s private repository');
  for (const command of [`cd ${r.inTask} && git push origin HEAD:main`, `cd ${r.inTask} && git push origin main`, `cd ${r.inTask} && git push origin locked`,
    `cd ${r.inTask} && git push`, `cd ${r.inTask} && git push origin release/x`, `cd ${r.inTask} && git push origin HEAD`, `cd ${r.inTask} && git push --force origin b`, `cd ${r.inTask} && git push origin +b`,
    `cd ${r.inTask} && git push origin b && git push origin c`, `cd ${r.inTask} && git push origin b && security find-generic-password -s x -w`,
    `cd ${r.inTask} && git reset --hard && git push origin b`, `cd ${r.inTask} && cd /tmp && git push origin b`, `cd ${r.inTask} && GIT_SSH_COMMAND=x git push origin b`])
    assert.equal(await push(command), false, command);
  assert.equal(await push(`cd ${r.inTask} && git push origin b`, verify, true), false, 'a session that overrides Git\'s ssh');
  verified = [];
});
