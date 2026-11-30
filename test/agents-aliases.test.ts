import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogFixture, pickOf } from './catalog-fixture.ts';
import { activePage } from '../src/agents/active-page.ts';
import type { Catalog } from '../src/agents/types.ts';

test('/app/agents models expose only resolved same-account Claude aliases', t => {
  const models = ['opus', 'sonnet', 'fable', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2'].map(id => ({ id, label: id }));
  const catalog: Catalog = { claude: { label: 'Claude Code', runner: 'claude', accounts: {
    sub: { label: 'Subscription', private: true, cost: 'subscription', models },
    relay: { label: 'Relay', private: false, cost: 'metered', credential: 'relay', models },
  } } };
  const f = catalogFixture(t, { catalog, main: pickOf('claude', 'sub', 'opus'),
    accounts: { relay: { kind: 'api', agent: 'claude', baseUrl: 'https://relay.example.test/v1', label: 'Relay', apiKeyCommand: ['/bin/echo', 'fake-secret'] } } });
  const page = activePage(f.store, f.config);
  const [sub, relay] = page.agents[0]!.accounts;
  assert.deepEqual(sub!.models.slice(0, 4).map(m => m.aliasOf), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', undefined]);
  assert.ok(relay!.models.every(m => m.aliasOf === undefined));
  assert.equal(relay!.apiHost, 'relay.example.test');
  assert.equal(JSON.stringify(page).includes('fake-secret'), false);
  assert.equal(sub!.models[0]!.id, 'opus');
  assert.equal(sub!.models.length, models.length);
});
