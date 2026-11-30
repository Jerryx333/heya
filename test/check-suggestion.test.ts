import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickMaker, seatMaker } from '../src/agents/maker.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { catalogCapabilities, pickKey } from '../src/agents/catalog.ts';
import { suggestCheck } from '../src/agents/check-suggestion.ts';
import { defaultTeam } from '../src/agents/team.ts';
import type { AccountDef, Catalog } from '../src/agents/types.ts';
import { AppChannel, APP_ROUTE_NAMES } from '../src/channels/app/index.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import type { AppHandler, AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { appCodeHash } from '../src/store/index.ts';
import { policy } from '../src/team/policy.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { catalogFixture, pickOf } from './catalog-fixture.ts';

const main = pickOf('codex', 'own', 'gpt-test');
const older = pickOf('claude-code', 'older', 'kimi-test');
const newest = pickOf('claude-code', 'newest', 'deepseek-test');
const account = (model: string, maker?: string): AccountDef => ({
  label: model, cost: 'subscription', private: true, models: [{ id: model, label: model, ...(maker ? { maker } : {}) }],
});
const catalog = (): Catalog => ({
  codex: { runner: 'codex', label: 'Codex', accounts: { own: account(main.model) } },
  'claude-code': { runner: 'claude', label: 'Claude Code', accounts: { older: account(older.model), newest: account(newest.model) } },
});
const no = new Set<string>();

test('maker resolves catalog overrides, name fallback, defaults, aliases and runtime row names', t => {
  const cat = catalog(), a = cat.codex.accounts.own;
  a.models[0].maker = 'custom';
  a.models.push({ id: '@default', label: 'Default', maker: 'custom' });
  const f = catalogFixture(t, { catalog: cat, main, aliases: { lead: main } });
  assert.equal(pickMaker(cat, main), 'custom');
  assert.equal(pickMaker(cat, older), 'moonshot');
  assert.equal(pickMaker(cat, { ...main, model: '@default' }), null);
  assert.equal(pickMaker(cat, { ...main, model: '  ' }), null);
  assert.equal(pickMaker(cat, { ...main, model: 'unknown-model' }), null);
  for (const name of [pickKey(main), 'lead', transportName(main, 'rw')]) {
    assert.equal(seatMaker(cat, f.store, name, 'gpt-test', 'main'), 'custom');
  }
  assert.equal(seatMaker(cat, f.store, 'unknown', 'gpt-test'), 'openai');
});

test('a subscription sign-in\'s tool default is its maker; a relay\'s or the pool\'s is not', () => {
  const dflt = (modelSource?: AccountDef['modelSource']): AccountDef => ({ label: 'x', cost: 'subscription', private: true,
    ...(modelSource ? { modelSource } : {}), models: [{ id: '@default', label: '工具默认' }] });
  const cat: Catalog = {
    codex: { runner: 'codex', label: 'Codex', accounts: { main: dflt('codex'), relay: dflt() } },
    'claude-code': { runner: 'claude', label: 'Claude Code', accounts: { main: dflt('claude'), relay: dflt(), pool: dflt('xhz') } },
  };
  const at = (agent: string, account: string) => pickMaker(cat, pickOf(agent, account, '@default'));
  assert.equal(at('codex', 'main'), 'openai');
  assert.equal(at('claude-code', 'main'), 'anthropic');
  assert.equal(at('codex', 'relay'), null);
  assert.equal(at('claude-code', 'relay'), null);
  assert.equal(at('claude-code', 'pool'), null);
  // A relay migrated with a modelSource (official model names behind it) is still no subscription (review of #1391).
  cat.codex.accounts.migrated = { ...dflt('codex'), cost: 'metered' };
  assert.equal(at('codex', 'migrated'), null);
  // The model the session runs is judged, not hidden by the runtime row's saved pick (review of #1391).
  const row = pickKey(pickOf('codex', 'main', '@default'));
  assert.equal(seatMaker(cat, undefined, 'lead', 'claude-opus-5-5', 'main', row), 'anthropic');
  assert.equal(seatMaker(cat, undefined, 'lead', undefined, 'main', row), 'openai');
  assert.equal(seatMaker(cat, undefined, 'lead', '', 'check', row), 'openai');
  // A ChatGPT friend who added a GLM relay is offered it as the other maker's check.
  cat['claude-code'].accounts.glm = account('glm-5');
  catalogCapabilities(cat, { readonly: new Set([pickKey(pickOf('claude-code', 'glm', 'glm-5'))]), disabled: new Set<string>() });
  const team = { ...defaultTeam(cat), main: pickOf('codex', 'main', '@default') };
  assert.deepEqual(suggestCheck(cat, team, { pauses: no }, no)?.pick, pickOf('claude-code', 'glm', 'glm-5'));
});

