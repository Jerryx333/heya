import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIW_GRACE_MS, BACKGROUND_HOLD_MS, DirLock, workTreeRoot } from '../src/agent/dir-lock.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { startTask } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { taskPresentation } from '../src/channels/app/tasks.ts';
import { Store, taskLogical, type AgentSession } from '../src/store/index.ts';
import { taskDirFree, taskDirWait } from '../src/store/task-dir-lock.ts';

// docs/design/tasks.md「同一目录同时只让一个任务改」.
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });

function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-dir-lock-')));
  const previousHome = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  // heya's state directory sits beside the owner's code, as ~/.heya does.
  const heya = join(home, '.heya');
  mkdirSync(heya);
  const store = new Store(join(heya, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  // Two repositories, the first with a subdirectory and a linked worktree; a plain directory; heya's default task directory.
  const repo = join(home, 'code', 'repo'), other = join(home, 'code', 'other'), plain = join(home, 'notes'), tasks = join(heya, 'agent', 'tasks');
  for (const dir of [join(repo, 'src'), other, plain, tasks, join(home, 'aiw', 'inflight')]) mkdirSync(dir, { recursive: true });
  for (const dir of [repo, other]) { git(dir, 'init', '-q'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'); }
  const linked = join(home, 'code', 'repo-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', linked);
  let clock = 1_000_000, serial = 0;
  const prompts: string[] = [], gone = new Set<string>(), logs: string[] = [];
  const lock = new DirLock({ store, defaultCwd: tasks, now: () => clock, aiwState: join(home, 'aiw'), host: 'this-mac', home, log: line => { logs.push(line); } });
  const router = new AgentRouter({ home: heya, store, ownerUserId: 'owner', now: () => clock, log: () => {}, dirLock: lock,
    herdr: { async prompt(agent) { prompts.push(agent); }, async getAgent(name) { return gone.has(name) ? undefined : { pane_id: 'pane', agent_status: 'working' }; } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          const task = store.agentTask(Number(logical.slice(5)))!;
          const row = store.createAgentSession({ logical, kind: 'claude', agentName: `agent-${logical.replace(":", "-")}-${++serial}`, cwd: task.cwd, tokenHash: hashAgentToken(generateAgentToken()) }, clock);
          store.updateAgentSessionIds(row.id, { sessionId: `session-${logical}`, paneId: 'pane', workspaceId: `ws-${serial}` });
          store.setAgentSessionStatus(row.id, 'active', clock);
          session = store.agentSession(row.id)!;
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session: AgentSession) { store.setAgentSessionStatus(session.id, 'ended', clock); },
    } });
  const start = async (cwd: string, extra: Record<string, unknown> = {}) => {
    const result = await startTask({ title: `在 ${cwd.slice(home.length)} 干活`, prompt: '改点东西', cwd, ...extra },
      { store, defaultCwd: tasks, kinds: ['claude'], heyaHome: heya, destination: () => 'owner', now: () => clock, poke: () => {} });
    assert.ok(!('error' in result), JSON.stringify(result));
    return result.id;
  };
  // Whether the task's words went in: its session got a prompt.
  const started = (id: number) => prompts.some(agent => agent.startsWith(`agent-task-${id}-`));
  const inFlight = (id: number) => store.inFlightAgentRequests(taskLogical(id));
  // The turn's words reached the agent (a hook confirms them), then the turn ends.
  const confirm = (id: number) => store.transitionAgentRequests(inFlight(id).filter(r => r.status === 'sending').map(r => r.requestId), 'sent', undefined, clock);
  const finish = (id: number) => { confirm(id); store.transitionAgentRequests(inFlight(id).map(r => r.requestId), 'answered', undefined, clock); };
  const say = (id: number, text: string) => assert.ok(store.sendAgentTask(id, text, clock));
  return { home, heya, store, router, lock, repo, other, plain, tasks, linked, logs, gone, start, started, inFlight, confirm, finish, say,
    pump: () => router.pump(), tick: (ms: number) => { clock += ms; }, now: () => clock };
}

test('workTreeRoot: a repository by its top level, a linked worktree on its own, else the directory', t => {
  const f = fixture(t);
  assert.equal(workTreeRoot(join(f.repo, 'src'), f.home), f.repo);
  assert.equal(workTreeRoot(f.linked, f.home), f.linked);
  assert.equal(workTreeRoot(f.plain, f.home), f.plain);
  // Never above the owner's home, even where something there looks like a repository.
  mkdirSync(join(f.home, '.git'));
  assert.equal(workTreeRoot(f.plain, f.home), f.plain);
});

test('a second task in the same work tree waits until the first one\'s turn is over, and Heya shows whom it waits for', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  assert.ok(f.started(a));
  f.confirm(a);
  // In a subdirectory of the same repository: the same lock.
  const b = await f.start(join(f.repo, 'src'));
  await f.pump();
  assert.equal(f.started(b), false);
  const wait = taskDirWait(f.store.db, b)!;
  assert.deepEqual({ root: wait.root, holder: wait.holder }, { root: f.repo, holder: { kind: 'task', task: a, title: '在 /code/repo 干活' } });
  const shown = taskPresentation(f.store, f.store.agentTask(b)!, f.now());
  assert.equal(shown.displayState, 'working');
  assert.deepEqual(shown.dirWait, { dir: f.repo, since: wait.since, holder: wait.holder });
  // Waiting is not failing to start: ten minutes later nothing gave up on it.
  f.tick(11 * 60_000);
  await f.pump();
  assert.equal(f.started(b), false);
  assert.equal(f.store.agentRequest(`${taskLogical(b)}:1`)!.status, 'queued');
  // The first task's turn ends: the second starts on the next pass, with no wait left.
  f.finish(a);
  await f.pump();
  assert.ok(f.started(b));
  assert.equal(taskDirWait(f.store.db, b), undefined);
  assert.equal(taskPresentation(f.store, f.store.agentTask(b)!, f.now()).dirWait, undefined);
  // Now the first one waits for the second's turn.
  f.say(a, '再改一处');
  await f.pump();
  assert.equal(f.inFlight(a).length, 0);
  assert.equal(taskDirWait(f.store.db, a)?.holder.kind, 'task');
  assert.ok(f.logs.some(line => line.includes('"what":"wait"')) && f.logs.some(line => line.includes('"what":"go"')));
});

test('a task closed or whose process is killed lets the waiting one start', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  const b = await f.start(f.repo);
  await f.pump();
  assert.equal(f.started(b), false);
  assert.deepEqual(await f.router.taskAction(a, 'close'), { status: 'closed' });
  await f.pump();
  assert.ok(f.started(b));
  f.confirm(b);
  // Its process is killed mid-turn: the router's watch ends the turn, and the lock with it.
  const c = await f.start(f.repo);
  await f.pump();
  assert.equal(f.started(c), false);
  f.gone.add(f.store.currentAgentSession(taskLogical(b))!.agentName);
  f.tick(31_000);
  await f.pump();
  assert.equal(f.inFlight(b).length, 0);
  assert.ok(f.started(c));
});

