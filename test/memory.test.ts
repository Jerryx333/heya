import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store/index.ts';
import { Core, Harness, context, getCurrentSystemPrompt } from '../src/core/index.ts';
import { readConfig } from '../src/config/index.ts';
import { executeTool, toolArgv } from '../src/tools/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { waitFor } from './prelaunch-helpers.ts';
import { submitSchedule } from '../src/schedule/index.ts';

const day = 86_400_000;
const now = Date.parse('2026-10-16T08:00:00Z');
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function temp(prefix: string) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test('memory store: cards validate, redact, search by substring, and every change bumps the version', () => {
  const { home, cleanup } = temp('heya-memory-store-');
  const store = new Store(join(home, 'heya.db'));
  const secret = 'fake-memory-secret-553';
  rememberSecret(secret);
  try {
    assert.equal(store.memoryVersion(), 0);
    const ids = [
      store.addCard('preference', ' 咖啡 ', ' 早上只喝美式，不加糖 ', now),
      store.addCard('fact', 'NAS', `群晖在书房，密钥 ${secret} 不要记`, now + 1),
      store.addCard('event', '出差', '2026-10-20 去新加坡三天', now + 2),
    ];
    assert.deepEqual(ids, [1, 2, 3]);
    assert.equal(store.memoryVersion(), 3);
    const cards = store.cards();
    assert.deepEqual(cards.map(c => [c.id, c.kind, c.subject, c.createdAt, c.archivedAt]),
      [[1, 'preference', '咖啡', now, null], [2, 'fact', 'NAS', now + 1, null], [3, 'event', '出差', now + 2, null]]);
    assert.equal(cards[0].content, '早上只喝美式，不加糖');
    assert.ok(!JSON.stringify(store.cards()).includes(secret));
    for (const [kind, subject, content] of [['mood', 'a', 'b'], ['fact', ' ', 'b'], ['fact', 'a\nb', 'b'], ['fact', 'a'.repeat(201), 'b'],
      ['fact', 'a', ' '], ['fact', 'a', 'b\0c'], ['fact', 'a', 'b'.repeat(2001)]]) {
      assert.throws(() => store.addCard(kind, subject, content), (error: Error) => {
        assert.match(error.message, /^(Invalid memory (kind|subject|content)|Memory content too long)/);
        assert.ok(!error.message.includes('bbbb'));
        return true;
      });
    }
    assert.equal(store.memoryVersion(), 3);
    assert.deepEqual(store.searchCards('咖啡').map(c => c.id), [1]);
    assert.deepEqual(store.searchCards('美式 加糖').map(c => c.id), [1]);
    assert.deepEqual(store.searchCards('nas').map(c => c.id), [2]);
    assert.deepEqual(store.searchCards('2026 新加坡').map(c => c.id), [3]);
    // Any word may hit; more hits rank first (新加坡 also hits as 新加 and 加坡).
    assert.deepEqual(store.searchCards('美式 新加坡').map(c => c.id), [3, 1]);
    assert.deepEqual(store.searchCards('台北 东京'), []);
    assert.deepEqual(store.searchCards(' \n '), []);
    store.archiveCard(3, now + 10);
    assert.equal(store.memoryVersion(), 4);
    assert.deepEqual(store.searchCards('新加坡'), []);
    assert.deepEqual(store.cards().map(c => c.id), [1, 2]);
    assert.deepEqual(store.cards(true).map(c => [c.id, c.archivedAt]), [[1, null], [2, null], [3, now + 10]]);
    assert.throws(() => store.archiveCard(3), /Memory card not found/);
    assert.throws(() => store.archiveCard(99), /Memory card not found/);
    assert.throws(() => store.removeCard(99), /Memory card not found/);
    assert.equal(store.memoryVersion(), 4);
    store.removeCard(2);
    assert.equal(store.memoryVersion(), 5);
    assert.deepEqual(store.cards(true).map(c => c.id), [1, 3]);
    // Daily cleanup drops only cards archived more than 15 days ago and leaves the version alone.
    store.addCard('event', 'old', 'archived long ago', now - 200 * day);
    store.archiveCard(4, now - 16 * day);
    store.addCard('event', 'recent', 'archived recently', now - 200 * day);
    store.archiveCard(5, now - 14 * day);
    const version = store.memoryVersion();
    store.cleanup(now, '2026-10-16');
    assert.deepEqual(store.cards(true).map(c => c.id), [1, 3, 5]);
    assert.equal(store.memoryVersion(), version);
  } finally { store.close(); cleanup(); }
});

