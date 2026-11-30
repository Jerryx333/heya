import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowMessage, acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';

const SECRET = 'fake-message-secret-102b';
const message: InboundMessage = { id: 'm1', authorId: '111', dm: true, content: SECRET, requestId: 'discord:m1' };

test('guard: default deny; only the owner DM passes, rejection logs contain metadata only', async () => {
  const logs: string[] = [], requests = new Set<string>();
  let submissions = 0;
  const store = { recordDestination() {}, hasRequest: (id: string) => requests.has(id), recordRequest: (id: string) => { requests.add(id); } };
  const core = { submit: async () => { submissions++; } };
  for (const candidate of [{}, { ...message, dm: undefined }, { ...message, authorId: undefined }]) {
    assert.equal(allowMessage(candidate, '111', line => logs.push(line)), false);
  }
  assert.equal(allowMessage(message, '', line => logs.push(line)), false);
  for (const candidate of [{ ...message, dm: false }, { ...message, authorId: '999' }]) {
    await acceptMessage(candidate, '111', store, core, line => logs.push(line));
    const entry = JSON.parse(logs.at(-1)!);
    assert.deepEqual(Object.keys(entry), ['event', 'id', 'authorId', 'reason']);
    assert.equal(entry.id, candidate.id);
    assert.equal(entry.authorId, candidate.authorId);
    assert.equal(entry.reason, candidate.dm ? 'not-owner' : 'not-allowed-channel');
  }
  assert.equal(submissions, 0);
  assert.equal(requests.size, 0);
  assert.equal(logs.length, 6);
  assert.ok(!logs.join('\n').includes(SECRET));
  await acceptMessage(message, '111', store, core, line => logs.push(line));
  await acceptMessage(message, '111', store, core, line => logs.push(line));
  assert.equal(submissions, 1);
  assert.equal(requests.has(message.requestId), true);
  assert.equal(logs.length, 6);
});

test('guard: failed durable admission never records a request, permitting retry', async () => {
  const requests = new Set<string>();
  const store = { recordDestination() {}, hasRequest: (id: string) => requests.has(id), recordRequest: (id: string) => { requests.add(id); } };
  await assert.rejects(acceptMessage(message, '111', store, { submit: async () => { throw new Error('offline failure'); } }), /offline failure/);
  assert.equal(requests.size, 0);
  let calls = 0;
  await acceptMessage(message, '111', store, { submit: async () => { calls++; } });
  assert.equal(calls, 1);
  assert.equal(requests.has(message.requestId), true);
});