test('different directories do not wait for each other; read-only, worktree and default-directory tasks never lock', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  const others = [await f.start(f.other), await f.start(f.plain), await f.start(f.linked)];
  const ro = await f.start(f.repo, { dirFree: 'ro' }), own = await f.start(f.repo, { dirFree: 'worktree' });
  await f.pump();
  for (const id of [...others, ro, own]) assert.ok(f.started(id), `#${id}`);
  assert.equal(taskDirFree(f.store.db, ro), 'ro');
  assert.equal(taskDirFree(f.store.db, own), 'worktree');
  // A read-only task in a turn holds nothing either.
  f.finish(a);
  await f.pump();
  for (const id of [ro, own]) f.confirm(id);
  const next = await f.start(f.repo);
  await f.pump();
  assert.ok(f.started(next));
  // Two tasks in the shared default directory.
  const d1 = await f.start(f.tasks), d2 = await f.start(f.tasks);
  await f.pump();
  assert.ok(f.started(d1) && f.started(d2));
  // Anything else is refused.
  assert.deepEqual(await startTask({ title: 'x', prompt: 'y', cwd: f.repo, dirFree: 'rw' },
    { store: f.store, defaultCwd: f.tasks, kinds: ['claude'], heyaHome: f.heya, destination: () => 'owner', now: f.now, poke: () => {} }), { error: 'dir-free' });
});

test('waiting tasks go in the order they began to wait; the owner can let one go ahead', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  const b = await f.start(f.repo);
  await f.pump();
  f.tick(1000);
  const c = await f.start(f.repo);
  await f.pump();
  assert.deepEqual(taskDirWait(f.store.db, c)?.holder, { kind: 'task', task: a, title: '在 /code/repo 干活' });
  f.finish(a);
  await f.pump();
  assert.ok(f.started(b));
  assert.equal(f.started(c), false);
  assert.equal(taskDirWait(f.store.db, c)?.holder.kind, 'task');
  // Heya's 放行: only for a task that waits.
  assert.deepEqual(await f.router.taskAction(b, 'go'), { error: 'task-state', status: 'running' });
  assert.deepEqual(await f.router.taskAction(c, 'go'), { status: 'running' });
  await f.pump();
  assert.ok(f.started(c));
  assert.equal(taskDirWait(f.store.db, c), undefined);
  assert.ok(f.logs.some(line => line.includes('"detail":"owner"')));
});