test('memory digest: groups newest-first within a whole-line budget and renders identically for equal cards', () => {
  const { home, cleanup } = temp('heya-memory-digest-');
  const store = new Store(join(home, 'heya.db'));
  try {
    assert.equal(store.memoryDigest(4000, dateOf), '');
    store.addCard('event', '出差', '去新加坡', now);
    store.addCard('preference', '咖啡', '早上只喝美式\n不加糖', now + 1);
    store.addCard('fact', '猫', '家里有一只叫豆豆的猫', now + 2);
    store.addCard('preference', '回复', '先给结论', now + 3);
    const expected = [
      '## 关于用户（长期记忆，heya_remember 记录）',
      '偏好与习惯：',
      '- [回复] 先给结论（2026-10-16）',
      '- [咖啡] 早上只喝美式 不加糖（2026-10-16）',
      '事实：',
      '- [猫] 家里有一只叫豆豆的猫（2026-10-16）',
      '近期事项：',
      '- [出差] 去新加坡（2026-10-16）',
    ];
    const full = store.memoryDigest(4000, dateOf);
    assert.equal(full, expected.join('\n'));
    assert.equal(store.memoryDigest(4000, dateOf), full);
    assert.equal(store.memoryDigest(0, dateOf), '');
    assert.equal(store.memoryDigest(10, dateOf), '');
    const upTo = (n: number) => expected.slice(0, n).join('\n');
    assert.equal(store.memoryDigest(upTo(3).length, dateOf), upTo(3));
    assert.equal(store.memoryDigest(upTo(3).length + 1, dateOf), upTo(3));
    assert.equal(store.memoryDigest(upTo(4).length, dateOf), upTo(4));
    // A group label only appears together with its first line; past the budget, the rest degrade to titles.
    const indexLabel = '其余记忆（只列标题，用到时按标题搜索长期记忆）：';
    assert.equal(store.memoryDigest(upTo(5).length, dateOf), upTo(4));
    assert.equal(store.memoryDigest(upTo(4).length + indexLabel.length + 7, dateOf), [upTo(4), indexLabel, '- [猫]'].join('\n'));
    assert.equal(store.memoryDigest(upTo(6).length, dateOf), upTo(6));
    store.archiveCard(4);
    assert.equal(store.memoryDigest(4000, dateOf), [expected[0], expected[1], ...expected.slice(3)].join('\n'));
  } finally { store.close(); cleanup(); }
});

test('memory digest: overflowing cards keep their title and recall hint, once full lines stop fitting', () => {
  const { home, cleanup } = temp('heya-memory-index-');
  const store = new Store(join(home, 'heya.db'));
  try {
    store.addCard('preference', '回复', '先给结论', now);
    store.addCard('fact', '车', '长'.repeat(500), now + 1, ' 老板问起车牌或保养时 ');
    store.addCard('fact', '猫', '家里有一只叫豆豆的猫', now + 2, '聊到宠物时');
    store.addCard('event', '出差', '去新加坡', now + 3);
    assert.throws(() => store.addCard('fact', 'a', 'b', now, 'x\ny'), /Invalid memory recall hint/);
    assert.throws(() => store.addCard('fact', 'a', 'b', now, 'x'.repeat(201)), /Invalid memory recall hint/);
    assert.deepEqual(store.cards().map(c => c.recallWhen), [null, '老板问起车牌或保养时', '聊到宠物时', null]);
    assert.deepEqual(store.searchCards('保养').map(c => c.id), [2]);
    const head = ['## 关于用户（长期记忆，heya_remember 记录）', '偏好与习惯：', '- [回复] 先给结论（2026-10-16）', '事实：',
      '- [猫] 家里有一只叫豆豆的猫（2026-10-16）'];
    // The long card no longer fits, so it and every later card (even one that would fit) are listed by title only.
    assert.equal(store.memoryDigest(400, dateOf), [...head,
      '其余记忆（只列标题，用到时按标题搜索长期记忆）：', '- [车] 想起时机：老板问起车牌或保养时', '- [出差]'].join('\n'));
    assert.equal(store.memoryDigest(400, dateOf), store.memoryDigest(400, dateOf));
  } finally { store.close(); cleanup(); }
});

