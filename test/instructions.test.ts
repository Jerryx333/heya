import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Core, Harness, context, getCurrentSystemPrompt } from '../src/core/index.ts';
import { readConfig } from '../src/config/index.ts';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'heya-instructions-'));
  const prior = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const config = (instructions?: unknown, transport = 'file') => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: ['one', 'two', 'three', 'four'] }, instructions,
      discord: { transport, ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out'), tokenEnv: 'HEYA_OFFLINE_TOKEN' },
    }));
    return readConfig(home);
  };
  return { home, config, cleanup() {
    if (prior === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = prior;
    rmSync(home, { recursive: true, force: true });
  } };
}

test('L2 instructions validation preserves valid strings and rejects invalid values without echoing them', () => {
  const f = fixture(), secret = 'fake-L2-secret-739';
  try {
    assert.equal(Object.hasOwn(f.config(), 'instructions'), false);
    for (const transport of ['file', 'discord']) {
      for (const value of ['旧名\nAsia/Jakarta', ' padded ', 'a'.repeat(20_000)]) {
        assert.equal(f.config(value, transport).instructions, value);
      }
    }
    for (const value of ['', ' \n\t', null, 1, true, {}, [], 'a'.repeat(20_001), `bad\0${secret}`]) {
      assert.throws(() => f.config(value), (error: Error) => {
        assert.match(error.message, /Invalid config: instructions/);
        assert.ok(!String(error).includes(secret));
        return true;
      });
    }
  } finally { f.cleanup(); }
});

test('L2 faux systemPrompt updates after restart, unchanged startup writes nothing, omission clears', async t => {
  const f = fixture();
  let core: Core | undefined;
  const prompts: string[] = [];
  const originalOpen = Harness.open;
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const provider = args[1].models.getProviders()[0];
    const stream = provider.streamSimple.bind(provider);
    t.mock.method(provider, 'streamSimple', (...request: Parameters<typeof stream>) => {
      // Providers receive a normalized transcript: replay its system sections into systemPrompt.
      prompts.push(getCurrentSystemPrompt(request[1].messages));
      return stream(...request);
    });
    return originalOpen(...args);
  });
  const open = async (instructions?: string) => {
    const c = f.config(instructions);
    core = await Core.open(join(f.home, 'state.db'), c.model, undefined, undefined, c.tools, undefined, c.instructions);
  };
  const close = async () => { await core?.close(); core = undefined; };
  const writes = () => {
    const db = new DatabaseSync(join(f.home, 'state.db'), { readOnly: true });
    try {
      return {
        sequence: db.prepare('SELECT next_seq FROM durable_metadata').get()!.next_seq,
        entries: db.prepare('SELECT COUNT(*) AS count FROM entries').get()!.count,
      };
    } finally { db.close(); }
  };
  const round = async (id: string) => {
    const result = await core!.root.submit({ type: 'input', content: 'hello', requestId: `discord:${id}` }, context);
    const settled = await result.wait(context);
    assert.equal(settled.status, 'done');
    await core!.root.waitForIdle(context);
    assert.equal(prompts.length, Number(id));
    return prompts.at(-1)!;
  };
  try {
    const first = '旧名：第一份系统提示', second = '旧名：第二份系统提示';
    await open(first);
    const rootId = core!.root.id;
    assert.equal((await core!.root.agent(context)).instructions, first);
    assert.ok((await round('1')).includes(first));
    await close();
    const beforeSame = writes();
    await open(first);
    assert.equal(core!.root.id, rootId);
    assert.deepEqual(writes(), beforeSame);
    await close();
    await open(second);
    assert.equal(core!.root.id, rootId);
    assert.equal((await core!.root.agent(context)).instructions, second);
    assert.ok(Number(writes().sequence) > Number(beforeSame.sequence));
    const changed = await round('2');
    assert.ok(changed.includes(second));
    assert.ok(!changed.includes(first));
    await close();
    await open();
    assert.equal((await core!.root.agent(context)).instructions, undefined);
    const cleared = await round('3');
    assert.ok(!cleared.includes(first));
    assert.ok(!cleared.includes(second));
    await close();
    const beforeUnset = writes();
    await open();
    assert.deepEqual(writes(), beforeUnset);
  } finally { await close(); f.cleanup(); }
});

test('L2 configure during an in-flight faux request only changes the following request', async t => {
  const f = fixture();
  let core: Core | undefined;
  const prompts: string[] = [];
  let started!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  const originalOpen = Harness.open;
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const provider = args[1].models.getProviders()[0];
    const stream = provider.streamSimple.bind(provider);
    t.mock.method(provider, 'streamSimple', (...request: Parameters<typeof stream>) => {
      prompts.push(getCurrentSystemPrompt(request[1].messages));
      started();
      return stream(...request);
    });
    return originalOpen(...args);
  });
  try {
    const c = f.config('original instructions');
    if (c.model.provider !== 'faux') throw new Error('Expected faux');
    c.model.tokensPerSecond = 10;
    core = await Core.open(join(f.home, 'state.db'), c.model, undefined, undefined, {}, undefined, c.instructions);
    const pending = await core.root.submit({ type: 'input', content: 'first', requestId: 'discord:first' }, context);
    await requestStarted;
    await core.root.configure({ instructions: 'following instructions' }, context);
    assert.equal((await pending.wait(context)).status, 'done');
    await core.root.waitForIdle(context);
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes('original instructions'));
    assert.ok(!prompts[0].includes('following instructions'));
    const following = await core.root.submit({ type: 'input', content: 'second', requestId: 'discord:second' }, context);
    assert.equal((await following.wait(context)).status, 'done');
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].includes('following instructions'));
    assert.ok(!prompts[1].includes('original instructions'));
  } finally { await core?.close(); f.cleanup(); }
});
