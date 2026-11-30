import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Core, context } from '../src/core/index.ts';
import { Store } from '../src/store/index.ts';

// The daemon loop reconciles every 50 ms; a pass with no durable commit since
// the last one reads no submissions, and the next commit brings a full pass.
test('core: reconcile reads the submissions only after a durable commit', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-reconcile-'));
  const priorHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  try {
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses: ['first', 'second'], tokensPerSecond: 0 }, undefined, store);
    core.resume();
    let scans = 0;
    const scan = core.storage.scanSubmissions.bind(core.storage);
    core.storage.scanSubmissions = (...args: Parameters<typeof scan>) => { scans++; return scan(...args); };
    await core.reconcile(store, '111');
    assert.equal(scans, 1);
    await core.reconcile(store, '111');
    await core.reconcile(store, '111');
    assert.equal(scans, 1);
    const reply = async (id: string) => {
      await core!.submit({ id, authorId: '111', dm: true, content: 'hello', requestId: `discord:${id}` });
      for (let n = 0; n < 250; n++) {
        await core!.reconcile(store, '111');
        const row = store.list().find(row => row.replyTo === id);
        if (row) return row.content;
        await delay(20);
      }
      assert.fail('Faux reply timed out');
    };
    assert.equal(await reply('1'), 'first');
    await core.root.waitForIdle(context);
    await core.reconcile(store, '111');
    const settled = scans;
    await core.reconcile(store, '111');
    assert.equal(scans, settled);
    assert.equal(await reply('2'), 'second');
    assert.ok(scans > settled);
    assert.deepEqual(store.list().map(row => row.content), ['first', 'second']);
    // A failed pass is tried again on the next call.
    await core.submit({ id: '3', authorId: '111', dm: true, content: 'hello', requestId: 'discord:3' });
    core.storage.scanSubmissions = () => Promise.reject(new Error('scan failed'));
    await assert.rejects(core.reconcile(store, '111'), /scan failed/);
    core.storage.scanSubmissions = (...args: Parameters<typeof scan>) => { scans++; return scan(...args); };
    const before = scans;
    await core.reconcile(store, '111');
    assert.equal(scans, before + 1);
  } finally {
    await core?.close();
    store.close();
    if (priorHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
});
