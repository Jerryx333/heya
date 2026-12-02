import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { snapshotTransferTimeout } from '../src/deploy/hosts.ts';

const root = resolve(import.meta.dirname, '..');

test('快照传输时限按大小增长并覆盖实测慢链路', () => {
  const small = 20 * 1024 * 1024, large = 105 * 1024 * 1024;
  assert.ok(snapshotTransferTimeout(large) > snapshotTransferTimeout(small));
  assert.ok(snapshotTransferTimeout(large) > 91_000 * large / small);
});

test('主机压缩快照包含 WAL 中已提交的数据，传输进度只含计数', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-snapshot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.heya-peer'));
  const db = new DatabaseSync(join(home, '.heya-peer/heya.db'));
  t.after(() => db.close());
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE tasks (body TEXT); INSERT INTO tasks VALUES ('agent:private fixture')");
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { writeFileSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    import { gunzipSync } from 'node:zlib';
    import { makeHostStep } from './src/deploy/hosts.ts';
    const home = process.env.HOME;
    const progress = [];
    const log = [];
    const { snapshot } = await makeHostStep(line => log.push(line))(
      { name: 'fixture', home: '.heya-peer', label: 'ai.heya.peer-daemon' }, 'status', ['snapshot'], line => progress.push(line));
    const path = home + '/copy.db';
    const bytes = Buffer.from(snapshot, 'base64');
    const contents = gunzipSync(bytes);
    assert.ok(bytes.length < contents.length);
    writeFileSync(path, contents);
    const source = new DatabaseSync(home + '/.heya-peer/heya.db', { readOnly: true });
    const copy = new DatabaseSync(path, { readOnly: true });
    for (const query of ['PRAGMA integrity_check', 'PRAGMA foreign_key_check', 'SELECT * FROM sqlite_schema', 'SELECT * FROM tasks']) {
      assert.deepEqual(copy.prepare(query).all(), source.prepare(query).all());
    }
    source.close();
    copy.close();
    assert.equal(progress.at(-1), 'fixture snapshot 已接收 ' + snapshot.length + '/' + snapshot.length + ' 字节');
    assert.ok(progress.every(line => /^fixture snapshot 已接收 \\d+\\/\\d+ 字节$/.test(line)));
    assert.deepEqual(progress, log);
  `], { cwd: root, env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(child.status, 0, child.stderr);
});

test('快照失败和真实超时以及迁移文件失败均隐藏标准输出和私密 stderr', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-snapshot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const secret = 'agent:private fixture';
  const payload = Buffer.from(secret).toString('base64');
  writeFileSync(join(home, 'ssh'), `#!/bin/sh
for arg; do :; done
case "$arg" in *'snapshot prepare') exec sleep 30;; esac
case "$arg" in *'snapshot stall') printf 'snapshot-gzip=20971520\\n';; esac
printf '%s' '${payload}'
printf '%s\\n' '快照传输失败' '${secret}' >&2
case "$arg" in *'snapshot stall') exec sleep 30;; esac
exit 9
`, { mode: 0o700 });
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { makeHostStep, snapshotTransferTimeout } from './src/deploy/hosts.ts';
    const timer = globalThis.setTimeout;
    const transferBudget = snapshotTransferTimeout(20 * 1024 * 1024);
    const timeouts = [];
    globalThis.setTimeout = (fn, ms, ...args) => {
      timeouts.push(ms);
      return timer(fn, ms === transferBudget || ms === 180_000 ? 3000 : ms, ...args);
    };
    const lines = [];
    const step = makeHostStep(line => lines.push(line));
    const host = { name: 'fixture', ssh: 'fake', home: '.heya-peer', label: 'ai.heya.peer-daemon' };
    for (const [args, code] of [[['snapshot'], 9], [['snapshot', 'stall'], 124], [['migration-files'], 9]]) {
      await assert.rejects(step(host, 'status', args), error => {
        assert.ok(error.message.startsWith('fixture status ' + args[0] + '：退出 ' + code + '，已接收 ${payload.length} 字节'), error.message);
        assert.doesNotMatch(error.message, /agent:|${payload}/);
        return true;
      });
    }
    await assert.rejects(step(host, 'status', ['snapshot', 'prepare']), /退出 124，已接收 0 字节，备份或压缩超时/);
    await assert.rejects(step(host, 'status', ['snapshot', 'stall']), /退出 124.*传输超时/);
    assert.ok(timeouts.includes(transferBudget));
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^fixture snapshot 已接收 (0|${payload.length})\\/20971520 字节$/);
  `], { cwd: root, env: { ...process.env, PATH: `${home}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr);
});

test('每 20ms 持续提交时，主机快照包含已提交的 WAL 数据且完整', { timeout: 12_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-snapshot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.heya-peer'));
  const file = join(home, '.heya-peer/heya.db');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE fixture (body);
    BEGIN;
    WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<17000)
    INSERT INTO fixture SELECT zeroblob(3900) FROM rows;
    COMMIT; PRAGMA wal_checkpoint(TRUNCATE);`);
  db.close();
  const writer = spawn(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO fixture(rowid, body) VALUES(20000, 'wal-only')");
    const insert = db.prepare("INSERT INTO fixture VALUES ('live')");
    setInterval(() => insert.run(), 20);
    console.log('ready');
  `, file], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = once(writer, 'close');
  t.after(async () => { writer.kill(); await closed; });
  assert.equal(String((await once(writer.stdout!, 'data'))[0]).trim(), 'ready');
  const child = spawnSync('/bin/sh', [join(root, 'bin/deploy-host'), '.heya-peer', 'ai.heya.peer-daemon', 'status', 'snapshot'], {
    env: { ...process.env, HOME: home, TMPDIR: home }, encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
  });
  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  const { gunzipSync } = await import('node:zlib');
  const copyPath = join(home, 'copy.db');
  writeFileSync(copyPath, gunzipSync(Buffer.from(child.stdout.split('\n')[1]!, 'base64')));
  const copy = new DatabaseSync(copyPath, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
    assert.equal(copy.prepare('SELECT body FROM fixture WHERE rowid=20000').get()?.body, 'wal-only');
  } finally { copy.close(); }
});

for (const signal of ['SIGTERM', undefined] as const) {
  test(signal ? 'SIGTERM 停止卡住的备份并清理主机临时目录' : '主机准备超时停止备份并清理临时目录', { timeout: 5000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'heya-snapshot-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, '.heya-peer'));
    new DatabaseSync(join(home, '.heya-peer/heya.db')).close();
    const preload = join(home, 'stall.cjs');
    const marker = join(home, 'backup-entered');
    writeFileSync(preload, `
      const sqlite = require('node:sqlite');
      sqlite.backup = async () => {
        require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');
        await new Promise(() => setInterval(() => {}, 1000));
      };
      require('node:module').syncBuiltinESMExports();
      if (${!signal}) {
        const timer = globalThis.setTimeout;
        globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 170000 ? 1000 : ms, ...args);
      }
    `);
    const child = spawn('/bin/sh', [join(root, 'bin/deploy-host'), '.heya-peer', 'ai.heya.peer-daemon', 'status', 'snapshot'], {
      env: { ...process.env, HOME: home, TMPDIR: home, NODE_OPTIONS: '--require=' + preload },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const closed = once(child, 'close');
    t.after(async () => { child.kill('SIGKILL'); await closed; });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const deadline = Date.now() + 2000;
    while (!readdirSync(home).includes('backup-entered')) {
      assert.ok(Date.now() < deadline, '主机未开始备份');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (signal) child.kill(signal);
    assert.deepEqual(await closed, [signal ? 143 : 124, null]);
    if (!signal) assert.equal(stderr.trim(), '备份或压缩超时');
    assert.ok(!readdirSync(home).some(name => name.startsWith('heya-deploy-db-')));
  });
}
