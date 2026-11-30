import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orderAttachment } from '../src/agent/order-attachment.ts';
import { DirLock } from '../src/agent/dir-lock.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { startTask } from '../src/agent/tasks.ts';
import { KEEP_LIMIT, NEVER_REMOVE, TaskWorktrees, inspectWorktree } from '../src/agent/task-worktree.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { Store, taskLogical, type AgentSession } from '../src/store/index.ts';
import { taskDirWait } from '../src/store/task-dir-lock.ts';
import { addTaskWorktree, taskWorktree } from '../src/store/task-worktree.ts';

// docs/design/tasks.md「同仓库被占时自动开工作树」.
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

function fixture(t: TestContext, clone?: (source: string, target: string) => Promise<void>, live = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-task-worktree-')));
  const saved = { HEYA_HOME: process.env.HEYA_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM };
  Object.assign(process.env, { HEYA_HOME: join(home, '.heya'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
  const heya = join(home, '.heya');
  mkdirSync(heya);
  const store = new Store(join(heya, 'heya.db'));
  t.after(() => {
    store.close(); rmSync(home, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  const repo = join(home, 'code', 'repo'), plain = join(home, 'notes'), tasks = join(heya, 'agent', 'tasks');
  for (const dir of [join(repo, 'src'), plain, tasks]) mkdirSync(dir, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env\n');
  writeFileSync(join(repo, 'src', 'a.txt'), 'a\n');
  mkdirSync(join(repo, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(repo, 'node_modules', 'dep', 'index.js'), 'x\n');
  writeFileSync(join(repo, '.env'), 'FAKE=1\n');
  // A tracked file named as an old staging name was: never cleared by the copying.
  writeFileSync(join(repo, '.heya-clone-node_modules'), 'tracked\n');
  git(repo, 'add', '.'); git(repo, ...ID, 'commit', '-q', '-m', 'init');
  let clock = 1_000_000, serial = 0;
  const prompts: { agent: string; text: string }[] = [], logs: string[] = [], alerts: { title: string; body: string }[] = [];
  const worktrees = new TaskWorktrees({ store, heyaHome: heya, ...(clone ? { clone } : {}), ...(live ? { live: [repo] } : {}), now: () => clock, log: line => { logs.push(line); }, alert: (title, body) => { alerts.push({ title, body }); } });
  const lock = new DirLock({ store, defaultCwd: tasks, now: () => clock, home, log: line => { logs.push(line); }, worktrees });
  const router = new AgentRouter({ home: heya, store, ownerUserId: 'owner', now: () => clock, log: () => {}, dirLock: lock, worktrees,
    herdr: { async prompt(agent, text) { prompts.push({ agent, text }); }, async getAgent() { return { pane_id: 'pane', agent_status: 'idle' }; } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          const task = store.agentTask(Number(logical.slice(5)))!;
          const row = store.createAgentSession({ logical, kind: 'claude', agentName: `agent-${logical.replace(':', '-')}-${++serial}`, cwd: task.cwd, tokenHash: hashAgentToken(generateAgentToken()) }, clock);
          store.updateAgentSessionIds(row.id, { sessionId: `session-${serial}`, paneId: 'pane', workspaceId: `ws-${serial}` });
          store.setAgentSessionStatus(row.id, 'active', clock);
          session = store.agentSession(row.id)!;
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { store.setAgentSessionStatus(session.id, 'ended', clock); },
    } });
  const start = async (cwd: string, extra: Record<string, unknown> = {}) => {
    const result = await startTask({ title: '改点东西', prompt: '改点东西', cwd, ...extra }, { store, defaultCwd: tasks, kinds: ['claude'], heyaHome: heya, destination: () => 'owner', now: () => clock, poke: () => {} });
    assert.ok(!('error' in result), JSON.stringify(result));
    return result.id;
  };
  const inFlight = (id: number) => store.inFlightAgentRequests(taskLogical(id));
  const confirm = (id: number) => store.transitionAgentRequests(inFlight(id).filter(r => r.status === 'sending').map(r => r.requestId), 'sent', undefined, clock);
  const finish = (id: number) => { confirm(id); store.transitionAgentRequests(inFlight(id).map(r => r.requestId), 'answered', undefined, clock); };
  const startedIn = (id: number) => prompts.filter(p => p.agent.startsWith(`agent-task-${id}-`));
  // Pump until the worktree being made is there and the task went ahead.
  const settle = async () => { await router.pump(); await worktrees.settled(); clock += 5_000; await router.pump(); await worktrees.settled(); };
  const close = async (id: number) => { assert.deepEqual(await router.taskAction(id, 'close'), { status: 'closed' }); await worktrees.settled(); };
  return { home, heya, store, router, worktrees, repo, plain, logs, alerts, start, inFlight, confirm, finish, startedIn, settle, close, say: (id: number, text: string) => assert.ok(store.sendAgentTask(id, text, clock)) };
}
const worktreeList = (repo: string) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9));

test('a second task in a taken repository gets a worktree of its own and starts at once, never waiting', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.router.pump();
  f.confirm(a);
  const b = await f.start(join(f.repo, 'src'));
  await f.router.pump();
  // Being given its worktree: no 「等目录」 meanwhile.
  assert.equal(taskDirWait(f.store.db, b), undefined);
  await f.settle();
  const row = taskWorktree(f.store.db, b)!;
  assert.equal(row.path, join(f.home, 'code', `repo-wt-${b}`));
  assert.equal(row.branch, `heya/task-${b}`);
  assert.equal(row.base, 'main');
  // It works in the same subdirectory of its own worktree, its session started there.
  assert.equal(f.store.agentTask(b)!.cwd, join(row.path, 'src'));
  assert.equal(f.store.currentAgentSession(taskLogical(b))!.cwd, join(row.path, 'src'));
  assert.equal(taskDirWait(f.store.db, b), undefined);
  const sent = f.startedIn(b);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.text, /\[heya 设置\] .*repo 正被别的任务占着，heya 给这个任务开了自己的工作树 .*repo-wt-\d+（分支 heya\/task-\d+，从 main 开出，带上了不进 git 的 /);
  assert.doesNotMatch(sent[0]!.text, /之前在主目录里做了/);
  // What git ignores came along; the two directories change apart.
  assert.equal(readFileSync(join(row.path, '.env'), 'utf8'), 'FAKE=1\n');
  assert.equal(readFileSync(join(row.path, '.heya-clone-node_modules'), 'utf8'), 'tracked\n');
  assert.equal(existsSync(`${row.path}.heya-clone`), false);
  assert.ok(existsSync(join(row.path, 'node_modules', 'dep', 'index.js')));
  writeFileSync(join(row.path, 'src', 'a.txt'), 'b changed\n');
  writeFileSync(join(f.repo, 'src', 'new.txt'), 'a added\n');
  assert.equal(readFileSync(join(f.repo, 'src', 'a.txt'), 'utf8'), 'a\n');
  assert.equal(existsSync(join(row.path, 'src', 'new.txt')), false);
  // Its own worktree takes no lock from the repository: the first task goes on, and a third one gets one too.
  f.say(a, '再改一处'); f.finish(a);
  const c = await f.start(f.repo);
  await f.settle();
  assert.equal(f.store.agentTask(c)!.cwd, join(f.home, 'code', `repo-wt-${c}`));
  assert.equal(worktreeList(f.repo).length, 3);
});

test('a task that already worked in the repository moves with its session, told what it left there', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.router.pump();
  f.finish(a);
  const b = await f.start(f.repo);
  await f.router.pump();
  f.finish(b);
  assert.equal(taskWorktree(f.store.db, b), undefined);
  // Both had a turn in the repository; now a's turn runs and b has new words.
  f.say(a, '再改'); await f.router.pump(); f.confirm(a);
  f.say(b, '接着改');
  await f.settle();
  const row = taskWorktree(f.store.db, b)!;
  assert.equal(f.store.agentTask(b)!.cwd, row.path);
  const sessions = f.store.db.prepare('SELECT cwd, status FROM agent_sessions WHERE logical=? ORDER BY id').all(taskLogical(b)) as { cwd: string; status: string }[];
  assert.deepEqual(sessions.map(row => ({ ...row })), [{ cwd: f.repo, status: 'ended' }, { cwd: row.path, status: 'active' }]);
  const text = f.startedIn(b).at(-1)!.text;
  assert.match(text, /^\[heya 换了会话\] repo 主目录被别的任务占着，heya 把任务 #\d+ 挪进了它自己的工作树/);
  assert.match(text, /之前在主目录里做了还没提交的改动没有带过来/);
  assert.match(text, /接着改/);
});

test('a directory outside git and a linked worktree still wait as before', async t => {
  const f = fixture(t);
  const a = await f.start(f.plain);
  await f.router.pump(); f.confirm(a);
  const b = await f.start(f.plain);
  await f.settle();
  assert.equal(taskDirWait(f.store.db, b)?.holder.kind, 'task');
  assert.equal(taskWorktree(f.store.db, b), undefined);
  const linked = join(f.home, 'code', 'repo-side');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'side', linked);
  const c = await f.start(linked);
  await f.router.pump(); f.confirm(c);
  const d = await f.start(linked);
  await f.settle();
  assert.equal(taskDirWait(f.store.db, d)?.holder.kind, 'task');
  assert.equal(taskWorktree(f.store.db, d), undefined);
});

// Three worktrees given to tasks while the first holds the repository.
async function three(f: ReturnType<typeof fixture>) {
  const a = await f.start(f.repo);
  await f.router.pump(); f.confirm(a);
  const ids = [await f.start(f.repo), await f.start(f.repo), await f.start(f.repo)];
  await f.settle();
  for (const id of ids) f.finish(id);
  return { a, ids, rows: ids.map(id => taskWorktree(f.store.db, id)!) };
}

test('closed: a clean merged worktree goes into the trash with its branch, a changed or unmerged one stays', async t => {
  const f = fixture(t);
  const { ids: [clean, squashed, dirty], rows: [cleanRow, squashedRow, dirtyRow] } = await three(f);
  writeFileSync(join(cleanRow!.path, '.heya-order-1-run-1.md'), '输出');
  assert.equal((await inspectWorktree(cleanRow!))?.dirty, 0);
  // Squashed: two commits on its branch, landed in main as one.
  writeFileSync(join(squashedRow!.path, 'one.txt'), '1\n'); git(squashedRow!.path, 'add', '.'); git(squashedRow!.path, ...ID, 'commit', '-q', '-m', 'one');
  writeFileSync(join(squashedRow!.path, 'two.txt'), '2\n'); git(squashedRow!.path, 'add', '.'); git(squashedRow!.path, ...ID, 'commit', '-q', '-m', 'two');
  git(f.repo, 'merge', '--squash', '-q', squashedRow!.branch); git(f.repo, ...ID, 'commit', '-q', '-m', 'squashed');
  writeFileSync(join(dirtyRow!.path, 'wip.txt'), 'wip\n');
  for (const id of [clean, squashed, dirty]) await f.close(id);
  assert.deepEqual(worktreeList(f.repo).map(path => realpathSync(path)).sort(), [f.repo, dirtyRow!.path].sort());
  const branches = git(f.repo, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort();
  assert.deepEqual(branches, ['main', dirtyRow!.branch].sort());
  for (const row of [cleanRow!, squashedRow!]) {
    const removed = taskWorktree(f.store.db, row.taskId)!;
    assert.ok(removed.removedAt !== null && removed.trash);
    // Recoverable: in heya's trash with where it came from and how to bring it back.
    assert.equal(readFileSync(join(removed.trash!, 'origin'), 'utf8'), `${row.path}\n`);
    assert.match(readFileSync(join(removed.trash!, 'restore'), 'utf8'), new RegExp(`git -C '.*' branch -- '${row.branch.replace('/', '\\/')}' [0-9a-f]{40}`));
    assert.ok(existsSync(join(removed.trash!, `repo-wt-${row.taskId}`, '.env')));
  }
  assert.equal(taskWorktree(f.store.db, dirty)!.removedAt, null);
  // Kept until it is committed and merged; the next close looks again.
  git(dirtyRow!.path, 'add', '.'); git(dirtyRow!.path, ...ID, 'commit', '-q', '-m', 'wip');
  const other = await f.start(join(f.home, 'notes'));
  await f.close(other);
  assert.equal(taskWorktree(f.store.db, dirty)!.removedAt, null);
  git(f.repo, ...ID, 'merge', '--no-ff', '-q', '-m', 'merge', dirtyRow!.branch);
  await f.close(await f.start(join(f.home, 'notes')));
  assert.ok(taskWorktree(f.store.db, dirty)!.removedAt);
  assert.equal(f.alerts.length, 0);
});

test('a worktree made by hand, or one another open task works in, is never removed', async t => {
  const f = fixture(t);
  const { ids: [x, y] } = await three(f);
  const xRow = taskWorktree(f.store.db, x)!, yRow = taskWorktree(f.store.db, y)!;
  // y's worktree was made again at the same path, by hand, of the same repository: not the worktree heya made.
  rmSync(yRow.path, { recursive: true, force: true }); git(f.repo, 'worktree', 'prune');
  git(f.repo, 'worktree', 'add', '-q', '--detach', yRow.path);
  mkdirSync(join(yRow.path, 'keep'), { recursive: true });
  // Another task was moved into x's worktree.
  const z = await f.start(join(f.home, 'notes'));
  assert.ok(f.store.moveAgentTask(z, xRow.path));
  await f.close(x); await f.close(y);
  assert.ok(existsSync(xRow.path) && existsSync(join(yRow.path, 'keep')));
  assert.equal(taskWorktree(f.store.db, x)!.removedAt, null);
  assert.equal(taskWorktree(f.store.db, y)!.removedAt, null);
  // A worktree heya never recorded is not looked at at all.
  const manual = join(f.home, 'code', 'repo-manual');
  git(f.repo, 'worktree', 'add', '-q', '-b', 'manual', manual);
  await f.close(z);
  assert.ok(existsSync(manual));
});

test(`past ${KEEP_LIMIT} kept worktrees the owner gets a list of them`, async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.router.pump(); f.confirm(a);
  const ids: number[] = [];
  for (let i = 0; i < KEEP_LIMIT + 1; i++) ids.push(await f.start(f.repo));
  await f.settle();
  for (const id of ids) {
    const row = taskWorktree(f.store.db, id)!;
    writeFileSync(join(row.path, 'wip.txt'), 'wip\n');
    f.finish(id);
  }
  const last = taskWorktree(f.store.db, ids.at(-1)!)!;
  git(last.path, 'add', '.'); git(last.path, ...ID, 'commit', '-q', '-m', 'unmerged');
  for (const id of ids.slice(0, -1)) await f.close(id);
  assert.equal(f.alerts.length, 0);
  await f.close(ids.at(-1)!);
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0]!.title, `任务关了还留着 ${KEEP_LIMIT + 1} 个工作树`);
  assert.match(f.alerts[0]!.body, new RegExp(`#${ids[0]} 改点东西：repo-wt-${ids[0]}，1 个文件没提交`));
  assert.match(f.alerts[0]!.body, new RegExp(`#${last.taskId} 改点东西：repo-wt-${last.taskId}，1 个提交没合进 main`));
});

test('a task reopened after its worktree went is back in the directory it came from', async t => {
  const f = fixture(t);
  const { ids: [x] } = await three(f);
  const row = taskWorktree(f.store.db, x)!;
  assert.equal(f.store.agentTask(x)!.cwd, row.path);
  await f.close(x);
  assert.ok(taskWorktree(f.store.db, x)!.removedAt);
  assert.deepEqual(await f.router.taskAction(x, 'reopen'), { status: 'idle', resumed: true });
  assert.equal(f.store.agentTask(x)!.cwd, f.repo);
  assert.ok(readdirSync(join(f.heya, 'trash')).length >= 1);
});

test('the iPhone release directory, and any worktree not named as heya names one, is never removed even when recorded', async t => {
  const f = fixture(t);
  assert.ok(NEVER_REMOVE.some(path => path.endsWith('/code/ai/heya-ios-main')));
  // Recorded by mistake under a name heya never gives: clean and merged, still kept.
  const odd = join(f.home, 'code', 'repo-ios-main');
  git(f.repo, 'worktree', 'add', '-q', '--detach', odd);
  const x = await f.start(join(f.home, 'notes'));
  addTaskWorktree(f.store.db, { taskId: x, path: odd, branch: 'heya/task-x', root: f.repo, cwd: f.repo, base: 'main', baseHead: git(f.repo, 'rev-parse', 'HEAD').trim(), createdAt: 1 });
  await f.close(x);
  assert.ok(existsSync(join(odd, 'src', 'a.txt')));
  assert.equal(taskWorktree(f.store.db, x)!.removedAt, null);
});

test('while its worktree is made the task goes nowhere, even when the repository frees meanwhile', async t => {
  // Copying what git ignores holds until the test lets it go.
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture(t, async (source, target) => { await gate; execFileSync('/bin/cp', ['-R', source, target]); });
  const a = await f.start(f.repo);
  await f.router.pump(); f.confirm(a);
  const b = await f.start(f.repo);
  await f.router.pump();
  // a's turn ends before b's worktree is ready: b still does not start in the repository.
  f.finish(a);
  await f.router.pump();
  assert.equal(f.startedIn(b).length, 0);
  assert.equal(taskDirWait(f.store.db, b), undefined);
  release();
  await f.settle();
  assert.equal(f.store.currentAgentSession(taskLogical(b))!.cwd, taskWorktree(f.store.db, b)!.path);
});

test('a worktree made just before a restart, its task not yet moved, is finished and moved into even with the repository free', async t => {
  const f = fixture(t);
  const { a, ids: [x, y] } = await three(f);
  const row = taskWorktree(f.store.db, x)!, yRow = taskWorktree(f.store.db, y)!;
  // As if the daemon stopped after the worktree was made, part way through copying what git ignores.
  f.store.db.prepare('UPDATE task_worktrees SET told=0 WHERE taskId IN (?,?)').run(x, y);
  f.store.db.prepare('UPDATE agent_tasks SET cwd=? WHERE id IN (?,?)').run(f.repo, x, y);
  rmSync(join(row.path, 'node_modules'), { recursive: true, force: true });
  mkdirSync(join(`${row.path}.heya-clone`, '0'), { recursive: true });
  // y's path was made again by hand meanwhile: not heya's any more.
  rmSync(yRow.path, { recursive: true, force: true }); git(f.repo, 'worktree', 'prune');
  git(f.repo, 'worktree', 'add', '-q', '--detach', yRow.path);
  // The repository is free now: the first task is done.
  f.finish(a);
  const beforeRestart = f.startedIn(x).length;
  f.say(x, '接着'); f.say(y, '接着');
  await f.settle();
  assert.equal(f.store.agentTask(x)!.cwd, row.path);
  assert.equal(taskWorktree(f.store.db, x)!.told, 1);
  assert.ok(existsSync(join(row.path, 'node_modules', 'dep', 'index.js')));
  assert.equal(existsSync(`${row.path}.heya-clone`), false);
  const resumed = f.startedIn(x).slice(beforeRestart);
  assert.equal(resumed.length, 1);
  assert.match(resumed[0]!.text, /^接着$/m);
  assert.equal(f.store.currentAgentSession(taskLogical(x))!.cwd, row.path);
  // y is left where it was registered, and the worktree at its path left alone.
  assert.equal(f.store.agentTask(y)!.cwd, f.repo);
  assert.ok(taskWorktree(f.store.db, y)!.removedAt);
  assert.ok(existsSync(yRow.path));
});

test('a task closed while its worktree is made has it removed once that is done, with nothing else happening', async t => {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = fixture(t, async (source, target) => { await gate; execFileSync('/bin/cp', ['-R', source, target]); });
  const a = await f.start(f.repo);
  await f.router.pump(); f.confirm(a);
  const b = await f.start(f.repo);
  await f.router.pump();
  assert.deepEqual(await f.router.taskAction(b, 'close'), { status: 'closed' });
  assert.equal(f.store.agentTask(b)!.status, 'closed');
  release();
  await f.worktrees.settled(); await f.worktrees.settled();
  const row = taskWorktree(f.store.db, b)!;
  assert.ok(row.removedAt && row.trash);
  assert.equal(existsSync(row.path), false);
});

// heya's own checkout is live; a task there gets a worktree even with no one else in it.
test('a new task in a live repository gets a worktree of its own though nothing holds it; two at once each get one', async t => {
  const f = fixture(t, undefined, true);
  writeFileSync(join(f.repo, 'src', 'a.txt'), 'newer\n'); git(f.repo, ...ID, 'commit', '-q', '-am', 'newer');
  const head = git(f.repo, 'rev-parse', 'HEAD').trim();
  const a = await f.start(join(f.repo, 'src')), b = await f.start(f.repo);
  await f.router.pump();
  // Nothing went into the live checkout meanwhile, and nobody shows 「等目录」.
  assert.equal(f.startedIn(a).length + f.startedIn(b).length, 0);
  assert.equal(taskDirWait(f.store.db, a), undefined);
  await f.settle();
  for (const id of [a, b]) {
    const row = taskWorktree(f.store.db, id)!;
    assert.equal(row.path, join(f.home, 'code', `repo-wt-${id}`));
    assert.equal(row.baseHead, head);
    assert.equal(git(row.path, 'rev-parse', 'HEAD').trim(), head);
    assert.equal(f.store.currentAgentSession(taskLogical(id))!.cwd, id === a ? join(row.path, 'src') : row.path);
    const sent = f.startedIn(id);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /\[heya 设置\] .*repo 是线上目录（daemon 从这里跑，只用来拉最新代码和上线），heya 给这个任务开了自己的工作树 .*（分支 heya\/task-\d+，从 main 开出/);
    assert.match(sent[0]!.text, /再在主目录只跑 git merge --ff-only heya\/task-\d+ 合进 main/);
  }
  assert.equal(worktreeList(f.repo).length, 3);
  // Its next turns stay in its worktree: no second one.
  f.finish(a); f.say(a, '再改'); await f.settle();
  assert.equal(f.store.agentTask(a)!.cwd, join(f.home, 'code', `repo-wt-${a}`, 'src'));
  assert.equal(worktreeList(f.repo).length, 3);
});

