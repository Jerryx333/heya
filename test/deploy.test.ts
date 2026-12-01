import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { renderDeployAgent } from '../src/daemon/launchd.ts';
import { addDeploy, deploy, ensureDeploys, lastGood } from '../src/store/deploys.ts';
import { deployHosts } from '../src/deploy/config.ts';
import { withDeployLock, withTestSlot } from '../src/deploy/lock.ts';
import { runDeploy, type DeployDeps } from '../src/deploy/run.ts';
import type { HostStep, StepOut } from '../src/deploy/hosts.ts';
import { alertRollback, formatReport } from '../src/deploy/report.ts';
import { checkCompatibility } from '../src/deploy/compatibility.ts';
import { materializeMigrationFiles, MigrationFormatError, probeMigrationFiles } from '../src/deploy/file-compatibility.ts';
import type { Catalog } from '../src/agents/types.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { saveCatalogModels } from '../src/agents/model-refresh.ts';
import { readConfig } from '../src/config/index.ts';
import { starterConfig } from '../src/setup/init.ts';
import { Store } from '../src/store/index.ts';
import { changedAreas } from '../src/deploy/target.ts';

const root = resolve(import.meta.dirname, '..');
const hosts = deployHosts('main-mac', 'peer-mac');
const t0 = Date.UTC(2026, 0, 1);
const options = { heya: 'skip', ios: 'skip', now: false } as const;
const bad = 'b'.repeat(40);
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-deploy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t: TestContext, schema?: 'additive' | 'destructive') {
  const dir = temp(t), repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'core.hooksPath', '/dev/null');
  mkdirSync(join(repo, 'test'));
  writeFileSync(join(repo, 'test/app-example.test.ts'), '// fixture\n');
  writeFileSync(join(repo, 'release.txt'), 'old\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'old');
  const prev = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'release.txt'), 'new\n');
  if (schema) {
    mkdirSync(join(repo, 'src/store'), { recursive: true });
    writeFileSync(join(repo, 'src/store/migrate.ts'), schema === 'additive' ? "db.exec('CREATE TABLE fresh (id INTEGER)');\n" : "db.exec('DROP TABLE old');\n");
  }
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'new');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', repo);
  git(repo, 'fetch', 'origin');
  const db = new DatabaseSync(':memory:');
  ensureDeploys(db);
  t.after(() => db.close());
  return { dir, repo, prev, target, db };
}

function scenario(t: TestContext, flags: { wrong?: boolean; pending?: boolean; pendingMain?: boolean; dirty?: boolean; pause?: boolean; schema?: 'additive' | 'destructive'; checkFails?: boolean } = {}) {
  const f = fixture(t, flags.schema);
  let now = t0, checks = 0, rehearsals = 0;
  const calls: string[] = [];
  const state = new Map(hosts.map(h => [h.name, { head: f.prev, commit: f.prev, pid: 10, startedAt: t0 - 120_000 }]));
  const step: HostStep = async (h, op, args = []): Promise<StepOut> => {
    calls.push([h.name, op, ...args].join(' '));
    const d = state.get(h.name)!;
    const peer = !!h.ssh;
    if (op === 'preflight') {
      if (peer && flags.pause) throw new Error('已有未过期的 watchdog.pause');
      if (peer && flags.dirty) throw new Error('线上目录有改动');
    }
    if (op === 'heal') {
      d.head = args[1]!;
      return { healed: d.head };
    }
    if (op === 'checkout' || op === 'rollback') {
      d.head = args[2]!;
      return { head: d.head, npmCi: '0' };
    }
    if (op === 'restart') {
      if (args[1] === 'recover' || !(peer ? flags.pending : flags.pendingMain)) {
        d.pid++;
        d.startedAt = now + 1;
        d.commit = peer && flags.wrong && args[1] === 'idle' ? bad : d.head;
      }
      return { requestId: '7', dueAt: String(now) };
    }
    if (op === 'status' && args[0] === 'phones') return { [peer ? 'phone.0123456789abcdef' : 'phone.aabbccddeeff0123']: peer ? '|离线' : `${f.target}|已装` };
    return { head: d.head, launchPid: String(d.pid), daemon: JSON.stringify({ running: true, pid: d.pid,
      startedAt: new Date(d.startedAt).toISOString(), commit: d.commit, lastError: null }), relay: '运行中' };
  };
  const deps: DeployDeps = { ...f, hosts, step, log() {}, time: { now: () => now, sleep: async ms => { now += ms; } },
    check: async () => { checks++; return { ok: !flags.checkFails, node: 'node v24', detail: '测试门槛' }; },
    compatibility: async () => { rehearsals++; },
    heya: async (_repo, sha) => { assert.equal(sha, f.target); return { local: true, remote: false, version: sha.slice(0, 7) }; } };
  return { ...f, calls, state, deps, checks: () => checks, rehearsals: () => rehearsals };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('部署先解析目标，再等待共用测试位执行门槛', async t => {
  const f = scenario(t);
  const entered = deferred(), done = deferred();
  const held = withTestSlot(f.dir, 2000, async () => {
    entered.resolve();
    await done.promise;
  });
  await entered.promise;
  const waiting = deferred();
  f.deps.testSlot = fn => {
    waiting.resolve();
    return withTestSlot(f.dir, 5000, fn);
  };
  const id = addDeploy(f.db, 'fixture', 'origin/main', options);
  const deploying = runDeploy(id, f.deps);
  try {
    await waiting.promise;
    assert.equal(deploy(f.db, id)?.target, f.target);
    assert.equal(f.checks(), 0);
    writeFileSync(join(f.repo, 'newly-merged.txt'), 'merged');
    git(f.repo, 'add', '.');
    git(f.repo, 'commit', '-m', 'newly merged');
  } finally {
    done.resolve();
  }
  await held;
  assert.equal(await deploying, 0);
  assert.equal(deploy(f.db, id)?.target, f.target);
});

test('两台已在目标提交，直接完成部署', async t => {
  const f = scenario(t);
  for (const machine of f.state.values()) {
    machine.head = f.target;
    machine.commit = f.target;
  }
  f.deps.testSlot = async () => assert.fail('无事可做的部署申请了测试位');
  const id = addDeploy(f.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, f.deps), 0);
  assert.equal(deploy(f.db, id)?.status, 'done');
  assert.equal(f.checks(), 0);
});

test('无通过记录且现场测试失败，拒绝动两台', async t => {
  const s = scenario(t, { checkFails: true });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 2);
  assert.equal(s.checks(), 1);
  assert.match(deploy(s.db, id)!.error!, /未通过门槛/);
  assert.ok(s.calls.every(call => call.includes(' preflight')));
});

test('origin/main 上的旧提交也不能后退；分叉也拒绝', async t => {
  const s = scenario(t);
  for (const d of s.state.values()) { d.commit = s.target; d.head = s.target; }
  for (const [ref, error] of [[s.prev, /不能.*快进/], ['fork', /不在 origin\/main/]] as const) {
    if (ref === 'fork') {
      git(s.repo, 'checkout', '-b', 'fork', s.prev);
      writeFileSync(join(s.repo, 'fork'), 'fork\n');
      git(s.repo, 'add', 'fork'); git(s.repo, 'commit', '-m', 'fork');
    }
    const id = addDeploy(s.db, 'fixture', ref, options);
    assert.equal(await runDeploy(id, s.deps), 2);
    assert.match(deploy(s.db, id)!.error!, error);
  }
});

test('线上 HEAD 与账本不符时自愈，旧后台随后重启', async t => {
  const s = scenario(t);
  const good = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(good, s.deps), 0);
  s.state.get('peer-mac')!.head = s.state.get('peer-mac')!.commit = s.prev;
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.match(formatReport(deploy(s.db, id)!), /已拨回/);
});

for (const flag of ['dirty', 'pause'] as const) test(`预检拒绝 ${flag}`, async t => {
  const s = scenario(t, { [flag]: true });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 2);
  assert.equal(s.checks(), 0);
  assert.ok(!s.calls.some(call => call.includes('checkout')));
});

test('检测数据库结构改动，兼容演练通过后上线', async t => {
  const s = scenario(t, { schema: 'additive' });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal((await changedAreas(s.repo, [s.prev], s.target)).schema, true);
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.equal(s.rehearsals(), 1);
  assert.equal(deploy(s.db, id)!.steps.find(step => step.step === '数据兼容闸门')?.ok, 1);
  assert.match(deploy(s.db, id)!.summary!, /Store 构造时的建表和改表.*运行时建表未演练/);
});

test('不可逆数据库改动转人工', async t => {
  const s = scenario(t, { schema: 'destructive' });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 2);
  assert.match(deploy(s.db, id)!.error!, /不可逆/);
  assert.equal(s.rehearsals(), 0);
  assert.ok(!s.calls.some(call => call.includes('checkout')));
});

