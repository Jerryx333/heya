import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { hashAgentToken } from '../src/agent/token.ts';
import { Store } from '../src/store/index.ts';
import { setTaskDestination } from '../src/store/task-destinations.ts';

const fake = 'a'.repeat(64);
const old = 31 * 86_400_000;
const jq = spawnSync('jq', ['--version']).status === 0;

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-events-'));
  const path = join(home, 'heya.db');
  const store = new Store(path);
  const env = { PATH: process.env.PATH, HEYA_HOME: home, HOME: home, USERPROFILE: home };
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const task = (parent?: number, locked = false) => store.createAgentTask({
    title: '测试任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app',
    ...(parent === undefined ? {} : { parent }), ...(locked ? { lock: { makers: ['private'] } } : {}),
  }, () => '正文不会在事件里出现').id;
  const authorize = (logical: string) => store.db.prepare(`INSERT INTO agent_sessions
    (logical,kind,agentName,cwd,tokenHash,status,createdAt) VALUES (?,'claude','fake',?,?,'active',?)`)
    .run(logical, home, hashAgentToken(fake), Date.now());
  function cli(args: string[], token?: string) {
    const proc = spawn(process.execPath, ['src/cli.ts', ...args], {
      env: { ...env, ...(token === undefined ? {} : { HEYA_AGENT_TOKEN: token }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    let stdout = '', stderr = '', pending = '';
    type Frame = { type: string; code?: number; reason?: string; task?: number; field?: string; value?: string; running?: boolean; requestId?: string; at: number; v: number };
    const frames: Frame[] = [];
    const changes = new Set<() => void>();
    let readError: unknown;
    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      proc.once('error', reject);
      proc.once('close', (code, signal) => { resolve({ code, signal }); for (const notify of changes) notify(); });
    });
    proc.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (!args.includes('--json')) return;
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop()!;
      try {
        for (const line of lines) frames.push(JSON.parse(line));
      } catch (error) { readError = error; }
      for (const notify of changes) notify();
    });
    proc.stderr.on('data', chunk => { stderr += chunk; });
    const frame = (match: (frame: Frame) => boolean, ms = 4000) => new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => settle(new Error(`等待帧超时。stderr: ${stderr}`)), ms);
      function settle(error?: unknown, value?: Frame) {
        clearTimeout(timer);
        changes.delete(check);
        if (error) reject(error); else resolve(value!);
      }
      function check() {
        const value = frames.find(match);
        if (readError) settle(readError);
        else if (value) settle(undefined, value);
        else if (proc.exitCode !== null || proc.signalCode !== null) settle(new Error(`子进程已退出。stderr: ${stderr}`));
      }
      changes.add(check);
      check();
    });
    const result = async (expected: number) => {
      assert.deepEqual(await done, { code: expected, signal: null }, stderr);
      assert.ok(!stdout.includes(fake) && !stderr.includes(fake), '假 token 不能出现在输出中');
      if (args.includes('--json')) {
        assert.ifError(readError);
        assert.equal(pending, '');
        assert.ok(frames.every(item => item.v === 1));
        assert.equal(frames.at(-1)?.code, expected);
        if (jq) assert.equal(spawnSync('jq', ['-c', '.'], { input: stdout }).status, 0);
      }
      return { stdout, stderr, frames };
    };
    return { proc, frame, result, hello: () => frame(item => item.type === 'hello') };
  }
  const wait = (id: number, until: 'done' | 'closed', timeout = '4', token?: string) =>
    cli(['task', 'wait', String(id), '--until', until, '--timeout', timeout, '--json'], token);
  return { home, path, store, task, authorize, cli, wait, env };
}

test('初次快照识别已达成、缺号、锁定、关停及过期去向（1–3）', { timeout: 12_000 }, async t => {
  const f = fixture(t);
  const done = f.task(), closed = f.task(), locked = f.task(done, true), stale = f.task();
  setTaskDestination(f.store.db, done, 'done', '隐藏说明', Date.now(), 1);
  setTaskDestination(f.store.db, stale, 'done', '', Date.now(), 0);
  f.store.setAgentTaskStatus(closed, 'closed');
  f.store.setAgentTaskStatus(stale, 'stopped');
  f.authorize(`task:${done}`);
  await f.wait(done, 'done').result(0);
  await f.wait(closed, 'closed').result(0);
  await f.wait(closed, 'done').result(4);
  await f.wait(stale, 'done').result(4);
  await f.wait(999, 'done').result(3);
  await f.wait(closed, 'done', '4', fake).result(3);
  await f.wait(locked, 'closed', '4', fake).result(3);
  await f.cli(['events', '--json'], fake).result(1);
  await f.cli(['events', '--task', '999', '--json']).result(3);
});

