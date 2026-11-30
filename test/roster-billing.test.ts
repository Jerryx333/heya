// /app/ais sources say how each account is paid for: the list's 订阅 / 按量付费
// tags read this instead of guessing from the vendor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountBilling, buildRoster } from '../src/team/roster.ts';
import { Store } from '../src/store/index.ts';

test('account kinds map to subscription or metered; tools and unknown kinds say nothing', () => {
  assert.deepEqual(accountBilling('claude'), { billing: 'subscription' });
  assert.deepEqual(accountBilling('chatgpt'), { billing: 'subscription' });
  assert.deepEqual(accountBilling('api'), { billing: 'metered' });
  assert.deepEqual(accountBilling('native-api'), { billing: 'metered' });
  assert.deepEqual(accountBilling('xhz'), {});
  assert.deepEqual(accountBilling(undefined), {});
});

test('roster sources carry billing from their account', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-billing-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const roster = buildRoster(store, { accounts: {
    sub: { kind: 'claude', label: 'Claude 订阅' },
    key: { kind: 'api', agent: 'claude', label: 'DeepSeek', baseUrl: 'https://example.test/anthropic', apiKeyCommand: ['/bin/echo', 'x'] },
  } } as never);
  const by = new Map(roster.sources.map(source => [source.id, source.billing]));
  assert.equal(by.get('account:sub'), 'subscription');
  assert.equal(by.get('account:key'), 'metered');
});

// The live shape: a catalog config's /app/ais goes through activeRoster, not buildRoster.
test('catalog roster sources carry billing: the credential kind first, else the catalog cost', async t => {
  const { activeRoster } = await import('../src/agents/roster.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-billing-cat-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const model = [{ id: 'm', label: 'M' }];
  const roster = activeRoster(store, { accounts: {
    relay: { kind: 'api', agent: 'claude', label: 'DeepSeek', baseUrl: 'https://example.test/anthropic', apiKeyCommand: ['/bin/echo', 'x'] },
  }, agents: { claude: { label: 'Claude Code', runner: 'claude', accounts: {
    sub: { label: '订阅', cost: 'subscription', private: false, models: model },
    key: { label: 'DeepSeek', cost: 'subscription', credential: 'relay', private: false, models: model },
    other: { label: '积分', cost: 'credits', private: false, models: model },
  } } } } as never);
  const by = new Map(roster.sources.map(source => [source.id, source.billing]));
  assert.equal(by.get('claude/sub'), 'subscription');
  assert.equal(by.get('claude/key'), 'metered', 'an API key credential is metered whatever the catalog says');
  assert.equal(by.get('claude/other'), undefined);
});
