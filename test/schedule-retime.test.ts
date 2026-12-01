import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store/index.ts';

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-retime-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dbPath = join(home, 'heya.db'), configPath = join(home, 'config.json');
  const store = new Store(dbPath);
  const insert = store.db.prepare("INSERT INTO agent_schedules(id,title,rule,prompt,destination,createdAt) VALUES (?,?,?,'检查','owner',0)");
  insert.run(20, '工作日检查', '{ "weekdays": "16:40" }');
  insert.run(47, '每周检查', '{"weekly":"Fri 16:00"}');
  insert.run(165, '一次性检查', '{"at":"2026-12-01 15:20"}');
  insert.run(166, '跨日每周检查', '{"weekly":"Sun 00:15"}');
  insert.run(167, '跨日一次性检查', '{"at":"2026-12-01 00:20"}');
  insert.run(168, '每日检查', '{"daily":"00:13"}');
  insert.run(169, '等待完成', '{"after":1}');
  store.close();
  const original = JSON.stringify({
    timezone: 'Asia/Shanghai', model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') },
    instructions: '钟点按"北京时间"解释\n排程前查时间',
    backup: { at: '04:00' }, review: { at: '04:30', sources: [{ kind: 'local', name: 'local' }] },
    schedules: [{ id: 'other', at: '07:00:30', prompt: '检查' }, { id: 'work_review', at: '05:00', prompt: '复盘' }],
  }, null, 2) + '\n';
  writeFileSync(configPath, original);
  const run = (...args: string[]) => spawnSync(process.execPath,
    [join(import.meta.dirname, '../scripts/retime-schedules.ts'), '--home', home, ...args],
    { encoding: 'utf8', env: { ...process.env, HEYA_HOME: home } });
  const retime = (ids = '20,47,165', ...args: string[]) => run('--to', 'Asia/Jakarta', '--shift', '-1',
    '--ids', ids, '--config-keys', 'backup,review,schedule:work_review', ...args);
  function rules(path = dbPath) {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare('SELECT id,rule FROM agent_schedules ORDER BY id').all().map(row => String(row.rule)); }
    finally { db.close(); }
  }
  return { home, dbPath, configPath, original, run, retime, rules };
}

test('试跑逐条显示计划，文件内容和目录清单不变', t => {
  const f = fixture(t);
  const files = readdirSync(f.home);
  const db = readFileSync(f.dbPath);
  const result = f.retime();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, [
    '#20 工作日检查 { "weekdays": "16:40" } → {"weekdays":"15:40"}',
    '#47 每周检查 {"weekly":"Fri 16:00"} → {"weekly":"Fri 15:00"}',
    '#165 一次性检查 {"at":"2026-12-01 15:20"} → {"at":"2026-12-01 14:20"}',
    'backup 04:00 → 03:00', 'review 04:30 → 03:30', 'schedule:work_review 05:00 → 04:00',
    'timezone Asia/Shanghai → Asia/Jakarta', '需要重启 daemon 才生效', '',
  ].join('\n'));
  assert.deepEqual(readdirSync(f.home), files);
  assert.deepEqual(readFileSync(f.dbPath), db);
  assert.equal(readFileSync(f.configPath, 'utf8'), f.original);
  if (process.env.HEYA_RETIME_SHOW_PREVIEW === '1') process.stdout.write(result.stdout);
});

