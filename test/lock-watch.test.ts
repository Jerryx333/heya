import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { acquireLock, LockReplacedError, lockHeld } from '../src/daemon/lock.ts';
import { homeWithConfig, start, waitFor } from './prelaunch-helpers.ts';
// Test-only timer injection: exercise lock replacement without waiting five seconds.
const timerDriver = `const interval = globalThis.setInterval; globalThis.setInterval = (fn, ms, ...args) => interval(fn, ms === 5000 ? 100 : ms, ...args);\n`;
for (const name of ['daemon.lock', 'daemon.lock.guard']) for (const action of ['delete', 'replace']) {
  test(`J1 ${action} ${name} stops gracefully with fixed diagnostic and code 75`, { timeout: 25_000 }, async t => {
    const home = homeWithConfig();
    const driver = join(home, 'driver.ts');
    writeFileSync(driver, timerDriver + `import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))}; await daemon(process.env.HEYA_HOME!);`);
    const daemon = start(home, driver);
    t.after(async () => { daemon.child.kill('SIGKILL'); await daemon.exited; rmSync(home, { recursive: true, force: true }); });
    await waitFor(() => {
      try {
        const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
        try { return db.prepare("SELECT value FROM metadata WHERE key='storage'").get(); } finally { db.close(); }
      } catch { return false; }
    });
    const path = join(home, name), changedAt = Date.now();
    if (action === 'delete') rmSync(path);
    else { writeFileSync(path + '.new', 'replacement'); renameSync(path + '.new', path); }
    const hint = 'daemon lock file replaced; stopping';
    await waitFor(() => daemon.stderr().includes(hint), 7_500);
    assert.ok(Date.now() - changedAt < 7_500, 'test driver accelerates the five-second inspection interval');
    const detectedAt = Date.now();
    await waitFor(() => daemon.child.exitCode !== null, 10_000);
    assert.deepEqual(await daemon.exited, { code: 75, signal: null });
    assert.ok(Date.now() - detectedAt < 10_000, 'shutdown has its own ten-second deadline');
    assert.equal(daemon.stderr().split('\n').filter(line => line === hint).length, 1);
    const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
    try { assert.equal(JSON.parse(String(db.prepare("SELECT value FROM metadata WHERE key='lastError'").get()!.value)), hint); }
    finally { db.close(); }
  });
}

for (const target of ['daemon.lock', 'daemon.lock.guard']) for (const action of ['replace', 'delete']) test(`J1 acquisition race ${action} ${target} closes opened locks`, t => {
  const home = homeWithConfig(), path = join(home, 'daemon.lock');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.throws(() => acquireLock(path, file => {
    if (file !== join(home, target)) return;
    renameSync(file, file + '.held');
    if (action === 'replace') writeFileSync(file, 'replacement');
  }), LockReplacedError);
  assert.equal(lockHeld(join(home, target) + '.held'), false);
  assert.equal(lockHeld(path + '.guard'), false);
});
for (const failure of ['metadata', 'close', 'core close', 'channel close']) test(`J1 lock replacement preserves 75 despite ${failure} failure`, { timeout: 25_000 }, async t => {
  const home = homeWithConfig(), driver = join(home, 'driver.ts');
  writeFileSync(driver, timerDriver + `import { Store } from ${JSON.stringify(join(process.cwd(), 'src/store/index.ts'))};
import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
import { Core } from ${JSON.stringify(join(process.cwd(), 'src/core/index.ts'))};
import { FileChannel } from ${JSON.stringify(join(process.cwd(), 'src/channels/file/index.ts'))};
const metadata = Store.prototype.metadata;
Store.prototype.metadata = function(key, value) { if (${JSON.stringify(failure)} === 'metadata' && key === 'lastError') throw new Error('fake-secret'); return metadata.call(this, key, value); };
if (${JSON.stringify(failure)} === 'close') { const close = Store.prototype.close; Store.prototype.close = function() { close.call(this); throw new Error('fake-secret'); }; }
if (${JSON.stringify(failure)} === 'core close') { const close = Core.prototype.close; Core.prototype.close = async function() { await close.call(this); throw new Error('fake-secret'); }; }
if (${JSON.stringify(failure)} === 'channel close') FileChannel.prototype.close = async function() { throw new Error('fake-secret'); };
try { await daemon(process.env.HEYA_HOME!); } catch { if (process.exitCode !== 75) process.exitCode = 1; }
`);
  const d = start(home, driver);
  t.after(async () => { d.child.kill('SIGKILL'); await d.exited; rmSync(home, { recursive: true, force: true }); });
  await waitFor(() => { try { const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true }); try { return db.prepare("SELECT value FROM metadata WHERE key='storage'").get(); } finally { db.close(); } } catch { return false; } });
  rmSync(join(home, 'daemon.lock'));
  await waitFor(() => d.child.exitCode !== null, 18_000);
  assert.equal((await d.exited).code, 75);
  assert.ok(d.stderr().includes('daemon lock file replaced; stopping'));
  assert.ok(!d.stderr().includes('fake-secret'));
});
