import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { captureSourceCommit, watchSource, SOURCE_CHECK_MS } from '../src/daemon/source-watch.ts';
import { openRestartRequests } from '../src/store/restart-requests.ts';
import { setImmediate as turn } from 'node:timers/promises';

test('source updates queue once, ignore docs, retry failures, and do not loop after restart', async () => {
  const db = new DatabaseSync(':memory:');
  let head = 'old', changed = false, fail = false, tick = () => {}, unrefs = 0;
  const calls: string[][] = [];
  const deps = { db, now: () => 123, git: async (args: string[]) => {
    calls.push(args);
    if (fail) throw new Error('git unavailable');
    return { code: args[0] === 'diff' && changed ? 1 : 0, stdout: head };
  }, every: (fn: () => void, ms: number) => {
    assert.equal(ms, SOURCE_CHECK_MS); tick = fn; return { unref() { unrefs++; } };
  }, cancel: () => {} };
  let stop = await watchSource(deps);
  try {
    tick(); await turn(); assert.equal(openRestartRequests(db).length, 0);
    head = 'docs'; tick(); await turn(); assert.equal(openRestartRequests(db).length, 0);
    fail = true; tick(); await turn(); assert.equal(openRestartRequests(db).length, 0);
    fail = false; head = 'code'; changed = true;
    tick(); tick(); await turn(); tick(); await turn();
    assert.deepEqual(openRestartRequests(db).map(r => [r.at, r.who]), [[123, '代码更新']]);
    assert.deepEqual(calls.find(args => args[0] === 'diff'), ['diff', '--quiet', 'old', 'HEAD', '--', 'src', 'package.json', 'package-lock.json']);
    stop(); stop = await watchSource(deps);
    tick(); await turn(); assert.equal(openRestartRequests(db).length, 1);
    assert.equal(unrefs, 2);
    stop(); fail = true;
    await watchSource({ ...deps, every: () => { assert.fail('no timer without initial HEAD'); } });
  } finally { stop(); db.close(); }
});

test('stopping while git is pending prevents a request', async () => {
  const db = new DatabaseSync(':memory:');
  let tick = () => {}, calls = 0, finish!: (value: { code: number; stdout: string }) => void;
  const stop = await watchSource({ db, git: async () => {
    calls++; if (calls === 1) return { code: 0, stdout: 'old' };
    if (calls === 2) return { code: 0, stdout: 'new' };
    return new Promise(resolve => { finish = resolve; });
  }, every: fn => { tick = fn; return { unref() {} }; }, cancel: () => {} });
  tick(); await turn(); stop(); finish({ code: 1, stdout: '' }); await turn();
  assert.equal(openRestartRequests(db).length, 0); db.close();
});

test('the watcher uses the captured startup commit even if checkout changes during initialization', async () => {
  const db = new DatabaseSync(':memory:');
  const original = 'a'.repeat(40), next = 'b'.repeat(40);
  let head = original, tick = () => {};
  const calls: string[][] = [];
  const git = async (args: string[]) => {
    calls.push(args);
    return { code: args[0] === 'diff' ? 1 : 0, stdout: head };
  };
  const initial = await captureSourceCommit(git);
  head = next;
  const stop = await watchSource({ db, initial, git, every: fn => { tick = fn; return { unref() {} }; }, cancel: () => {} });
  try {
    assert.equal(initial, original);
    assert.equal(calls.length, 1);
    tick();
    await turn();
    assert.equal(calls[2]?.[2], original);
    assert.equal(openRestartRequests(db).length, 1);
  } finally { stop(); db.close(); }
});

test('版本目录监视稳定链接，换链后登记空闲重启', async t => {
  const { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const home = mkdtempSync(join(tmpdir(), 'heya-source-release-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const a = 'a'.repeat(40), b = 'b'.repeat(40), live = join(home, 'heya-live');
  for (const sha of [a, b]) {
    mkdirSync(join(home, sha));
    writeFileSync(join(home, sha, '.heya-release.json'), JSON.stringify({
      version: 1, commit: sha, liveLink: live, digest: 'sha256:' + sha + '0'.repeat(24), createdAt: new Date().toISOString(), node: process.version, files: 1,
    }));
  }
  symlinkSync(a, live);
  for (const file of ['release.ts', 'daemon/source-watch.ts', 'store/restart-requests.ts']) {
    cpSync(new URL('../src/' + file, import.meta.url), join(home, a, 'src', file), { recursive: true });
  }
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { unlinkSync, symlinkSync } from 'node:fs';
    import { DatabaseSync } from 'node:sqlite';
    import { watchSource, captureSourceCommit } from './heya-live/src/daemon/source-watch.ts';
    import { openRestartRequests } from './heya-live/src/store/restart-requests.ts';
    const db = new DatabaseSync(':memory:');
    assert.equal(await captureSourceCommit(), '${a}');
    let tick;
    await watchSource({ db, now: () => 123, every: fn => { tick = fn; return { unref() {} }; } });
    tick();
    assert.equal(openRestartRequests(db).length, 0);
    unlinkSync('heya-live'); symlinkSync('${b}', 'heya-live');
    tick(); tick();
    assert.equal(openRestartRequests(db)[0].who, '代码更新');
  `], { cwd: home, env: { ...process.env, HOME: home, HEYA_HOME: join(home, '.heya') } });
});