test('check suggestion takes the newest eligible model and bypasses dismissed, paused or unusable picks', () => {
  const cat = catalog(), team = defaultTeam(cat);
  const capabilities = { readonly: new Set([pickKey(older), pickKey(newest)]), disabled: new Set<string>() };
  catalogCapabilities(cat, capabilities);
  const pick = (pauses = no, dismissed = no) => suggestCheck(cat, team, { pauses }, dismissed)?.pick ?? null;
  assert.deepEqual(pick(), newest);
  cat['claude-code'].accounts.older.credential = 'last-added';
  cat['claude-code'].accounts.newest.credential = 'first-added';
  assert.deepEqual(suggestCheck(cat, team, { pauses: no, credentials: ['first-added', 'last-added'] }, no)?.pick, older);
  assert.deepEqual(pick(no, new Set([pickKey(newest)])), older);
  assert.deepEqual(pick(new Set([`model:${pickKey(newest)}`])), older);
  assert.deepEqual(pick(new Set([`account:${newest.agent}/${newest.account}`])), older);
  assert.equal(pick(new Set([`agent:${newest.agent}`])), null);
  assert.equal(pick(no, new Set([pickKey(older), pickKey(newest)])), null);
  capabilities.disabled.add(`${newest.agent}/${newest.account}`);
  assert.deepEqual(pick(), older);
  capabilities.readonly.clear();
  assert.equal(pick(), null);
});

test('check suggestion excludes same or unknown makers, default models, and runners that only lead', () => {
  const cat = catalog(), team = defaultTeam(cat);
  const a = cat['claude-code'].accounts;
  catalogCapabilities(cat, { readonly: new Set(['account:claude-code/older', 'account:claude-code/newest']) });
  const suggestion = () => suggestCheck(cat, team, { pauses: no }, no);
  a.older.models = [{ id: '@default', label: 'Default', maker: 'anthropic' }];
  a.newest.models = [{ id: 'unknown', label: 'Unknown' }];
  assert.equal(suggestion(), null);
  a.newest.models[0].maker = 'openai';
  assert.equal(suggestion(), null);
  a.newest.models[0].maker = 'anthropic';
  assert.ok(suggestion());
  team.main = { ...main, model: '@default' };
  assert.equal(suggestion(), null);
  team.main = main;
  for (const runner of ['agy', 'native-api'] as const) {
    cat['claude-code'].runner = runner;
    assert.equal(suggestion(), null);
  }
});

test('signed local suggestion route dismisses by pick, checks rev and applies lane and guard together', async t => {
  const f = catalogFixture(t, { catalog: catalog(), main }), now = 1000000, logs: string[] = [];
  const app = new AppChannel({ store: f.store, config: { port: 0 }, toolkitHome: f.home, now: () => now, log: line => logs.push(line) });
  t.after(() => app.stop());
  const internal = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internal.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const key = deviceKey(), device = 'd'.repeat(22), code = appCodeHash('suggestion'), secret = 'fake-route-only-secret';
  f.store.createAppPairing(code, now + 1000, now);
  f.store.claimAppPairing(code, { id: device, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  const call = async (body?: { rev: string; accept: boolean }, via: AppRequest['via'] = 'local', expected?: string) => {
    const method = body ? 'POST' : 'GET', path = body ? '/app/agents/check-suggestion' : '/app/agents';
    const raw = body ? JSON.stringify(body) : '';
    let status = 0, value: any;
    const response = { json(s: number, v: unknown) { status = s; value = v; }, error(s: number, error: string) { status = s; value = { error }; } } as AppResponse;
    await internal.handle({ method, path, pathname: path, query: new URLSearchParams(), via, remoteAddress: '127.0.0.1',
      body: Buffer.from(raw), headers: { ...signedHeaders(key, method, path, { device, timestamp: now, body: raw }), 'if-match': expected } }, response, new AbortController().signal);
    assert.ok(!JSON.stringify(value).includes(secret));
    return { status, value };
  };
  assert.ok(APP_ROUTE_NAMES.includes('POST /app/agents/check-suggestion'));
  const initial = await call();
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.value.checkSuggestion.pick, newest);
  const rev = initial.value.rev;
  assert.equal((await call({ rev: secret, accept: true })).status, 400);
  assert.deepEqual(await call({ rev, accept: true }, 'relay'), { status: 403, value: { error: 'local-only' } });
  assert.equal((await call({ rev: '99', accept: true })).status, 409);
  assert.equal(policy(f.store).guards['cross-vendor-review'], false);
  assert.equal((await call({ rev, accept: true }, 'local', JSON.stringify(pickKey(older)))).status, 409);
  const dismissed = await call({ rev, accept: false }, 'local', JSON.stringify(pickKey(newest)));
  assert.equal(dismissed.status, 200);
  assert.deepEqual(dismissed.value.checkSuggestion.pick, older);
  assert.equal(dismissed.value.team.hand.check.primary.kind, 'self');
  assert.equal(policy(f.store).guards['cross-vendor-review'], false);
  assert.equal((await call({ rev, accept: true })).status, 409);
  const accepted = await call({ rev: dismissed.value.rev, accept: true });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.value.team.hand.check.primary, { kind: 'pick', pick: older });
  assert.equal(policy(f.store).guards['cross-vendor-review'], true);
  assert.ok(!Object.hasOwn(accepted.value, 'checkSuggestion'));
  assert.ok(!logs.join('\n').includes(secret));
});
