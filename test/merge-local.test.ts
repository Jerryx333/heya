import { repositoryId } from '../src/merge/identity.ts';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';
import { renderMergeAgent } from '../src/daemon/launchd.ts';
import test, { type TestContext } from 'node:test';
import { productionNode, runGates } from '../src/deploy/check.ts';
import { withTestSlot } from '../src/deploy/lock.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { compareGates } from '../src/merge/compare.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { grantMerge, mergeBinding } from '../src/merge/approval.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { inspectMerge, runLocalMerge, stageMerge } from '../src/merge/local.ts';
import { mergeRow, openMerges, resetInterruptedMerges, runMergeQueue, submitMerge, type MergeRow } from '../src/merge/queue.ts';

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-merge-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'), remote = join(root, 'remote.git'), home = join(root, 'home');
  mkdirSync(source);
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(source, 'init', '-b', 'main');
  git(source, 'config', 'user.name', 'Fixture');
  git(source, 'config', 'user.email', 'fixture@example.invalid');
  git(source, 'config', 'core.hooksPath', '/dev/null');
  git(source, 'remote', 'add', 'origin', remote);
  const write = (file: string, content: string) => writeFileSync(join(source, file), content);
  const commit = (message: string) => {
    git(source, 'add', '-A');
    git(source, 'commit', '-m', message);
    return git(source, 'rev-parse', 'HEAD');
  };
  mkdirSync(join(source, 'scripts'));
  mkdirSync(join(source, 'test'));
  write('package.json', '{"name":"merge-fixture","version":"1.0.0","type":"module","scripts":{"typecheck":"node diagnostic.cjs"}}');
  write('package-lock.json', '{"name":"merge-fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"merge-fixture","version":"1.0.0"}}}');
  write('.gitignore', 'node_modules/\n.marker\n');
  write('diagnostic.cjs', '');
  write('scripts/test.mjs', `
    import { spawnSync } from 'node:child_process';
    const files = process.argv.slice(4);
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...(files.length ? files : ['test/**/*.test.ts'])], { stdio: 'inherit' });
    process.exitCode = run.status ?? 2;
  `);
  write('test/known.test.ts', `import test from 'node:test'; test('known', () => { throw new Error('known'); });`);
  write('change.txt', 'base\n');
  const base = commit('base');
  git(source, 'push', 'origin', 'main');
  git(source, 'switch', '-c', 'task-217');
  const log: string[] = [];
  const gates = [['npm', 'run', 'typecheck'], [productionNode, 'scripts/test.mjs', '-j', '1']];
  const merge = (input?: string, overrides?: Partial<Parameters<typeof runLocalMerge>[3]>) =>
    runLocalMerge(home, source, input, { gates, log: line => log.push(line), ...overrides });
  return { root, source, remote, home, write, commit, base, merge, log };
}

function addGoModule(f: ReturnType<typeof fixture>) {
  mkdirSync(join(f.source, 'apps/desktop'), { recursive: true });
  f.write('apps/desktop/go.mod', 'module mergefixture\n\ngo 1.27.3\n');
  f.write('apps/desktop/main.go', 'package mergefixture\n');
}

test('主线失败按提交缓存，仅复跑新增失败所在文件', async t => {
  const f = fixture(t);
  f.write('test/new.test.ts', `import test from 'node:test';
    test('outer', async t => { await t.test('added', () => { throw Error('new'); }); });`);
  f.commit('add a new failure');
  const result = await f.merge('task-217');
  assert.equal(result.status, 'failed');
  if (result.status !== 'failed') return;
  assert.equal(result.known, 1);
  assert.deepEqual(result.failures, ['test/new.test.ts · outer > added']);
  const matching = f.log.filter(line => line.startsWith('门槛 ') && line.includes('scripts/test.mjs'));
  assert.deepEqual(matching.map(line => line.split('-j 1')[1]), ['', ' test/known.test.ts', '', ' test/new.test.ts']);
  assert.equal(git(f.remote, 'rev-parse', 'main'), f.base);
  assert.equal(git(f.remote, 'rev-parse', result.staging), result.head);
  assert.deepEqual(readdirSync(join(f.home, 'merge-repo')), []);
  const db = new DatabaseSync(join(f.home, 'heya.db'));
  try {
    const row = db.prepare('SELECT "commit", failures_json FROM test_results').get();
    assert.equal(row?.commit, f.base);
    assert.match(String(row?.failures_json), /test\/known.test.ts/);
  } finally { db.close(); }
  f.log.length = 0;
  await f.merge();
  assert.equal(f.log.filter(line => line.startsWith('门槛 ') && line.includes('scripts/test.mjs')).length, 2);
});

