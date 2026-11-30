import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type NewReviewDay } from '../src/store/index.ts';

const day = 86_400_000, now = Date.parse('2026-10-23T05:00:00Z');
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-review-store-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const path = join(home, 'heya.db'), store = new Store(path);
  t.after(() => {
    store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
  });
  return { store, path };
}
const row = (source = 'local', date = '2026-10-22', turns = 1): NewReviewDay =>
  ({ source, date, sessions: 2, turns, digestBytes: 123, archiveBytes: 456 });
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

test('review tables reopen idempotently and duplicate days preserve every original field', t => {
  const { store, path } = fixture(t);
  store.recordReviewDays([row('z'), row('a'), row('a', '2026-10-21')], now);
  assert.equal(store.markReviewed('z', '2026-10-22', now + 1), true);
  const before = store.reviewDays();
  store.recordReviewDays([{ ...row('z'), sessions: 99, turns: 99, digestBytes: 0, archiveBytes: 0 }], now + 100);
  assert.deepEqual(store.reviewDays(), before);
  assert.deepEqual(plain(store.reviewDays('a')), [
    { ...row('a', '2026-10-21'), collectedAt: now, reviewedAt: null },
    { ...row('a'), collectedAt: now, reviewedAt: null },
  ]);
  assert.deepEqual(store.reviewDays().map(r => [r.source, r.date]), [['a', '2026-10-21'], ['a', '2026-10-22'], ['z', '2026-10-22']]);
  const id = store.addOpenItem('title', 'detail', undefined, now);
  const reopened = new Store(path);
  try {
    assert.deepEqual(reopened.reviewDays(), before);
    assert.equal(reopened.openItems(now)[0].id, id);
  } finally { reopened.close(); }
});

