import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collect, type CollectDeps, type ExecResult } from '../src/review/collect.ts';
import { Store } from '../src/store/index.ts';
const now = Date.parse('2026-10-23T06:00:00Z');
const success = (value: unknown): ExecResult => ({ code: 0, signal: null, stdout: JSON.stringify(value), stderr: '' });
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-chatgpt-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls: string[][] = [], waits: number[] = [];
  const config = { timezone: 'Asia/Jakarta', review: { at: '04:30', backfillDays: 30, staleDays: 7, sources: [{ name: 'chatgpt', kind: 'chatgpt' as const, chromeUseBin: '/fake/chrome-use' }] } };
  const deps: CollectDeps = { homeDir: home, now: () => now, sleep: async ms => { waits.push(ms); }, exec: async (file, args, options) => { assert.equal(file, '/fake/chrome-use'); assert.equal(options.timeoutMs, 60000); calls.push(args); return success([]); } };
  const open = () => new Store(join(home, 'heya.db'));
  return { home, config, deps, calls, waits, open };
}
test('seven days even with from; pagination, seconds/ISO, call spacing, created dates', async t => {
  const f = fixture(t), record = f.deps.exec;
  f.deps.exec = async (file, args, opts) => {
    await record(file, args, opts);
    if (args[1] === 'chatgpt/conversations') return success({ items: [{ id: 'id1', updated: now / 1000 }, { id: 'old', updated: '2026-10-01T00:00:00Z' }] });
    return success({ id: 'id1', title: 'Title', messages: [{ role: 'user', text: 'ask', created: '2026-10-22T03:00:00Z' }, { role: 'assistant', text: 'answer', end_turn: true, created: now / 1000 }] });
  };
  const r = await collect(f.home, f.config, f.deps, { from: '2020-01-01' });
  assert.equal(r.sources[0].days.length, 7); assert.equal(r.sources[0].days[0], '2026-10-16'); assert.equal(r.sources[0].failure, null);
  assert.deepEqual(f.calls, [['site', 'chatgpt/conversations', '--limit', '100', '--offset', '0'], ['site', 'chatgpt/conversation', 'id1']]); assert.deepEqual(f.waits, [2000]);
  const db = f.open(); t.after(() => db.close()); assert.equal(db.reviewDays().at(-1)!.turns, 1);
  assert.ok(readFileSync(join(f.home, 'review', 'digests', 'chatgpt', '2026-10-22.md'), 'utf8').includes('answer'));
});
const errors: [string, ExecResult, string][] = [
  ['429', { code: 1, signal: null, stdout: '', stderr: 'rate-limited this account (HTTP 429)' }, 'rate-limited'],
  ['too many', { code: 1, signal: null, stdout: '', stderr: 'Too many requests' }, 'rate-limited'],
  ['signed out', { code: 1, signal: null, stdout: '', stderr: 'Not signed in' }, 'not-signed-in'],
  ['403', { code: 1, signal: null, stdout: '', stderr: 'HTTP 403' }, 'not-signed-in'],
  ['profile', { code: 1, signal: null, stdout: '', stderr: 'no connected profile' }, 'unreachable'],
  ['chrome', { code: 1, signal: null, stdout: '', stderr: 'Chrome is not running' }, 'unreachable'],
  ['enoent', { code: null, signal: null, stdout: '', stderr: '', failure: 'enoent' }, 'unreachable'],
  ['timeout', { code: null, signal: 'SIGTERM', stdout: '', stderr: '', failure: 'timeout' }, 'timeout'],
  ['unknown', { code: 1, signal: null, stdout: '', stderr: 'unknown' }, 'failed'],
  ['JSON 429', success({ error: 'sensitive', status: 429 }), 'rate-limited'],
  ['JSON 401', success({ error: 'sensitive', status: 401 }), 'not-signed-in'],
  ['JSON 403', success({ error: 'sensitive', status: 403 }), 'not-signed-in'],
];
for (const [name, result, expected] of errors) test(`${name} sanitized failure, cooldown and no rows`, async t => {
  const f = fixture(t); let count = 0;
  f.deps.exec = async () => { count++; return { ...result, stderr: result.stderr + ' fake-private@example.test fake-profile-secret sk-fakeChatgpt123' }; };
  const r = await collect(f.home, f.config, f.deps); assert.equal(r.sources[0].failure, expected); assert.equal(count, 1);
  const db = f.open(); t.after(() => db.close()); assert.deepEqual(db.reviewDays(), []);
  assert.deepEqual(db.readMetadata('reviewFailure:chatgpt'), { at: now, category: expected });
  const again = await collect(f.home, f.config, f.deps); assert.equal(again.sources[0].skipped, true); assert.equal(count, 1);
  for (const secret of ['fake-private@example.test', 'fake-profile-secret', 'sk-fakeChatgpt123']) {
    assert.ok(!JSON.stringify([r, again, db.readMetadata('reviewFailure:chatgpt')]).includes(secret));
    assert.ok(!readFileSync(join(f.home, 'heya.db')).includes(Buffer.from(secret)));
  }
  assert.deepEqual(readdirSync(join(f.home, 'review', 'staging')), []);
  f.deps.now = () => now + 21600000; await collect(f.home, f.config, f.deps); assert.equal(count, 2);
});
test('301 eligible conversations stops on list, never fetches, never records', async t => {
  const f = fixture(t), record = f.deps.exec;
  f.deps.exec = async (file, args, opts) => {
    await record(file, args, opts); const offset = Number(args.at(-1));
    return success(Array.from({ length: 100 }, (_, i) => ({ id: `id${offset + i}`, updated: now / 1000 })));
  };
  assert.equal((await collect(f.home, f.config, f.deps)).sources[0].failure, 'failed');
  assert.equal(f.calls.length, 4); assert.deepEqual(f.waits, [2000, 2000, 2000]); assert.ok(f.calls.every(a => a[1] === 'chatgpt/conversations'));
  const db = f.open(); t.after(() => db.close()); assert.deepEqual(db.reviewDays(), []);
});
test('full page containing older timestamp stops pagination', async t => {
  const f = fixture(t); let calls = 0;
  f.deps.exec = async (_file, args) => {
    calls++;
    if (args[1] === 'chatgpt/conversations') return success(Array.from({ length: 100 }, (_, i) => ({ id: `id${i}`, updated: i === 99 ? '2026-10-01T00:00:00Z' : now / 1000 })));
    return success({ messages: [] });
  };
  assert.equal((await collect(f.home, f.config, f.deps)).sources[0].failure, null); assert.equal(calls, 100); assert.equal(f.waits.length, 99);
});
test('429 during conversation aborts all days even after a successful conversation', async t => {
  const f = fixture(t); let calls = 0;
  f.deps.exec = async () => {
    calls++;
    if (calls === 1) return success([{ id: 'a', updated: now }, { id: 'b', updated: now }]);
    if (calls === 2) return success({ messages: [{ role: 'user', text: 'ask', created: '2026-10-22T00:00:00Z' }] });
    return { code: 1, signal: null, stdout: '', stderr: 'HTTP 429' };
  };
  assert.equal((await collect(f.home, f.config, f.deps)).sources[0].failure, 'rate-limited'); assert.equal(calls, 3);
  const db = f.open(); t.after(() => db.close()); assert.deepEqual(db.reviewDays(), []);
});