test('超时从启动计时，任务等待只看目标任务（4）', { timeout: 8000 }, async t => {
  const f = fixture(t), root = f.task(), child = f.task(root);
  const start = performance.now();
  const waiting = f.wait(root, 'closed', '0.65');
  await waiting.hello();
  f.store.setAgentTaskStatus(child, 'closed');
  const { frames } = await waiting.result(2);
  assert.ok(performance.now() - start >= 600 && performance.now() - start < 2500);
  assert.equal(frames.length, 2);
});

const workerCode = `
  import { join } from 'node:path';
  import { acquireLock } from './src/daemon/lock.ts';
  import { Store } from './src/store/index.ts';
  const release = acquireLock(join(process.env.HEYA_HOME, 'daemon.lock'));
  const store = new Store(join(process.env.HEYA_HOME, 'heya.db'));
  process.send({ ready: true });
  process.on('message', id => {
    if (id) store.setAgentTaskStatus(id, 'closed');
    process.send({ at: Date.now() });
    store.close();
    release();
    process.disconnect();
  });
`;

function writer(t: TestContext, f: ReturnType<typeof fixture>) {
  const proc = spawn(process.execPath, ['--input-type=module', '-e', workerCode], { env: f.env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
  const message = () => new Promise<{ at: number }>(resolve => proc.once('message', resolve));
  const ready = message();
  const closed = new Promise<number | null>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('exit', resolve);
  });
  return { ready, async finish(task?: number) {
    const committed = message();
    proc.send(task ?? 0);
    const result = await committed;
    assert.equal(await closed, 0);
    return result.at;
  } };
}

test('真实锁进程退出再取锁，同一个 CLI 等到结果（5）', { timeout: 12_000 }, async t => {
  const f = fixture(t), id = f.task();
  const first = writer(t, f);
  await first.ready;
  const waiting = f.wait(id, 'closed'), events = f.cli(['events', '--json']);
  await Promise.all([waiting.hello(), events.hello()]);
  await first.finish();
  await events.frame(frame => frame.type === 'daemon' && frame.running === false);
  const second = writer(t, f);
  await second.ready;
  await events.frame(frame => frame.type === 'daemon' && frame.running === true);
  await second.finish(id);
  await waiting.result(0);
  events.proc.kill('SIGTERM');
  await events.result(0);
});

test('两个 CLI 都能在提交后识别一闪而过的达成（6–7）', { timeout: 10_000 }, async t => {
  const f = fixture(t), id = f.task();
  const a = f.wait(id, 'done'), b = f.wait(id, 'done'), closing = f.wait(id, 'closed');
  await Promise.all([a.hello(), b.hello(), closing.hello()]);
  f.store.db.exec('BEGIN');
  setTaskDestination(f.store.db, id, 'done', '', Date.now(), 1);
  f.store.enqueueAgentRequest({ requestId: 'new-round', logical: `task:${id}`, destination: 'app', replyTo: 'app', content: '再查一项' });
  f.store.setAgentTaskStatus(id, 'closed');
  f.store.db.prepare("UPDATE agent_tasks SET status='idle',closedAt=NULL WHERE id=?").run(id);
  f.store.db.exec('COMMIT');
  await Promise.all([a.result(0), b.result(0), closing.result(0)]);
  assert.equal(f.store.agentTask(id)?.status, 'idle');
});

test('真实 CLI 两秒内收到另一进程提交的事件，逐行 JSON 和 jq（8–9）', { timeout: 10_000 }, async t => {
  const f = fixture(t), id = f.task(), worker = writer(t, f);
  await worker.ready;
  const events = f.cli(['events', '--task', String(id), '--json']);
  await events.hello();
  const commit = worker.finish(id);
  const observed = events.frame(frame => frame.type === 'task' && frame.value === 'closed', 2000).then(frame => {
    assert.equal(frame.task, id);
    return Date.now();
  });
  const [at, received] = await Promise.all([commit, observed]);
  assert.ok(received - at < 2000);
  events.proc.kill('SIGINT');
  assert.equal((await events.result(0)).frames.at(-1)?.reason, 'interrupted');
});

