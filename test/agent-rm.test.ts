import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const shim = join(repo, 'bin', 'agent', 'rm');

// A home outside the temporary directories (inside this checkout) holding HEYA_HOME,
// and a scratch directory inside them.
function fixture(t: { after: (fn: () => void) => void }) {
  const home = join(repo, `.rm-test-${process.pid}-${Math.random().toString(36).slice(2)}`);
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'heya-rm-')));
  mkdirSync(home);
  const fakeTrash = join(scratch, 'trash');
  writeFileSync(fakeTrash, '#!/bin/zsh -f\n/bin/mv -- "$1" "'+scratch+'/collected-${1:t}"\n', { mode: 0o700 });
  t.after(() => { try { chmodSync(join(home, '.heya', 'trash'), 0o700); } catch { /* Not made. */ } rmSync(home, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); });
  const bin = join(realpathSync(home), '.heya', 'trash');
  const run = (args: string[], env: Record<string, string> = {}) => {
    const result = spawnSync(shim, args, { cwd: home, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, HEYA_HOME: join(home, '.heya'), TMPDIR: scratch, HEYA_TRASH_COMMAND: fakeTrash, ...env } });
    return { code: result.status, stderr: result.stderr };
  };
  const entries = () => existsSync(bin) ? readdirSync(bin).sort() : [];
  const origins = () => entries().map(entry => readFileSync(join(bin, entry, 'origin'), 'utf8').trim());
  const make = (path: string, bytes = 1) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, 'f'), 'x'.repeat(bytes)); return path; };
  return { home, scratch, bin, run, entries, origins, make };
}

test('agent rm: a recursive delete outside the temporary directories goes to heya\'s trash with its origin', t => {
  const f = fixture(t);
  const work = realpathSync(f.make(join(f.home, 'proj', 'output'))), tmp = f.make(join(f.scratch, 'out'));
  assert.deepEqual(f.run(['-rf', 'proj/output', tmp]), { code: 0, stderr: '' });
  assert.ok(!existsSync(work) && !existsSync(tmp), 'a temporary directory is deleted for real');
  const [entry] = f.entries();
  assert.equal(readFileSync(join(f.bin, entry, 'data', 'output', 'f'), 'utf8'), 'x', 'the contents can be moved back');
  assert.deepEqual(f.origins(), [work]);
  assert.match(readFileSync(join(f.bin, entry, 'size'), 'utf8'), /^\d+\n$/);
  // A symlink named without a trailing slash is the link, not what it points to.
  symlinkSync(f.home, join(f.home, 'proj', 'to-home'));
  assert.equal(f.run(['-r', 'proj/to-home']).code, 0);
  assert.ok(lstatSync(join(f.bin, f.entries().at(-1)!, 'data', 'to-home')).isSymbolicLink());
  // Emptying the trash deletes for real.
  assert.equal(f.run(['-rf', f.bin]).code, 0);
  assert.ok(!existsSync(f.bin));
});

test('agent rm: capacity cleanup moves oldest entries and keeps aged entries below the limit', t => {
  const f = fixture(t);
  for (const name of ['a', 'b', 'c']) {
    f.make(join(f.home, 'proj', name), 40_000);
    assert.equal(f.run(['-rf', `proj/${name}`], { HEYA_TRASH_MAX_KB: '100' }).code, 0);
    const entry = f.entries().find(entry => readFileSync(join(f.bin, entry, 'origin'), 'utf8').trim().endsWith(`/${name}`))!;
    const created = new Date(Date.now() - (3 - ['a', 'b', 'c'].indexOf(name)) * 1000);
    utimesSync(join(f.bin, entry), created, created);
  }
  // Three entries of about 40 KB against 100 KB: the oldest goes, the one just made stays.
  assert.deepEqual(f.origins().map(origin => origin.split('/').at(-1)).sort(), ['b', 'c']);
  const [older] = f.entries().filter(entry => readFileSync(join(f.bin, entry, 'origin'), 'utf8').trim().endsWith('/b'));
  const old = new Date(Date.now() - 40 * 86_400_000);
  utimesSync(join(f.bin, older), old, old);
  writeFileSync(join(f.bin, older, 'deleted-at'), String(Math.floor(old.getTime() / 1000)));
  assert.ok(readdirSync(f.scratch).some(name => name.startsWith('collected-')), 'capacity cleanup used fake macOS trash');
  f.make(join(f.home, 'proj', 'd'));
  assert.equal(f.run(['-rf', 'proj/d']).code, 0);
  assert.deepEqual(f.origins().map(origin => origin.split('/').at(-1)).sort(), ['b', 'c', 'd']);
});

