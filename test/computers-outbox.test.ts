import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { due, enqueue, flush, receive, type Envelope } from '../src/computers/outbox.ts';

function store(t: TestContext): Store {
  const dir = mkdtempSync(join(tmpdir(), 'heya-outbox-'));
  const s = new Store(join(dir, 'heya.db'));
  t.after(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });
  return s;
}

test('envelopes go in order, at least once, and are applied once', async t => {
  const a = store(t), b = store(t);
  const tx = <T>(fn: () => T) => b.transaction(fn);
  for (let i = 0; i < 3; i++) a.transaction(() => enqueue(a.db, 'mac-b', { task: 7, epoch: 0, kind: 'progress', n: i }, 1000));
  const applied: number[] = [];
  let failOnce = true, dropAnswer = true;
  const send = async (_peer: string, batch: Envelope[]) => {
    const stored = receive(b.db, tx, 'mac-a', batch, 2000, e => {
      if (e.n === 1 && failOnce) { failOnce = false; throw new Error('not now'); }
      applied.push(e.n as number);
    });
    // The answer is lost the first time: the sender sends again.
    if (dropAnswer) { dropAnswer = false; throw new Error('lost'); }
    return stored;
  };
  await flush(a.db, send, undefined, 2000);
  assert.deepEqual(applied, [0], 'the second failed and the third waited for it');
  assert.equal(due(a.db, 'mac-b').length, 3, 'the lost answer acked nothing');
  await flush(a.db, send, undefined, 2000);
  assert.deepEqual(applied, [0, 1, 2], 'the first is not applied twice');
  assert.equal(due(a.db, 'mac-b').length, 0);
});

test('an envelope written in a transaction that rolls back is never sent', t => {
  const a = store(t);
  assert.throws(() => a.transaction(() => { enqueue(a.db, 'mac-b', { task: 1, epoch: 0, kind: 'report' }, 1); throw new Error('rolled back'); }));
  assert.equal(due(a.db, 'mac-b').length, 0);
});

test('review 5 and 8: ids outlive what a sender keeps; batches are counted in UTF-8 bytes', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { enqueue, due, receive, flush, BATCH_BYTES, KEEP_MS, SEEN_MS } = await import('../src/computers/outbox.ts');
  assert.ok(KEEP_MS < SEEN_MS);
  const db = new DatabaseSync(':memory:');
  const tx = <T>(fn: () => T): T => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  let applied = 0;
  const e = { id: 'old', task: 1, epoch: 0, kind: 'message' };
  receive(db, tx, 'A', [e], 0, () => applied++);
  receive(db, tx, 'A', [], KEEP_MS + 86_400_000, () => {});
  receive(db, tx, 'A', [e], KEEP_MS + 86_400_000, () => applied++);
  assert.equal(applied, 1);
  // The sender drops what it kept too long.
  enqueue(db, 'B', { task: 1, epoch: 0, kind: 'x' }, 0);
  const lines: string[] = [];
  await flush(db, async () => [], undefined, KEEP_MS + 1, line => lines.push(line));
  assert.equal(due(db, 'B').length, 0);
  assert.equal(lines.length, 1);
  for (let i = 0; i < 20; i++) enqueue(db, 'C', { task: 1, epoch: 0, kind: 'message', text: '中'.repeat(600_000) }, 0);
  assert.ok(Buffer.byteLength(JSON.stringify({ envelopes: due(db, 'C') })) <= BATCH_BYTES);
  assert.throws(() => enqueue(db, 'C', { task: 1, epoch: 0, kind: 'message', text: '中'.repeat(9_000_000) }, 0), /too large/);
});

// a batch that timed out on every round left no trace while the owner's message sat unsent.
test('a send that keeps failing is logged once, again when the error changes, and not after it goes', async t => {
  const a = store(t);
  a.transaction(() => enqueue(a.db, 'mac-log', { task: 7, epoch: 0, kind: 'message' }, 1000));
  const lines: string[] = [];
  let error: Error | undefined = Object.assign(new Error('x'), { code: 'timeout' });
  const send = async (_peer: string, batch: Envelope[]) => { if (error) throw error; return batch.map(e => e.id); };
  for (let i = 0; i < 3; i++) await flush(a.db, send, undefined, 2000 + i, line => lines.push(line));
  assert.deepEqual(lines, ['computers: sending to mac-log failed: timeout']);
  error = new Error('inbox 500');
  await flush(a.db, send, undefined, 3000, line => lines.push(line));
  assert.equal(lines.at(-1), 'computers: sending to mac-log failed: inbox 500');
  error = undefined;
  await flush(a.db, send, undefined, 4000, line => lines.push(line));
  assert.equal(lines.length, 2);
  assert.equal(due(a.db, 'mac-log').length, 0);
});
