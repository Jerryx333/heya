import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { hcLogPaths, logPaths, rotateLog, rotateLogs } from '../src/daemon/logs.ts';
import { dailyBackup } from '../src/backup/index.ts';
import { Store } from '../src/store/index.ts';

const MiB = 1024 * 1024;
function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-logs-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(home, 'logs'));
  return home;
}

test('log rotation preserves inode, complete tail lines and an existing append fd', t => {
  const home = fixture(t), { out, err } = logPaths(home);
  assert.equal(out, join(home, 'logs/daemon.out.log'));
  assert.equal(err, join(home, 'logs/daemon.err.log'));
  assert.ok(isAbsolute(logPaths('.').out));
  const line = 'complete line of log data\n';
  const original = line.repeat(Math.ceil(6 * MiB / line.length)).slice(0, 6 * MiB);
  writeFileSync(out, original);
  const inode = statSync(out).ino, fd = openSync(out, 'a');
  try {
    const now = new Date('2026-10-19T01:02:03.000Z');
    rotateLog(out, undefined, undefined, () => now);
    const content = readFileSync(out, 'utf8'), first = content.indexOf('\n');
    const tailWindow = original.slice(-MiB), tail = tailWindow.slice(tailWindow.indexOf('\n') + 1);
    assert.equal(content.slice(0, first + 1), `[${now.toISOString()}] heya: log rotated, kept last ${Buffer.byteLength(tail)} bytes\n`);
    assert.equal(content.slice(first + 1), tail);
    assert.ok(content.slice(first + 1).startsWith(line));
    assert.ok(statSync(out).size <= MiB + Buffer.byteLength(content.slice(0, first + 1)));
    assert.equal(statSync(out).ino, inode);
    writeSync(fd, '\nappended through launchd fd\n');
    assert.equal(readFileSync(out, 'utf8'), content + '\nappended through launchd fd\n');
  } finally { closeSync(fd); }
});

test('log rotation leaves files at or below 5 MiB untouched and skips missing files', t => {
  const home = fixture(t), { out, err } = logPaths(home);
  rotateLogs(home);
  for (const size of [17, 5 * MiB]) {
    writeFileSync(out, Buffer.alloc(size, 120));
    const before = statSync(out), content = readFileSync(out);
    rotateLogs(home);
    assert.deepEqual(readFileSync(out), content);
    assert.equal(statSync(out).mtimeMs, before.mtimeMs);
  }
  assert.doesNotThrow(() => rotateLog(err));
});

test('log rotation drops a tail with no complete line', t => {
  const home = fixture(t), { err } = logPaths(home);
  writeFileSync(err, 'x'.repeat(6 * MiB));
  rotateLogs(home);
  assert.match(readFileSync(err, 'utf8'), /^\[[^\n]+\] heya: log rotated, kept last 0 bytes\n$/);
});

test('log rotation also covers the herdr-core LaunchAgent logs', t => {
  const home = fixture(t), { out, err } = hcLogPaths(home);
  assert.equal(out, join(home, 'logs/hc.out.log'));
  writeFileSync(out, 'x\n'.repeat(3 * MiB));
  writeFileSync(err, 'y\n'.repeat(3 * MiB));
  rotateLogs(home);
  for (const path of [out, err]) assert.ok(statSync(path).size <= MiB + 100);
});

test('daily backup rotates logs even when backup is not due', async t => {
  const home = fixture(t), store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const run = () => dailyBackup(home, { at: '00:00', keep: 14 }, 'Asia/Jakarta',
    new Date('2026-10-19T04:00:00+07:00'), { backup: async path => store.backup(path) }, store);
  await run();
  for (const path of Object.values(logPaths(home))) writeFileSync(path, 'line\n'.repeat(6 * MiB / 5 + 1));
  await run();
  for (const path of Object.values(logPaths(home))) assert.match(readFileSync(path, 'utf8'), /^\[.*\] heya: log rotated/);
});

test('daily backup logs rotation failure and still performs Daily cleanup', async t => {
  const home = fixture(t), store = new Store(join(home, 'heya.db')), logs: string[] = [];
  t.after(() => store.close());
  // A non-directory ancestor makes stat fail with ENOTDIR, without relying on permissions.
  rmSync(join(home, 'logs'), { recursive: true });
  writeFileSync(join(home, 'logs'), 'fake-log-secret');
  await dailyBackup(home, { at: '00:00', keep: 14 }, 'Asia/Jakarta', new Date('2026-10-19T04:00:00+07:00'),
    { backup: async path => store.backup(path) }, store, line => logs.push(line));
  assert.deepEqual(logs, ['Log rotation failed']);
  assert.equal(store.readMetadata('cleanupDate'), '2026-10-19');
  assert.ok(!logs.join('').includes('fake-log-secret'));
});
