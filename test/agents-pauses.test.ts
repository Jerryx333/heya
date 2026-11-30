import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './agents-fixture.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import type { Config } from '../src/config/index.ts';
import type { Catalog } from '../src/agents/types.ts';
import type { TeamWriteError } from '../src/agents/active-page.ts';
import { snapshot } from './agents-fixture.ts';

// the Agent page configures pauses directly. These writes share the team PUT's rev check and
// catalog, so they cannot name a tool, account, model or tier that is not there.
function setup(t: TestContext) {
  const f = fixture(t);
  f.store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  const cat: Catalog = {
    codex: { label: 'Codex', runner: 'codex', accounts: {
      sub: { label: '示例订阅', cost: 'subscription', private: true,
        models: [{ id: 'gpt-main', label: 'GPT 主', efforts: ['low', 'high'] }] },
      free: { label: '示例免费', cost: 'free', private: false,
        models: [{ id: 'gpt-free', label: 'GPT 免费' }] },
    } },
  };
  const config = { ...f.config, agentCatalogVersion: 1 as const, agents: cat } as Config;
  return { ...f, config, rev: activePage(f.store, config).rev };
}
function pauses(store: ReturnType<typeof fixture>['store']) {
  return store.prepare('SELECT target,since FROM pauses ORDER BY target').all();
}
function refusal(run: () => unknown, status: number, message?: RegExp): void {
  assert.throws(run, (error: TeamWriteError) => error.status === status && (!message || message.test(error.message)));
}

test('pause writes use the catalog targets and show in the returned page', t => {
  const f = setup(t);
  const page = writeActiveTeam(f.store, f.config, {
    rev: f.rev,
    pauses: [
      { target: 'agent:codex', paused: true },
      { target: 'account:codex/sub', paused: false },
      { target: 'model:codex/sub:gpt-main@high', paused: true },
    ],
  });
  assert.deepEqual(pauses(f.store).map(row => row.target), ['agent:codex', 'model:codex/sub:gpt-main@high', 'seat:example-sol']);
  const codex = page.agents.find(agent => agent.id === 'codex')!;
  assert.equal(codex.on, false);
  assert.deepEqual(codex.accounts.find(account => account.id === 'sub')!.models[0].pausedPicks, ['codex/sub:gpt-main@high']);
  // Turning the account back on is a normal pause write; the tool stays off.
  const next = writeActiveTeam(f.store, f.config, { rev: page.rev, pauses: [{ target: 'agent:codex', paused: false }] });
  assert.equal(next.agents.find(agent => agent.id === 'codex')!.on, true);
  assert.deepEqual(pauses(f.store).map(row => row.target), ['model:codex/sub:gpt-main@high', 'seat:example-sol']);
});

test('turning a model back on clears its whole-model and tier pauses', t => {
  const f = setup(t);
  const paused = writeActiveTeam(f.store, f.config, { rev: f.rev, pauses: [
    { target: 'model:codex/sub:gpt-main', paused: true },
    { target: 'model:codex/sub:gpt-main@high', paused: true },
  ] });
  let model = paused.agents.find(agent => agent.id === 'codex')!.accounts.find(account => account.id === 'sub')!.models[0];
  assert.equal(model.on, false);
  assert.deepEqual(model.pausedPicks, ['codex/sub:gpt-main', 'codex/sub:gpt-main@high']);
  // The switch writes both clears in one change; the page then reads back as the backend does.
  const resumed = writeActiveTeam(f.store, f.config, { rev: paused.rev, pauses: [
    { target: 'model:codex/sub:gpt-main', paused: false },
    { target: 'model:codex/sub:gpt-main@high', paused: false },
  ] });
  model = resumed.agents.find(agent => agent.id === 'codex')!.accounts.find(account => account.id === 'sub')!.models[0];
  assert.equal(model.on, true);
  assert.deepEqual(model.pausedPicks, []);
});

test('an unknown or malformed pause target is 400 and writes nothing', t => {
  const f = setup(t), before = snapshot(f.store);
  for (const target of ['agent:missing', 'account:codex/missing', 'account:codex', 'model:codex/sub:missing',
    'model:codex/sub:gpt-main@ultra', 'source:example-codex', 'model:codex/sub:gpt-main@nope']) {
    refusal(() => writeActiveTeam(f.store, f.config, { rev: f.rev, pauses: [{ target, paused: true }] }), 400, /^invalid$/);
    assert.equal(snapshot(f.store), before);
  }
  refusal(() => writeActiveTeam(f.store, f.config, { rev: f.rev, pauses: [{ target: 'agent:codex', paused: 'yes' }] }), 400, /^invalid$/);
  refusal(() => writeActiveTeam(f.store, f.config, { rev: f.rev, pauses: {} }), 400, /^invalid$/);
  assert.equal(snapshot(f.store), before);
});

test('trusted is no longer a writable Agent-page field', t => {
  const f = setup(t), before = snapshot(f.store);
  refusal(() => writeActiveTeam(f.store, f.config, { rev: f.rev, trusted: [{ account: 'codex/sub', trusted: true }] }), 400, /^invalid$/);
  assert.equal(snapshot(f.store), before);
});

test('a stale rev rejects pause writes in the same transaction', t => {
  const f = setup(t), before = snapshot(f.store);
  refusal(() => writeActiveTeam(f.store, f.config, {
    rev: '999999',
    pauses: [{ target: 'agent:codex', paused: true }],
  }), 409, /^Conflict$/);
  assert.equal(snapshot(f.store), before);
});
