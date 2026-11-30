import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { Store, appCodeHash } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-10-23T03:00:00Z');
function setup(t: import('node:test').TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-memory-app-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => {
    store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
  });
  return { home, store };
}

test('memory edit shares validation/redaction, preserves identity and usage, and changes version atomically', t => {
  const { store } = setup(t), secret = 'fake-memory-edit-secret-827';
  rememberSecret(secret);
  const id = store.addCard('fact', '标题', '正文', now, '时机');
  store.noteCardHits([id], now + 1);
  const original = store.card(id)!;
  assert.deepEqual(store.editCard(id, { subject: ' 标题 ', recallWhen: ' 时机 ' }), original);
  assert.equal(store.memoryVersion(), 1);
  const edited = store.editCard(id, { kind: 'event', subject: '😀'.repeat(200), content: secret, recallWhen: '' });
  assert.deepEqual([edited.id, edited.createdAt, edited.hits, edited.lastHitAt, edited.recallWhen], [id, now, 1, now + 1, null]);
  assert.ok(!JSON.stringify(edited).includes(secret));
  assert.equal(store.memoryVersion(), 2);
  store.editCard(id, { content: secret });
  assert.equal(store.memoryVersion(), 2);
  for (const patch of [{ subject: '😀'.repeat(201) }, { content: '😀'.repeat(2001) }, { subject: 'a\nb' }, { recallWhen: 'a\nb' }, { content: '' }]) {
    assert.throws(() => store.editCard(id, patch));
    assert.throws(() => store.addCard('fact', patch.subject ?? 'a', patch.content ?? 'b', now, patch.recallWhen ?? ''));
  }
  assert.throws(() => store.transaction(() => { store.editCard(id, { content: 'rollback' }); throw Error('rollback'); }));
  assert.equal(store.memoryVersion(), 2);
  assert.deepEqual(store.card(id), edited);
  assert.throws(() => store.editCard(999, { content: 'x' }), /not found/);
  store.archiveCard(id, now);
  assert.throws(() => store.editCard(id, { content: 'x' }), /archived/);
  const version = store.memoryVersion();
  assert.equal(store.restoreCard(id).archivedAt, null);
  assert.deepEqual(store.restoreCard(id), edited);
  assert.equal(store.memoryVersion(), version + 1);
  assert.throws(() => store.restoreCard(999), /not found/);
});

test('memory archive caps at 200 in the archive transaction; cleanup uses strict 15-day cutoff and caps legacy rows', t => {
  const { home, store } = setup(t);
  const active = store.addCard('fact', 'active', 'keep', now - 100 * day);
  for (let i = 0; i < 202; i++) {
    const id = store.addCard('fact', String(i), 'body', now);
    store.archiveCard(id, now + i);
  }
  assert.equal(store.archivedCards().length, 200);
  assert.equal(store.card(2), undefined);
  assert.equal(store.card(3), undefined);
  assert.equal(store.archivedCards()[0].id, 203);
  const db = new DatabaseSync(join(home, 'heya.db'));
  t.after(() => db.close());
  // Abort deletion: both the archive and its version increment must roll back.
  db.exec("CREATE TRIGGER fail_trim BEFORE DELETE ON memory_cards BEGIN SELECT RAISE(ABORT, 'trim failed'); END");
  const version = store.memoryVersion();
  assert.throws(() => store.archiveCard(active, now + 1000), /trim failed/);
  assert.equal(store.card(active)!.archivedAt, null);
  assert.equal(store.memoryVersion(), version);
  db.exec('DROP TRIGGER fail_trim');
  // Simulate an older database that did not enforce the cap.
  for (let i = 0; i < 3; i++) db.prepare('INSERT INTO memory_cards(kind,subject,content,createdAt,archivedAt) VALUES (?,?,?,?,?)').run('fact', 'legacy', 'body', now, now + 500 + i);
  store.cleanup(now, '2026-10-23');
  assert.equal(store.archivedCards().length, 200);
  const expired = store.addCard('fact', 'expired', 'body', now);
  const boundary = store.addCard('fact', 'boundary', 'body', now);
  // Empty the archive to exercise retention independently of the cap.
  db.exec('DELETE FROM memory_cards WHERE archivedAt IS NOT NULL');
  store.archiveCard(expired, now - 15 * day - 1);
  store.archiveCard(boundary, now - 15 * day);
  const before = store.memoryVersion();
  store.cleanup(now, '2026-10-23');
  assert.equal(store.card(expired), undefined);
  assert.equal(store.card(boundary)!.archivedAt, now - 15 * day);
  assert.ok(store.card(active));
  assert.equal(store.memoryVersion(), before);
});