test('反向差异中的不可逆 DDL 提示后继续演练和回滚', async t => {
  const s = scenario(t, { schema: 'destructive' });
  writeFileSync(join(s.repo, 'src/store/migrate.ts'), '// 清理已移除\n');
  git(s.repo, 'commit', '-am', 'remove cleanup');
  const head = git(s.repo, 'rev-parse', 'HEAD');
  for (const d of s.state.values()) { d.head = head; d.commit = head; }
  assert.match((await changedAreas(s.repo, [head], s.target)).irreversible!, /DROP TABLE old/);
  const id = addDeploy(s.db, 'fixture', s.target, { ...options, rollback: true });
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.equal(s.rehearsals(), 1);
  assert.match(deploy(s.db, id)!.summary!, /反向差异.*DROP TABLE old/);
  assert.ok([...s.state.values()].every(d => d.head === s.target));
});

test('只对新增的持久库 SQL 字符串报告不可逆 DDL', async t => {
  const s = fixture(t, 'destructive');
  mkdirSync(join(s.repo, 'src/agents'));
  writeFileSync(join(s.repo, 'src/agents/cli.ts'), [
    'function previewStore() { db.exec(`DROP TABLE IF EXISTS ${table}`); }',
    "// db.exec('DROP TABLE comment');",
    "const note = 'Use ALTER TABLE old RENAME TO new in the example';",
    "db.exec('alter table old rename to renamed');",
  ].join('\n'));
  writeFileSync(join(s.repo, 'src/store/migrate.ts'), "// 移到另一文件\n");
  const moved = join(s.repo, 'src/store/cleanup.ts');
  writeFileSync(moved, "  if (ready) db.exec('DROP TABLE old');\n");
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'move cleanup');
  assert.equal((await changedAreas(s.repo, [s.target], 'HEAD')).irreversible, undefined);
  const previous = git(s.repo, 'rev-parse', 'HEAD');
  writeFileSync(moved, "  if (ready) db.exec('DROP TABLE another');\n");
  git(s.repo, 'commit', '-am', 'change dropped table');
  assert.match((await changedAreas(s.repo, [previous], 'HEAD')).irreversible!, /DROP TABLE another/);
});

test('普通清理 SQL 不拦上线，迁移文件的数据改写进副本演练', async t => {
  const s = fixture(t);
  mkdirSync(join(s.repo, 'src/store'), { recursive: true });
  writeFileSync(join(s.repo, 'src/store/deploys.ts'), "db.exec('DELETE FROM deploy_checks');\n");
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'prune ledger');
  const ledger = git(s.repo, 'rev-parse', 'HEAD');
  const cleanup = await changedAreas(s.repo, [s.prev], ledger);
  assert.equal(cleanup.irreversible, undefined);
  assert.equal(cleanup.schema, false);
  writeFileSync(join(s.repo, 'src/store/migrate.ts'), "db.exec('UPDATE tasks SET title = title')\n");
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'rewrite data');
  const migration = await changedAreas(s.repo, [ledger], 'HEAD');
  assert.equal(migration.irreversible, undefined);
  assert.equal(migration.schema, true);
});

test('人工确认后不可逆 DDL 仍须通过副本演练', async t => {
  const s = scenario(t, { schema: 'destructive' });
  const id = addDeploy(s.db, 'fixture', 'origin/main', { ...options, allowSchema: true });
  s.deps.compatibility = async (_repo, _hosts, _prev, _target, _step, allowed, progress) => {
    assert.equal(allowed, true);
    const detail = 'main-mac snapshot 已接收 20/40 字节';
    progress?.reportProgress?.(detail);
    const active = deploy(s.db, id)!.steps.find(step => step.step === '数据兼容闸门');
    assert.equal(active?.finishedAt, null);
    assert.equal(active?.detail, detail);
    throw new Error('旧版读不到表');
  };
  assert.equal(await runDeploy(id, s.deps), 2);
  assert.match(deploy(s.db, id)!.error!, /旧版读不到表/);
  assert.ok(!s.calls.some(call => call.includes('checkout')));
});

test('兼容演练只初始化新旧存储，在副本读表且不启动 daemon', async t => {
  const f = fixture(t);
  const store = join(f.repo, 'src/store');
  mkdirSync(store, { recursive: true });
  writeFileSync(join(f.repo, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  writeFileSync(join(f.repo, 'package-lock.json'), '{"name":"fixture","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.0"}}}');
  writeFileSync(join(f.repo, 'src/cli.ts'), 'throw new Error("daemon 不应启动");');
  const source = `import { DatabaseSync } from 'node:sqlite';
    export class Store {
      constructor(file) {
        this.db = new DatabaseSync(file);
        if (!this.db.prepare("SELECT name FROM sqlite_schema WHERE name='metadata'").get()) throw new Error('缺少快照');
        SQL;
      }
      close() { this.db.close(); }
    }`;
  const module = join(store, 'index.ts');
  mkdirSync(join(f.repo, 'src/config'));
  mkdirSync(join(f.repo, 'src/providers'));
  writeFileSync(join(f.repo, 'src/config/index.ts'), "export function readConfig() {}");
  const sync = join(f.repo, 'src/providers/sync.ts');
  const service = join(f.repo, 'src/providers/service.ts');
  const ledger = `import { readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    export class ProviderSync {
      constructor(home) {
        const path = join(home, 'provider-sync.json');
        const data = JSON.parse(readFileSync(path, 'utf8'));
        if (data.version !== 1) throw new Error('invalid version');
        MIGRATE;
      }
    }`;
  writeFileSync(sync, ledger.replace('MIGRATE', ''));
  writeFileSync(module, source.replace('SQL', 'this.db.prepare("SELECT value FROM metadata").all()'));
  git(f.repo, 'add', '.'); git(f.repo, 'commit', '-m', 'old store');
  const prev = git(f.repo, 'rev-parse', 'HEAD');
  writeFileSync(module, source.replace('SQL', 'this.db.exec("ALTER TABLE outbox ADD COLUMN detail TEXT;")'));
  writeFileSync(service, `import { readFileSync, writeFileSync } from 'node:fs';
    export class ApiProviders {
      constructor(deps) { this.home = deps.heyaHome; }
      async adoptLegacy() {
        if (readFileSync(this.home + '/provider-identity-cleanup.json', 'utf8') !== '[]') throw new Error('missing sidecar');
        writeFileSync(this.home + '/adopted', 'done');
      }
      async migrateIdentity() {
        if (readFileSync(this.home + '/adopted', 'utf8') !== 'done') throw new Error('legacy not adopted');
        writeFileSync(this.home + '/provider-sync.json', '{"version":2}');
      }
      close() {}
    }`);
  git(f.repo, 'add', '.'); git(f.repo, 'commit', '-m', 'new store');
  const target = git(f.repo, 'rev-parse', 'HEAD');
  const path = join(f.dir, 'snapshot.db');
  const snapshot = new DatabaseSync(path);
  snapshot.exec('CREATE TABLE metadata(key,value); CREATE TABLE outbox(id,status)');
  snapshot.close();
  const contents = readFileSync(path);
  await checkCompatibility(f.repo, [hosts[0]], [prev], target, async (_host, op, args) => {
    assert.equal(op, 'status');
    assert.deepEqual(args, ['snapshot']);
    return { snapshot: gzipSync(contents).toString('base64') };
  });
  const files: HostStep = async (_host, _op, args): Promise<StepOut> => args?.[0] === 'snapshot'
    ? { snapshot: gzipSync(contents).toString('base64') }
    : { 'migration.config.json': 'e30=', 'migration.provider_identity_cleanup.json': 'W10=', 'migration.provider_sync.json': Buffer.from('{"version":1}').toString('base64') };
  assert.equal((await changedAreas(f.repo, [prev], target)).fileMigration, true);
  await assert.rejects(checkCompatibility(f.repo, [hosts[0]], [prev], target, files, false, { files: true }),
    /旧版无法读取新版启动迁移文件.*provider-sync.json.*--allow-schema/);
  await checkCompatibility(f.repo, [hosts[0]], [prev], target, files, true, { files: true });
  assert.deepEqual(readFileSync(path), contents);
});

test('启动迁移文件演练读取 ~/ 守卫规则，源文件缺失时保留原报错', async t => {
  const sourceHome = temp(t);
  const originalHome = process.env.HOME;
  process.env.HOME = sourceHome;
  t.after(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
  });
  mkdirSync(join(sourceHome, 'shared'), { mode: 0o700 });
  const rules = join('shared', 'guard-rules.json');
  writeFileSync(join(sourceHome, rules), '[]', { mode: 0o600 });
  const config = {
    model: { provider: 'faux', responses: ['ok'] },
    app: { port: 8790 },
    agent: { kind: 'claude', runtime: 'hc', guard: { rulesFile: '~/' + rules } },
  };
  // each host exports its own rules file next to config.json (bin/deploy-host migration-files).
  const files = { 'migration.config.json': Buffer.from(JSON.stringify(config)).toString('base64') };
  const home = temp(t);
  await materializeMigrationFiles(home, { ...files, 'migration.guard_rules_path': rules,
    'migration.guard_rules': readFileSync(join(sourceHome, rules)).toString('base64') });
  await probeMigrationFiles(root, home, false);
  assert.equal(statSync(join(home, rules)).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, 'shared')).mode & 0o777, 0o700);

  rmSync(join(sourceHome, rules));
  const missingHome = temp(t);
  await materializeMigrationFiles(missingHome, files);
  await assert.rejects(probeMigrationFiles(root, missingHome, false), {
    constructor: MigrationFormatError,
    message: '无法读取或迁移 config.json',
  });
});