test('应用只改选中的规则与配置，备份可读，回滚恢复原文字节', t => {
  const f = fixture(t);
  const originalRules = f.rules();
  const before = '按\\"北京时间\\"解释\\n', after = '按\\"雅加达时间\\"解释\\n';
  const args = ['--config-text', before, '--config-text-to', after,
    '--config-text', '排程前查时间', '--config-text-to', '排程前核对配置时区'];
  const preview = f.retime('20', ...args);
  assert.equal(preview.status, 0, preview.stderr);
  assert.ok(preview.stdout.includes('说明文字：' + before + ' → ' + after + '\n'));
  assert.ok(preview.stdout.includes('说明文字：排程前查时间 → 排程前核对配置时区\n'));
  assert.equal(readFileSync(f.configPath, 'utf8'), f.original);
  const result = f.retime('20,47,165,166,167,168', ...args, '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.rules(), ['{"weekdays":"15:40"}', '{"weekly":"Fri 15:00"}', '{"at":"2026-12-01 14:20"}',
    '{"weekly":"Sat 23:15"}', '{"at":"2026-11-30 23:20"}', '{"daily":"23:13"}', '{"after":1}']);
  assert.equal(readFileSync(f.configPath, 'utf8'), f.original.replaceAll(/"at": "0[45]:[03]0"/g,
    value => ({ '"at": "04:00"': '"at": "03:00"', '"at": "04:30"': '"at": "03:30"', '"at": "05:00"': '"at": "04:00"' })[value]!)
    .replace('Asia/Shanghai', 'Asia/Jakarta')
    .replace(before, after).replace('排程前查时间', '排程前核对配置时区'));
  const [dbBackup] = readdirSync(join(f.home, 'backup'));
  assert.match(dbBackup, /^heya\.db\.bak-.+-1466$/);
  assert.deepEqual(f.rules(join(f.home, 'backup', dbBackup)), originalRules);
  const manifest = result.stdout.match(/^回滚清单 (.+)$/m)?.[1];
  assert.ok(manifest);
  const restored = f.run('--rollback', manifest);
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(f.rules(), originalRules);
  assert.equal(readFileSync(f.configPath, 'utf8'), f.original);
});

test('说明文字缺失、重复或参数未配对时整体拒绝', t => {
  const f = fixture(t);
  const config = f.original.replace('排程前查时间', '排程前查时间，排程前查时间');
  writeFileSync(f.configPath, config);
  const db = readFileSync(f.dbPath);
  for (const [args, error] of [
    [['--config-text', '原文没有这句', '--config-text-to', '新句'], /说明文字未找到/],
    [['--config-text', '排程前查时间', '--config-text-to', '新句'], /说明文字有多处匹配/],
    [['--config-text', '排程前查时间'], /须成对出现/],
  ] as const) {
    const result = f.retime('20', '--apply', ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
    assert.equal(result.stdout, '');
    assert.equal(readFileSync(f.configPath, 'utf8'), config);
    assert.deepEqual(readFileSync(f.dbPath), db);
    assert.deepEqual(readdirSync(f.home), ['config.json', 'heya.db']);
  }
});

test('非法选择及重复配置原句整体拒绝', t => {
  const f = fixture(t);
  const db = new DatabaseSync(f.dbPath);
  db.exec('UPDATE agent_schedules SET cancelledAt=0 WHERE id=47; UPDATE agent_schedules SET doneAt=0 WHERE id=165; UPDATE agent_schedules SET missedAt=0 WHERE id=166');
  db.close();
  const before = readFileSync(f.dbPath);
  for (const id of [47, 165, 166, 169, 999]) {
    const result = f.retime(`20,${id}`, '--apply');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(`#${id} `));
  }
  const missing = f.run('--to', 'Asia/Jakarta', '--shift', '-1', '--ids', '20', '--config-keys', 'schedule:missing', '--apply');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /schedule:missing/);
  assert.equal(readFileSync(f.configPath, 'utf8'), f.original);
  const ambiguous = f.original.replace('"at": "04:30"', '"at": "04:00"');
  writeFileSync(f.configPath, ambiguous);
  const rejected = f.retime('20', '--apply');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /配置原句有多处匹配/);
  assert.equal(readFileSync(f.configPath, 'utf8'), ambiguous);
  assert.deepEqual(readFileSync(f.dbPath), before);
  assert.deepEqual(readdirSync(f.home), ['config.json', 'heya.db']);
});
