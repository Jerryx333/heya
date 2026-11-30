import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Core } from '../src/core/index.ts';
import { Store } from '../src/store/index.ts';
import { backupDates, dailyBackup, tidyHome } from '../src/backup/index.ts';
import { status } from '../src/daemon/status.ts';

test('手动目录按 mtime 和名字倒序保留，独立于每日 keep 且不触碰文件和符号链接', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-manual-'));
  const store = new Store(join(home, 'heya.db'));
  const root = join(home, 'backups');
  const config = { at: '04:00', keep: 2, keepManual: 3 };
  const run = (time: string) => dailyBackup(home, config, 'Asia/Jakarta', new Date(`2026-10-15T${time}+07:00`),
    { backup: async path => { store.backup(path); } }, store);
  const names = ['upgrade-20261015-113733', 'phone-tools-2026-10-13T08-23-26Z', 'b-tied', 'a-tied', 'tj-integration-20261013-000824'];
  try {
    mkdirSync(root);
    for (const [i, name] of names.entries()) {
      const dir = join(root, name); mkdirSync(dir);
      writeFileSync(join(dir, 'config.json'), 'fixture');
      const time = new Date(Date.UTC(2026, 9, 15, 0, 0, [5, 4, 3, 3, 1][i]));
      utimesSync(dir, time, time);
    }
    for (const date of ['2026-10-12', '2026-10-13']) {
      const dir = join(root, date); mkdirSync(dir);
      for (const name of ['state.db', 'heya.db']) store.backup(join(dir, name));
    }
    const temp = join(root, '2026-10-14.tmp'); mkdirSync(temp);
    const incomplete = join(root, '2026-10-14'); mkdirSync(incomplete);
    const file = join(root, 'manual-file'); writeFileSync(file, 'keep file');
    const target = join(home, 'link-target'); mkdirSync(target);
    writeFileSync(join(target, 'data'), 'keep target');
    const link = join(root, 'manual-link'); symlinkSync(target, link, 'dir');
    await run('03:59:59');
    for (const name of names) assert.ok(existsSync(join(root, name)));
    assert.ok(existsSync(temp));
    assert.equal(store.readMetadata('cleanupDate'), undefined);
    await run('04:00:00');
    for (const [i, name] of names.entries()) assert.equal(existsSync(join(root, name)), i < 3, name);
    assert.deepEqual(backupDates(home), ['2026-10-13', '2026-10-15']);
    assert.ok(!existsSync(join(root, '2026-10-12')));
    assert.ok(!existsSync(temp));
    assert.ok(existsSync(incomplete));
    assert.equal(readFileSync(file, 'utf8'), 'keep file');
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readFileSync(join(target, 'data'), 'utf8'), 'keep target');
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('每三天备份的间隔日仍清理手动目录，缺省保留 3 个且同日 tick 会再次清理', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-manual-interval-'));
  const store = new Store(join(home, 'heya.db'));
  const root = join(home, 'backups');
  let backups = 0;
  const run = (date: string) => dailyBackup(home, { at: '04:00', everyDays: 3, keep: 5 },
    'Asia/Jakarta', new Date(`${date}T04:00:00+07:00`),
    { backup: async path => { backups++; store.backup(path); } }, store);
  try {
    await run('2026-10-14');
    for (let i = 0; i < 5; i++) {
      const dir = join(root, `manual-${i}`); mkdirSync(dir);
      const time = new Date(Date.UTC(2026, 9, 14, i)); utimesSync(dir, time, time);
    }
    await run('2026-10-15');
    assert.equal(backups, 1);
    assert.deepEqual(backupDates(home), ['2026-10-14']);
    assert.deepEqual(readdirSync(root).filter(name => name.startsWith('manual-')).sort(), ['manual-2', 'manual-3', 'manual-4']);
    assert.equal(store.readMetadata('cleanupDate'), '2026-10-15');
    const dir = join(root, 'manual-new'); mkdirSync(dir);
    const time = new Date('2026-10-15T00:00:00Z'); utimesSync(dir, time, time);
    await run('2026-10-15');
    assert.deepEqual(readdirSync(root).filter(name => name.startsWith('manual-')).sort(), ['manual-3', 'manual-4', 'manual-new']);
    assert.equal(backups, 1);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

for (const failBackup of [false, true]) test(`手动清理失败只记固定文本且不阻止备份与记录清理 (${failBackup})`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-manual-failure-'));
  const store = new Store(join(home, 'heya.db'));
  const secret = 'fake-manual-secret-f813', root = join(home, 'backups');
  const logs: string[] = [], events: string[] = [];
  mkdirSync(root);
  for (const name of ['a', 'b']) mkdirSync(join(root, name));
  const cleanup = store.cleanup.bind(store);
  store.cleanup = (instant, date) => { events.push('store.cleanup'); cleanup(instant, date); };
  const originalRm = fs.rmSync;
  const mock = t.mock.method(fs, 'rmSync', (...args: Parameters<typeof fs.rmSync>) => {
    if (args[0] === join(root, 'a') || args[0] === join(root, 'b')) {
      events.push('manual'); throw new Error(`${secret}: ${args[0]}`);
    }
    return originalRm(...args);
  });
  syncBuiltinESMExports();
  try {
    await dailyBackup(home, { at: '04:00', keep: 5, keepManual: 1 }, 'Asia/Jakarta',
      new Date('2026-10-15T04:00:00+07:00'), { backup: async path => {
        events.push('backup');
        if (failBackup) throw new Error(secret);
        store.backup(path);
      } }, store, line => logs.push(line));
    assert.deepEqual(logs, [...(failBackup ? ['Daily backup failed'] : []), 'Manual backup cleanup failed']);
    assert.ok(!logs.join('').includes(secret));
    assert.ok(!logs.join('').includes(home));
    assert.deepEqual(events, ['backup', 'manual', 'store.cleanup']);
    assert.deepEqual(backupDates(home), failBackup ? [] : ['2026-10-15']);
    assert.equal(store.readMetadata('cleanupDate'), '2026-10-15');
  } finally {
    mock.mock.restore(); syncBuiltinESMExports();
    store.close(); rmSync(home, { recursive: true, force: true });
  }
});

test('H7 拥有的连接在线备份、当天补做一次、临时目录恢复、保留最新 keep 份和只读 status', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-'));
  const store = new Store(join(home, 'heya.db'));
  const core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses: ['ok'], tokensPerSecond: 0 }, undefined, store);
  const config = { at: '04:00', keep: 2 };
  const run = (date: string, time = '12:00:00') => dailyBackup(home, config, 'Asia/Shanghai', new Date(`${date}T${time}+08:00`), core, store);
  try {
    store.metadata('backupAt', config.at);
    await run('2026-10-10', '03:59:59');
    assert.deepEqual(backupDates(home), []);
    const temp = join(home, 'backups', '2026-10-10.tmp');
    mkdirSync(temp, { recursive: true }); writeFileSync(join(temp, 'partial'), 'incomplete');
    await run('2026-10-10');
    assert.ok(!existsSync(temp));
    // Same-day call must leave the original snapshot untouched.
    store.metadata('afterBackup', true);
    await run('2026-10-10');
    for (const name of ['heya.db', 'state.db']) {
      const dir = join(home, 'backups', '2026-10-10');
      assert.deepEqual(readdirSync(dir).sort(), ['heya.db.gz', 'state.db.gz']);
      const restored = join(home, 'restored-' + name);
      writeFileSync(restored, gunzipSync(readFileSync(join(dir, name + '.gz'))));
      const db = new DatabaseSync(restored, { readOnly: true });
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok');
        if (name === 'heya.db') assert.equal(db.prepare("SELECT value FROM metadata WHERE key='afterBackup'").get(), undefined);
      } finally { db.close(); }
    }
    await run('2026-10-11'); await run('2026-10-12');
    assert.deepEqual(backupDates(home), ['2026-10-11', '2026-10-12']);
    const before = readdirSync(home).sort();
    assert.deepEqual(status(home).backup, { last: join(home, 'backups', '2026-10-12'), at: '04:00' });
    assert.deepEqual(readdirSync(home).sort(), before);
  } finally { await core.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
test('H7 失败只记录脱敏的一行，未完成目录不公开且可以重试', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-failure-'));
  const store = new Store(join(home, 'heya.db'));
  const secret = 'fake-backup-secret-a82f', logs: string[] = [];
  const config = { at: '04:00', keep: 14 }, now = new Date('2026-10-12T12:00:00+08:00');
  try {
    await dailyBackup(home, config, 'Asia/Shanghai', now, { backup: async () => { throw new Error(secret); } }, store, line => logs.push(line));
    assert.deepEqual(logs, ['Daily backup failed']);
    assert.ok(!logs.join('').includes(secret)); assert.deepEqual(backupDates(home), []);
    assert.ok(!existsSync(join(home, 'backups', '2026-10-12')));
    await dailyBackup(home, config, 'Asia/Shanghai', now, { backup: async path => { store.backup(path); } }, store);
    assert.deepEqual(backupDates(home), ['2026-10-12']);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});


test('everyDays=3 按本地日历间隔备份，跳过日仍清理且清除旧临时目录', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-interval-'));
  const store = new Store(join(home, 'heya.db'));
  const run = (date: string) => dailyBackup(home, { at: '04:00', everyDays: 3, keep: 5 },
    'Asia/Jakarta', new Date(`${date}T04:00:00+07:00`), { backup: async path => { store.backup(path); } }, store);
  try {
    await run('2026-10-10');
    for (const date of ['2026-10-11', '2026-10-12']) {
      const temp = join(home, 'backups', '2026-10-09.tmp');
      mkdirSync(temp); writeFileSync(join(temp, 'state.db.gz'), 'partial');
      await run(date);
      assert.deepEqual(backupDates(home), ['2026-10-10']);
      assert.equal(store.readMetadata('cleanupDate'), date);
      assert.ok(!existsSync(temp));
    }
    await run('2026-10-13');
    assert.deepEqual(backupDates(home), ['2026-10-10', '2026-10-13']);
    assert.equal(store.readMetadata('cleanupDate'), '2026-10-13');
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('新旧完整目录混存参与间隔、status 和 keep，混合或缺库目录不算备份', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-legacy-'));
  const store = new Store(join(home, 'heya.db'));
  const root = join(home, 'backups');
  try {
    for (const [date, names] of [
      ['2026-10-08', ['state.db', 'heya.db']],
      ['2026-10-10', ['state.db.gz', 'heya.db.gz']],
      ['2026-10-11', ['state.db', 'heya.db.gz']],
      ['2026-10-12', ['state.db.gz']],
    ] as const) {
      const dir = join(root, date); mkdirSync(dir, { recursive: true });
      for (const name of names) writeFileSync(join(dir, name), 'fixture');
    }
    assert.deepEqual(backupDates(home), ['2026-10-08', '2026-10-10']);
    assert.equal(status(home).backup.last, join(root, '2026-10-10'));
    const config = { at: '04:00', everyDays: 3, keep: 2 };
    const core = { backup: async (path: string) => { store.backup(path); } };
    await dailyBackup(home, config, 'Asia/Jakarta', new Date('2026-10-12T04:00:00+07:00'), core, store);
    assert.deepEqual(backupDates(home), ['2026-10-08', '2026-10-10']);
    await dailyBackup(home, config, 'Asia/Jakarta', new Date('2026-10-13T04:00:00+07:00'), core, store);
    assert.deepEqual(backupDates(home), ['2026-10-10', '2026-10-13']);
    assert.ok(!existsSync(join(root, '2026-10-08')));
    assert.equal(status(home).backup.last, join(root, '2026-10-13'));
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

for (const [from, to, offset] of [
  ['2026-03-07', '2026-03-10', '-04:00'],
  ['2026-10-31', '2026-11-03', '-05:00'],
] as const) test(`备份间隔跨 DST 仍按日历日计算 ${from}`, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-backup-dst-'));
  const store = new Store(join(home, 'heya.db'));
  try {
    const dir = join(home, 'backups', from); mkdirSync(dir, { recursive: true });
    for (const name of ['state.db', 'heya.db']) store.backup(join(dir, name));
    await dailyBackup(home, { at: '04:00', everyDays: 3, keep: 5 }, 'America/New_York',
      new Date(`${to}T04:00:00${offset}`), { backup: async path => { store.backup(path); } }, store);
    assert.deepEqual(backupDates(home), [from, to]);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('tidyHome: 结束满一周的会话设置文件删掉，旧配置副本只留最新 5 份、其余挪进 config-history', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-tidy-'));
  const store = new Store(join(home, 'heya.db'));
  const day = 86_400_000, now = Date.UTC(2026, 10, 2);
  try {
    mkdirSync(join(home, 'agent'));
    const session = (n: number) => store.createAgentSession({ logical: `task:${n}`, kind: 'claude', agentName: `heya-t${n}`, cwd: home, tokenHash: String(n).repeat(64) }, now - 30 * day);
    const old = session(1), recent = session(2), live = session(3);
    store.setAgentSessionStatus(old.id, 'ended', now - 8 * day);
    store.setAgentSessionStatus(recent.id, 'ended', now - day);
    store.setAgentSessionStatus(live.id, 'active', now - day);
    for (const id of [old.id, recent.id, live.id, 999]) writeFileSync(join(home, 'agent', `claude-settings-${id}.json`), '{}');
    writeFileSync(join(home, 'agent', 'guard.json'), '{}');
    const copies = Array.from({ length: 7 }, (_, i) => `config.json.bak-2026100${i + 1}-x`).concat('config.before-y.json');
    copies.forEach((name, i) => {
      writeFileSync(join(home, name), '{}');
      utimesSync(join(home, name), new Date(now - (10 - i) * day), new Date(now - (10 - i) * day));
    });
    writeFileSync(join(home, 'config.json'), '{}');
    tidyHome(home, store, now);
    assert.deepEqual(readdirSync(join(home, 'agent')).sort(),
      ['claude-settings-999.json', `claude-settings-${live.id}.json`, `claude-settings-${recent.id}.json`, 'guard.json'].sort());
    const left = readdirSync(home).filter(name => name.startsWith('config.'));
    assert.deepEqual(left.sort(), ['config.json', ...copies.slice(-5)].sort());
    assert.deepEqual(readdirSync(join(home, 'config-history')).sort(), copies.slice(0, 3).sort());
    tidyHome(home, store, now);
    assert.equal(readdirSync(join(home, 'config-history')).length, 3);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