test('账号身份、模型目录和 daemon 启动改动分别触发文件兼容门槛', async t => {
  const f = fixture(t);
  let previous = f.target;
  for (const path of ['src/agents/model-refresh.ts', 'src/agents/account-identity-helpers.ts', 'src/daemon/index.ts']) {
    mkdirSync(join(f.repo, path, '..'), { recursive: true });
    writeFileSync(join(f.repo, path), 'export {};');
    git(f.repo, 'add', path); git(f.repo, 'commit', '-m', path);
    const next = git(f.repo, 'rev-parse', 'HEAD');
    assert.equal((await changedAreas(f.repo, [previous], next)).fileMigration, true, path);
    previous = next;
  }
});

test('一台重启后提交错误，两台都恢复并核验旧提交', async t => {
  const s = scenario(t, { wrong: true });
  const step = s.deps.step;
  s.deps.step = async (host, op, args) => {
    const out = await step(host, op, args);
    return host.ssh && op === 'rollback' ? { ...out, migrationFiles: 'config.json, heya.db, provider-sync.json' } : out;
  };
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 1);
  const row = deploy(s.db, id)!;
  assert.equal(row.status, 'rolledback', row.error ?? '');
  assert.equal(s.calls.filter(call => call.includes(' rollback ')).length, 2);
  assert.equal(s.calls.filter(call => call.endsWith(' end failure')).length, 2);
  assert.ok(row.hosts.every(host => host.daemonCommit === s.prev));
  assert.match(formatReport(row), /钥匙串不回滚/);
  assert.match(formatReport(row), /peer-mac 旧版副本演练覆盖 config\.json, heya\.db, provider-sync\.json/);
  assert.equal(row.error?.match(/重启后 commit=/g)?.length, 1);
  assert.ok(row.steps.some(step => step.host === 'main-mac' && step.detail === '因另一台失败而中止'));
});

test('快照清理失败写入报告，部署仍为完成', async t => {
  const s = scenario(t);
  const step = s.deps.step;
  s.deps.step = async (host, op, args) => op === 'status' && args?.[0] === 'pause' && args[2] === 'end'
    ? { snapshotPrune: '启动迁移文件快照清理失败' } : step(host, op, args);
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 0);
  const row = deploy(s.db, id)!;
  assert.equal(row.status, 'done');
  assert.match(formatReport(row), /启动迁移文件快照清理失败/);
  assert.doesNotMatch(formatReport(row), /watchdog\.pause 清理失败/);
});

for (const alreadyTarget of [false, true]) test(`回滚时已运行原提交的主机无需另等重启（已在目标=${alreadyTarget}）`, async t => {
  const s = scenario(t, { wrong: true, pendingMain: !alreadyTarget });
  const main = s.state.get('main-mac')!;
  if (alreadyTarget) main.head = main.commit = s.target;
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 1);
  const row = deploy(s.db, id)!;
  assert.equal(row.status, 'rolledback', row.error ?? '');
  assert.equal(main.pid, 10);
  assert.equal(row.hosts.find(host => host.host === 'main-mac')?.status, 'rolledback');
  assert.ok(row.finishedAt! - row.startedAt! < 180_000, '没有等另一台重启超时');
});

test('跨机按 PID 识别重启，忽略临时读取失败和出站错误', async t => {
  const s = scenario(t);
  const step = s.deps.step;
  let reads = 0;
  s.deps.step = async (host, op, args) => {
    const out = await step(host, op, args);
    if (op === 'status' && host.ssh && s.state.get(host.name)!.pid > 10) {
      if (++reads === 2) throw new Error('SSH dropped');
      out.daemon = JSON.stringify({ ...JSON.parse(out.daemon!), startedAt: new Date(0).toISOString(), lastError: reads });
    }
    return out;
  };
  assert.equal(await runDeploy(addDeploy(s.db, 'fixture', 'origin/main', options), s.deps), 0);
});

test('旧版回滚不调用旧版部署 CLI，以新 PID 和检出 HEAD 核实', async t => {
  const s = scenario(t);
  for (const host of s.state.values()) host.head = host.commit = s.target;
  const step = s.deps.step;
  s.deps.step = async (host, op, args) => {
    if (op === 'restart') assert.equal(args?.[1], 'recover');
    const out = await step(host, op, args);
    if (op === 'status' && s.state.get(host.name)!.pid > 10) {
      out.daemon = JSON.stringify({ ...JSON.parse(out.daemon!), commit: null });
    }
    return out;
  };
  const id = addDeploy(s.db, 'fixture', s.prev, { ...options, rollback: true });
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.ok(deploy(s.db, id)!.hosts.every(host => host.daemonCommit === s.prev));
  assert.ok(deploy(s.db, id)!.steps.some(step => String(step.detail).includes('已核实 HEAD 和新 PID')));
});

test('relay 闭包一致时保留 PID，变化时只重启对应实例并核实指纹', async t => {
  const s = scenario(t);
  const step = s.deps.step;
  let reloads = 0;
  s.deps.step = async (host, op, args) => {
    if (op === 'relay-reload') { assert.ok(host.ssh); reloads++; return {}; }
    if (op === 'status' && args?.[0] === 'relay') {
      return { relayPid: host.ssh && reloads ? '21' : '20', relayCode: host.ssh && !reloads ? 'old' : 'new', relayExpected: 'new' };
    }
    const receipt = await step(host, op, args);
    if (op === 'preflight') receipt.relayPid = '20';
    return receipt;
  };
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.equal(reloads, 1);
  assert.match(deploy(s.db, id)!.summary!, /new 已核实，未重启/);
  assert.match(deploy(s.db, id)!.summary!, /已换版，代码指纹 new 已核实/);
});

test('等待后台重启的 relay 写入新 PID 和指纹，期间不重复换版', async t => {
  const s = scenario(t);
  const step = s.deps.step;
  let reads = 0;
  s.deps.step = async (host, op, args) => {
    if (op === 'relay-reload') assert.fail('后台已负责换版');
    if (op === 'status' && args?.[0] === 'relay') {
      if (++reads === 1) return { relayPid: '20', relayCode: 'old', relayExpected: 'new' };
      if (reads === 2) return { relayPid: '21', relayExpected: 'new' };
      return { relayPid: '21', relayCode: 'new', relayExpected: 'new' };
    }
    const receipt = await step(host, op, args);
    if (op === 'preflight' && !host.ssh) receipt.relayPid = '20';
    return receipt;
  };
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.match(deploy(s.db, id)!.summary!, /已由后台重启/);
});

test('一直不空闲，记待生效并保留两台 checkout', async t => {
  const s = scenario(t, { pending: true });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 3);
  assert.equal(deploy(s.db, id)!.hosts.find(host => host.host === 'peer-mac')?.status, 'pending');
  assert.equal(s.state.get('peer-mac')?.head, s.target);
  assert.ok(!s.calls.some(call => call.includes(' rollback ')));
});

test('待生效时报告跳过客户端，允许撤回部署', async t => {
  const s = scenario(t, { pending: true });
  const id = addDeploy(s.db, 'fixture', 'origin/main', { ...options, heya: 'always', ios: 'always' });
  assert.equal(await runDeploy(id, s.deps), 3);
  assert.match(deploy(s.db, id)!.summary!, /跳过 Heya/);
  const peer = s.state.get('peer-mac')!;
  peer.head = s.prev;
  const drift = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(drift, s.deps), 3);
  assert.match(formatReport(deploy(s.db, drift)!), /已拨回/);
  peer.head = s.target;
  const next = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(next, s.deps), 3);
  assert.equal(deploy(s.db, next)!.hosts.find(host => host.host === 'peer-mac')?.status, 'pending');
  const rollback = addDeploy(s.db, 'fixture', '', { ...options, rollback: true });
  assert.equal(await runDeploy(rollback, s.deps), 0);
  assert.ok([...s.state.values()].every(host => host.commit === s.prev && host.head === s.prev));
});

