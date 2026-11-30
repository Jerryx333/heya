import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireLock } from '../src/daemon/lock.ts';
import { status } from '../src/daemon/status.ts';
import { Store } from '../src/store/index.ts';

test('G7 status creates no sidecars and reads committed WAL with no daemon lock', t => {
  const { home } = fixture(t);
  const store = new Store(join(home, 'heya.db'));
  try {
    store.metadata('lastError', 'offline WAL marker');
    const snapshot = () => Object.fromEntries(readdirSync(home).filter(name => !name.endsWith('-shm')).map(name => {
      const path = join(home, name);
      return [name, [statSync(path).mtimeMs, readFileSync(path).toString('base64')]];
    }));
    const before = snapshot();
    const files = readdirSync(home);
    assert.equal(status(home).running, false);
    assert.equal(status(home).lastError, 'offline WAL marker');
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(readdirSync(home), files);
  } finally { store.close(); }
});

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-lock-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, path: join(home, 'daemon.lock') };
}
function contender(path: string, t: TestContext, synchronized = false) {
  const module = new URL('../src/daemon/lock.ts', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { acquireLock } from ${JSON.stringify(module)};
    process.once('message', () => {
      try { const release = acquireLock(process.argv[1]); process.send('held');
        process.on('message', () => { release(); process.exit(0); });
      } catch (error) { process.send(error.message); process.exit(1); }
    });
    process.send('ready');
  `, path], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const ready = once(child, 'message');
  const result = ready.then(() => once(child, 'message').then(([message]) => String(message)));
  const start = () => child.send('acquire');
  if (!synchronized) void ready.then(start);
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exited; } });
  return { child, ready, start, result, exited };
}

for (const contents of ['', 'garbage', String(process.pid)]) {
  test(`lock: independent processes compete on legacy content ${JSON.stringify(contents)}`, async t => {
    const { home, path } = fixture(t);
    writeFileSync(path, contents);
    const contenders = [contender(path, t), contender(path, t)];
    const results = await Promise.all(contenders.map(c => c.result));
    assert.deepEqual([...results].sort(), ['daemon already running', 'held']);
    const winner = contenders[results.indexOf('held')];
    assert.equal(status(home).running, true);
    assert.throws(() => acquireLock(path), /already running/);
    winner.child.kill('SIGKILL');
    await winner.exited;
    assert.equal(status(home).running, false);
    const next = contender(path, t);
    assert.equal(await next.result, 'held');
    next.child.send('release');
    assert.equal((await next.exited)[0], 0);
    assert.equal(status(home).running, false);
  });
}

test('lock: three independent processes compete for the same path over 20 rounds', { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: 20-round process contention stress', timeout: 60_000 }, async t => {
  const { path } = fixture(t);
  for (let round = 0; round < 20; round++) {
    // Keep the same inode/path across rounds, including legacy-file admission.
    writeFileSync(path, ['', 'garbage', String(process.pid)][round % 3]);
    const contenders = Array.from({ length: 3 }, () => contender(path, t, true));
    await Promise.all(contenders.map(c => c.ready));
    for (const c of contenders) c.start();
    const results = await Promise.all(contenders.map(c => c.result));
    assert.deepEqual([...results].sort(), ['daemon already running', 'daemon already running', 'held'], `round ${round + 1}`);
    const winner = contenders[results.indexOf('held')];
    winner.child.send('release');
    const exits = await Promise.all(contenders.map(c => c.exited));
    assert.deepEqual(exits.map(([code]) => code), results.map(result => result === 'held' ? 0 : 1), `round ${round + 1} exit codes`);
  }
});

test('lock: release is idempotent and does not release a subsequent holder', t => {
  const { path } = fixture(t);
  const first = acquireLock(path);
  first();
  const second = acquireLock(path);
  first();
  assert.throws(() => acquireLock(path), /already running/);
  second();
});
