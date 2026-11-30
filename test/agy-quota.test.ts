import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { bucketsFor, readAgyQuota } from '../src/agent/runners/agy-quota.ts';

test('usage probe disables browser launch and decodes quota buckets', async () => {
  const rows = await readAgyQuota(async (bin, args, options) => {
    assert.equal(bin, 'agy');
    assert.deepEqual(args, ['-p', '/usage', '--output-format', 'json']);
    assert.equal(options.timeout, 15_000);
    assert.equal(options.env.BROWSER, '/usr/bin/true');
    assert.equal(execFileSync('open', ['unused'], { env: options.env, encoding: 'utf8' }), '');
    return { code: 0, stdout: JSON.stringify({ conversation_id: '', status: 'SUCCESS', response: '…', command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.979200005531311, reset_time: '2026-12-03T04:02:08Z' }] },
      { name: 'Claude and GPT models', buckets: ['weekly', '5h'].map(window => ({ id: '3p-' + window, window, remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' })) },
    ] } } }) };
  });
  assert.ok(Array.isArray(rows));
  assert.equal(rows[0].remaining, 0.979200005531311);
  assert.equal(rows[0].resetAt, Date.parse('2026-12-03T04:02:08Z'));
  assert.deepEqual(rows.slice(1).map(row => row.resetAt), [null, null]);
  assert.deepEqual(bucketsFor('gpt-oss-120b-medium'), ['3p-weekly', '3p-5h']);
  assert.equal(await readAgyQuota(async () => ({ code: 3, stdout: '', stderr: 'Authentication required. Please visit the URL to log in:' })), 'signed-out');
});