test('下一单失败回滚时，保留上次待生效的原 PID、运行提交和检出记录', async t => {
  const flags = { pending: true };
  const s = scenario(t, flags);
  const first = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(first, s.deps), 3);
  const peer = s.state.get('peer-mac')!;
  const before = { ...peer };
  writeFileSync(join(s.repo, 'release.txt'), 'next\n');
  git(s.repo, 'commit', '-am', 'next');
  const originalStep = s.deps.step;
  s.deps.step = async (host, op, args) => {
    const out = await originalStep(host, op, args);
    if (!host.ssh && op === 'restart' && args?.[1] === 'idle') s.state.get(host.name)!.commit = bad;
    return out;
  };
  const second = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(second, s.deps), 1);
  assert.deepEqual(peer, before);
  assert.ok(!s.calls.some(call => call.startsWith('peer-mac restart') && call.endsWith('recover')));
  const rolledBack = deploy(s.db, second)!;
  assert.equal(rolledBack.hosts.find(host => host.host === 'peer-mac')?.status, 'pending');
  assert.match(formatReport(rolledBack), /已恢复原检出，仍待统一重启/);
  assert.deepEqual({ ...lastGood(s.db, 'peer-mac') }, {
    daemonCommit: s.prev, prevCommit: s.target, target: s.target, status: 'pending', releaseDigest: null,
  });
  s.deps.step = originalStep;
  flags.pending = false;
  const third = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(third, s.deps), 0);
});

test('启动 cutover 的 DDL 触发 Store 演练，独立启动步骤需另行验证', async t => {
  const s = scenario(t);
  mkdirSync(join(s.repo, 'src/agents'), { recursive: true });
  const file = join(s.repo, 'src/agents/cutover.ts');
  writeFileSync(file, "db.exec('CREATE TABLE startup (id INTEGER)');\n");
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'startup cutover');
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 0);
  assert.equal(s.rehearsals(), 1);
  assert.match(deploy(s.db, id)!.summary!, /独立 cutover 需另行验证/);
  const prior = git(s.repo, 'rev-parse', 'HEAD');
  writeFileSync(file, 'db.exec(`DROP\n  TABLE\n    get_removed`);\n');
  git(s.repo, 'commit', '-am', 'drop at startup');
  const area = await changedAreas(s.repo, [prior], 'HEAD');
  assert.equal(area.schema, true);
  assert.equal(area.irreversible, 'src/agents/cutover.ts · DROP TABLE get_removed');
});

test('team policy 加列进 Store 演练，删列和表重命名要求人工确认', async t => {
  const s = scenario(t);
  mkdirSync(join(s.repo, 'src/team'), { recursive: true });
  const path = 'src/team/policy.ts', file = join(s.repo, path);
  for (const ddl of ['ADD COLUMN flag INTEGER', 'DROP COLUMN creditsMode', 'RENAME TO preferences']) {
    writeFileSync(file, `db.exec('ALTER TABLE source_prefs ${ddl}');\n`);
    git(s.repo, 'add', path); git(s.repo, 'commit', '-m', ddl);
    const areas = await changedAreas(s.repo, [s.prev], 'HEAD');
    assert.equal(areas.schema, true);
    assert.equal(areas.startupMigration, false);
    assert.equal(areas.irreversible, ddl.startsWith('ADD') ? undefined : `${path} · ${ddl}`);
  }
});

test('手机离线待补装，Heya 部分换版，两台 daemon 仍上线', async t => {
  const s = scenario(t);
  const id = addDeploy(s.db, 'fixture', 'origin/main', { ...options, heya: 'always', ios: 'always' });
  assert.equal(await runDeploy(id, s.deps), 3);
  const row = deploy(s.db, id)!;
  assert.ok(row.hosts.every(host => host.daemonCommit === s.target));
  assert.equal(row.apps.find(app => app.kind === 'ios' && app.host === 'peer-mac')?.detail, '离线');
  assert.equal(row.apps.find(app => app.kind === 'heya' && app.host === 'peer-mac')?.status, 'failed');
});

