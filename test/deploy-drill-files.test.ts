import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { materializeMigrationFiles } from '../src/deploy/file-compatibility.ts';

const root = resolve(import.meta.dirname, '..');
const temp = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-drill-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// config.json names a guard rules file under ~. The data drill runs with HOME set to its own
// copy, so without that file both the new and the old version failed to read the config and refused the deploy.
test('迁移文件副本带上配置引用的 ~/ 下守卫规则文件', t => {
  const home = temp(t), state = join(home, '.heya-peer'), rules = join(home, 'code/private/config');
  mkdirSync(state, { recursive: true }); mkdirSync(rules, { recursive: true });
  writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: { guard: { rulesFile: '~/code/private/config/guard-rules.json' } } }));
  writeFileSync(join(rules, 'guard-rules.json'), '[]');
  const run = () => spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya-peer', 'ai.heya.peer-daemon', 'status', 'migration-files'],
    { env: { ...process.env, HOME: home }, encoding: 'utf8' });
  let result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^migration\.guard_rules_path=code\/private\/config\/guard-rules\.json$/m);
  assert.match(result.stdout, new RegExp(`^migration\\.guard_rules=${Buffer.from('[]').toString('base64')}$`, 'm'));

  for (const bad of ['~/../etc/passwd', '~//x.json', '~/a//b.json', '~/a/./b.json', '~/a\nmigration.x=1',
    '~/code/private/config/guard-rules.json\n', 'relative.json']) {
    writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: { guard: { rulesFile: bad } } }));
    result = run();
    assert.notEqual(result.status, 0, bad);
    assert.match(result.stderr, /守卫规则文件路径无效/);
    assert.doesNotMatch(result.stdout, /guard_rules/);
  }
  // A symlink anywhere on the path would hand a file outside HOME to the orchestrator.
  symlinkSync(join(rules, 'guard-rules.json'), join(home, 'link.json'));
  symlinkSync(rules, join(home, 'linkdir'));
  for (const link of ['~/link.json', '~/linkdir/guard-rules.json']) {
    writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: { guard: { rulesFile: link } } }));
    result = run();
    assert.notEqual(result.status, 0, link);
    assert.match(result.stderr, /守卫规则文件路径不能经过软链接/);
  }
  const refused: [unknown, RegExp][] = [
    [7, /守卫规则文件配置不是字符串/],
    [null, /守卫规则文件配置不是字符串/],
    ['~/Config.JSON', /和启动迁移文件重名/],
    ['~/runtime', /和启动迁移文件重名/],
    ['~/Backup/x.json', /和启动迁移文件重名/],
    ['~/missing.json', /守卫规则文件不存在或不是普通文件/],
    // In the drill copy HOME and HEYA_HOME are one directory: the rules must not land on a migration file.
    ['~/provider-sync.json', /和启动迁移文件重名/],
    ['~/runtime/x.json', /和启动迁移文件重名/],
    ['~/heya.db', /和启动迁移文件重名/],
  ];
  writeFileSync(join(home, 'provider-sync.json'), '[]');
  for (const [value, message] of refused) {
    writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: { guard: { rulesFile: value } } }));
    result = run();
    assert.notEqual(result.status, 0, String(value));
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stdout, /guard_rules/);
  }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: { guard: { rulesFile: join(rules, 'guard-rules.json') } } }));
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /guard_rules/, 'an absolute path is read as it is');

  writeFileSync(join(state, 'config.json'), JSON.stringify({ agent: {} }));
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /guard_rules/);
});

test('演练目录按相对路径写入守卫规则文件，拒绝越界路径', async t => {
  const home = temp(t);
  const body = Buffer.from('[]').toString('base64');
  await materializeMigrationFiles(home, { 'migration.config.json': 'e30=', 'migration.guard_rules_path': 'code/private/guard-rules.json', 'migration.guard_rules': body });
  assert.equal(readFileSync(join(home, 'code/private/guard-rules.json'), 'utf8'), '[]');
  for (const bad of ['../x.json', '/etc/x.json', 'a/../../x.json', '', 'provider-sync.json', 'runtime/x.json', 'heya.db', 'Config.JSON', 'runtime', 'BACKUP']) {
    await assert.rejects(materializeMigrationFiles(home, { 'migration.config.json': 'e30=', 'migration.guard_rules_path': bad, 'migration.guard_rules': body }),
      /守卫规则文件路径无效|和启动迁移文件重名/);
  }
});