test('memory App signed routes: list/search/archive, partial edit, idempotent writes, errors and safe JSON', async t => {
  const { store } = setup(t), key = deviceKey(), secret = 'fake-memory-app-secret-932';
  rememberSecret(secret);
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: 'abcdefghijklmnopqrstuv', name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now });
  t.after(() => channel.stop());
  // Exercise the production handler and verifier without opening a local port.
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  const outputs: string[] = [];
  async function request(method: string, path: string, body?: unknown, unsigned = false) {
    const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ via: 'proxy', method, path, pathname: url.pathname, query: url.searchParams,
      headers: unsigned ? {} : signedHeaders(key, method, path, { device: 'abcdefghijklmnopqrstuv', timestamp: now, body: text }), body: Buffer.from(text) }, response, new AbortController().signal);
    outputs.push(JSON.stringify(data));
    return { status, data };
  }
  assert.equal((await request('GET', '/api/memory')).status, 403);
  store.setAppDeviceStatus('abcdefghijklmnopqrstuv', 'active');
  const id = store.addCard('fact', 'old', 'body', now - 1), newer = store.addCard('event', 'new', 'body', now);
  store.noteCardHits([id], now - 1);
  assert.deepEqual((await request('GET', '/api/memory')).data.cards.map((c: any) => c.id), [newer, id]);
  const card = (await request('GET', '/api/memory?q=old%20body')).data.cards[0];
  assert.deepEqual(card, { id, kind: 'fact', subject: 'old', content: 'body', when: null, createdAt: now - 1, hits: 1, lastHitAt: now - 1, archivedAt: null, purgeAt: null });
  assert.equal(store.card(id)!.hits, 1);
  const version = store.memoryVersion();
  for (let i = 0; i < 2; i++) assert.equal((await request('PATCH', `/api/memory/${id}`, { content: secret, when: '时机' })).status, 200);
  assert.equal(store.memoryVersion(), version + 1);
  assert.equal(store.card(id)!.hits, 1);
  for (const body of [{}, { extra: 'x' }, { kind: 'bad' }, { subject: null }, { when: null }, { subject: 'a\nb' }, { content: '' }, { when: 'x'.repeat(201) }, { subject: '\ud800' }, '[]', '{'])
    assert.deepEqual(await request('PATCH', `/api/memory/${id}`, body), { status: 400, data: { error: 'invalid' } });
  for (const query of ['?q=x&archived=1', '?archived=0', '?x=1', '?q=x&q=y', '?archived=1&archived=1'])
    assert.equal((await request('GET', '/api/memory' + query)).status, 400);
  for (let i = 0; i < 2; i++) {
    const deleted = await request('DELETE', `/api/memory/${id}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.data.card.purgeAt, now + 15 * day);
  }
  assert.equal(store.memoryVersion(), version + 2);
  assert.deepEqual(await request('PATCH', `/api/memory/${id}`, { content: 'x' }), { status: 409, data: { error: 'archived' } });
  store.archiveCard(newer, now + 1);
  assert.deepEqual((await request('GET', '/api/memory?archived=1')).data.cards.map((c: any) => c.id), [newer, id]);
  assert.deepEqual((await request('GET', '/api/memory?q=old')).data.cards, []);
  assert.equal((await request('POST', `/api/memory/${id}/restore`, { extra: 1 })).status, 400);
  const beforeRestore = store.memoryVersion();
  for (let i = 0; i < 2; i++) assert.equal((await request('POST', `/api/memory/${id}/restore`, {})).data.card.archivedAt, null);
  assert.equal(store.memoryVersion(), beforeRestore + 1);
  for (const [method, path, body] of [['PATCH', '/api/memory/999', { subject: 'x' }], ['DELETE', '/api/memory/999', undefined], ['POST', '/api/memory/999/restore', {}]] as const)
    assert.deepEqual(await request(method, path, body), { status: 404, data: { error: 'not-found' } });
  for (let i = 0; i < 22; i++) store.addCard('fact', `search ${i}`, 'one two three four five six seven eight', now + i);
  const searchVersion = store.memoryVersion();
  const page = (await request('GET', '/api/memory?q=one%20two%20three%20four%20five%20six%20seven%20eight%20ignored')).data.cards;
  assert.equal(page.length, 20);
  assert.equal(page[0].subject, 'search 21');
  assert.ok(page.every((c: any) => c.hits === 0));
  assert.equal(store.memoryVersion(), searchVersion);
  assert.deepEqual((await request('GET', '/api/memory?q=')).data.cards, []);
  assert.equal((await request('GET', '/api/memory?q=one%20missing')).data.cards.length, 20);
  assert.deepEqual((await request('GET', '/api/memory?q=missing')).data.cards, []);
  for (let i = 0; i < 200; i++) {
    const archived = store.addCard('fact', `retained ${i}`, 'body', now);
    store.archiveCard(archived, now + 1 + i);
  }
  const trimmed = store.addCard('fact', 'earlier archive', 'body', now);
  assert.deepEqual(await request('DELETE', `/api/memory/${trimmed}`), { status: 404, data: { error: 'not-found' } });
  assert.equal(store.card(trimmed), undefined);
  assert.equal(store.archivedCards().length, 200);
  assert.equal((await request('GET', '/api/memory', undefined, true)).status, 401);
  store.setAppDeviceStatus('abcdefghijklmnopqrstuv', 'revoked');
  assert.equal((await request('GET', '/api/memory')).status, 403);
  assert.ok(!outputs.join('\n').includes(secret));
});

test('memory CLI edit uses positional fields, requires all arguments and emits sanitized errors', t => {
  const { home, store } = setup(t);
  const id = store.addCard('fact', 'a', 'b', now);
  store.noteCardHits([id], now);
  const run = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'memory', 'edit', ...args], { env: { ...process.env, HEYA_HOME: home }, encoding: 'utf8' });
  const edited = run(String(id), 'event', '-subject', '-content sk-fakeEditSecret827', '-when');
  assert.equal(edited.status, 0);
  assert.equal(edited.stdout.trim(), '{"id":1}');
  assert.deepEqual([store.card(id)!.subject, store.card(id)!.recallWhen, store.card(id)!.hits, store.card(id)!.createdAt], ['-subject', '-when', 1, now]);
  assert.ok(!JSON.stringify(store.card(id)).includes('sk-fakeEditSecret827'));
  for (const args of [[], ['1', 'fact', 'a', 'b'], ['1', 'fact', 'a', 'b', '', 'extra'], ['0', 'fact', 'a', 'b', ''], ['9007199254740992', 'fact', 'a', 'b', ''], ['x', 'fact', 'a', 'b', ''], ['1', 'bad', 'a', 'b', ''], ['1', 'fact', 'a\nb', 'b', ''], ['1', 'fact', 'a', 'b', 'x\ny'], ['1', 'fact', 'a', 'b'.repeat(2001), ''], ['999', 'fact', 'a', 'b', '']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^(Usage:|Invalid memory|Memory content too long|Memory card not found)/);
    assert.ok(!result.stderr.includes('sk-fakeEditSecret827'));
  }
  store.archiveCard(id, now);
  assert.match(run('1', 'fact', 'a', 'b', '').stderr, /^Memory card archived/);
});