test('a task waits for a write dispatch aiw runs in its work tree, not for a read-only one or a dead one', async t => {
  const f = fixture(t);
  const inflight = (name: string, row: Record<string, unknown>) => writeFileSync(join(f.home, 'aiw', 'inflight', `${name}.json`),
    JSON.stringify({ pid: process.pid, host: 'this-mac', seat: 'codex', workdir: join(f.repo, 'src'), ro: false, timeout: 1800, started: new Date(f.now()).toISOString(), ...row }));
  inflight('1', { ro: true });
  inflight('2', { pid: 999_999_999 });
  inflight('3', { host: 'other-mac' });
  inflight('4', { started: new Date(f.now() - 1800_000 - AIW_GRACE_MS - 1000).toISOString() });
  const a = await f.start(f.repo);
  await f.pump();
  assert.ok(f.started(a));
  f.finish(a);
  await f.pump();
  inflight('5', {});
  f.say(a, '接着改');
  await f.pump();
  assert.equal(f.inFlight(a).length, 0);
  assert.deepEqual(taskDirWait(f.store.db, a)?.holder, { kind: 'aiw', seat: 'codex' });
  rmSync(join(f.home, 'aiw', 'inflight', '5.json'));
  await f.pump();
  assert.equal(f.inFlight(a).length, 1);
});

// codex-sol 评审 1-3.
test('a turn that ended takes its claim with it: new words to that task wait for the one let in meanwhile', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  const b = await f.start(f.repo);
  await f.pump();
  assert.equal(f.started(b), false);
  // A's process dies: its turn ends in the pass that lets B in, before A is seen idle.
  f.gone.add(f.store.currentAgentSession(taskLogical(a))!.agentName);
  f.tick(31_000);
  await f.pump();
  assert.ok(f.started(b));
  f.confirm(b);
  f.say(a, '再来');
  await f.pump();
  assert.equal(f.inFlight(a).length, 0, 'A does not go in beside B');
  assert.equal(taskDirWait(f.store.db, a)?.holder.kind, 'task');
});

test('a task moved to another directory mid-turn holds the one its session still works in', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  assert.ok(f.store.moveAgentTask(a, f.other, f.now()));
  // The lock is in memory: a new pass in a new daemon finds A only by its session.
  const fresh = new DirLock({ store: f.store, defaultCwd: f.tasks, now: f.now, home: f.home });
  const b = await f.start(f.repo), c = await f.start(f.other);
  assert.equal(fresh.wait(f.store.agentTask(b)!)?.holder.kind, 'task');
  assert.equal(fresh.wait(f.store.agentTask(c)!), undefined);
});

test('the owner cannot let a closed task go, and closing one drops its wait', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.confirm(a);
  const b = await f.start(f.repo);
  await f.pump();
  assert.ok(taskDirWait(f.store.db, b));
  assert.deepEqual(await f.router.taskAction(b, 'close'), { status: 'closed' });
  assert.equal(taskDirWait(f.store.db, b), undefined);
  assert.deepEqual(await f.router.taskAction(b, 'go'), { error: 'task-state', status: 'closed' });
  assert.equal(f.lock.go(b), false);
});

// live run: A sent `sleep 90` to the background and its turn ended at once; B wrote beside it.
test('work a task left running after its turn holds its work tree; a service or a stale record does not', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.finish(a);
  await f.pump();
  const session = f.store.currentAgentSession(taskLogical(a))!;
  const left = (items: Record<string, unknown>[]) => f.store.setAgentBackground(session.id, JSON.stringify(items));
  left([{ id: 'b1', kind: 'command', label: 'sleep', startedAt: f.now() }]);
  const b = await f.start(f.repo);
  await f.pump();
  assert.equal(f.started(b), false);
  assert.deepEqual(taskDirWait(f.store.db, b)?.holder, { kind: 'task', task: a, title: '在 /code/repo 干活', background: true });
  // A dev server it left up holds no one.
  left([{ id: 'b2', kind: 'command', label: 'vite', startedAt: f.now(), service: true }]);
  await f.pump();
  assert.ok(f.started(b));
  f.finish(b);
  await f.pump();
  // A background agent, past the hold: its record outlived it.
  left([{ id: 'b3', kind: 'agent', label: '研究员', startedAt: f.now() - BACKGROUND_HOLD_MS - 1 }]);
  const c = await f.start(f.repo);
  await f.pump();
  assert.ok(f.started(c));
});

// codex-sol 复核 1-2.
test('work left running holds its old directory after a move, and its own task does not queue behind those waiting for it', async t => {
  const f = fixture(t);
  const a = await f.start(f.repo);
  await f.pump();
  f.finish(a);
  await f.pump();
  const session = f.store.currentAgentSession(taskLogical(a))!;
  f.store.setAgentBackground(session.id, JSON.stringify([{ id: 'b1', kind: 'agent', label: '子代理', startedAt: f.now() }]));
  const b = await f.start(f.repo);
  await f.pump();
  assert.equal(taskDirWait(f.store.db, b)?.holder.kind, 'task');
  // New words to A: it goes on (its own work holds the tree), B still waits.
  f.say(a, '子代理还要这个');
  await f.pump();
  assert.equal(f.inFlight(a).length, 1);
  assert.equal(f.started(b), false);
  f.finish(a);
  await f.pump();
  // A moved to the shared directory, then to another repository: its session still works in the old one.
  for (const cwd of [f.tasks, f.other]) {
    assert.ok(f.store.moveAgentTask(a, cwd, f.now()));
    await f.pump();
    assert.equal(f.started(b), false, cwd);
  }
  f.store.setAgentBackground(session.id, null);
  await f.pump();
  assert.ok(f.started(b));
});
