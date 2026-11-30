import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { atomicWritePrivate, fsyncDirectory } from '../src/store/atomic.ts';

test('fsyncDirectory syncs a normal directory and throws for a missing directory', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-atomic-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.doesNotThrow(() => fsyncDirectory(home));
  assert.throws(() => fsyncDirectory(join(home, 'missing')), { code: 'ENOENT' });
});

test('atomicWritePrivate replaces a symlink without touching its target and leaves no temporary file', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-atomic-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome; });
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const target = join(home, 'target'), path = join(home, 'report');
  writeFileSync(target, 'untouched');
  symlinkSync(target, path);
  atomicWritePrivate(path, 'full report');
  assert.equal(readFileSync(target, 'utf8'), 'untouched');
  assert.equal(readFileSync(path, 'utf8'), 'full report');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  atomicWritePrivate(path, 'replayed report');
  assert.equal(readFileSync(path, 'utf8'), 'replayed report');
  assert.deepEqual(readdirSync(home).sort(), ['report', 'target']);
});
