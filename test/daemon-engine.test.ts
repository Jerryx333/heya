import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { ENGINE_REPLACED, engineCommit, replacedWith, runsFromEngine } from '../src/daemon/engine.ts';
import { status } from '../src/daemon/status.ts';
import { homeWithConfig, start, waitFor } from './prelaunch-helpers.ts';

// The engine of Heya for friends: an update of the App replaces it under the
// daemon, which restarts once nothing would be cut off.

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const engineJson = (commit: unknown) =>
  JSON.stringify({ heya: { version: '0.1.0', commit }, node: '26.12.1', arch: 'darwin-arm64', builtAt: '2026-11-06T00:00:00.000Z' });

function engineFile(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-engine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'engine.json');
}

test('engineCommit reads the commit of engine.json and nothing else', t => {
  const file = engineFile(t);
  assert.equal(engineCommit(file), null, 'no engine, as in the owner\'s checkout');
  writeFileSync(file, engineJson(A));
  assert.equal(engineCommit(file), A);
  for (const bad of ['{', 'null', '[]', '{"heya":null}', '{"heya":{"commit":7}}', engineJson('c142878'), engineJson(A.toUpperCase()), engineJson(`${A}\n`)]) {
    writeFileSync(file, bad);
    assert.equal(engineCommit(file), null, bad);
  }
});

test('only the engine\'s own Node looks at engine.json', () => {
  const engine = '/Applications/Heya.app/Contents/Resources/engine';
  assert.equal(runsFromEngine(`${engine}/engine.json`, `${engine}/node`), true);
  assert.equal(runsFromEngine(`${engine}/engine.json`, `${engine}/../engine/node`), true);
  // The owner's daemon: Homebrew's node, and src/daemon/../../../engine.json beside the checkout.
  assert.equal(runsFromEngine('/Users/someone/code/ai/engine.json', '/opt/homebrew/bin/node'), false);
  assert.equal(runsFromEngine(`${engine}/engine.json`, '/Applications/Other.app/Contents/Resources/engine/node'), false);
});

test('replacedWith names only another commit that can be read', t => {
  const file = engineFile(t);
  assert.equal(replacedWith(A, file), null);
  writeFileSync(file, engineJson(A));
  assert.equal(replacedWith(A, file), null);
  writeFileSync(file, '{');
  assert.equal(replacedWith(A, file), null, 'an update may be moving the file');
  writeFileSync(file, engineJson(B));
  assert.equal(replacedWith(A, file), B);
});

test('daemon: an engine replaced under it restarts it once no approval waits', { timeout: 30_000 }, async t => {
  const home = homeWithConfig(), file = engineFile(t);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(file, engineJson(A));
  const driver = join(home, 'driver.ts');
  writeFileSync(driver, `import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
await daemon(process.env.HEYA_HOME!, { engine: { file: ${JSON.stringify(file)}, everyMs: 50 } });
`);
  const child = start(home, driver);
  t.after(() => { if (child.child.exitCode === null && child.child.signalCode === null) child.child.kill('SIGKILL'); });
  await waitFor(() => { try { return status(home).engine === A; } catch { return false; } });
  // A new Mac's first task, before any session, finds the directory tasks start in.
  assert.equal(statSync(join(home, 'agent', 'tasks')).mode & 0o777, 0o700);

  // An approval waits for the owner, which a restart would reject: the daemon stays.
  const db = new DatabaseSync(join(home, 'heya.db'));
  t.after(() => db.close());
  db.prepare(`INSERT INTO approvals(id,callId,tool,argsDigest,preview,status,createdAt,expiresAt)
    VALUES ('approval-1','call-1','Bash','digest','preview','pending',?,?)`).run(Date.now(), Date.now() + 3_600_000);
  writeFileSync(file, engineJson(B));
  await delay(600);
  assert.equal(child.child.exitCode, null, `restarted while an approval waited: ${child.stderr()}`);
  assert.equal(status(home).engine, A);

  db.prepare(`UPDATE approvals SET status='approved' WHERE id='approval-1'`).run();
  assert.deepEqual(await child.exited, { code: ENGINE_REPLACED, signal: null });
  assert.match(child.stderr(), /heya engine replaced \(aaaaaaa -> bbbbbbb\); restarting/);
});
