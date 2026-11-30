import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('model sync changes candidate priority and preserves switches, rejects unknown model', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-model-sync-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const file = join(home, 'seats.json');
  writeFileSync(file, JSON.stringify({ seats: { buddy: { model: 'one', models: ['one', 'two'], disabled: true, free_guard: true }, other: { model: 'keep' } } }));
  const run = (model: string) => spawnSync('python3', ['-B', 'scripts/sync-seat-model.py', '--config', file], {
    input: JSON.stringify({ name: 'buddy', model, allowed: ['one', 'two'] }), encoding: 'utf8', timeout: 5000,
  });
  assert.equal(run('two').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { seats: { buddy: { model: 'two', models: ['two', 'one'], disabled: true, free_guard: true }, other: { model: 'keep' } } });
  const before = readFileSync(file, 'utf8');
  assert.equal(run('two').status, 0); assert.equal(readFileSync(file, 'utf8'), before);
  const bad = run('secret-value'); assert.notEqual(bad.status, 0); assert.doesNotMatch(bad.stderr, /secret-value/);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('model sync sends runnable source to remote and changes both candidate lists', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-model-remote-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config/aiw'), { recursive: true });
  const local = join(home, 'local.json'), remote = join(home, '.config/aiw/seats.local.json');
  const content = JSON.stringify({ seats: { buddy: { model: 'one', models: ['one', 'two'], disabled: true } } });
  for (const path of [local, remote]) writeFileSync(path, content);
  writeFileSync(join(home, 'ssh'), '#!/bin/sh\nexec python3 -\n', { mode: 0o700 });
  const result = spawnSync('python3', ['-B', 'scripts/sync-seat-model.py', '--config', local, '--remote-host', 'fake-runner'], {
    input: JSON.stringify({ name: 'buddy', model: 'two', allowed: ['one', 'two'] }),
    env: { ...process.env, HOME: home, PATH: home + ':' + process.env.PATH }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  for (const path of [local, remote]) assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).seats.buddy,
    { model: 'two', models: ['two', 'one'], disabled: true });
});
