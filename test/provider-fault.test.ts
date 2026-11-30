// a task's failed turn is told as a lost login, a used-up quota, or anything else, by the kind of
// account it ran on; a reset time only where Codex itself read one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeCodeFault, codexErrorName, codexFault, codexResetAt, codexTurnFault, keyFault } from '../src/agent/provider-fault.ts';
import type { CodexQuota } from '../src/store/codex-quota.ts';

// As Codex wrote them in real rollouts (aiw's sessions, 2026-11), and the names its binary knows.
const samples = {
  throttled: { message: 'exceeded retry limit, last status: 429 Too Many Requests, request id: 7aa9', codex_error_info: { response_too_many_failed_attempts: { http_status_code: 429 } } },
  down: { message: 'unexpected status 503 Service Unavailable', codex_error_info: { http_connection_failed: { http_status_code: 503 } } },
  keychain: { message: 'provider auth command `/usr/bin/security` exited with status exit status: 36', codex_error_info: 'other' },
  busy: { message: 'Selected model is at capacity. Please try a different model.', codex_error_info: 'server_overloaded' },
  policy: { message: 'This content was flagged for possible cybersecurity risk.', codex_error_info: 'cyber_policy' },
  signedOut: { message: 'Your access token could not be refreshed. Please log out and sign in again.', codex_error_info: 'unauthorized' },
  usedUp: { message: "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits", codex_error_info: 'usage_limit_exceeded' },
};

test('Codex: only its own names for a lost login and a used-up quota count; throttling and the rest are other', () => {
  assert.equal(codexErrorName(samples.throttled), 'response_too_many_failed_attempts');
  assert.equal(codexErrorName(samples.keychain), 'other');
  assert.equal(codexFault(samples.signedOut), 'auth');
  assert.equal(codexFault(samples.usedUp), 'quota');
  for (const name of ['throttled', 'down', 'keychain', 'busy', 'policy'] as const) assert.equal(codexFault(samples[name]), 'other', name);
  assert.equal(codexFault({ codex_error_info: 'rate_limit_exceeded' }), 'other');
  for (const odd of [undefined, null, 'unauthorized', {}, { codex_error_info: { a: 1, b: 2 } }, { codex_error_info: 7 }]) assert.equal(codexFault(odd), 'other');
});

test('an API key or relay: a bad key is a login, a balance run out is quota, throttling is other', () => {
  assert.equal(keyFault('authentication_failed', ''), 'auth');
  assert.equal(keyFault('unknown', 'API Error: 401 {"error":{"message":"Invalid API key"}}'), 'auth');
  assert.equal(keyFault('billing_error', ''), 'quota');
  assert.equal(keyFault('unknown', 'API Error: 402 Insufficient Balance'), 'quota');
  assert.equal(keyFault('unknown', '账户余额不足'), 'quota');
  assert.equal(keyFault('rate_limit', 'API Error: 429 Too Many Requests'), 'other');
  assert.equal(keyFault('server_error', 'Overloaded'), 'other');
  assert.equal(keyFault('unknown', 'I updated the billing page'), 'other', 'a stray word is not a fault');
});

test('Claude Code: the owner subscription goes by claudeFault as before; a key and a relay by their own words', () => {
  assert.deepEqual(claudeCodeFault('authentication_failed', '', { account: true, relay: false }), { kind: 'auth', source: 'claude' });
  assert.deepEqual(claudeCodeFault('rate_limit', '', { account: true, relay: false }), { kind: 'quota', source: 'claude' }, '#287: a 429 on the subscription is quota');
  assert.deepEqual(claudeCodeFault('server_error', 'Overloaded', { account: true, relay: false }), { kind: 'other', source: 'claude' });
  assert.deepEqual(claudeCodeFault('rate_limit', '', { account: false, relay: true }), { kind: 'other', source: 'relay' });
  assert.deepEqual(claudeCodeFault('billing_error', '', { account: false, relay: false }), { kind: 'quota', source: 'api' });
});

test('a reset time only from the used-up windows Codex read, and only when still ahead', () => {
  const now = 1_000_000, quota = (windows: CodexQuota['windows']): CodexQuota => ({ home: '/h', at: now, plan: 'plus', windows });
  assert.equal(codexResetAt(quota([{ window: '5h', used: 100, resetsAt: now + 60_000 }, { window: 'week', used: 40, resetsAt: now + 9e8 }]), now), now + 60_000);
  assert.equal(codexResetAt(quota([{ window: '5h', used: 100, resetsAt: now + 60_000 }, { window: 'week', used: 100, resetsAt: now + 9e8 }]), now), now + 9e8, 'both used up: the later');
  assert.equal(codexResetAt(quota([{ window: '5h', used: 100, resetsAt: now - 1 }]), now), undefined, 'a time past is not trusted');
  assert.equal(codexResetAt(quota([{ window: '5h', used: 100, resetsAt: null }]), now), undefined);
  assert.equal(codexResetAt(quota([{ window: '5h', used: 80, resetsAt: now + 60_000 }]), now), undefined, 'nothing used up: unknown');
  assert.equal(codexResetAt(undefined, now), undefined);
  assert.deepEqual(codexTurnFault(samples.usedUp, quota([{ window: '5h', used: 100, resetsAt: now + 5 }]), now), { kind: 'quota', source: 'codex', resetAt: now + 5 });
  assert.deepEqual(codexTurnFault(samples.signedOut, quota([{ window: '5h', used: 100, resetsAt: now + 5 }]), now), { kind: 'auth', source: 'codex' }, 'a reset time only for quota');
});
