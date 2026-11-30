import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Core } from '../src/core/index.ts';
import { Store } from '../src/store/index.ts';
import type { FauxResponse } from '../src/config/index.ts';

test('faux: persisted baseline survives restart, new script starts at zero, exhaustion fails', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-faux-'));
  const priorHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store: Store | undefined, core: Core | undefined;
  const open = async (responses: FauxResponse[], tokensPerSecond = 0) => {
    store = new Store(join(home, 'heya.db'));
    core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses, tokensPerSecond }, undefined, store);
    core.resume();
  };
  const close = async () => { await core?.close(); core = undefined; store?.close(); store = undefined; };
  const reply = async (id: string) => {
    await core!.submit({ id, authorId: '111', dm: true, content: 'hello', requestId: `discord:${id}` });
    for (let n = 0; n < 250; n++) {
      await core!.reconcile(store!, '111');
      const row = store!.list().find(row => row.replyTo === id);
      if (row) return row.content;
      await delay(20);
    }
    assert.fail('Faux reply timed out');
  };
  try {
    await open(['old']);
    assert.equal(await reply('1'), 'old');
    await close();
    await open(['new-zero', 'new-one', 'new-two']);
    assert.equal(await reply('2'), 'new-zero');
    await close();
    // A speed change is not a script change; the baseline must stay at one.
    await open(['new-zero', 'new-one', 'new-two'], 10000);
    assert.equal(await reply('3'), 'new-one');
    assert.equal(await reply('4'), 'new-two');
    assert.match(await reply('5'), /^模型调用失败/);
    await close();
    await open(['old']);
    assert.match(await reply('6'), /^模型调用失败/);
    const baselines = store!.db.prepare('SELECT assistantCount FROM faux_baselines ORDER BY assistantCount').all();
    assert.deepEqual(baselines.map(row => row.assistantCount), [0, 1]);
  } finally {
    await close();
    if (priorHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = priorHome;
    rmSync(home, { recursive: true, force: true });
  }
});