test('a live repository: read-only tasks get one too; one in its own worktree, one that already worked there, and other repositories do not', async t => {
  const f = fixture(t, undefined, true);
  const ro = await f.start(f.repo, { dirFree: 'ro' }), own = await f.start(f.repo, { dirFree: 'worktree' });
  await f.settle();
  assert.ok(taskWorktree(f.store.db, ro));
  assert.equal(f.store.currentAgentSession(taskLogical(ro))!.cwd, taskWorktree(f.store.db, ro)!.path);
  assert.equal(taskWorktree(f.store.db, own), undefined);
  assert.equal(f.store.currentAgentSession(taskLogical(own))!.cwd, f.repo);
  // A task whose session already ran in the live checkout (opened before #624) stays there.
  f.finish(own); f.say(own, '接着改'); await f.settle();
  assert.equal(taskWorktree(f.store.db, own), undefined);
  const old = await f.start(f.repo);
  f.store.createAgentSession({ logical: taskLogical(old), kind: 'claude', agentName: 'agent-old', cwd: join(f.repo, 'src'), tokenHash: hashAgentToken(generateAgentToken()) }, 1);
  await f.settle();
  assert.equal(taskWorktree(f.store.db, old), undefined);
  assert.equal(f.store.agentTask(old)!.cwd, f.repo);
  // Another repository, free, works where it is, as before.
  const other = join(f.home, 'code', 'other');
  mkdirSync(other); git(other, 'init', '-q', '-b', 'main'); git(other, ...ID, 'commit', '-q', '--allow-empty', '-m', 'init');
  const plain = await f.start(other), notes = await f.start(f.plain);
  await f.settle();
  assert.equal(taskWorktree(f.store.db, plain), undefined);
  assert.equal(f.store.currentAgentSession(taskLogical(plain))!.cwd, other);
  assert.equal(f.store.currentAgentSession(taskLogical(notes))!.cwd, f.plain);
});