test('memory hits: searches count per card without touching memoryVersion, and old tables gain the columns', () => {
  const { home, cleanup } = temp('heya-memory-hits-');
  const path = join(home, 'heya.db');
  const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE memory_cards (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('preference','fact','event')),
    subject TEXT NOT NULL, content TEXT NOT NULL, createdAt INTEGER NOT NULL, archivedAt INTEGER);
    INSERT INTO memory_cards(kind,subject,content,createdAt) VALUES ('fact','猫','家里有一只猫',${now});`);
  legacy.close();
  const store = new Store(path);
  try {
    assert.deepEqual(store.cards().map(c => ({ ...c })), [{ id: 1, kind: 'fact', subject: '猫', content: '家里有一只猫', recallWhen: null, createdAt: now,
      archivedAt: null, hits: 0, lastHitAt: null }]);
    store.addCard('fact', '狗', '邻居家有狗', now);
    const version = store.memoryVersion();
    store.noteCardHits([1, 1, 2], now + 5);
    store.noteCardHits([1], now + 9);
    assert.deepEqual(store.cards().map(c => [c.id, c.hits, c.lastHitAt]), [[1, 2, now + 9], [2, 1, now + 5]]);
    assert.equal(store.memoryVersion(), version);
    store.archiveCard(2);
    store.noteCardHits([2], now + 20);
    assert.deepEqual(store.cards(true).map(c => [c.id, c.hits]), [[1, 2], [2, 1]]);
  } finally { store.close(); cleanup(); }
});

test('memory config: digestChars defaults to 4000 and rejects out-of-range values', () => {
  const { home, cleanup } = temp('heya-memory-config-');
  try {
    const load = (memory?: unknown) => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
        discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
        ...(memory === undefined ? {} : { memory }) }));
      return readConfig(home);
    };
    assert.deepEqual(load().memory, { digestChars: 4000 });
    assert.deepEqual(load({}).memory, { digestChars: 4000 });
    assert.deepEqual(load({ digestChars: 0 }).memory, { digestChars: 0 });
    assert.deepEqual(load({ digestChars: 8000 }).memory, { digestChars: 8000 });
    for (const bad of [-1, 8001, 1.5, '4000', null]) assert.throws(() => load({ digestChars: bad }), /^Error: Invalid config: memory\.digestChars/);
    for (const bad of [1, 'x', [], null]) assert.throws(() => load(bad), /^Error: Invalid config: memory must be an object/);
  } finally { cleanup(); }
});

test('memory CLI: add, list, search, archive and rm round-trip through heya.db with sanitized errors', () => {
  const { home, cleanup } = temp('heya-memory-cli-');
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [join(process.cwd(), 'src/cli.ts'), 'memory', ...args],
      { env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8' });
    return { code: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
  };
  try {
    const added = run('add', 'preference', '-咖啡', '-早上只喝美式 token sk-abc123def');
    assert.equal(added.code, 0);
    assert.equal(added.out, '{"id":1}');
    const listed = run('list', '--json');
    assert.equal(listed.code, 0);
    const cards = JSON.parse(listed.out) as { id: number; subject: string; content: string }[];
    assert.equal(cards.length, 1);
    assert.equal(cards[0].subject, '-咖啡');
    assert.equal(cards[0].content, '-早上只喝美式 token ***');
    assert.ok(!listed.out.includes('abc123def'));
    assert.equal(JSON.parse(run('search', '美式 token').out).length, 1);
    assert.equal(JSON.parse(run('search', '美式').out)[0].hits, 1);
    assert.deepEqual(JSON.parse(run('list', '--json').out).map((c: { hits: number }) => c.hits), [2]);
    assert.deepEqual(JSON.parse(run('search', '不存在').out), []);
    assert.equal(run('add', 'fact', '-猫', '-豆豆', '-聊到宠物时').out, '{"id":2}');
    assert.equal(JSON.parse(run('list', '--json').out)[1].recallWhen, '-聊到宠物时');
    assert.deepEqual(run('rm', '2'), { code: 0, out: '{"id":2,"removed":true}', err: '' });
    assert.match(run('add', 'fact', 'a', 'b', 'c\nd').err, /^Invalid memory recall hint/);
    const badKind = run('add', 'mood', 'subject-xyz', 'content-xyz');
    assert.equal(badKind.code, 1);
    assert.match(badKind.err, /^Invalid memory kind: expected preference, fact or event$/);
    assert.ok(!badKind.err.includes('xyz'));
    assert.match(run('add', 'fact', 'a', 'b'.repeat(2001)).err, /^Memory content too long/);
    assert.match(run('archive', 'x').err, /^Invalid memory id/);
    assert.match(run('archive', '0').err, /^Invalid memory id/);
    assert.match(run('archive', '9').err, /^Memory card not found$/);
    assert.deepEqual(run('archive', '1'), { code: 0, out: '{"id":1,"archived":true}', err: '' });
    assert.match(run('archive', '1').err, /^Memory card not found$/);
    assert.deepEqual(JSON.parse(run('list', '--json').out), []);
    assert.deepEqual(run('rm', '1'), { code: 0, out: '{"id":1,"removed":true}', err: '' });
    assert.match(run('rm', '1').err, /^Memory card not found$/);
    const usage = run('add', 'fact', 'only-subject');
    assert.equal(usage.code, 1);
    assert.match(usage.err, /^Usage: /);
    assert.ok(!usage.err.includes('only-subject'));
    const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
    try { assert.equal(Number(db.prepare("SELECT value FROM metadata WHERE key='memoryVersion'").get()!.value), 5); }
    finally { db.close(); }
  } finally { cleanup(); }
});

test('memory digest reaches the root prompt, refreshes between turns, skips channels and unchanged restarts', async t => {
  const { home, cleanup } = temp('heya-memory-core-');
  const prior = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const channelId = '1559242788158181437';
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['one', 'two', 'three', 'four', 'five'] }, instructions: '旧名：基础提示',
    discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_OFFLINE_TOKEN', allowedChannelIds: [channelId] },
  }));
  const config = readConfig(home);
  const store = new Store(join(home, 'heya.db'));
  const prompts: string[] = [];
  const originalOpen = Harness.open;
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const provider = args[1].models.getProviders()[0];
    const stream = provider.streamSimple.bind(provider);
    t.mock.method(provider, 'streamSimple', (...request: Parameters<typeof stream>) => {
      prompts.push(getCurrentSystemPrompt(request[1].messages));
      return stream(...request);
    });
    return originalOpen(...args);
  });
  let core: Core | undefined;
  const open = async () => {
    core = await Core.open(join(home, 'state.db'), config.model, undefined, store, {}, undefined, config.instructions, [channelId],
      { digestChars: 4000, timezone: 'Asia/Shanghai' });
  };
  const close = async () => { await core?.close(); core = undefined; };
  const writes = () => {
    const db = new DatabaseSync(join(home, 'state.db'), { readOnly: true });
    try {
      return { sequence: Number(db.prepare('SELECT next_seq FROM durable_metadata').get()!.next_seq),
        entries: Number(db.prepare('SELECT COUNT(*) AS count FROM entries').get()!.count) };
    } finally { db.close(); }
  };
  const turn = async (id: string, channel?: string) => {
    const before = prompts.length;
    await core!.submit({ id, requestId: `discord:${id}`, authorId: '111', dm: !channel, channelId: channel, content: `input-${id}` });
    await waitFor(() => prompts.length === before + 1);
    if (channel) {
      const mappings = store.readMetadata('discord-conversations') as Record<string, Parameters<Core['harness']['conversation']>[0]>;
      await (await core!.harness.conversation(mappings[channel], context))!.waitForIdle(context);
    } else await core!.root.waitForIdle(context);
    return prompts.at(-1)!;
  };
  try {
    store.addCard('preference', '咖啡', '早上只喝美式', Date.parse('2026-10-16T08:00:00Z'));
    await open();
    const first = await turn('1');
    assert.ok(first.includes('旧名：基础提示'));
    assert.ok(first.includes('- [咖啡] 早上只喝美式（2026-10-16）'));
    const shared = await turn('2', channelId);
    assert.ok(shared.includes('旧名：基础提示'));
    assert.ok(shared.includes('共享频道'));
    assert.ok(!shared.includes('关于用户'));
    // A card written through the CLI/tool path is applied by the next refresh and seen by the following turn.
    store.addCard('fact', '猫', '家里有一只叫豆豆的猫');
    await core!.refreshMemory();
    await core!.refreshMemory();
    const second = await turn('3');
    assert.ok(second.includes('[猫] 家里有一只叫豆豆的猫'));
    assert.ok(second.includes('[咖啡]'));
    await close();
    const before = writes();
    await open();
    assert.deepEqual(writes(), before);
    await close();
    store.archiveCard(1);
    await open();
    assert.ok(writes().sequence > before.sequence);
    const third = await turn('4');
    assert.ok(!third.includes('[咖啡]'));
    assert.ok(third.includes('[猫]'));
  } finally {
    await close(); store.close();
    if (prior === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = prior;
    cleanup();
  }
});