test('recordReviewDays is atomic and joins caller transactions using a savepoint', t => {
  const { store } = fixture(t);
  store.db.exec("CREATE TRIGGER fail_review BEFORE INSERT ON review_days WHEN NEW.source='fail' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  store.db.exec('BEGIN IMMEDIATE');
  store.recordReviewDays([row('outer')], now);
  assert.throws(() => store.recordReviewDays([row('partial'), row('fail')], now), /test failure/);
  assert.deepEqual(store.reviewDays().map(r => r.source), ['outer']);
  store.db.exec('ROLLBACK');
  assert.deepEqual(store.reviewDays(), []);
  store.transaction(() => {
    store.recordReviewDays([row()], now);
    assert.equal(store.reviewDays().length, 1);
  });
  assert.equal(store.reviewDays().length, 1);
});

test('pendingReview uses seven calendar days, excludes today, empty and reviewed days, and sorts before limiting', t => {
  const { store } = fixture(t);
  store.recordReviewDays([row('old', '2026-10-15'), row('today', '2026-10-23'), row('future', '2026-10-24'),
    row('empty', '2026-10-16', 0), row('done', '2026-10-16'),
    ...['z', 'a'].flatMap(source => ['22', '21', '20', '19', '18', '17', '16'].map(d => row(source, `2026-10-${d}`)))], now);
  assert.equal(store.markReviewed('done', '2026-10-16', now), true);
  assert.equal(store.markReviewed('done', '2026-10-16', now + 1), false);
  assert.equal(store.markReviewed('missing', '2026-10-16', now), false);
  assert.equal(store.reviewDays('done')[0].reviewedAt, now);
  const expected = ['16', '17', '18', '19', '20', '21', '22'].flatMap(d => ['a', 'z'].map(s => [s, `2026-10-${d}`]));
  assert.deepEqual(store.pendingReview('2026-10-23').map(r => [r.source, r.date]), expected.slice(0, 8));
  assert.deepEqual(store.pendingReview('2026-10-23', 20).map(r => [r.source, r.date]), expected);
  assert.equal(store.pendingReview('2026-10-23', 1).length, 1);
  assert.deepEqual(store.pendingReview('2026-10-23', 0), []);
  // Cross DST, month/year boundaries and leap day with pure calendar arithmetic.
  for (const [today, start, outside] of [['2026-03-10', '2026-03-03', '2026-03-02'],
    ['2026-11-03', '2026-10-27', '2026-10-26'], ['2027-01-03', '2026-12-27', '2026-12-26'],
    ['2024-03-03', '2024-02-25', '2024-02-24']]) {
    store.recordReviewDays([row('boundary', start), row('outside', outside)], now);
    assert.deepEqual(store.pendingReview(today).map(r => r.date), [start]);
  }
});

test('open items add, list recent closures, update, close once, remove, and reject missing IDs', t => {
  const { store } = fixture(t);
  const id = store.addOpenItem(' title ', ' detail ', ' origin ', now - 100 * day);
  assert.deepEqual(plain(store.openItems(now)), [{ id, title: 'title', detail: 'detail', origin: 'origin',
    createdAt: now - 100 * day, updatedAt: now - 100 * day, closedAt: null, closeNote: null }]);
  store.updateOpenItem(id, ' new\ndetail ', now - 1);
  assert.equal(store.openItems(now)[0].detail, 'new\ndetail');
  assert.equal(store.openItems(now)[0].title, 'title');
  assert.equal(store.openItems(now)[0].updatedAt, now - 1);
  store.updateOpenItem(id, 'new\ndetail', now - 1, ' renamed ');
  assert.equal(store.openItems(now)[0].title, 'renamed');
  store.closeOpenItem(id, ' checked ', now);
  assert.equal(store.openItems(now)[0].closeNote, 'checked');
  assert.equal(store.openItems(now)[0].updatedAt, now);
  assert.throws(() => store.closeOpenItem(id, 'again', now + 1), /^Error: todo: item already closed$/);
  const boundary = store.addOpenItem('recent', 'detail', undefined, now - 20 * day);
  store.closeOpenItem(boundary, 'done', now - 7 * day);
  const old = store.addOpenItem('old', 'detail', undefined, now - 20 * day);
  store.closeOpenItem(old, 'done', now - 7 * day - 1);
  assert.deepEqual(store.openItems(now).map(r => r.id), [id, boundary]);
  assert.equal(store.openItems(now)[1].origin, null);
  store.removeOpenItem(id);
  for (const action of [() => store.updateOpenItem(id, 'text', now), () => store.closeOpenItem(id, 'note', now), () => store.removeOpenItem(id)])
    assert.throws(action, /^Error: todo: item not found$/);
});

test('todo text validates boundaries before redacting and never echoes rejected content', t => {
  const { store } = fixture(t), secret = 'sk-fakeReviewTestKey123456789';
  const id = store.addOpenItem('x'.repeat(200), 'y'.repeat(2000), 'z'.repeat(200), now);
  store.updateOpenItem(id, 'd'.repeat(2000), now);
  store.closeOpenItem(id, 'n'.repeat(500), now);
  const actions = [
    ...['', ' ', 'x'.repeat(201), 'first\nsecond', 'first\rsecond', `bad\0${secret}`].flatMap(title => [() => store.addOpenItem(title, 'detail', undefined, now), () => store.updateOpenItem(id, 'detail', now, title)]),
    ...['', ' ', 'd'.repeat(2001), `bad\0${secret}`].flatMap(detail => [() => store.addOpenItem('title', detail, undefined, now), () => store.updateOpenItem(id, detail, now)]),
    ...['o'.repeat(201), 'a\nb', 'a\rb', `bad\0${secret}`].map(origin => () => store.addOpenItem('title', 'detail', origin, now)),
    ...['', ' ', 'n'.repeat(501), `bad\0${secret}`].map(note => () => store.closeOpenItem(id, note, now)),
  ];
  for (const action of actions) assert.throws(action, (error: Error) => {
    assert.match(error.message, /^todo: /);
    for (const input of [secret, 'first', 'second', 'bad', 'xxxx', 'dddd', 'oooo', 'nnnn']) assert.ok(!error.message.includes(input));
    return true;
  });
  // A rejected title must not leave the detail half-updated.
  assert.equal(store.openItems(now).find(row => row.id === id)!.detail, 'd'.repeat(2000));
  const safe = store.addOpenItem(` title ${secret} `, ` detail ${secret} `, ` origin ${secret} `, now);
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM open_items').all()).includes(secret));
  assert.equal(store.openItems(now).at(-1)!.detail, 'detail ***');
  assert.equal(store.openItems(now).at(-1)!.origin, 'origin ***');
  store.updateOpenItem(safe, `updated ${secret}`, now);
  assert.deepEqual(store.openItems(now).at(-1)!.title, 'title ***');
  store.updateOpenItem(safe, `updated ${secret}`, now, ` renamed ${secret} `);
  store.closeOpenItem(safe, `note ${secret}`, now);
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM open_items').all()).includes(secret));
  assert.deepEqual(store.openItems(now).at(-1)!.title, 'renamed ***');
  assert.equal(store.openItems(now).at(-1)!.detail, 'updated ***');
});

test('cleanup removes closures older than thirty days, retaining open items, boundary and review days', t => {
  const { store } = fixture(t);
  const open = store.addOpenItem('open', 'detail', undefined, now - 100 * day);
  const old = store.addOpenItem('old', 'detail', undefined, now - 100 * day);
  const boundary = store.addOpenItem('boundary', 'detail', undefined, now - 100 * day);
  const recent = store.addOpenItem('recent', 'detail', undefined, now - 100 * day);
  store.closeOpenItem(old, 'done', now - 30 * day - 1);
  store.closeOpenItem(boundary, 'done', now - 30 * day);
  store.closeOpenItem(recent, 'done', now - 29 * day);
  store.recordReviewDays([row('archive', '2020-01-01')], now - 100 * day);
  store.cleanup(now, '2026-10-23');
  assert.deepEqual(store.db.prepare('SELECT id FROM open_items ORDER BY id').all().map(r => r.id), [open, boundary, recent]);
  assert.equal(store.reviewDays().length, 1);
});