test('a task moved back into the live repository while its worktree is still there goes back into the worktree', async t => {
  const f = fixture(t, undefined, true);
  const a = await f.start(f.repo);
  await f.settle();
  const row = taskWorktree(f.store.db, a)!;
  f.finish(a);
  // Moved back, as a change of directory  would.
  assert.ok(f.store.moveAgentTask(a, f.repo, 2_000_000));
  f.say(a, '接着改');
  await f.settle();
  assert.equal(f.store.agentTask(a)!.cwd, row.path);
  assert.equal(f.store.currentAgentSession(taskLogical(a))!.cwd, row.path);
  assert.equal(worktreeList(f.repo).length, 2);
});

test('linked worktree 导出追加到 common info/exclude，主仓库与子目录都生效', async t => {
  const f = fixture(t), { ids, rows } = await three(f), row = rows[0]!;
  const output = join(f.home, 'run'); mkdirSync(output); writeFileSync(join(output, 'output.md'), '执行输出');
  const cwd = join(row.path, 'src'), exclude = join(f.repo, '.git', 'info', 'exclude');
  writeFileSync(exclude, '# 原有忽略规则\nlocal-only\n');
  const attachment = orderAttachment(f.store, ids[0]!, cwd, 1, { id: 1, run: output });
  orderAttachment(f.store, ids[0]!, cwd, 1, { id: 1, run: output });
  assert.equal(readFileSync(exclude, 'utf8'), '# 原有忽略规则\nlocal-only\n.heya-order-*\n');
  assert.ok(git(row.path, 'check-ignore', attachment).trim());
  writeFileSync(join(f.repo, '.heya-order-1-run-1.md'), '输出');
  assert.ok(git(f.repo, 'check-ignore', '.heya-order-1-run-1.md').trim());
  assert.equal((await inspectWorktree(row))?.dirty, 0);
});
test('已跟踪的同名前缀文件修改仍阻止工作树清理', async t => {
  const f = fixture(t), { rows } = await three(f), row = rows[0]!;
  const file = '.heya-order-user.md'; writeFileSync(join(row.path, file), '原文');
  git(row.path, 'add', file); git(row.path, ...ID, 'commit', '-q', '-m', '用户文件');
  writeFileSync(join(row.path, file), '修改');
  assert.equal((await inspectWorktree(row))?.dirty, 1);
});
