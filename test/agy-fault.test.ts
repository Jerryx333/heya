import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agyFault } from '../src/agent/runners/agy-fault.ts';

test('agy distinguishes expired authentication, quota and login notices', () => {
  for (const text of ['Authentication required', 'Authentication expired. Please log back in.'])
    assert.deepEqual(agyFault(text), { source: 'agy', kind: 'auth' });
  for (const text of ['Your AI credits balance is too low to continue.', 'Quota exhausted', 'Out of credits'])
    assert.deepEqual(agyFault(text), { source: 'agy', kind: 'quota' });
  assert.equal(agyFault('Sign-in update needed. Run /logout to sign in again.'), null);
  assert.equal(agyFault('Sign-in update needed. Please log back in when convenient.'), null);
  // A rate limit is not an empty balance; it stops as an ordinary failure.
  assert.equal(agyFault('429 RESOURCE_EXHAUSTED: rate limit'), null);
});

test('agy start screens: signing in and sign-in update are notices, a login prompt is a login', async () => {
  const { agy } = await import('../src/agent/runners/agy.ts');
  const signingIn = ' Welcome to the Antigravity CLI. You are currently not signed in.\n\n ⣷  Signing in...\n';
  assert.equal(agy.classifyScreen(signingIn).kind, 'notice');
  assert.equal(agy.classifyScreen(signingIn.replace('...', '…')).kind, 'notice');
  assert.equal(agy.classifyScreen('⚠ Sign-in update needed\n  Run /logout to sign in again.').kind, 'notice');
  assert.equal(agy.classifyScreen('Authentication required. Please visit the URL to log in:').kind, 'login');
  assert.equal(agy.classifyScreen('> ').kind, 'none');
});