test('内核锁阻止并发，持锁进程死亡后可以继续', async t => {
  const dir = temp(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import {withDeployLock} from './src/deploy/lock.ts';
    await withDeployLock(process.argv[1], 0, async () => {
      console.log('locked'); await new Promise(resolve => setInterval(resolve, 60_000));
    });`, dir], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  const exited = new Promise(resolve => child.once('close', resolve));
  await new Promise<void>((ok, fail) => {
    child.stdout.once('data', () => ok());
    child.once('close', () => fail(new Error('持锁进程提前退出')));
  });
  await assert.rejects(withDeployLock(dir, 0, async () => assert.fail('并发进入')), /等待部署锁超时/);
  child.kill('SIGKILL');
  await exited;
  assert.equal(await withDeployLock(dir, 0, async () => 'ready'), 'ready');
});

test('编排器全部静态加载依赖，launchd 默认不运行', () => {
  for (const file of readdirSync(join(root, 'src/deploy'))) {
    assert.doesNotMatch(readFileSync(join(root, 'src/deploy', file), 'utf8'), /\bimport\s*\(/, file);
  }
  const plist = renderDeployAgent('/tmp/heya home', '/tmp/node', '/tmp/src/cli.ts');
  assert.match(plist, /ai\.heya\.deploy/);
  assert.match(plist, /<string>deploy<\/string>\s+<string>--run-queued<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><false\/>/);
  assert.doesNotMatch(plist, /KeepAlive/);
});

function executable(file: string, script: string) {
  writeFileSync(file, '#!/bin/sh\nset -eu\n' + script);
  chmodSync(file, 0o700);
}

test('离线 dry-run 使用临时仓库和假 SSH、launchctl，拒绝有效暂停，预演无写入', async t => {
  const f = fixture(t, 'destructive');
  const home = join(f.dir, 'home'), bin = join(home, 'bin'), live = join(home, 'code/ai/heya-live');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(home, '.heya')); mkdirSync(join(home, '.heya-peer'));
  mkdirSync(join(home, 'code/ai'), { recursive: true });
  git(f.dir, 'clone', f.repo, live);
  git(live, 'checkout', '--detach', f.prev);
  mkdirSync(join(live, 'bin'));
  executable(join(live, 'bin/heya'), `test "$*" = 'status --json'
    pid=42
    if [ "\${HEYA_TEST_PID_RACE:-}" ] && [ ! -f "$HEYA_HOME/retry-marker" ]; then pid=41; fi
    printf '{"running":true,"pid":%s,"startedAt":"%s","commit":"%s"}\n' "$pid" '${new Date(t0).toISOString()}' '${f.prev}'
`);
  executable(join(bin, 'lsof'), `
    if [ "\${HEYA_TEST_LSOF_WARNING:-}" ]; then printf 'lsof: WARNING: simulated transient warning\n      Output information may be incomplete.\n' >&2; fi
    if [ "\${HEYA_TEST_LSOF_ERROR:-}" ]; then
      printf "lsof: can't get process table: Operation not permitted\n" >&2
      exit 0
    fi
    if [ "\${HEYA_TEST_BUSY_PID:-}" ]; then
      # Real lsof reports physical paths; TMPDIR may sit behind a symlink (/var → /private/var).
      printf 'p%s\nn%s\n' "$HEYA_TEST_BUSY_PID" "$(cd "$HOME/code/ai/heya-live" && pwd -P)/subdir"
    fi
    if [ "\${HEYA_TEST_LSOF_WARNING:-}" ]; then exit 1; fi
  `);
  executable(join(bin, 'sleep'), 'test "$1" = 3; touch "$HEYA_HOME/retry-marker"\n');
  executable(join(bin, 'launchctl'), `test "$1" = print
    pid=42
    if [ "\${HEYA_TEST_PID_RACE:-}" ] && [ ! -f "$HEYA_HOME/retry-marker" ]; then pid=40; fi
    printf "\tpid = %s\n" "$pid"`);
  executable(join(bin, 'ssh'), 'while [ "$1" = -o ]; do shift 2; done; shift; exec /bin/sh -c "$1"\n');
  writeFileSync(join(home, '.heya/config.json'), JSON.stringify({ deploy: { host: 'main-mac', peer: 'peer-mac' } }));
  const env = { ...process.env, HOME: home, HEYA_HOME: join(home, '.heya'), PATH: `${bin}:${process.env.PATH}` };
  const run = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'deploy', ...args], { cwd: root, env, encoding: 'utf8' });
  const preview = run('--dry-run');
  await t.test('过滤 lsof 警告并在 PID 不一致时等待 3 秒后重读双方', () => {
    const retried = spawnSync(process.execPath, ['src/cli.ts', 'deploy', '--dry-run'], {
      cwd: root, env: { ...env, HEYA_TEST_PID_RACE: '1', HEYA_TEST_LSOF_WARNING: '1' }, encoding: 'utf8',
    });
    assert.equal(retried.status, 0, retried.stderr);
    assert.match(retried.stdout, /peer-mac .*预检通过/);
    for (const side of ['.heya', '.heya-peer']) assert.ok(existsSync(join(home, side, 'retry-marker')));
  });
  await t.test('lsof 退出 0 且有非警告诊断时拒绝预检，警告与占用同时出现仍检查占用', () => {
    const preflight = (extra: Record<string, string>) => spawnSync(process.execPath, ['src/cli.ts', 'deploy', '--dry-run'], {
      cwd: root, env: { ...env, ...extra }, encoding: 'utf8',
    });
    const failed = preflight({ HEYA_TEST_LSOF_ERROR: '1' });
    assert.equal(failed.status, 2, failed.stderr);
    assert.match(failed.stderr, /无法检查线上目录是否被占用/);
    // The real ps ancestry path is covered separately.
    executable(join(bin, 'ps'), 'printf "42 1\\n"');
    try {
      const busy = preflight({ HEYA_TEST_LSOF_WARNING: '1', HEYA_TEST_BUSY_PID: '999999999' });
      assert.equal(busy.status, 2, busy.stderr);
      assert.match(busy.stderr, /有其他进程在使用线上目录/);
    } finally { rmSync(join(bin, 'ps')); }
  });
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /部署预演.*new/);
  await t.test('用真实 ps 排除部署祖先进程，仍拒绝无关 PID', () => {
    const fromLive = (busyPid: string) => spawnSync('/bin/sh', ['-c',
      '"$1" "$2" deploy --dry-run', 'deploy-parent', process.execPath, join(root, 'src/cli.ts')], {
      cwd: live, env: { ...env, HEYA_TEST_BUSY_PID: busyPid }, encoding: 'utf8',
    });
    const ownAncestor = fromLive(String(process.pid));
    assert.equal(ownAncestor.status, 0, ownAncestor.stderr);
    assert.match(ownAncestor.stdout, /main-mac .*预检通过/);
    assert.match(ownAncestor.stdout, /peer-mac .*预检通过/);
    const other = fromLive('999999999');
    assert.equal(other.status, 2, other.stderr);
    assert.match(other.stderr, /有其他进程在使用线上目录/);
  });

  assert.match(preview.stdout, /peer-mac .*预检通过/);
  assert.match(preview.stdout, /npm run typecheck/);
  assert.match(preview.stdout, /DROP TABLE old.*正式部署会拒绝.*--allow-schema/);
  assert.match(run('--dry-run', '--allow-schema').stdout, /已指定 --allow-schema，仍须通过副本演练/);
  // 预演和 check 只出文字，不能收下 --json 再给文字。
  for (const args of [['--dry-run', '--json'], ['check', '--json']]) {
    const refused = run(...args);
    assert.equal(refused.status, 2, args.join(' '));
    assert.match(refused.stderr, /用法：heya deploy/);
    assert.equal(refused.stdout, '');
  }
  assert.ok(!existsSync(join(home, '.heya/heya.db')));
  assert.ok(!existsSync(join(home, '.heya/deploy.lock')));
  assert.equal(git(live, 'rev-parse', 'HEAD'), f.prev);
  const submitted = run(f.prev, '--submit-only', '--json');
  assert.equal(submitted.status, 0, submitted.stderr);
  const { id } = JSON.parse(submitted.stdout);
  const db = new DatabaseSync(join(home, '.heya/heya.db'));
  t.after(() => db.close());
  const orphan = addDeploy(db, 'main-mac', f.prev, options);
  db.prepare("UPDATE deploys SET status='running' WHERE id=?").run(orphan);
  const worker = run('--run-queued');
  assert.equal(worker.status, 0, worker.stderr);
  assert.equal(deploy(db, id)?.status, 'done');
  assert.equal(deploy(db, orphan)?.status, 'failed');
  assert.ok(deploy(db, orphan)?.finishedAt);
  assert.deepEqual(readdirSync(join(home, '.heya/deploy-queue')), []);
  const evidence = process.env.HEYA_DEPLOY_TEST_PREVIEW;
  if (evidence) writeFileSync(evidence, preview.stdout);
  writeFileSync(join(home, '.heya-peer/watchdog.pause'), String(Math.floor(Date.now() / 1000) + 1200));
  const paused = run('--dry-run');
  assert.equal(paused.status, 2, paused.stderr);
  assert.match(paused.stderr, /watchdog\.pause/);
  const invalid = spawnSync('/bin/sh', ['bin/deploy-host', '.heya', 'ai.heya.daemon', 'exec', 'true'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(invalid.status, 2);
});

test('对端在切换后丢失 SSH 回执，按 id 读日志核实，npm ci 只在 lockfile 变化时执行', async t => {
  const f = fixture(t), home = join(f.dir, 'remote'), bin = join(home, 'bin'), live = join(home, 'code/ai/heya-live');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(home, '.heya-peer')); mkdirSync(join(home, 'code/ai'), { recursive: true });
  writeFileSync(join(f.repo, 'package-lock.json'), '{}\n');
  git(f.repo, 'add', 'package-lock.json'); git(f.repo, 'commit', '-m', 'lock changed');
  const lockTarget = git(f.repo, 'rev-parse', 'HEAD');
  git(f.dir, 'clone', f.repo, live);
  git(live, 'checkout', '--detach', f.prev);
  executable(join(bin, 'npm'), 'test "$1" = ci; printf "ci\n" >> "$HOME/npm.log"\n');
  executable(join(bin, 'ssh'), `while [ "$1" = -o ]; do shift 2; done; shift
    case "$1" in
      *'checkout 2 '*) /bin/sh -c "$1"; exit 255;;
      *'status journal 2 checkout'*)
        count=$(cat "$HOME/polls" 2>/dev/null || echo 0)
        echo "$((count + 1))" > "$HOME/polls"
        if [ "$count" -lt 4 ]; then exit 75; fi
        exec /bin/sh -c "$1";;
      *) exec /bin/sh -c "$1";;
    esac
  `);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { makeHostStep } from './src/deploy/hosts.ts';
    const [prev, target, lockTarget] = process.argv.slice(1);
    const step = makeHostStep();
    const h = { name: 'fixture', ssh: 'fake', home: '.heya-peer', label: 'ai.heya.peer-daemon' };
    await step(h, 'status', ['pause','1','begin']);
    assert.deepEqual(await step(h, 'checkout', ['1',prev,target,'0']), { head: target, npmCi: '0' });
    await step(h, 'status', ['pause','1','end']);
    await step(h, 'status', ['pause','2','begin']);
    assert.deepEqual(await step(h, 'checkout', ['2',target,lockTarget,'0']), { head: lockTarget, npmCi: '1' });
    await step(h, 'status', ['pause','2','end']);
  `, f.prev, f.target, lockTarget], { cwd: root, encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(readFileSync(join(home, 'polls'), 'utf8'), '5\n');
  assert.equal(readFileSync(join(home, 'npm.log'), 'utf8'), 'ci\n');
  assert.equal(git(live, 'rev-parse', 'HEAD'), lockTarget);
});

