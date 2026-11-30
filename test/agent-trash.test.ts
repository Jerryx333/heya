import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, symlinkSync, lstatSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTrash, restoreTrash } from '../src/agent/trash.ts';
const repo = fileURLToPath(new URL('..', import.meta.url));

test('single file, metadata names, task and CLI list/restore; destination conflicts preserve both', async t => {
  const home = mkdtempSync(join(repo, '.rm-test-')), heya = join(home, '.heya'), work = join(home, 'proj');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(work);
  const env = { ...process.env, HOME: home, HEYA_HOME: heya, HEYA_TASK: '1090' };
  const cli = (args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'trash', ...args], { cwd: repo, env, encoding: 'utf8' });
  const remove = (args: string[]) => { const result = spawnSync(join(repo, 'bin/agent/rm'), args, { cwd: work, env, encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); };
  for (const name of ['origin', 'size', 'task']) {
    const path = join(work, name); writeFileSync(path, name); remove([name]);
    const [item] = await listTrash(heya);
    assert.equal(item.origin, path); assert.equal(item.task, '1090');
    assert.ok(Date.now() - Date.parse(item.deletedAt) < 5000);
    assert.equal(JSON.parse(cli(['list']).stdout).id, item.id);
    writeFileSync(path, 'occupied');
    const rejected = cli(['restore', item.id]); assert.notEqual(rejected.status, 0); assert.match(rejected.stderr, /原处已有东西/);
    assert.equal(readFileSync(path, 'utf8'), 'occupied');
    rmSync(path); const restored = cli(['restore', item.id]); assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(path, 'utf8'), name);
  }
  mkdirSync(join(work, 'x')); writeFileSync(join(work, 'x/file'), 'data'); remove(['-rf', 'x']);
  assert.equal(await restoreTrash(heya, (await listTrash(heya))[0].id), join(work, 'x'));
  assert.equal(readFileSync(join(work, 'x/file'), 'utf8'), 'data');
  symlinkSync('/missing-example', join(work, 'link')); remove(['link']);
  await restoreTrash(heya, (await listTrash(heya))[0].id); assert.ok(lstatSync(join(work, 'link')).isSymbolicLink());
});

test('capacity cleanup keeps aged entries within the limit, moves oldest first and preserves failed moves', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-trash-')), root = join(home, 'trash'), dest = join(home, 'collected');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const fake = join(home, 'fake-trash');
  mkdirSync(dest);
  writeFileSync(fake, '#!/bin/zsh -f\n/bin/mv -- "$1" "'+dest+'/${1:t}" && print -r -- "${1:t}" >> "'+home+'/moves"\n', { mode: 0o700 });
  const ids = ['z-oldest', 'a-middle', 'm-newest'];
  for (const [index, id] of ids.entries()) {
    const dir = join(root, id), old = new Date(Date.now() - (400 - index) * 86_400_000);
    mkdirSync(join(dir, 'data'), { recursive: true }); writeFileSync(join(dir, 'data/file'), id);
    writeFileSync(join(dir, 'size'), '40');
    // The legacy oldest entry has no deletion timestamp; its directory mtime still orders it.
    if (index > 0) writeFileSync(join(dir, 'deleted-at'), String(Math.floor(old.getTime() / 1000)));
    utimesSync(dir, old, old);
  }
  const cleanup = (command: string, limit = '20971520') => spawnSync('/bin/zsh', ['-f', join(repo, 'bin/agent/trash-cleanup')], {
    env: { ...process.env, HEYA_HOME: home, HEYA_TRASH_COMMAND: command, HEYA_TRASH_MAX_KB: limit }, encoding: 'utf8' });
  assert.equal(cleanup(fake).status, 0);
  assert.equal(cleanup(fake, '120').status, 0);
  assert.ok(!existsSync(join(home, 'moves')), 'neither age nor reaching the limit triggers a move');
  assert.equal(cleanup('/usr/bin/false', '0').status, 0);
  for (const id of ids) assert.equal(readFileSync(join(root, id, 'data/file'), 'utf8'), id);
  assert.equal(cleanup(fake, '40').status, 0);
  assert.deepEqual(readdirSync(root), ['m-newest']);
  assert.equal(readFileSync(join(home, 'moves'), 'utf8'), 'z-oldest\na-middle\n');
  assert.equal(cleanup(fake, '0').status, 0);
  for (const id of ids) assert.equal(readFileSync(join(dest, id, 'data/file'), 'utf8'), id);
  assert.deepEqual(readdirSync(root), []);
});

test('legacy entries restore; pending entries survive capacity cleanup and refuse restore', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-trash-')), old = join(home, 'trash/legacy'), origin = join(home, 'restored');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(old, 'restored'), { recursive: true });
  writeFileSync(join(old, 'restored/file'), 'legacy'); writeFileSync(join(old, 'origin'), origin+'\n');
  assert.equal((await listTrash(home))[0].task, '');
  await restoreTrash(home, 'legacy'); assert.equal(readFileSync(join(origin, 'file'), 'utf8'), 'legacy');
  const pending = join(home, 'trash/pending'); mkdirSync(join(pending, 'data'), { recursive: true });
  writeFileSync(join(pending, 'origin'), join(home, 'new')); writeFileSync(join(pending, '.pending'), '');
  writeFileSync(join(pending, 'deleted-at'), '1'); writeFileSync(join(pending, 'size'), '1000');
  await assert.rejects(restoreTrash(home, 'pending'), /搬运中/);
  await assert.rejects(restoreTrash(home, '../pending'), /无效/);
  const failIfCalled = join(home, 'fake-trash');
  writeFileSync(failIfCalled, '#!/bin/zsh -f\ntouch "'+home+'/called"\n', { mode: 0o700 });
  const cleanup = spawnSync('/bin/zsh', ['-f', join(repo, 'bin/agent/trash-cleanup')], {
    env: { ...process.env, HEYA_HOME: home, HEYA_TRASH_MAX_KB: '0', HEYA_TRASH_COMMAND: failIfCalled }, encoding: 'utf8' });
  assert.equal(cleanup.status, 0, cleanup.stderr); assert.ok(!existsSync(join(home, 'called')));
  assert.ok(existsSync(join(pending, '.pending')));
});