test('换库及凭据失效返回 5，逐行过滤任务树和锁定事件（10–11）', { timeout: 10_000 }, async t => {
  const f = fixture(t), root = f.task(), child = f.task(root), locked = f.task(root, true), other = f.task();
  f.authorize(`task:${root}`);
  const events = f.cli(['events', '--task', String(root), '--json'], fake);
  await events.hello();
  f.store.setAgentTaskStatus(locked, 'idle');
  f.store.setAgentTaskStatus(other, 'idle');
  f.store.setAgentTaskStatus(child, 'idle');
  const requestId = `task-report:${fake}`;
  f.store.enqueueAgentRequest({ requestId, logical: 'main', destination: 'app', replyTo: `task:${child}`,
    content: '正文不会在事件里出现', provenance: { kind: 'task', task: child, event: 'report' } });
  const report = await events.frame(frame => frame.type === 'report');
  assert.equal(report.requestId, 'task-report:***');
  f.store.db.exec("UPDATE agent_sessions SET status='ended'");
  const { frames, stdout } = await events.result(5);
  assert.deepEqual(frames.filter(frame => frame.task !== undefined).map(frame => frame.task), [child, child]);
  assert.ok(!stdout.includes('正文不会在事件里出现'));
  const waiting = f.wait(root, 'closed');
  await waiting.hello();
  renameSync(f.path, join(f.home, 'old.db'));
  new DatabaseSync(f.path).close();
  await waiting.result(5);
});