test('SSH 未执行换版时，连续无记录后结束对账', t => {
  const home = temp(t), bin = join(home, 'bin');
  mkdirSync(bin);
  executable(join(bin, 'ssh'), `for arg; do :; done
    case "$arg" in
      *'status journal'*) echo poll >> "$HOME/polls"; exec /bin/sh -c "$arg" ;;
      *) exit 255 ;;
    esac
  `);
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { performance } from 'node:perf_hooks';
    import { makeHostStep } from './src/deploy/hosts.ts';
    performance.now = () => {
      try { return readFileSync(process.env.HOME + '/polls', 'utf8').length * 3000; }
      catch { return 0; }
    };
    const host = { name: 'fixture', ssh: 'fake', home: '.heya-peer', label: 'ai.heya.peer-daemon' };
    await assert.rejects(makeHostStep()(host, 'checkout', ['27', 'a'.repeat(40), 'b'.repeat(40), '0']), /持续无执行记录/);
  `], { cwd: root, encoding: 'utf8', timeout: 8_000,
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(join(home, 'polls'), 'utf8'), 'poll\npoll\npoll\n');
});

test('relay-reload 在暂停锁内重读 PID 指纹，识别后台已经换版', t => {
  const home = temp(t), bin = join(home, 'bin'), state = join(home, '.heya');
  const relaySrc = join(home, 'code/ai/heya-live/src/relay');
  for (const dir of [bin, join(state, 'deploy-host'), relaySrc]) mkdirSync(dir, { recursive: true });
  for (const file of ['watchdog.pause', 'deploy-host/pause-1']) writeFileSync(join(state, file), '9999999999\n');
  const code = 'a'.repeat(16);
  writeFileSync(join(relaySrc, 'owner.ts'), `export const relayCode = () => '${code}';\n`);
  executable(join(bin, 'launchctl'), `case "$1" in
    print) echo 'pid = 21';;
    kickstart) touch "$HOME/kicked";;
    *) exit 99;;
  esac`);
  executable(join(bin, 'sleep'), `echo '{"pid":21,"code":"${code}"}' > "$HOME/.heya/relay-service.json"`);
  const result = spawnSync('/bin/sh', ['bin/deploy-host', '.heya', 'ai.heya.daemon', 'relay-reload', '1'], {
    cwd: root, encoding: 'utf8', timeout: 8_000, env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(state, 'relay-service.json')), true);
  assert.equal(existsSync(join(home, 'kicked')), false);
});

test('部署回滚可在自己的暂停内恢复未注册的 daemon', t => {
  const home = temp(t), state = join(home, '.heya'), bin = join(home, 'bin');
  const liveBin = join(home, 'code/ai/heya-live/bin'), agents = join(home, 'Library/LaunchAgents');
  for (const dir of [state, bin, liveBin, agents]) mkdirSync(dir, { recursive: true });
  const label = 'ai.heya.daemon', plist = join(agents, `${label}.plist`);
  writeFileSync(plist, '');
  const safe = join(liveBin, 'launchd-safe'), launch = join(bin, 'launchctl');
  writeFileSync(safe, readFileSync(join(root, 'bin/launchd-safe')), { mode: 0o700 });
  executable(launch, `case "$1" in
    print) test -f "$HEYA_HOME/registered" || exit 113 ;;
    kickstart) test "$2" = -k; printf '%s\n' "$3" > "$HEYA_HOME/kicked" ;;
    print-disabled) ;;
    bootstrap) touch "$HEYA_HOME/registered" ;;
    *) exit 64 ;;
  esac`);
  const env = { ...process.env, HOME: home, HEYA_HOME: state, PATH: `${bin}:${process.env.PATH}`, LAUNCHD_SAFE_LAUNCHCTL: launch };
  const host = (...args: string[]) => spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya', label, ...args], { env, encoding: 'utf8' });
  const run = (...args: string[]) => {
    const result = host(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  run('status', 'pause', '1', 'begin');
  assert.equal(spawnSync(safe, ['ensure', label, plist], { env, encoding: 'utf8' }).stdout.trim(), 'skipped:watchdog-pause');
  assert.equal(host('restart', '2', 'recover').status, 2);
  assert.equal(run('restart', '1', 'recover'), 'started');
  assert.ok(existsSync(join(state, 'registered')));
  assert.ok(!existsSync(join(state, 'kicked')), 'bootstrap already requested a start');
  // The next recovery sees a registered job with no PID and must still kickstart it.
  run('status', 'pause', '1', 'end');
  run('status', 'pause', '2', 'begin');
  run('restart', '2', 'recover');
  assert.match(readFileSync(join(state, 'kicked'), 'utf8'), /ai\.heya\.daemon/);
  run('status', 'pause', '2', 'end');
  rmSync(join(state, 'registered'));
  executable(safe, `test "$1" = ensure
    if lockf -s -t 0 "$HEYA_HOME/watchdog.pause.lock" /usr/bin/true; then exit 99; fi
    echo started
  `);
  run('status', 'pause', '3', 'begin');
  assert.equal(run('restart', '3', 'recover'), 'started');
  run('status', 'pause', '3', 'end');
  assert.ok(!existsSync(join(state, 'watchdog.pause')));

  writeFileSync(join(state, 'standby.json'), '{}');
  const marker = join(state, 'standby.yielded');
  writeFileSync(marker, '');
  for (const id of ['4', '5']) {
    run('status', 'pause', id, 'begin');
    const result = host('restart', id, 'recover');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /skipped:standby-yielded/);
    assert.ok(existsSync(marker));
    assert.ok(!existsSync(join(state, 'registered')));
    run('status', 'pause', id, 'end');
    writeFileSync(safe, readFileSync(join(root, 'bin/launchd-safe')), { mode: 0o700 });
  }
});

test('本地告警失败时把脱敏后的正文作为 osascript 参数', async t => {
  const home = temp(t);
  const heya = join(home, 'heya');
  executable(heya, 'test "$1:$2" = alert:deploy.rollback-failed; exit 1\n');
  executable(join(home, 'osascript'), 'for arg; do :; done; printf "%s" "$arg" > "$HOME/notification"\n');
  await alertRollback(heya, home, '两台需人工核对', { HOME: home, PATH: `${home}:/usr/bin:/bin` });
  assert.equal(readFileSync(join(home, 'notification'), 'utf8'), '两台需人工核对');
});

test('对端轮询断线时重试，命令错误返回 4，等待超时返回 5', t => {
  const home = temp(t), state = join(home, '.heya-peer'), bin = join(home, 'bin');
  for (const dir of [state, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(state, 'config.json'), JSON.stringify({ deploy: { host: 'main-mac', name: 'peer-mac' } }));
  const done = JSON.stringify({ id: 27, status: 'done', finishedAt: 1, steps: [], hosts: [], apps: [] });
  executable(join(bin, 'ssh'), `for arg; do :; done
    case "$arg" in
      *--submit-only*) echo '{"id":27}' ;;
      *'deploy status 27 --json')
        if [ ! -f "$HOME/retry" ]; then touch "$HOME/retry"; exit 255; fi
        if [ "$FIXTURE_ERROR" = 2 ]; then touch "$HOME/offline"; exit 255; fi
        if [ "${'${FIXTURE_ERROR:-0}'}" = 1 ]; then echo 'bad status' >&2; exit 4; fi
        echo '${done}' ;;
      *"deploy 'status'"*|*"deploy 'check'"*) exit 255 ;;
      *) exit 99 ;;
    esac
  `);
  const clock = join(home, 'clock.mjs');
  writeFileSync(clock, `import { existsSync } from 'node:fs';
    import { performance } from 'node:perf_hooks';
    performance.now = () => existsSync(process.env.HOME + '/offline') ? 11_000_000 : 0;
  `);
  const run = (fixtureError: string, args = ['--json'], preload: string[] = []) => spawnSync(process.execPath, [...preload, 'src/cli.ts', 'deploy', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, HEYA_HOME: state,
      PATH: `${bin}:${process.env.PATH}`, FIXTURE_ERROR: fixtureError },
  });
  const result = run('0');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /heya deploy status 27/);
  assert.equal(JSON.parse(result.stdout).status, 'done');
  const refused = run('1');
  assert.equal(refused.status, 4, refused.stderr);
  assert.match(refused.stderr, /bad status/);
  for (const action of ['status', 'check']) assert.equal(run('0', [action]).status, 4);
  const timedOut = run('2', ['--json'], ['--import', clock]);
  assert.equal(timedOut.status, 5, timedOut.stderr);
  assert.match(timedOut.stderr, /等待部署 #27 超时.*部署仍在进行.*heya deploy status 27/);
});

test('观察期只接受一次同提交的账号重启，且从新进程重新计时', async () => {
  const { waitDaemon } = await import('../src/deploy/run.ts');
  for (const variant of ['once', 'gap', 'unseen', 'twice', 'wrong', 'unknown-exit', 'cleanup-error', 'cleanup-deadline', 'missed-twice']) {
    let now = 0;
    const restartedAt = variant === 'unseen' || variant === 'missed-twice' ? 0 : 10_000;
    const step: HostStep = async (): Promise<StepOut> => {
      let sequence = now >= restartedAt ? 2 : 1;
      if ((variant === 'twice' && now >= 30_000) || variant === 'missed-twice') sequence = 3;
      const commit = variant === 'wrong' && sequence === 2 ? bad : 'a'.repeat(40);
      const pid = 10 + sequence;
      const lastExit = sequence > 1 && variant !== 'unknown-exit'
        ? { pid: pid - 1, sequence: sequence - 1, reason: 'accounts-changed', code: 75,
          cleanupError: variant === 'cleanup-error' ? 'error' : variant === 'cleanup-deadline' ? 'deadline' : undefined } : undefined;
      const d = { running: true, pid, commit, startedAt: new Date(sequence).toISOString(),
        deployBoot: { pid, commit, sequence, lastExit } };
      if (variant === 'gap' && now === 5_000) return { head: 'a'.repeat(40), daemon: 'null' };
      return { head: 'a'.repeat(40), launchPid: String(pid), daemon: JSON.stringify(d) };
    };
    const waiting = waitDaemon(hosts[0], { pid: 10, commit: bad, startedAt: new Date(0).toISOString(), lastError: null },
      'a'.repeat(40), 120_000, { now: () => now, sleep: async ms => { now += ms; } }, step, false);
    if (['once', 'gap', 'unseen'].includes(variant)) {
      assert.equal((await waiting).daemon.pid, 12, variant);
      assert.equal(now, restartedAt + 90_000, variant);
    } else await assert.rejects(waiting, /观察期|预期/, variant);
  }
});

test('旧版 PID 可稳定运行，即使状态里残留新版的第二次启动记录', async () => {
  const { waitDaemon } = await import('../src/deploy/run.ts');
  const old = 'a'.repeat(40);
  let now = 0;
  const deployBoot = { pid: 31, commit: bad, sequence: 2, at: 1,
    lastExit: { pid: 30, sequence: 1, reason: 'accounts-changed', code: 75 } };
  const step: HostStep = async () => ({ head: old, launchPid: '50', daemon: JSON.stringify({
    running: true, pid: 50, commit: old, startedAt: new Date(5).toISOString(), deployBoot,
  }) });
  const result = await waitDaemon(hosts[0], null, old, 120_000,
    { now: () => now, sleep: async ms => { now += ms; } }, step, false);
  assert.equal(result.daemon.pid, 50);
  assert.equal(now, 90_000);
});

for (const variant of ['changed', 'same-pid', 'no-checkout', 'incompatible-config', 'incompatible-snapshot', 'publish-fails', 'guard-rules', 'bad-guard-rules'] as const) {
  test(`回滚保留配置与数据库配对并按需恢复文件（${variant}）`, async t => {
    const f = fixture(t), home = join(f.dir, 'home'), state = join(home, '.heya'), live = join(home, 'code/ai/heya-live');
    const fakeBin = join(home, 'bin');
    mkdirSync(state, { recursive: true });
    mkdirSync(join(home, 'code/ai'), { recursive: true });
    mkdirSync(fakeBin);
    executable(join(fakeBin, 'launchctl'), 'printf "pid = %s\n" "$TEST_DAEMON_PID"');
    git(f.dir, 'clone', f.repo, live);
    git(live, 'checkout', '--detach', f.prev);
    git(live, 'config', 'user.email', 'fixture@example.invalid');
    git(live, 'config', 'user.name', 'Fixture');
    mkdirSync(join(live, 'src/config'), { recursive: true });
    mkdirSync(join(live, 'src/providers'));
    mkdirSync(join(live, 'src/security'));
    writeFileSync(join(live, 'src/security/redact.ts'), `export { redact } from ${JSON.stringify(join(root, 'src/security/redact.ts'))};`);
    writeFileSync(join(live, 'src/config/index.ts'), `export { readConfig } from ${JSON.stringify(join(root, 'src/config/index.ts'))};`);
    writeFileSync(join(live, 'src/providers/sync.ts'), `
      import { readFileSync, mkdirSync, unlinkSync } from 'node:fs';
      export class ProviderSync {
        constructor(home) {
          if (JSON.parse(readFileSync(home + '/provider-sync.json', 'utf8')).version !== 1) throw new Error('invalid version sk-fixture-secret');
          if (${variant === 'publish-fails'}) {
            const destination = ${JSON.stringify(join(state, 'provider-sync.json'))};
            unlinkSync(destination); mkdirSync(destination);
          }
        }
      }`);
    git(live, 'add', '.'); git(live, 'commit', '-m', 'old readers');
    const old = git(live, 'rev-parse', 'HEAD');
    writeFileSync(join(live, 'release.txt'), 'updated');
    git(live, 'add', '.'); git(live, 'commit', '-m', 'update');
    const next = git(live, 'rev-parse', 'HEAD');
    git(live, 'checkout', '--detach', old);
    mkdirSync(join(live, 'bin'));
    executable(join(live, 'bin/launchd-safe'), `
      case $1 in
        unload) touch "$HOME/unloaded";;
        ensure) test -f "$HOME/unloaded" || exit 1; git -C "$HOME/code/ai/heya-live" rev-parse HEAD > "$HOME/ensured"; echo started;;
        *) exit 1;;
      esac`);
    const ledger = join(state, 'provider-sync.json');
    const config = join(state, 'config.json');
    const raw = starterConfig({ agent: 'claude', home: state });
    if (variant === 'guard-rules' || variant === 'bad-guard-rules') {
      // the rollback rehearsal runs with HOME set to its copy; the rules file under ~ must come along.
      mkdirSync(join(home, 'private'));
      writeFileSync(join(home, 'private/guard-rules.json'), '[]', { mode: 0o600 });
      raw.agent = { ...(raw.agent as object), guard: { rulesFile: '~/private/guard-rules.json' } };
      // readConfig in this process resolves ~ from HOME as well.
      const real = process.env.HOME;
      process.env.HOME = home;
      t.after(() => { process.env.HOME = real; });
    }
    const catalog = raw.agents as Catalog;
    catalog['claude-code']!.accounts.main!.models = [{ id: 'claude-opus-5', label: 'Old', efforts: ['high'] }];
    writeFileSync(config, JSON.stringify(raw));
    initializeAgentChoices(state, raw);
    const store = new Store(join(state, 'heya.db'));
    t.after(() => store.close());
    store.prepare("UPDATE agent_choice SET value='claude-code/main:claude-opus-5@high' WHERE key='main'").run();
    writeFileSync(ledger, '{"version":1}');
    const run = (...args: string[]) => spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya', 'ai.heya.daemon', ...args],
      { env: { ...process.env, HOME: home, PATH: `${fakeBin}:${process.env.PATH}`,
        TEST_DAEMON_PID: variant === 'same-pid' ? '10' : '11' }, encoding: 'utf8' });
    assert.equal(run('status', 'pause', '1', 'begin').status, 0);
    if (variant === 'no-checkout') executable(join(fakeBin, 'git'), 'if [ "$4" = fetch ]; then exit 1; fi; exec /usr/bin/git "$@"');
    const checkout = run('checkout', '1', old, next, '0');
    assert.equal(checkout.status, variant === 'no-checkout' ? 1 : 0, checkout.stderr);
    if (variant === 'no-checkout') rmSync(join(fakeBin, 'git'));
    const journal = join(state, 'deploy-host');
    assert.ok(existsSync(join(journal, '1-files')));
    if (variant === 'incompatible-snapshot') writeFileSync(join(journal, '1-files/provider-sync.json'), '{"version":3}');
    saveCatalogModels(store, readConfig(state), state,
      { codex: [], claude: [{ id: 'claude-opus-5-5', label: 'New', efforts: ['high'], defaultEffort: null }] }, []);
    assert.match(String(store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value), /opus-5-5/);
    if (variant === 'incompatible-config') writeFileSync(config, JSON.stringify(raw));
    const currentConfig = readFileSync(config, 'utf8');
    writeFileSync(ledger, '{"version":2}');
    const unrelated = join(state, 'provider-identity-cleanup.json');
    writeFileSync(unrelated, '[]');
    if (variant === 'bad-guard-rules') {
      rmSync(join(home, 'private/guard-rules.json'));
      symlinkSync(join(home, 'private/elsewhere.json'), join(home, 'private/guard-rules.json'));
    }
    const result = run('rollback', '1', next, old, '0', '10');
    if (variant === 'bad-guard-rules') {
      // Refused before the daemon is unloaded, and not reported as the old version failing on the data.
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /守卫规则文件不合规，没有回滚/);
      assert.doesNotMatch(result.stderr, /旧版无法读取当前数据/);
      assert.equal(git(live, 'rev-parse', 'HEAD'), next);
      assert.equal(existsSync(join(home, 'unloaded')), false);
      assert.equal(existsSync(join(home, 'ensured')), false, 'nothing was unloaded, so nothing is re-registered');
      assert.doesNotMatch(result.stderr + result.stdout, /回滚未完成/);
      return;
    }
    const rehearsalFailed = variant === 'incompatible-config' || variant === 'incompatible-snapshot';
    assert.equal(git(live, 'rev-parse', 'HEAD'), rehearsalFailed ? next : old);
    assert.equal(readFileSync(config, 'utf8'), currentConfig);
    assert.equal(readFileSync(unrelated, 'utf8'), '[]');
    assert.equal(existsSync(join(home, 'unloaded')), variant !== 'same-pid' && variant !== 'no-checkout');
    if (rehearsalFailed || variant === 'publish-fails') {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /需人工处理配置和数据.*钥匙串不回滚/);
      assert.equal(readFileSync(join(home, 'ensured'), 'utf8').trim(), rehearsalFailed ? next : old);
      assert.doesNotMatch(result.stderr, /sk-fixture-secret/);
      if (rehearsalFailed) {
        assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).version, 2);
        assert.match(result.stderr, /旧版无法读取当前数据，已退回新版并请求恢复后台，需人工处理/);
      }
      if (variant === 'incompatible-snapshot') {
        assert.match(result.stderr, /provider-sync\.json：invalid version \*\*\*/);
        const s = scenario(t, { wrong: true });
        const step = s.deps.step;
        s.deps.step = async (host, op, args) => {
          if (host.ssh && op === 'rollback') throw new Error(result.stderr);
          return step(host, op, args);
        };
        const id = addDeploy(s.db, 'fixture', 'origin/main', options);
        assert.notEqual(await runDeploy(id, s.deps), 0);
        const row = deploy(s.db, id)!;
        assert.equal(row.status, 'failed');
        assert.match(formatReport(row), /已退回新版并请求恢复后台，需人工处理/);
      }
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotThrow(() => readConfig(state));
      assert.equal(JSON.parse(readFileSync(ledger, 'utf8')).version, variant === 'changed' || variant === 'guard-rules' ? 1 : 2);
      if (variant === 'changed' || variant === 'guard-rules') assert.match(result.stdout, /migrationFiles=config\.json, heya\.db, provider-sync\.json/);
      else assert.doesNotMatch(result.stdout, /migrationFiles=/);
    }
    for (const id of [2, 3, 10, 11]) mkdirSync(join(journal, `${id}-files`));
    const ended = run('status', 'pause', '1', 'end', 'failure');
    assert.equal(ended.status, 0, ended.stderr);
    assert.deepEqual(readdirSync(journal).filter(name => name.endsWith('-files')).sort(), ['1-files', '10-files', '11-files']);
    assert.equal(run('status', 'pause', '11', 'begin').status, 0);
    if (variant === 'changed') {
      executable(join(fakeBin, 'rm'), 'if [ "${2##*/}" = 11-files ]; then exit 1; fi; exec /bin/rm "$@"');
      const warned = run('status', 'pause', '11', 'end', 'success');
      assert.equal(warned.status, 0, warned.stderr);
      assert.match(warned.stdout, /snapshotPrune=启动迁移文件快照清理失败/);
      assert.ok(!existsSync(join(state, 'watchdog.pause')));
      rmSync(join(fakeBin, 'rm'));
      assert.equal(run('status', 'pause', '11', 'begin').status, 0);
    }
    assert.equal(run('status', 'pause', '11', 'end', 'success').status, 0);
    assert.ok(!existsSync(join(journal, '11-files')));
  });
}

test('门槛出错时报告保留失败用例名、断言和脱敏的报错', async t => {
  const { gateFailure } = await import('../src/deploy/check.ts');
  const detail = gateFailure('/opt/homebrew/bin/node', { code: 1,
    out: 'not ok 7 - 供应商启动\n  ---\n  error: expected matching ledger\n  code: ERR_ASSERTION\n  ...\n' + 'ok\n'.repeat(400),
    err: 'Authorization: Bearer sk-fixture-secret\n' });
  const s = scenario(t);
  s.deps.check = async () => ({ ok: false, node: 'node', detail });
  const id = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(id, s.deps), 2);
  const report = formatReport(deploy(s.db, id)!);
  assert.match(report, /失败用例：供应商启动/);
  assert.match(report, /ERR_ASSERTION/);
  assert.match(report, /Authorization: \*\*\*/);
  assert.doesNotMatch(report, /sk-fixture-secret/);
});

test('Heya 首次部署读两台现场版本，报告换版前后的提交', async t => {
  const s = scenario(t);
  const step = s.deps.step;
  s.deps.step = async (host, op, args) => {
    if (op === 'status' && args?.[0] === 'heya') return { heyaCommit: '2222222' };
    const result = await step(host, op, args);
    if (op === 'preflight') result.heyaCommit = host.ssh ? '2222222' : '1111111';
    return result;
  };
  const id = addDeploy(s.db, 'fixture', 'origin/main', { ...options, heya: 'always' });
  assert.equal(await runDeploy(id, s.deps), 3);
  const report = formatReport(deploy(s.db, id)!);
  assert.ok(report.includes(`Heya main-mac 1111111 → ${s.target.slice(0, 7)}`));
  assert.match(report, /Heya peer-mac 2222222 → 2222222，失败/);
});


test('Heya 主机只采用最近一次启动日志的已核实提交', t => {
  const home = temp(t), logs = join(home, 'Library/Application Support/Heya');
  mkdirSync(join(home, 'Applications/Heya.app'), { recursive: true });
  mkdirSync(logs, { recursive: true });
  const status = () => spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya', 'ai.heya.daemon', 'status', 'heya'],
    { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  const log = join(logs, 'heya.log');
  const start = 'time=2026-11-27T10:11:12.333+07:00 level=INFO msg=start build="Heya 0.3.40 (abcdef0) darwin/arm64 go1.26" pid=42\n';
  writeFileSync(log, start + 'time=2026-11-27T10:11:13 msg=connection state=在线\n');
  assert.equal(status().stdout, 'heyaCommit=abcdef0\n');
  writeFileSync(log, start + start.replace('abcdef0', 'dev'));
  assert.equal(status().stdout, 'heyaCommit=\n');
});

test('版本模式的坏清单自愈并保留报告，首次登记采用后台提交', async t => {
  const s = scenario(t);
  const original = s.deps.step;
  const damaged = new Set<string>();
  const versioned = new Set<string>();
  s.deps.step = async (host, op, args = []) => {
    const out = await original(host, op, args);
    if (op === 'heal') damaged.delete(host.name);
    if (op === 'switch') {
      s.state.get(host.name)!.head = args[2]!;
      return { head: args[2]! };
    }
    if (op === 'preflight' || (op === 'status' && args[0] === 'release')) {
      if (versioned.has(host.name)) return { ...out, legacy: '0', release: out.head!, intact: damaged.has(host.name) ? '0' : '1',
        problems: damaged.has(host.name) ? 'manifest' : '' };
    }
    return out;
  };
  s.state.get('peer-mac')!.head = s.target;
  const first = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(first, s.deps), 0);
  assert.match(formatReport(deploy(s.db, first)!), /首次登记基线/);
  for (const host of hosts) versioned.add(host.name);
  damaged.add('peer-mac');
  s.state.get('main-mac')!.commit = s.prev;
  const second = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(second, s.deps), 0);
  assert.match(formatReport(deploy(s.db, second)!), /manifest.*已重装/);
  assert.match(formatReport(deploy(s.db, second)!), /后台在跑/);
});

test('版本目录迁移只动 --migrate 点名的那台，不点名的上线一律不迁', async t => {
  const s = scenario(t);
  mkdirSync(join(s.repo, 'src'), { recursive: true });
  writeFileSync(join(s.repo, 'src/release.ts'), 'export {};\n');
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'versioned');
  git(s.repo, 'fetch', 'origin');
  const versioned = git(s.repo, 'rev-parse', 'HEAD');
  const migrated = new Set<string>();
  const original = s.deps.step;
  s.deps.step = async (host, op, args = []) => {
    if (op === 'stage') { s.calls.push([host.name, op, ...args].join(' ')); return { npmCi: '0' }; }
    if (op === 'prune') { s.calls.push([host.name, op, ...args].join(' ')); return {}; }
    if (op === 'switch') {
      s.calls.push([host.name, op, ...args].join(' '));
      s.state.get(host.name)!.head = args[2]!;
      migrated.add(host.name);
      return { head: args[2]!, releaseDigest: 'sha256:' + 'c'.repeat(64) };
    }
    const out = await original(host, op, args);
    if ((op === 'preflight' || (op === 'status' && args[0] === 'release')) && migrated.has(host.name)) {
      return { ...out, legacy: '0', release: out.head!, intact: '1', problems: '' };
    }
    return out;
  };
  const ops = (from: number) => s.calls.slice(from).filter(call => / (stage|switch|checkout|prune) /.test(call));

  // A target without release support cannot be migrated to, even though it fast-forwards.
  let mark = s.calls.length;
  const old = addDeploy(s.db, 'fixture', s.target, { ...options, migrate: 'peer-mac' });
  assert.equal(await runDeploy(old, s.deps), 2);
  assert.match(deploy(s.db, old)!.error!, /还不支持版本目录/);
  assert.deepEqual(ops(mark), []);

  // Unnamed: both worktrees just check out the versioned commit, no release dir is staged.
  mark = s.calls.length;
  const plain = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(plain, s.deps), 0);
  assert.deepEqual(ops(mark).map(call => call.split(' ').slice(0, 2).join(' ')).sort(), ['main-mac checkout', 'peer-mac checkout']);

  // Unknown host is refused before touching anything.
  const unknown = addDeploy(s.db, 'fixture', 'origin/main', { ...options, migrate: 'nobody' });
  assert.equal(await runDeploy(unknown, s.deps), 2);
  assert.match(deploy(s.db, unknown)!.error!, /没有名为 nobody/);

  // Named, same commit: only peer-mac stages, switches and prunes; main-mac stays a worktree.
  mark = s.calls.length;
  const one = addDeploy(s.db, 'fixture', 'origin/main', { ...options, migrate: 'peer-mac' });
  assert.equal(await runDeploy(one, s.deps), 0);
  assert.deepEqual(ops(mark).map(call => call.split(' ').slice(0, 2).join(' ')), ['peer-mac stage', 'peer-mac switch', 'peer-mac prune']);
  // Both already run this commit: only the migrated Mac restarts onto its release dir.
  assert.deepEqual(s.calls.slice(mark).filter(call => / restart /.test(call)).map(call => call.split(' ')[0]), ['peer-mac']);
  assert.deepEqual([...migrated], ['peer-mac']);
  assert.equal(lastGood(s.db, 'peer-mac')?.releaseDigest, 'sha256:' + 'c'.repeat(64));
  assert.equal(lastGood(s.db, 'peer-mac')?.target, versioned);
  assert.equal(lastGood(s.db, 'main-mac')?.releaseDigest ?? null, null);

  // A later unnamed deploy keeps the mixed layout: release host switches, worktree host checks out.
  writeFileSync(join(s.repo, 'release.txt'), 'later\n');
  git(s.repo, 'add', '.'); git(s.repo, 'commit', '-m', 'later');
  git(s.repo, 'fetch', 'origin');
  mark = s.calls.length;
  const later = addDeploy(s.db, 'fixture', 'origin/main', options);
  assert.equal(await runDeploy(later, s.deps), 0);
  assert.deepEqual(ops(mark).map(call => call.split(' ').slice(0, 2).join(' ')).sort(), ['main-mac checkout', 'peer-mac prune', 'peer-mac stage', 'peer-mac switch']);
  assert.deepEqual([...migrated], ['peer-mac']);
});
