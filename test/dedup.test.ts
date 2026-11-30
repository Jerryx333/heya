import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store/index.ts';

async function waitFor(check: () => boolean, diagnostics: () => string) {
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (check()) return;
    await delay(50);
  }
  assert.fail(`Timed out: ${diagnostics()}`);
}

test('dedup: restart handles duplicates before/after offset and durable-only admission', { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dedup-'));
  const inbox = join(home, 'inbox.jsonl'), outbox = join(home, 'outbox.jsonl');
  let child: ChildProcess | undefined;
  let output = '';
  const secret = 'fake-rejected-secret-f3b9';
  const replies = (): { replyTo: string; content: string }[] => existsSync(outbox)
    // messageId is a random per-send stand-in for a platform ID.
    ? readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map(line => { const { messageId: _, ...reply } = JSON.parse(line); return reply; }) : [];
  const send = (id: string, authorId = '111', content = 'hello') => appendFileSync(inbox, JSON.stringify({ id, authorId, dm: true, content }) + '\n');
  const start = async () => {
    child = spawn(process.execPath, ['src/cli.ts', 'daemon'], { cwd: new URL('..', import.meta.url), env: { ...process.env, HEYA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout!.on('data', chunk => { output += chunk; });
    child.stderr!.on('data', chunk => { output += chunk; });
    await waitFor(() => {
      assert.equal(child!.exitCode, null, output);
      if (!existsSync(join(home, 'heya.db'))) return false;
      const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
      try {
        // Online VACUUM can briefly lock schema reads; wait instead of failing admission checks.
        db.exec('PRAGMA busy_timeout=5000');
        // The daemon creates the empty file before its schema; wait for the table to exist.
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='metadata'").get()) return false;
        return db.prepare("SELECT value FROM metadata WHERE key='pid'").get()?.value === String(child!.pid);
      }
      finally { db.close(); }
    }, () => output);
  };
  const stop = async () => {
    const exited = once(child!, 'exit');
    child!.kill('SIGTERM');
    const [code] = await exited;
    assert.equal(code, 0, output);
    child = undefined;
  };
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['r1', 'r2', 'r3'] }, discord: { transport: 'file', ownerUserId: '111', inbox, outbox } }));
    writeFileSync(inbox, '');
    await start();
    send('rejected', '999', secret);
    send('m1'); send('m1');
    await waitFor(() => replies().length === 1, () => output);
    await stop();
    assert.ok(!output.includes(secret));
    const rejected = output.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    assert.deepEqual(rejected, [{ event: 'inbound-rejected', id: 'rejected', authorId: '999', reason: 'not-owner' }]);
    // Re-read old inbox lines with heya.db's admission record still present.
    let store = new Store(join(home, 'heya.db'));
    assert.equal(store.hasRequest('discord:rejected'), false);
    store.setOffset(inbox, 0);
    store.close();
    send('m1'); send('m2');
    await start();
    await waitFor(() => replies().length === 2, () => output);
    await stop();
    // Simulate a crash between durable.submit and heya.db.recordRequest: durable is the authority.
    store = new Store(join(home, 'heya.db'));
    store.db.prepare('DELETE FROM accepted_requests').run();
    store.setOffset(inbox, 0);
    store.close();
    send('m1'); send('m2'); send('m3');
    await start();
    await waitFor(() => replies().length === 3, () => output);
    await stop();
    assert.deepEqual(replies(), [{ replyTo: 'm1', content: 'r1', to: '111', chunk: 0, chunks: 1 }, { replyTo: 'm2', content: 'r2', to: '111', chunk: 0, chunks: 1 }, { replyTo: 'm3', content: 'r3', to: '111', chunk: 0, chunks: 1 }]);
    store = new Store(join(home, 'heya.db'));
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM accepted_requests').get()!.n, 3);
    store.close();
    assert.ok(!output.includes(secret));
  } finally {
    if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
    rmSync(home, { recursive: true, force: true });
  }
});