test('清理水位、旧库缺表与事务回滚（附加）', { timeout: 10_000 }, async t => {
  const f = fixture(t), id = f.task();
  const stream = f.cli(['events', '--json']), waiting = f.wait(id, 'closed');
  await Promise.all([stream.hello(), waiting.hello()]);
  f.store.db.exec('BEGIN');
  f.store.setAgentTaskStatus(id, 'closed');
  f.store.db.exec('ROLLBACK');
  f.store.setAgentTaskStatus(id, 'idle');
  f.store.cleanup(Date.now() + old, '2026-11-26');
  await stream.frame(frame => frame.type === 'reset');
  await waiting.result(5);
  f.store.setAgentTaskStatus(id, 'closed');
  await stream.frame(frame => frame.value === 'closed');
  stream.proc.kill('SIGTERM');
  await stream.result(0);
  f.store.db.exec('DROP TABLE agent_task_changes');
  assert.match((await f.cli(['events', '--json']).result(1)).stderr, /重启 daemon/);
  assert.equal(f.store.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_task_changes'").get(), undefined);
});

test('JSON 帮助和规格覆盖所有 CLI 解析入口（12）', { timeout: 8000 }, async t => {
  const f = fixture(t);
  // Pair command spellings with the actual argument branches. Windows and
  // doctor can invoke system tooling, so audit their parsers without calling them.
  const sources: Record<string, string[]> = {
    'cli.ts': ['status', 'outbox list', 'memory list', 'plugins', 'task audit <编号>', 'privacy', 'toolkit'],
    'agent/task-events.ts': ['events', 'events --task <编号>', 'task wait <编号> --until done|closed'],
    'agent/shadow-report.ts': ['shadow summary'],
    'agent/shadow-rework.ts': ['shadow rework'],
    'agents/cli.ts': ['agents migrate --dry-run'],
    'cloud/cli.ts': ['app cloud status'],
    'deploy/cli.ts': ['deploy', 'deploy status', 'deploy rollback'],
    'merge/identity.ts': ['merge', 'merge status'],
    'review/cli.ts': ['review status', 'review pending', 'todo list'],
    'seats/cli.ts': ['seat list'],
    'settings/cli.ts': ['settings', 'team rules', 'ai list'],
    'setup/cli.ts': ['doctor'],
    'setup/heya-doctor.ts': ['doctor --heya'],
    'setup/windows-setup.ts': ['setup windows check', 'setup windows status', 'setup windows ensure-tool <工具>',
      'setup windows init --agent claude|codex', 'setup windows probe-account <分身>', 'setup windows apply-account <分身>'],
    'skills/cli.ts': ['skills', 'skills list'],
  };
  // load-gate.ts 将 --json 传给 aiw slot --check 子进程。
  // offline-recovery.ts 只认出 `heya status|doctor --json` 这类免审命令，不解析参数。
  // merge/service-cli.ts 将内部状态查询转成共享解析器接受的 JSON 请求。
  // windows-hc-service.ts 将 --json 传给 hc 子进程。
  const external = ['agent/approval-card.ts', 'agent/artifact-review.ts', 'agent/load-gate.ts', 'agent/offline-recovery.ts', 'agent/once.ts', 'agent/repository-guard.ts', 'feishu/guard.ts', 'merge/service-cli.ts', 'platform/windows-hc-service.ts', 'platform/windows-hc.ts', 'toolkit/index.ts'];
  const parsers = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter(path => path.endsWith('.ts') && /['"]--json['"]/.test(readFileSync(join('src', path), 'utf8'))).sort();
  assert.deepEqual(parsers, [...Object.keys(sources), ...external].sort());
  for (const [file, commands] of Object.entries(sources)) {
    const source = readFileSync(join('src', file), 'utf8');
    const router = ['src/cli.ts', 'src/app/cli.ts'].map(path => readFileSync(path, 'utf8')).join('\n');
    for (const command of commands) {
      const tokens = command.split(' ').filter(word => /^[a-z-]+$/.test(word));
      assert.ok(tokens.every(token => source.includes(`'${token}'`) || router.includes(`'${token}'`)), `${command} 未找到对应解析分支 ${file}`);
    }
  }
  const { stdout } = await f.cli(['help', 'json']).result(0);
  const doc = readFileSync('docs/spec/core.md', 'utf8').replaceAll('\\|', '|');
  const rows = (text: string) => [...text.matchAll(/^\| `heya (.+) --json` \| (.+) \|$/gm)].map(match => [match[1], match[2]]);
  assert.deepEqual(rows(stdout).map(([command]) => command).sort(), Object.values(sources).flat().sort());
  assert.deepEqual(rows(stdout), rows(doc));
  for (const command of ['status', 'outbox list', 'memory list', 'plugins', 'privacy', 'toolkit',
    'app cloud status', 'review status', 'review pending', 'todo list', 'shadow summary']) {
    const call = spawnSync(process.execPath, ['src/cli.ts', ...command.split(' '), '--json'], { env: f.env, encoding: 'utf8', timeout: 3000 });
    assert.equal(call.status, 0, `${command}: ${call.stderr}`);
    assert.doesNotThrow(() => JSON.parse(call.stdout), command);
  }
});

test('独立评审复核：锁定的自己任务报 3、无效 token 不升主人、EPIPE 退 0、非忙读错误退 5', { timeout: 15_000 }, async t => {
  const f = fixture(t), own = f.task(undefined, true), open = f.task();
  f.authorize(`task:${own}`);
  // 锁定任务只给主人：代理自己的任务被锁定，也按找不到报 3。
  await f.wait(own, 'closed', '4', fake).result(3);
  // 无效 token：格式对但查不到、格式不对、空串，都报错退出 1，不按主人处理。
  await f.cli(['events', '--json'], 'b'.repeat(64)).result(1);
  await f.cli(['events', '--json'], 'not-a-token').result(1);
  await f.cli(['events', '--json'], '').result(1);
  // stdout 被关掉：下一次写时安静地以 0 退出，stderr 为空。
  const piped = spawn(process.execPath, ['src/cli.ts', 'events', '--json'], { env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (piped.exitCode === null) piped.kill('SIGKILL'); });
  let err = '';
  piped.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
  await new Promise<void>(resolve => piped.stdout.once('data', () => resolve()));
  piped.stdout.destroy();
  const exited = new Promise<number | null>(resolve => piped.once('close', code => resolve(code)));
  for (let i = 0; i < 20 && piped.exitCode === null; i++) {
    f.store.setAgentTaskStatus(open, i % 2 ? 'running' : 'idle');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(await exited, 0);
  assert.equal(err, '');
  // 等待中读出非忙错误（日志表没了）：不被当成忙吞掉，以 5 退出。
  const waiting = f.wait(open, 'closed', '6');
  await waiting.hello();
  f.store.db.exec('ALTER TABLE agent_task_changes RENAME TO agent_task_changes_gone');
  assert.equal((await waiting.result(5)).frames.at(-1)?.reason, 'lost');
});