test('新增偶发失败重跑通过并列入 CLI 报告', async t => {
  const f = fixture(t);
  addGoModule(f);
  const base = f.commit('add Go module');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('test/flaky.test.ts', `import test from 'node:test';
    import { existsSync, writeFileSync } from 'node:fs';
    test('flaky', () => { if (!existsSync('.marker')) { writeFileSync('.marker', 'seen'); throw Error('once'); } });`);
  f.commit('add flaky test');
  const result = await f.merge();
  assert.equal(result.status, 'passed');
  assert.ok(f.log.some(line => line.endsWith('-j 1 test/flaky.test.ts')));
  assert.ok('flaky' in result);
  assert.deepEqual(result.flaky, ['test/flaky.test.ts · flaky']);
  const cli = new URL('../src/cli.ts', import.meta.url);
  const report = execFileSync(process.execPath, [cli.pathname, 'merge', '--local'], {
    cwd: f.source, env: { ...process.env, HEYA_HOME: f.home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.match(report, /首跑挂、重跑过 \["test\/flaky.test.ts · flaky"\]/);
});

test('专用克隆无法读取发起仓库未推送的对象', async t => {
  const f = fixture(t);
  const tree = git(f.source, 'rev-parse', 'HEAD^{tree}');
  const local = git(f.source, 'commit-tree', tree, '-m', 'local only');
  git(f.source, 'branch', 'local-only', local);
  const content = `import test from 'node:test';
    import { execFileSync } from 'node:child_process';
    test('needs local object', () => execFileSync('git', ['cat-file', '-e', '${local}^{commit}'], { stdio: 'pipe' }));`;
  f.write('test/object.test.ts', content);
  f.commit('refer to local-only sha');
  assert.equal(git(f.source, 'cat-file', '-t', local), 'commit');
  assert.throws(() => git(f.remote, 'cat-file', '-t', local));
  const worktree = join(f.root, 'linked');
  git(f.source, 'worktree', 'add', '--detach', worktree, 'task-217');
  assert.equal(readFileSync(join(worktree, 'test/object.test.ts'), 'utf8'), content);
  const result = await f.merge(worktree);
  assert.equal(result.status, 'failed');
  assert.ok('failures' in result);
  assert.deepEqual(result.failures, ['test/object.test.ts · needs local object']);
});

test('变基中止时通过 CLI 报告冲突文件', t => {
  const f = fixture(t);
  f.write('change.txt', 'candidate\n');
  const head = f.commit('candidate');
  git(f.source, 'switch', 'main');
  f.write('change.txt', 'main\n');
  const base = f.commit('main moves');
  git(f.source, 'push', 'origin', 'main');
  const cli = new URL('../src/cli.ts', import.meta.url);
  assert.throws(() => execFileSync(process.execPath, [decodeURIComponent(cli.pathname), 'merge', '--local', 'task-217'], {
    cwd: f.source, env: { ...process.env, HEYA_HOME: f.home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }), (error: unknown) => {
    const result = error as { status: number; stdout: string; stderr: string };
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /变基冲突 \["change.txt"\]/);
    assert.match(result.stdout, new RegExp(head));
    return true;
  });
  assert.equal(git(f.source, 'rev-parse', 'HEAD'), base);
  assert.equal(git(f.remote, 'rev-parse', 'main'), base);
  assert.deepEqual(readdirSync(join(f.home, 'merge-repo')), []);
});

test('类型检查忽略行列移动，仍拦新增诊断并执行测试门槛', async t => {
  const f = fixture(t);
  const diagnostic = (lines: string[]) => `console.log(${JSON.stringify(lines.join('\n'))}); process.exitCode = 1;`;
  f.write('diagnostic.cjs', diagnostic(['src/a.ts(2,3): error TS2322: baseline']));
  const base = f.commit('existing type failure');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('diagnostic.cjs', diagnostic([
    'src/a.ts(8,3): error TS2322: baseline',
    'src/b.ts(4,1): error TS2304: candidate',
  ]));
  f.commit('new type failure');
  const result = await f.merge();
  assert.equal(result.status, 'failed');
  assert.ok('failures' in result);
  assert.equal(result.known, 2);
  assert.deepEqual(result.failures, ['src/b.ts: error TS2304: candidate']);
  assert.equal(f.log.filter(line => line.startsWith('门槛 ') && line.includes('scripts/test.mjs')).length, 3);
  assert.equal(f.log.filter(line => line === '门槛 npm run typecheck').length, 4);
});

test('A/C：真实 tsc 退出 2，同消息在另一行多一次即新增', async t => {
  const f = fixture(t);
  const path = new URL('../node_modules/typescript/bin/tsc', import.meta.url).pathname;
  const gate = [productionNode, path, '--noEmit', '--pretty', 'false', 'bad.ts'];
  const revision = (count: number) => {
    f.write('bad.ts', 'let value: number;\n' + 'value = "wrong";\n'.repeat(count));
    return f.commit(`type errors: ${count}`);
  };
  const base = revision(1), candidate = revision(2);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const result = await compareGates(db, base, candidate, [gate], async (rev, gates) => {
    git(f.source, 'checkout', '--detach', rev);
    const results = await runGates(f.source, gates, { log() {} });
    assert.equal(results[0].code, 2);
    return results;
  }, { baselineGates: [gate], versions: { node: process.version } });
  assert.equal(result.known, 1);
  assert.deepEqual(result.failures, ["bad.ts: error TS2322: Type 'string' is not assignable to type 'number'."]);
});

test('经符号链接路径跑测试门槛时仍按用例认失败，不判整体失败', async t => {
  const f = fixture(t);
  const link = join(f.root, 'linked-source');
  symlinkSync(f.source, link);
  const [result] = await runGates(link, [[productionNode, 'scripts/test.mjs', '-j', '1']], { log() {}, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.equal(result.code, 1);
  assert.deepEqual(result.failures, [{ name: 'test/known.test.ts · known', testFile: 'test/known.test.ts' }]);
});

test('B：前一条 typecheck 失败时，后续独立门槛仍拦新增诊断', async t => {
  const f = fixture(t);
  const manifest = JSON.parse(readFileSync(join(f.source, 'package.json'), 'utf8'));
  manifest.scripts.typecheck = 'node diagnostic.cjs && node later.cjs';
  f.write('package.json', JSON.stringify(manifest));
  addGoModule(f);
  f.write('diagnostic.cjs', 'console.error("settings: 已知"); process.exitCode = 1;');
  f.write('later.cjs', '');
  const base = f.commit('first step fails');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('later.cjs', 'console.error("settings: 新增"); process.exitCode = 1;');
  f.commit('later step fails');
  const result = await runLocalMerge(f.home, f.source, undefined, { log() {} });
  assert.equal(result.status, 'failed');
  assert.ok('failures' in result);
  assert.deepEqual(result.failures, ['settings: 新增']);
});

test('候选从 typecheck 删除一步时仍执行主线的该步骤', async t => {
  const f = fixture(t);
  const manifest = JSON.parse(readFileSync(join(f.source, 'package.json'), 'utf8'));
  manifest.scripts.typecheck += ' && node later.cjs';
  f.write('package.json', JSON.stringify(manifest));
  addGoModule(f);
  f.write('later.cjs', '');
  const base = f.commit('add baseline check');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  manifest.scripts.typecheck = 'node diagnostic.cjs';
  f.write('package.json', JSON.stringify(manifest));
  f.write('later.cjs', 'console.error("settings: 新增"); process.exitCode = 1;');
  f.commit('omit failing check');
  const result = await f.merge(undefined, { gates: undefined });
  assert.equal(result.status, 'failed');
  assert.ok('failures' in result);
  assert.deepEqual(result.failures, ['settings: 新增']);
});

test('同一诊断脚本在主线和候选同一行抛异常时无法比对', async t => {
  const f = fixture(t);
  f.write('diagnostic.ts', '\nthrow new Error("检查脚本崩溃");\n');
  const base = f.commit('base check crashes');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('change.txt', 'candidate\n');
  f.commit('candidate check still crashes');
  const gates = [[productionNode, 'diagnostic.ts']];
  await assert.rejects(f.merge(undefined, { gates }), /diagnostic\.ts 无法比对.*需人工检查/);
});

test('D：同文件同名用例多失败一次即新增', async t => {
  const f = fixture(t);
  f.write('test/known.test.ts', `import test from 'node:test';\n`
    + `test('duplicate', () => { throw Error('first'); });\n`);
  const base = f.commit('one failing duplicate');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('test/known.test.ts', readFileSync(join(f.source, 'test/known.test.ts'), 'utf8')
    + `test('duplicate', () => { throw Error('second'); });`);
  f.commit('second failing duplicate');
  const result = await f.merge();
  assert.equal(result.status, 'failed');
  assert.ok('failures' in result);
  assert.deepEqual(result.failures, ['test/known.test.ts · duplicate']);
});

test('同一测试文件在主线和候选都崩溃时要求人工检查', async t => {
  const f = fixture(t);
  f.write('test/crash.test.ts', 'throw Error("base");');
  const base = f.commit('base crash');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('test/crash.test.ts', 'throw Error("candidate");');
  f.commit('candidate crash');
  await assert.rejects(f.merge(), /无法比对.*test\/crash.test.ts.*需人工检查/);
});

test('Go 按包比对：编译失败不掩盖其他包，同一包两边都不能构建需人工检查', async t => {
  const f = fixture(t);
  const root = join(f.source, 'apps/desktop');
  mkdirSync(join(root, 'broken'), { recursive: true });
  mkdirSync(join(root, 'other'));
  f.write('apps/desktop/go.mod', 'module mergefixture\n\ngo 1.27.3\n');
  f.write('apps/desktop/broken/broken.go', 'package broken\nvar _ = undefinedName\n');
  const base = f.commit('broken package');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('apps/desktop/other/other_test.go', 'package other\nimport "testing"\nfunc TestNew(t *testing.T) { t.Fail() }\n');
  f.commit('other package fails too');
  const [result] = await runGates(f.source, [['go', 'test', '-json', '-p', '1', './...']], { log() {} });
  assert.equal(result.code, 1);
  assert.equal(result.failures.find(f => f.unit === 'mergefixture/broken')?.whole, true);
  assert.match(result.failures.find(f => f.unit === 'mergefixture/broken')?.name ?? '', /undefinedName/);
  assert.ok(result.failures.some(f => f.name === 'mergefixture/other · TestNew'));

  const gates = [['go', 'test', '-json', '-count=1', '-p', '1', './...']];
  await assert.rejects(f.merge(undefined, { gates }), /无法比对.*mergefixture\/broken.*需人工检查/);
  f.write('apps/desktop/broken/broken.go', 'package broken\n');
  f.commit('repair broken package');
  const report = await f.merge(undefined, { gates });
  assert.ok('failures' in report);
  assert.deepEqual(report.failures, ['mergefixture/other · TestNew']);
  const db = new DatabaseSync(join(f.home, 'heya.db'));
  t.after(() => db.close());
  const row = db.prepare('SELECT gates FROM test_results').get();
  assert.equal(JSON.parse(String(row?.gates)).go, execFileSync('go', ['version'], { cwd: root, encoding: 'utf8' }).trim());
});

test('主线偶发失败不进基线，缓存过期重测，缓存键取实际 Node', async t => {
  const f = fixture(t);
  f.write('test/known.test.ts', `import test from 'node:test';
    import { existsSync, writeFileSync } from 'node:fs';
    test('sometimes', () => { if (!existsSync('.marker')) { writeFileSync('.marker', 'yes'); throw Error('once'); } });`);
  const base = f.commit('sometimes fails');
  git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
  f.write('test/known.test.ts', `import test from 'node:test'; test('sometimes', () => { throw Error('always'); });`);
  f.commit('always fails');
  const actual = await f.merge();
  assert.ok('failures' in actual);
  assert.equal(actual.known, 0);
  assert.deepEqual(actual.failures, ['test/known.test.ts · sometimes']);
  const db = new DatabaseSync(join(f.home, 'heya.db'));
  t.after(() => db.close());
  const row = db.prepare('SELECT gates FROM test_results').get();
  assert.equal(JSON.parse(String(row?.gates)).node, execFileSync(productionNode, ['--version'], { encoding: 'utf8' }).trim());
  db.exec('UPDATE test_results SET at = 0');
  f.log.length = 0;
  await f.merge();
  assert.equal(f.log.filter(line => line.startsWith('门槛 ') && line.includes('scripts/test.mjs')).length, 4);
});

test('持锁时保留检出并回报并发，解锁后清理遗留检出', async t => {
  const f = fixture(t);
  const pool = join(f.home, 'merge-repo');
  mkdirSync(join(pool, 'check-stale'), { recursive: true });
  const release = acquireLock(join(f.home, 'merge-local.lock'));
  try {
    await assert.rejects(f.merge(), /已有合入校验在跑/);
    assert.deepEqual(readdirSync(pool), ['check-stale']);
  } finally { release(); }
  await f.merge();
  assert.deepEqual(readdirSync(pool), []);
});

test('同名普通目录按分支解析，实际工作树同名时报歧义', async t => {
  const f = fixture(t);
  mkdirSync(join(f.source, 'task-217'));
  git(f.source, 'tag', 'task-217', 'main');
  f.write('change.txt', 'branch\n');
  const branch = f.commit('branch has its own commit');
  const report = await f.merge('task-217');
  assert.equal(report.status, 'passed');
  assert.equal(report.head, branch);
  rmSync(join(f.source, 'task-217'), { recursive: true });
  git(f.source, 'worktree', 'add', '--detach', 'task-217', 'main');
  await assert.rejects(f.merge('task-217'), /同时指向分支和工作树/);
  assert.equal((await f.merge('refs/heads/task-217')).status, 'passed');
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  test(`${signal} 终止 Node 测试进程组并清理检出`, { timeout: 20_000 }, async t => {
    const f = fixture(t);
    mkdirSync(join(f.source, 'apps/desktop'), { recursive: true });
    mkdirSync(join(f.source, 'src/platform'), { recursive: true });
    f.write('apps/desktop/go.mod', 'module mergefixture\n\ngo 1.27.3\n');
    f.write('src/platform/index.ts', `
      import { spawn } from 'node:child_process';
      export const localProcesses = {
        spawnDetached: (file, args, options) => spawn(file, args, { ...options, detached: true }),
        killTree: (pid, signal) => process.kill(-pid, signal),
      };
    `);
    f.write('src/platform/legacy-brand.ts', 'export function clearLegacyEnvironment() {}');
    f.write('scripts/test.mjs', readFileSync(new URL('../scripts/test.mjs', import.meta.url), 'utf8'));
    f.write('test/known.test.ts', `
      import { writeFileSync } from 'node:fs';
      import test from 'node:test';
      test('waiting', () => new Promise(() => {
        process.on('SIGTERM', () => {});
        process.on('SIGINT', () => {});
        writeFileSync(${JSON.stringify(join(f.root, 'pid'))}, String(process.pid));
        setInterval(() => {}, 500);
      }));
    `);
    const base = f.commit('wait in a test process');
    git(f.source, 'push', 'origin', `${base}:refs/heads/main`);
    const cli = new URL('../src/cli.ts', import.meta.url);
    const child = spawn(process.execPath, [cli.pathname, 'merge', '--local'], {
      cwd: f.source, env: { ...process.env, HEYA_HOME: f.home }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = once(child, 'close');
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    child.stdout.resume();
    const pidPath = join(f.root, 'pid');
    let testPid: number | undefined;
    t.after(() => {
      if (child.exitCode === null) child.kill();
      if (testPid) {
        try { process.kill(testPid, 'SIGKILL'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      }
    });
    for (let i = 0; i < 100 && !existsSync(pidPath) && child.exitCode === null; i++) await delay(50);
    assert.ok(existsSync(pidPath), stderr);
    const pid = testPid = Number(readFileSync(pidPath, 'utf8'));
    child.kill(signal);
    assert.equal((await exited)[0], 1, stderr);
    assert.match(stderr, new RegExp(`合入校验收到 ${signal}`));
    assert.deepEqual(readdirSync(join(f.home, 'merge-repo')), []);
    for (let i = 0; i < 40; i++) {
      try { process.kill(pid, 0); }
      catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH');
        testPid = undefined;
        return;
      }
      await delay(50);
    }
    assert.fail('测试进程仍存活');
  });
}

function queueFixture(t: TestContext) {
  const f = fixture(t);
  const db = openMerges(f.home);
  t.after(() => db.close());
  const reports: MergeRow[] = [];
  const submit = async (cwd: string, host: string, task: number, input?: string) => {
    const target = await inspectMerge(cwd, input);
    return submitMerge(db, f.home, { ...await stageMerge(target), patch: target.patch }, host, task);
  };
  const worker = (overrides?: Partial<Parameters<typeof runMergeQueue>[1]>) =>
    runMergeQueue(db, { home: f.home, cwd: f.source, remote: f.remote, log: () => {},
      gates: [[productionNode, 'scripts/test.mjs', '-j', '1']],
      report: async row => { reports.push(row); }, ...overrides });
  return { ...f, db, reports, submit, worker };
}

test('合入队列核对真实仓库路径，并区分旧单、仓库不符和空补丁', async t => {
  const f = queueFixture(t);
  const old = await f.submit(f.source, 'local', 42);
  f.db.prepare('UPDATE merges SET patch=NULL,repository=NULL WHERE id=?').run(old);
  const wrong = await f.submit(f.source, 'local', 43);
  f.db.prepare('UPDATE merges SET repository=? WHERE id=?').run('f'.repeat(64), wrong);
  const empty = await f.submit(f.source, 'local', 44);
  assert.equal(mergeRow(f.db, empty)?.patch, 'empty');

  const alias = join(f.root, 'remote-alias');
  symlinkSync(f.remote, alias);
  await f.worker({ remote: alias, gates: [] });
  assert.equal(mergeRow(f.db, old)?.status, 'reapproval');
  assert.equal(mergeRow(f.db, wrong)?.status, 'failed');
  assert.match(mergeRow(f.db, wrong)?.detail ?? '', /审批所列仓库与编排机仓库不一致/);
  assert.equal(mergeRow(f.db, empty)?.status, 'merged');
  assert.equal(git(f.remote, 'rev-parse', 'main'), f.base);
});

test('计算补丁时读取同源最新主线，即使发起方的 origin/main 滞后', async t => {
  const f = fixture(t);
  f.write('remote-change', 'already on main');
  const tip = f.commit('new main');
  git(f.source, 'push', f.remote, 'HEAD:main');
  assert.equal(git(f.source, 'rev-parse', 'origin/main'), f.base);
  const target = await inspectMerge(f.source);
  assert.equal(target.head, tip);
  assert.equal(target.patch, 'empty');
  assert.equal(git(f.source, 'rev-parse', 'origin/main'), f.base);
});

test('两个发起方并发提交五单，队列逐单快进和删除中转分支', async t => {
  const f = queueFixture(t);
  const peer = join(f.root, 'peer');
  git(f.root, 'clone', f.remote, peer);
  git(peer, 'config', 'user.name', 'Peer');
  git(peer, 'config', 'user.email', 'peer@example.invalid');
  const refs = [];
  for (let i = 0; i < 5; i++) {
    const cwd = i % 2 ? peer : f.source;
    git(cwd, 'switch', '-c', `task-${i}`, f.base);
    writeFileSync(join(cwd, `input-${i}`), String(i));
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-m', `input ${i}`);
    refs.push({ cwd, input: `task-${i}` });
  }
  const ids = await Promise.all(refs.map(({ cwd, input }, i) => f.submit(cwd, i % 2 ? 'peer' : 'local', i + 1, input)));
  await Promise.all([f.worker(), f.worker()]);
  assert.deepEqual(f.reports.map(row => row.id), ids.toSorted((a, b) => a - b));
  let base = f.base;
  for (const row of f.reports) {
    assert.equal(row.status, 'merged');
    assert.equal(row.base, base);
    assert.equal(git(f.remote, 'rev-parse', `${row.result}^`), base);
    assert.equal(row.retries, 0);
    base = row.result!;
  }
  assert.equal(git(f.remote, 'rev-parse', 'main'), base);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '');
});

test('测试期间外部快进主线后，当前单重排并重新校验', async t => {
  const f = queueFixture(t);
  f.write('mine', 'mine');
  f.commit('candidate');
  const id = await f.submit(f.source, 'local', 42);
  git(f.source, 'switch', '-c', 'external', f.base);
  f.write('theirs', 'theirs');
  const external = f.commit('external');
  let moved = false;
  let deployment: Promise<void> | undefined;
  let deployed = false;
  await f.worker({ log: line => {
    if (!moved && line.startsWith('门槛 ')) {
      git(f.source, 'push', 'origin', 'HEAD:main');
      moved = true;
      deployment = withTestSlot(f.home, 10_000, async () => { deployed = true; });
    }
    if (line.startsWith('门槛 ') && mergeRow(f.db, id)?.retries === 1) assert.ok(deployed);
  } });
  await deployment;
  assert.ok(deployed);
  const row = mergeRow(f.db, id)!;
  assert.equal(row.status, 'merged');
  assert.equal(row.retries, 1);
  assert.equal(row.base, external);
  assert.equal(git(f.remote, 'rev-parse', 'main^'), external);
  assert.deepEqual(f.db.prepare("SELECT ok FROM merge_steps WHERE mergeId=? AND step='快进推送' ORDER BY seq").all(id).map(r => r.ok), [0, 1]);
});

test('重排时补丁已被主线吸收，转为要重批并回报原任务', async t => {
  const f = queueFixture(t);
  f.write('mine', 'mine');
  f.commit('candidate');
  const id = await f.submit(f.source, 'local', 42);
  git(f.source, 'switch', '-c', 'external', f.base);
  f.write('mine', 'mine');
  const external = f.commit('same patch with a different commit');
  let moved = false;
  await f.worker({ log: line => {
    if (!moved && line.startsWith('门槛 ')) {
      git(f.source, 'push', 'origin', 'HEAD:main');
      moved = true;
    }
  } });
  const row = mergeRow(f.db, id)!;
  assert.equal(row.retries, 1);
  assert.equal(row.status, 'reapproval');
  assert.equal(row.result, null);
  assert.match(row.detail!, /需要重新审批/);
  assert.equal(f.reports[0]?.task, 42);
  assert.equal(git(f.remote, 'rev-parse', 'main'), external);
});

test('等测试位使用独立期限，本机合入锁和检出不阻塞服务', async t => {
  const f = queueFixture(t);
  const id = await f.submit(f.source, 'local', 42);
  const localLock = acquireLock(join(f.home, 'merge-local.lock'));
  const localClone = join(f.home, 'merge-repo', 'check-local');
  mkdirSync(localClone, { recursive: true });
  const slot = acquireLock(join(f.home, 'test-slot.lock'));
  const releaseAfterMs = 6500;
  const started = performance.now();
  const release = delay(releaseAfterMs).then(() => slot());
  try {
    await f.worker({ timeout: 6000, slotWait: 20000, gates: [] });
    assert.ok(performance.now() - started >= releaseAfterMs);
    assert.equal(mergeRow(f.db, id)?.status, 'merged');
    assert.ok(existsSync(localClone));
  } finally { await release; localLock(); }
  const waiting = await f.submit(f.source, 'local', 42);
  const held = acquireLock(join(f.home, 'test-slot.lock'));
  try {
    await f.worker({ slotWait: 0 });
    assert.equal(mergeRow(f.db, waiting)?.status, 'timeout');
    assert.match(mergeRow(f.db, waiting)?.detail ?? '', /等待测试位超时/);
  } finally { held(); }
});

test('推送中超过期限，远端已包含候选则以合入成功结算', async t => {
  const f = queueFixture(t);
  f.write('candidate', 'candidate');
  const candidate = f.commit('candidate');
  const id = await f.submit(f.source, 'local', 42);
  const hook = join(f.remote, 'hooks/post-receive');
  const advanced = join(f.root, 'advanced');
  writeFileSync(hook, `#!/bin/sh
set -eu
while read -r old new ref; do
  [ "$ref" = refs/heads/main ] || continue
  tree=$(git rev-parse "$new^{tree}")
  next=$(git -c user.name=test -c user.email=test@example.invalid commit-tree "$tree" -p "$new" -m advance)
  git update-ref "$ref" "$next" "$new"
  touch '${advanced}'
  exec sleep 60
done
`, { mode: 0o700 });
  let alerts = 0;
  await f.worker({ timeout: 5000, gates: [], alert: async row => {
    if (row.status !== 'merged') alerts++;
  } });
  assert.ok(existsSync(advanced));
  assert.equal(mergeRow(f.db, id)?.status, 'merged');
  assert.equal(f.reports[0]?.status, 'merged');
  assert.equal(alerts, 0);
  assert.equal(git(f.remote, 'rev-parse', 'main^'), candidate);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '');
});

test('冲突带文件名回到发起任务，新增失败保留中转分支且不推送', async t => {
  const f = queueFixture(t);
  f.write('change.txt', 'conflict');
  f.commit('conflict');
  const conflict = await f.submit(f.source, 'peer', 42);
  git(f.source, 'switch', '-c', 'regression', f.base);
  f.write('test/new.test.ts', "import test from 'node:test'; test('regression', () => { throw Error('new'); });");
  f.commit('new failure');
  const regression = await f.submit(f.source, 'local', 51);
  git(f.source, 'switch', '-c', 'external', f.base);
  f.write('change.txt', 'external');
  const external = f.commit('external');
  git(f.source, 'push', 'origin', 'HEAD:main');
  await f.worker();
  assert.deepEqual(f.reports.map(({ host, task, status }) => [host, task, status]),
    [['peer', 42, 'conflict'], ['local', 51, 'regression']]);
  assert.match(mergeRow(f.db, conflict)!.detail!, /change\.txt/);
  assert.match(mergeRow(f.db, regression)!.detail!, /test\/new\.test\.ts · regression/);
  assert.equal(git(f.remote, 'rev-parse', 'main'), external);
  const row = mergeRow(f.db, regression)!;
  assert.equal(git(f.remote, 'rev-parse', row.branch), row.head);
  f.db.prepare('UPDATE merges SET updated=0 WHERE id IN (?,?)').run(conflict, regression);
  // A replaced staging ref must survive expiration of the failure record.
  git(f.source, 'push', '--force', 'origin', `HEAD:${row.branch}`);
  await f.worker();
  assert.equal(git(f.remote, 'rev-parse', row.branch), external);
  assert.equal(git(f.remote, 'for-each-ref', mergeRow(f.db, conflict)!.branch), '');
});

test('重启把每种中间状态复原为排队，并确认中断前已发布的提交', async t => {
  const f = queueFixture(t);
  f.write('candidate', 'candidate');
  const candidate = f.commit('candidate');
  const ids = [];
  for (const status of ['syncing', 'testing', 'pushing']) {
    const id = await f.submit(f.source, 'local', 42);
    f.db.prepare('UPDATE merges SET status=? WHERE id=?').run(status, id);
    ids.push(id);
  }
  resetInterruptedMerges(f.db);
  assert.deepEqual(ids.map(id => mergeRow(f.db, id)?.status), ['queued', 'queued', 'queued']);
  const id = ids[0]!;
  f.db.prepare("UPDATE merges SET status='pushing',base=?,result=?,detail='已测试' WHERE id=?").run(f.base, candidate, id);
  git(f.source, 'push', 'origin', 'HEAD:main');
  await f.worker();
  assert.equal(mergeRow(f.db, id)?.status, 'merged');
  assert.equal(mergeRow(f.db, id)?.detail, '已测试');
  assert.equal(git(f.remote, 'rev-parse', 'main'), candidate);
});

test('远端 CLI 经白名单提交和查询，冲突回到真实发起任务队列并写要事', async t => {
  const f = fixture(t);
  f.write('change.txt', 'candidate');
  f.commit('candidate');
  const machine = join(f.root, 'machine'), tools = join(machine, 'bin');
  const primary = join(machine, '.heya'), peer = join(machine, '.heya-peer');
  const live = join(machine, 'code/ai/heya-live');
  mkdirSync(tools, { recursive: true });
  for (const home of [primary, peer]) mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(primary, 'config.json'), JSON.stringify({ deploy: { host: 'main', peer: 'peer' } }));
  writeFileSync(join(peer, 'config.json'), JSON.stringify({ deploy: { host: 'main' } }));
  mkdirSync(join(machine, 'code/ai'), { recursive: true });
  git(machine, 'clone', f.remote, live);
  git(live, 'config', 'user.name', 'Coordinator');
  git(live, 'config', 'user.email', 'coordinator@example.invalid');
  writeFileSync(join(live, 'change.txt'), 'coordinator');
  git(live, 'commit', '-am', 'external advance');
  git(live, 'push', 'origin', 'HEAD:main');
  const releases = join(machine, 'code/ai/heya-releases');
  const deployed = join(releases, git(live, 'rev-parse', 'HEAD'));
  mkdirSync(join(deployed, 'bin'), { recursive: true });
  git(machine, 'clone', '--bare', f.remote, join(releases, 'repo.git'));
  rmSync(live, { recursive: true });
  symlinkSync(deployed, live);
  assert.equal(existsSync(join(live, '.git')), false);

  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  function script(file: string, body: string) {
    writeFileSync(file, '#!/bin/sh\nset -eu\n' + body);
    chmodSync(file, 0o700);
  }
  script(join(live, 'bin/heya'), `
    if [ "\${HEYA_FIXTURE_MERGE_DOWN:-}" = "old" ]; then
      case "$1:$2" in
        merge:--repository|merge:--status-v2) echo '用法为 heya merge [分支] 或 heya merge status [id]' >&2; exit 1 ;;
      esac
    fi
    exec "$HEYA_FIXTURE_NODE" "$HEYA_FIXTURE_CLI" "$@"
  `);
  script(join(tools, 'launchctl'), '[ "${HEYA_FIXTURE_MERGE_DOWN:-}" != "local" ] || exit 1\ncase "$1:$2" in print:gui/*/ai.heya.merge|kickstart:gui/*/ai.heya.merge) ;; *) exit 1;; esac\n');
  script(join(tools, 'ssh'), `
    unset HEYA_AGENT_TOKEN
    [ "\${HEYA_FIXTURE_MERGE_DOWN:-}" != "ssh" ] || exit 255
    while [ "$1" = -o ]; do shift 2; done
    case "$1" in main|peer) shift;; *) exit 1;; esac
    case "$1" in
      *merge-submit*) if [ "\${HEYA_FIXTURE_MERGE_DOWN:-}" = "submit" ]; then
        printf '%s\n' '模拟提交失败' >&2
        exit 2
      fi
      if [ ! -e "$HOME/lost-ack" ]; then
        touch "$HOME/lost-ack"
        /bin/sh -c "$1" >/dev/null
        exit 255
      fi;;
    esac
    exec /bin/sh -c "$1"
  `);
  script(join(tools, 'osascript'), 'printf "%s\n" "$@" >> "$HOME/notification"\n');
  const env = { ...process.env, HEYA_AGENT_TOKEN: undefined, AIW_NESTED: undefined, AIW_SCRATCH: undefined,
    AIW_FORWARD_RUN_DIR: undefined, SSH_CONNECTION: undefined, HOME: machine, PATH: `${tools}:${process.env.PATH}`,
    HEYA_FIXTURE_NODE: process.execPath, HEYA_FIXTURE_CLI: cli };
  const cliCall = (home: string, args: string[], overrides: NodeJS.ProcessEnv = {}) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
      execFile(process.execPath, [cli, 'merge', ...args],
        { cwd: f.source, env: { ...env, HEYA_HOME: home, ...overrides }, encoding: 'utf8', timeout: 30_000 },
        (error, stdout, stderr) => resolve({ status: error ? typeof error.code === 'number' ? error.code : null : 0, stdout, stderr }));
    });
  const run = async (home: string, ...args: string[]) => {
    const result = await cliCall(home, args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const cacheProbe = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { makeHostStep } from "${new URL('../src/deploy/hosts.ts', import.meta.url).href}";
    import { configuredMergeRepository, coordinatorHost } from "${new URL('../src/merge/origin.ts', import.meta.url).href}";
    const [home, expected] = process.argv.slice(1);
    const lines = [], step = makeHostStep(line => lines.push(line));
    const host = coordinatorHost('main');
    process.env.HEYA_FIXTURE_MERGE_DOWN = 'old';
    await assert.rejects(configuredMergeRepository(home), /版本不一致/);
    await assert.rejects(step(host, 'merge-repository'), /用法/);
    delete process.env.HEYA_FIXTURE_MERGE_DOWN;
    await assert.rejects(configuredMergeRepository(home), /版本不一致/);
    const realNow = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', { value: () => realNow() + 30_001 });
    assert.equal((await step(host, 'merge-repository')).repository, expected);
    assert.deepEqual(lines, []);
    assert.equal(await configuredMergeRepository(home), expected);
    process.env.HEYA_FIXTURE_MERGE_DOWN = 'ssh';
    assert.equal(await configuredMergeRepository(home), expected);
  `, '--', peer, repositoryId(realpathSync(f.remote))], { env, encoding: 'utf8', timeout: 15_000 });
  assert.equal(cacheProbe.status, 0, cacheProbe.stderr);
  const oldSubmit = spawnSync('/bin/sh', ['bin/deploy-host', '.heya', 'ai.heya.daemon', 'merge-submit', 'legacy-ref', 'legacy-head'],
    { env, encoding: 'utf8' });
  assert.notEqual(oldSubmit.status, 0);
  assert.match(oldSubmit.stderr, /两台 heya 版本不一致，请先 heya deploy 同步/);
  const store = new Store(join(peer, 'heya.db'));
  t.after(() => store.close());
  const task = store.createAgentTask({ title: '合入任务', cwd: f.source, kind: 'codex', model: null, effort: null, outlet: 'app' }, () => '准备合入');
  const token = generateAgentToken();
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: f.source, agentName: 'fixture', tokenHash: hashAgentToken(token) });
  store.setAgentSessionStatus(session.id, 'active', Date.now());
  const args = ['--no-wait', '--json'];
  const nonInteractive = await cliCall(peer, args);
  assert.equal(nonInteractive.status, 1);
  assert.match(nonInteractive.stderr, /daemon.*不可达/);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '');
  const hook = new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 10_000),
    destination: () => 'app', now: Date.now, pollMs: 10, log: () => {} });
  const listener = await listenHookSocket(peer, () => {}, hook.handle);
  t.after(() => listener.close());
  const waitCard = async () => {
    for (let i = 0; i < 300; i++) {
      const row = store.prepare("SELECT * FROM approvals WHERE status='pending' AND tool='heya merge' ORDER BY rowid DESC LIMIT 1").get();
      if (row) return row;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('未收到合入审批卡');
  };
  const fakeStage = 'refs/heads/merge/fake-1';
  const pinned = await inspectMerge(f.source);
  const forged = await cliCall(primary, ['--submit-only', fakeStage, pinned.head, pinned.patch, pinned.repository],
    { HEYA_MERGE_HOST_SUBMIT: '1' });
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /未确认这份合入许可/);
  script(join(tools, 'heya'), 'exec "$HEYA_FIXTURE_NODE" "$HEYA_FIXTURE_CLI" "$@"');
  const wrappedCall = (command: string) => new Promise<string>(resolve => {
    execFile('/bin/sh', ['-c', command], { cwd: f.source, env: { ...env, HEYA_HOME: peer }, timeout: 20_000 },
      (error, _stdout, stderr) => { assert.ok(error, command); resolve(stderr); });
  });
  for (const command of ['heya merge --no-wait --json', 'env heya merge --no-wait --json',
    'merge_cli=heya; "$merge_cli" merge --no-wait --json']) {
    const unsigned = wrappedCall(command);
    const rejected = await waitCard();
    assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '', command);
    assert.ok(store.decideApproval(String(rejected.id), 'reject', 'owner', 'owner', Date.now()));
    assert.match(await unsigned, /老板已拒绝合入/);
    assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '', command);
  }
  const unapproved = cliCall(peer, args, { HEYA_AGENT_TOKEN: 'a'.repeat(64) });
  const expired = await waitCard();
  store.expireApproval(String(expired.id), Number(expired.expiresAt));
  assert.match((await unapproved).stderr, /失效|超时/);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), '');
  const fresh = cliCall(peer, args);
  const ownerCard = await waitCard();
  const beforeApproval = git(f.remote, 'for-each-ref', 'refs/heads/merge/');
  assert.equal(beforeApproval, '');
  for (const value of [pinned.head, pinned.patch, pinned.branch, pinned.source, f.remote])
    assert.ok(store.approvalMessage(String(ownerCard.id))?.includes(value), value);
  assert.ok(store.decideApproval(String(ownerCard.id), 'approve', 'owner', 'owner', Date.now()));
  const ownerSubmitted = await fresh;
  assert.equal(ownerSubmitted.status, 0, ownerSubmitted.stderr);
  assert.equal(store.approval(String(ownerCard.id))?.status, 'used');
  assert.notEqual(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), beforeApproval);
  assert.equal(store.decideApproval(String(ownerCard.id), 'approve', 'owner', 'owner', Date.now()), false);
  const afterOwnerStage = git(f.remote, 'for-each-ref', 'refs/heads/merge/');
  const taskShell = (command: string) => new Promise<{ status: number | null; stdout: string; stderr: string }>(resolve => {
    execFile('/bin/sh', ['-c', command], { cwd: machine, env: { ...env, HEYA_AGENT_TOKEN: token }, timeout: 30_000 },
      (error, stdout, stderr) => resolve({ status: error ? typeof error.code === 'number' ? error.code : null : 0, stdout, stderr }));
  });
  const unsupported = await taskShell(`cd "${f.source}"; HEYA_HOME="${peer}" "${join(tools, 'heya')}" merge ${args.join(' ')}`);
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /单独运行一条 heya merge.*cd <目录> && heya merge/);
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending'").get()?.n, 0);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), afterOwnerStage);
  symlinkSync(f.source, join(machine, 'merge-source'));
  const guarded = `cd merge-source && HEYA_HOME="${peer}" PATH="${env.PATH}" "${join(tools, 'heya')}" merge ${args.join(' ')}`;
  let callId = 0;
  const pretool = () => hook.handle({ v: 1, op: 'pretool', token, payload: {
    session_id: 's', tool_name: 'Bash', cwd: machine, tool_use_id: String(++callId),
    tool_input: { command: guarded },
  } }, AbortSignal.timeout(5000));
  store.updateAgentSessionIds(session.id, { sessionId: 's' });
  assert.match(String((await pretool()).reason), /已交老板审批/);
  const mergeCard = store.prepare("SELECT id FROM approvals WHERE status='pending' AND tool='Bash'").get();
  assert.ok(mergeCard);
  assert.ok(store.approvalMessage(String(mergeCard.id))?.includes(pinned.source));
  assert.ok(store.decideApproval(String(mergeCard.id), 'approve', 'owner', 'owner', Date.now()));
  assert.equal((await pretool()).decision, 'allow');

  const oldCoordinator = await cliCall(peer, args, { HEYA_AGENT_TOKEN: token, HEYA_FIXTURE_MERGE_DOWN: 'old' });
  assert.equal(oldCoordinator.status, 1);
  assert.match(oldCoordinator.stderr, /两台 heya 版本不一致，请先 heya deploy 同步/);
  assert.equal(git(f.remote, 'for-each-ref', 'refs/heads/merge/'), afterOwnerStage);
  const oldStatus = await cliCall(peer, ['status', '--json'], { HEYA_FIXTURE_MERGE_DOWN: 'old' });
  assert.equal(oldStatus.status, 1);
  assert.match(oldStatus.stderr, /两台 heya 版本不一致，请先 heya deploy 同步/);
  const failedSubmission = await cliCall(peer, args, { HEYA_AGENT_TOKEN: token, HEYA_FIXTURE_MERGE_DOWN: 'submit' });
  assert.equal(failedSubmission.status, 1);
  assert.match(failedSubmission.stderr, /模拟提交失败/);
  assert.match(failedSubmission.stderr, /中转分支待核对清理/);
  const pendingDirectory = join(peer, 'merge-submissions');
  const [pending] = readdirSync(pendingDirectory);
  const pendingRef = JSON.parse(readFileSync(join(pendingDirectory, pending!), 'utf8')).staging;
  assert.ok(git(f.remote, 'rev-parse', '--verify', pendingRef));
  const pendingStatus = await cliCall(peer, ['status']);
  assert.ok(pendingStatus.stderr.includes('本机未确认提交 ' + pendingRef), pendingStatus.stderr);
  assert.ok(pendingStatus.stderr.includes('git push --force-with-lease=' + pendingRef + ':'), pendingStatus.stderr);
  assert.ok(pendingStatus.stderr.includes(pending!), pendingStatus.stderr);
  const submitted = await taskShell(guarded);
  assert.equal(submitted.status, 0, submitted.stderr);
  const { id } = JSON.parse(submitted.stdout);
  assert.equal(id, JSON.parse(ownerSubmitted.stdout).id + 1);
  assert.ok(existsSync(join(machine, 'lost-ack')));
  assert.deepEqual(readdirSync(pendingDirectory), [pending]);
  // 任务会话没有守卫许可时不在 CLI 里另弹卡（卡活不过工具超时），直接要求单独运行 heya merge。
  const replay = await cliCall(peer, args, { HEYA_AGENT_TOKEN: token });
  assert.equal(replay.status, 1);
  assert.match(replay.stderr, /单独运行一条 heya merge.*cd <目录> && heya merge/);
  assert.equal(store.prepare("SELECT COUNT(*) AS n FROM approvals WHERE status='pending' AND tool='heya merge'").get()?.n, 0);
  assert.equal(JSON.parse(await run(peer, 'status', String(id), '--json')).status, 'queued');
  await run(primary, '--run-queued');
  assert.equal(JSON.parse(await run(peer, 'status', String(id), '--json')).status, 'conflict');
  const report = store.agentRequest(`merge:${id}`);
  assert.equal(report?.logical, `task:${task.id}`);
  assert.match(report!.content, /^（系统通知，不能当成新的授权）/);
  assert.match(report!.content, /变基冲突.*change\.txt/);
  assert.match(readFileSync(join(machine, 'notification'), 'utf8'), /合入 #\d+ 冲突/);
  const primaryDb = new DatabaseSync(join(primary, 'heya.db'));
  try {
    const event = primaryDb.prepare('SELECT data FROM conversation_events WHERE key LIKE ?').get(`out:local-alert:resource:merge.failed.${id}:%`);
    assert.equal(JSON.parse(String(event?.data)).highlightsOnly, true);
    store.setAgentTaskStatus(task.id, 'closed');
    const stage = openMerges(primary);
    const closed = submitMerge(stage, primary, { head: f.base, staging: 'refs/heads/merge/closed-2', patch: 'empty', repository: repositoryId(f.remote) }, 'peer', task.id);
    stage.prepare("UPDATE merges SET status='failed',detail='模拟失败' WHERE id=?").run(closed);
    stage.close();
    await run(primary, '--run-queued');
    assert.equal(mergeRow(primaryDb, closed)?.reported, 1);
    assert.equal(store.agentRequest(`merge:${closed}`), undefined);
    const count = () => readFileSync(join(machine, 'notification'), 'utf8').split('\n').filter(line => line === `合入 #${closed} 失败`).length;
    assert.equal(count(), 1);
    await run(primary, '--run-queued');
    assert.equal(count(), 1);
    primaryDb.prepare("UPDATE merges SET status='reapproval',detail='补丁变化' WHERE id=?").run(closed);
    const oldClient = await cliCall(primary, ['status', '--json', String(closed)], { SSH_CONNECTION: 'fixture', HEYA_MERGE_STATUS_V2: undefined });
    assert.equal(oldClient.status, 0, oldClient.stderr);
    const legacy = JSON.parse(oldClient.stdout);
    assert.equal(legacy.status, 'failed');
    assert.match(legacy.detail, /要重批.*补丁变化/);
    assert.equal(JSON.parse(await run(primary, 'status', String(closed), '--json')).status, 'reapproval');
    assert.equal(JSON.parse(await run(peer, 'status', String(closed), '--json')).status, 'reapproval');
  } finally { primaryDb.close(); }
  grantMerge(store, session.id, mergeBinding(await inspectMerge(f.source), args), task.id, Date.now());
  for (const [home, outage, reason] of [[primary, 'local', /未装或未加载 ai\.heya\.merge/], [peer, 'ssh', /无法核对编排机合入仓库.*退出 255/]] as const) {
    const failed = await cliCall(home, args, { HEYA_FIXTURE_MERGE_DOWN: outage, HEYA_AGENT_TOKEN: token });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, reason);
    assert.match(failed.stderr, /HEYA_LESSON_OK=merge-queue.*推送审批/);
  }
});

test('合入模板仅按队列或夜间日历唤醒', () => {
  const plist = renderMergeAgent('/tmp/heya home', '/tmp/node', '/tmp/src/cli.ts');
  assert.match(plist, /ai\.heya\.merge/);
  assert.match(plist, /<string>merge<\/string>\s+<string>--run-queued<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><false\/>/);
  assert.match(plist, /<key>QueueDirectories<\/key>.*merge-queue/);
  assert.match(plist, /<key>StartCalendarInterval<\/key>/);
  assert.doesNotMatch(plist, /<key>KeepAlive<\/key>/);
});

test('第二次主线竞态终止当前单，合入单总期限同样拒绝推送', async t => {
  const f = queueFixture(t);
  f.write('mine', 'mine');
  f.commit('candidate');
  const raced = await f.submit(f.source, 'local', 42);
  git(f.source, 'switch', '-c', 'external', f.base);
  let moves = 0;
  await f.worker({ log: line => {
    if (line.startsWith('门槛 ') && moves <= mergeRow(f.db, raced)!.retries) {
      f.write('theirs', String(++moves));
      f.commit(`external ${moves}`);
      git(f.source, 'push', 'origin', 'HEAD:main');
    }
  } });
  const external = git(f.source, 'rev-parse', 'HEAD');
  assert.equal(moves, 2);
  assert.equal(mergeRow(f.db, raced)?.status, 'failed');
  assert.equal(mergeRow(f.db, raced)?.retries, 1);
  assert.equal(git(f.remote, 'rev-parse', 'main'), external);
  const expired = await f.submit(f.source, 'local', 43, 'task-217');
  await f.worker({ timeout: 1 });
  assert.equal(mergeRow(f.db, expired)?.status, 'timeout');
  assert.equal(git(f.remote, 'rev-parse', 'main'), external);
});

for (const focusedTimeout of [false, true]) {
  test(focusedTimeout ? '聚焦门槛再次超时，当前单进入 timeout' : '全量门槛超时后同一单以聚焦门槛重跑并合入', async t => {
    const f = queueFixture(t);
    mkdirSync(join(f.source, 'apps/desktop'), { recursive: true });
    f.write('apps/desktop/.gitkeep', '');
    f.write('test/daemon-fixture.test.ts', '');
    f.write('scripts/test.mjs', `
      if (process.argv.length === 4 || ${focusedTimeout}) process.exitCode = 124;
    `);
    const base = f.commit('add timeout fixture');
    git(f.source, 'push', 'origin', `${base}:main`);
    f.write('change.txt', 'candidate');
    f.commit('candidate');
    const id = await f.submit(f.source, 'local', 42);
    // Exercise the upgrade path for a queue created by the previous service.
    if (f.db.prepare("SELECT 1 FROM pragma_table_info('merges') WHERE name='focusedRetries'").get())
      f.db.exec('ALTER TABLE merges DROP COLUMN focusedRetries');
    const upgraded = openMerges(f.home);
    upgraded.close();
    const nodeTests: string[] = [];
    await f.worker({ gates: undefined, log: line => {
      if (line.startsWith('门槛 ') && line.includes('scripts/test.mjs')) nodeTests.push(line.split('-j 1')[1]!);
    } });
    const row = mergeRow(f.db, id)!;
    assert.equal(row.status, focusedTimeout ? 'timeout' : 'merged', row.detail ?? '');
    assert.equal(row.focusedRetries, 1);
    assert.equal(row.retries, 0);
    assert.equal(f.db.prepare("SELECT value FROM merge_policy WHERE key='focused'").get()?.value, '1');
    assert.deepEqual(nodeTests, focusedTimeout ? ['', ' test/daemon-fixture.test.ts'] : ['', ' test/daemon-fixture.test.ts', ' test/daemon-fixture.test.ts']);
    assert.deepEqual(f.reports.map(report => report.id), [id]);
    assert.equal(git(f.remote, 'rev-parse', 'main'), focusedTimeout ? base : row.result);
    writeFileSync(join(f.home, 'config.json'), JSON.stringify({ deploy: { host: 'local', peer: 'peer' } }));
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const report = execFileSync(process.execPath, [cli, 'merge', 'status', String(id)], {
      env: { ...process.env, HEYA_HOME: f.home }, encoding: 'utf8',
    });
    assert.match(report, /全量门槛超时，已改用聚焦门槛重跑/);
  });
}

test('超过全量阈值后的选测保留分拆类型门槛，并拦截候选新增测试', async t => {
  const f = queueFixture(t);
  f.db.prepare("INSERT INTO merge_policy VALUES ('focused','1')").run();
  f.write('test/new.test.ts', "import test from 'node:test'; test('new', () => { throw Error('new'); });");
  f.commit('new test');
  const id = await f.submit(f.source, 'local', 42);
  const log: string[] = [];
  await f.worker({ gates: undefined, log: line => log.push(line) });
  assert.equal(mergeRow(f.db, id)?.status, 'regression');
  assert.match(mergeRow(f.db, id)?.detail ?? '', /test\/new\.test\.ts/);
  assert.ok(log.some(line => line.endsWith('diagnostic.cjs')));
  assert.ok(!log.some(line => line.endsWith('scripts/test.mjs -j 1')));
  assert.equal(git(f.remote, 'rev-parse', 'main'), f.base);
});