test('agent rm: protected directories refuse the whole call and nothing is removed', t => {
  const f = fixture(t);
  const tmp = f.make(join(f.scratch, 'out'));
  f.make(join(f.home, 'code', 'ai', 'x'));
  f.make(join(f.home, 'proj', 'repo', '.git'));
  f.make(join(f.home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  f.make(join(f.home, '.heya', 'state'));
  symlinkSync(f.home, join(f.home, 'proj', 'to-home'));
  for (const target of [f.home, join(f.home, 'proj'), 'code/ai', 'proj/repo', 'proj/repo/', 'Library/Mobile Documents/com~apple~CloudDocs', 'proj/to-home/', '.heya']) {
    const result = f.run(['-rf', tmp, target]);
    assert.equal(result.code, 1, target);
    assert.match(result.stderr, /拒绝删除受保护的目录/, target);
  }
  assert.ok(existsSync(tmp), 'the temporary target in the same call is kept');
  assert.deepEqual(f.entries(), []);
  // Inside a git repository is fine; a repository in a temporary directory may go.
  f.make(join(f.home, 'proj', 'repo', 'node_modules'));
  assert.equal(f.run(['-rf', 'proj/repo/node_modules']).code, 0);
  f.make(join(f.scratch, 'clone', '.git'));
  assert.equal(f.run(['-rf', join(f.scratch, 'clone')]).code, 0);
  assert.ok(!existsSync(join(f.scratch, 'clone')));
});

test('agent rm: non-recursive calls, missing targets and a trash that cannot be written', t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'one'), 'x');
  assert.equal(f.run(['one']).code, 0);
  assert.ok(!existsSync(join(f.home, 'one')), 'a plain rm is staged');
  assert.deepEqual(f.run(['-rf', 'missing']), { code: 0, stderr: '' });
  assert.notEqual(f.run(['-r', 'missing']).code, 0);
  assert.equal(f.entries().length, 1);
  f.make(join(f.home, 'proj', 'x'));
  mkdirSync(f.bin, { recursive: true });
  chmodSync(f.bin, 0o500);
  const failed = f.run(['-rf', 'proj/x']);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, /移进 heya 回收站失败/);
  assert.ok(existsSync(join(f.home, 'proj', 'x', 'f')));
});

test('agent rm: SessionStart puts bin/agent first on the session PATH, once', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-rm-hook-')), envFile = join(dir, 'env.sh');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const source of ['startup', 'resume']) {
    const result = spawnSync(join(repo, 'bin', 'heya-hook'), ['SessionStart', '1'], { input: JSON.stringify({ source }), encoding: 'utf8',
      env: { PATH: process.env.PATH, HEYA_HOME: join(dir, 'home'), HEYA_AGENT_TOKEN: 'x', CLAUDE_ENV_FILE: envFile } });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(readFileSync(envFile, 'utf8'), `export PATH='${join(repo, 'bin', 'agent')}':"$PATH"\n`);
});

test('agent rm: rebuildable trees delete for real, ordinary directories still require -r', t => {
  const f = fixture(t);
  for (const name of ['node_modules', '.build', 'dist', 'build']) {
    const path = f.make(join(f.home, 'proj', name));
    assert.equal(f.run(['-rf', path]).code, 0); assert.ok(!existsSync(path));
  }
  const path = f.make(join(f.home, 'proj', 'keep'));
  assert.notEqual(f.run([path]).code, 0); assert.ok(existsSync(path));
  assert.deepEqual(f.entries(), []);
});
