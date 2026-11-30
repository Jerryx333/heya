// The owner's switches kept the same on the account's computers, with the
// counterexamples of the review (order 418): CLI writes, same-millisecond and skewed clocks, a push
// racing an old change, switches on on both sides, a computer that cannot take them yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { Handoff, type HandoffDeps } from '../src/computers/handoff.ts';
import { due, enqueue } from '../src/computers/outbox.ts';
import { bindPauseSync, catalogHas, holdPauses, pausesAcked, refreshTable, sendChecked, sendOwedPauses, stampAll, takePauses, type PauseSyncContext } from '../src/computers/pause-sync.ts';
import { setPause } from '../src/team/policy.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { Store } from '../src/store/index.ts';
import type { Catalog, AccountDef } from '../src/agents/types.ts';

const account = (...models: string[]): AccountDef => ({ label: 'Login', private: true, cost: 'subscription', models: models.map(id => ({ id, label: id })) });
// Both have claude-api/claude-direct and codex/chatgpt; only A has qoder and opus, only B has pi.
const catalogA = (): Catalog => ({
  'claude-api': { label: 'Heya 直连', runner: 'native-api', accounts: { 'claude-direct': account('sonnet', 'opus') } },
  codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: account('gpt') } },
  qoder: { label: 'Qoder', runner: 'codex', accounts: { qoder: account('q') } },
} as unknown as Catalog);
const catalogB = (): Catalog => ({
  'claude-api': { label: 'Heya 直连', runner: 'native-api', accounts: { 'claude-direct': account('sonnet') } },
  codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: account('gpt') } },
  pi: { label: 'pi', runner: 'codex', accounts: { pi: account('p') } },
} as unknown as Catalog);

function pair(t: Parameters<typeof fixture>[0], aConfig?: Pick<PauseSyncContext, 'catalog' | 'accounts'>, bConfig?: Pick<PauseSyncContext, 'catalog' | 'accounts'>) {
  const a = fixture(t), b = fixture(t), logs: string[] = [];
  const ctxA = (): PauseSyncContext => ({ self: 'A', catalog: catalogA(), ...aConfig, log: line => logs.push(`A ${line}`) });
  const ctxB = (): PauseSyncContext => ({ self: 'B', catalog: catalogB(), ...bConfig, log: line => logs.push(`B ${line}`) });
  bindPauseSync(a.store, ctxA); bindPauseSync(b.store, ctxB);
  const deps = (f: typeof a): Omit<HandoffDeps, 'send'> => ({ store: f.store, heyaHome: f.home, kinds: ['codex'], now: () => 1,
    taskDir: () => f.home, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, policy: () => buildGuard({}, [], 60000) });
  let hb: Handoff;
  // As computers/index.ts sends: the switches the other names in its answer count as there.
  const post = (from: typeof a, to: () => Handoff, name: string, peer: string) => async (_peer: string, envelopes: Parameters<HandoffDeps['send']>[1]) => {
    const body = to().inbox(name, { envelopes }).body as { stored: string[]; pauses?: string[] };
    pausesAcked(from.store.db, peer, body.pauses ?? []);
    return body.stored;
  };
  const ha = new Handoff({ ...deps(a), send: post(a, () => hb, 'A', 'B') });
  hb = new Handoff({ ...deps(b), send: post(b, () => ha, 'B', 'A') });
  // One daemon round on each side: owed switches into the outbox, then sent.
  const fromA = async () => { sendOwedPauses(a.store, ['B'], ctxA(), 1); await ha.tick(); };
  const fromB = async () => { sendOwedPauses(b.store, ['A'], ctxB(), 1); await hb.tick(); };
  const settle = async () => { for (let i = 0; i < 3; i++) { await fromA(); await fromB(); } };
  const paused = (f: typeof a) => (f.store.db.prepare("SELECT target FROM pauses WHERE target NOT LIKE 'seat:%' ORDER BY target").all() as { target: string }[]).map(row => row.target);
  return { a, b, logs, settle, fromA, fromB, paused, ctxA };
}

test('pause sync: a switch turned on one computer follows on the other when both have it, both ways', async t => {
  const { a, b, settle, paused, logs } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  await settle();
  assert.deepEqual(paused(b), ['agent:claude-api']);
  assert.ok(logs.includes('B computers: switch agent:claude-api off from A'), logs.join('\n'));
  setPause(b.store, 'agent:claude-api', false, 1_010);
  await settle();
  assert.deepEqual(paused(a), []);
  setPause(a.store, 'account:codex/chatgpt', true, 1_020);
  setPause(a.store, 'model:claude-api/claude-direct:sonnet@high', true, 1_020);
  await settle();
  assert.deepEqual(paused(b), ['account:codex/chatgpt', 'model:claude-api/claude-direct:sonnet@high']);
  assert.deepEqual(due(a.store.db, 'B'), [], 'all acknowledged');
  assert.deepEqual(due(b.store.db, 'A'), [], 'nothing echoed back');
});

test('pause sync: only what both have; the old seat keys never; nothing but the switch travels', async t => {
  const { a, b, settle, paused } = pair(t);
  setPause(a.store, 'agent:qoder', true, 1_000); // only A has it: not sent
  setPause(a.store, 'model:claude-api/claude-direct:opus', true, 1_000); // B has the account, not the model
  setPause(a.store, 'seat:old', true, 1_000);
  setPause(b.store, 'agent:pi', true, 1_000); // only B has it
  setPause(a.store, 'agent:claude-api', true, 1_000);
  sendOwedPauses(a.store, ['B'], { self: 'A', catalog: catalogA() }, 1);
  const sent = due(a.store.db, 'B');
  assert.deepEqual(sent.map(e => e.target).sort(), ['agent:claude-api', 'agent:qoder', 'model:claude-api/claude-direct:opus']);
  assert.deepEqual(Object.keys(sent[0]!).sort(), ['at', 'epoch', 'id', 'kind', 'origin', 'paused', 'target', 'task']);
  await settle();
  assert.deepEqual(paused(b), ['agent:claude-api', 'agent:pi']);
  assert.deepEqual(paused(a), ['agent:claude-api', 'agent:qoder', 'model:claude-api/claude-direct:opus']);
  assert.equal(catalogHas(catalogB(), 'model:claude-api/claude-direct:sonnet@low'), true);
});

test('pause sync: away then back — sent later, and the later change wins', async t => {
  const { a, b, settle, paused } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  setPause(b.store, 'agent:claude-api', true, 1_500);
  setPause(b.store, 'agent:claude-api', false, 2_000);
  await settle();
  assert.deepEqual([paused(a), paused(b)], [[], []]);
});

test('pause sync: off then on in the same millisecond ends the same on both', async t => {
  const { a, b, settle, paused } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  setPause(a.store, 'agent:claude-api', false, 1_000);
  await settle();
  assert.deepEqual([paused(a), paused(b)], [[], []]);
  // Each round a version is sent once even if it was written twice in one.
  setPause(a.store, 'agent:claude-api', true, 1_000);
  await settle();
  assert.deepEqual([paused(a), paused(b)], [['agent:claude-api'], ['agent:claude-api']]);
});

test('pause sync: a change made after one from a computer whose clock runs ahead still wins there', async t => {
  const { a, b, settle, paused } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 2_000);
  await settle();
  setPause(b.store, 'agent:claude-api', false, 1_901); // B's clock is behind A's
  await settle();
  assert.deepEqual([paused(a), paused(b)], [[], []]);
});

test('pause sync: the push sets the other as this one, on switches too, and an older change sent late does not undo it', async t => {
  const { a, b, fromA, fromB, paused, logs } = pair(t);
  // B turned Codex off at 1000; it has not reached A when A pushes at 2000 with Codex on.
  a.store.db.prepare("INSERT INTO pauses VALUES('agent:claude-api', 1)").run();
  b.store.db.prepare("INSERT INTO pauses VALUES('agent:pi', 1)").run();
  setPause(b.store, 'account:codex/chatgpt', true, 1_000);
  assert.deepEqual(stampAll(a.store, catalogA(), 2_000), { switches: 34, off: 1 });
  await fromB(); // the old change first
  await fromA();
  await fromB();
  assert.deepEqual(paused(a), ['agent:claude-api']);
  assert.deepEqual(paused(b), ['agent:claude-api', 'agent:pi'], 'B as A, but what only B has');
  assert.ok(logs.includes('B computers: switch account:codex/chatgpt on from A') && logs.includes('B computers: switch agent:claude-api off from A'), logs.join('\n'));
});

test('pause sync: a switch turned by the CLI on its own connection is sent by the daemon', async t => {
  const { a, b, settle, paused } = pair(t);
  const cli = new Store(join(a.home, 'heya.db'));
  try { setPause(cli, 'agent:claude-api', true, 1_000); } finally { cli.close(); }
  await settle();
  assert.deepEqual(paused(b), ['agent:claude-api']);
});

test('pause sync: a computer that cannot take switches yet is sent them once it can', async t => {
  const { a, b, paused, settle, ctxA } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  // B is not among those that say they take them (an older heya): nothing for it.
  assert.equal(sendOwedPauses(a.store, [], ctxA(), 1), 0);
  assert.deepEqual(due(a.store.db, 'B'), []);
  await settle(); // now it does
  assert.deepEqual(paused(b), ['agent:claude-api']);
});

test('pause sync: the push turns on a tier turned off on its own on the other computer', async t => {
  const { a, b, fromA, paused } = pair(t);
  setPause(b.store, 'model:codex/chatgpt:gpt@high', true, 1_000);
  b.store.db.prepare('DELETE FROM pause_clock').run(); // as if B turned it before syncing existed
  stampAll(a.store, catalogA(), 2_000);
  await fromA();
  assert.deepEqual(paused(b), []);
});

test('pause sync: a switch from elsewhere marks the dispatch table to write again, kept until written', async t => {
  const { b, settle, a } = pair(t);
  let writes = 0;
  refreshTable(b.store, () => { writes++; });
  assert.equal(writes, 0, 'nothing changed yet');
  setPause(a.store, 'agent:claude-api', true, 1_000);
  await settle();
  assert.throws(() => refreshTable(b.store, () => { throw new Error('busy'); }));
  refreshTable(b.store, () => { writes++; });
  refreshTable(b.store, () => { writes++; });
  assert.equal(writes, 1, 'written once, after the failed try');
});

test('pause sync: an envelope dropped unacked (expired, or held from an older heya) is owed again', async t => {
  const { a, b, settle, paused, ctxA } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 1);
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 0, 'in the outbox: not again');
  // B stopped saying it takes them: held back from the batch and the outbox, nothing sent.
  assert.deepEqual(holdPauses(a.store.db, 'B', due(a.store.db, 'B'), false), []);
  assert.deepEqual(due(a.store.db, 'B'), []);
  // Owed again once it does.
  await settle();
  assert.deepEqual(paused(b), ['agent:claude-api']);
  // Acked: not owed any more, and an expiry of nothing changes nothing.
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 0);
});

test('pause sync: a version of the same time from another origin is sent on too', async t => {
  const { a, ctxA } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  sendOwedPauses(a.store, ['C'], ctxA(), 1);
  a.store.db.prepare("UPDATE pause_sent2 SET acked=1").run();
  // A then takes (1000, B) for the same switch: C has (1000, A) and must hear of it.
  const at = (a.store.db.prepare("SELECT at FROM pause_clock WHERE target='agent:claude-api'").get() as { at: number }).at;
  a.store.db.prepare("UPDATE pause_clock SET origin='B' WHERE target='agent:claude-api'").run();
  assert.equal(sendOwedPauses(a.store, ['C'], ctxA(), 1), 1);
  assert.equal(due(a.store.db, 'C').at(-1)!.at, at);
  assert.equal(due(a.store.db, 'C').at(-1)!.origin, 'B');
});

test('pause sync: the push turns on a tier the other lists and this one does not', async t => {
  const { a, b, paused } = pair(t);
  const listed = (): Catalog => { const cat = catalogA(); (cat.codex!.accounts.chatgpt!.models[0] as { efforts?: string[] }).efforts = ['low', 'high']; return cat; };
  bindPauseSync(a.store, () => ({ self: 'A', catalog: listed() }));
  b.store.db.prepare("INSERT INTO pauses VALUES('model:codex/chatgpt:gpt@ultra', 1)").run();
  stampAll(a.store, listed(), 2_000);
  sendOwedPauses(a.store, ['B'], { self: 'A', catalog: listed() }, 1);
  assert.ok(due(a.store.db, 'B').some(e => e.target === 'model:codex/chatgpt:gpt@ultra' && e.paused === false));
  const hb = new Handoff({ store: b.store, heyaHome: b.home, kinds: ['codex'], now: () => 1, taskDir: () => b.home, log() {}, outlet: () => 'app', poke() {},
    taskAction: async () => {}, policy: () => buildGuard({}, [], 60000), send: async () => [] });
  hb.inbox('A', { envelopes: due(a.store.db, 'B', 500) });
  assert.deepEqual(paused(b), []);
});

test('pause sync: a computer that stops taking switches while the session opens is not sent them', async t => {
  const { a, ctxA } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  let takes = true, posted = 0;
  const stored = await sendChecked(a.store.db, 'B', due(a.store.db, 'B'), () => takes, async () => { takes = false; return 'session'; },
    async (_session, envelopes) => { posted += envelopes.length; return envelopes.map(e => e.id); });
  assert.deepEqual([stored, posted, due(a.store.db, 'B').length], [[], 0, 0]);
  takes = true;
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 1, 'owed again once it takes them');
});

test('pause sync: one acked by an older heya, which does not name it as a switch it took, is owed again', async t => {
  const { a, ctxA } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  // An older heya: stores (acks) every envelope, names no switch.
  const old = new Handoff({ store: a.store, heyaHome: a.home, kinds: ['codex'], now: () => 1, taskDir: () => a.home, log() {}, outlet: () => 'app', poke() {},
    taskAction: async () => {}, policy: () => buildGuard({}, [], 60000), send: async (_peer, envelopes) => envelopes.map(e => e.id) });
  await old.tick();
  assert.deepEqual(due(a.store.db, 'B'), [], 'acked away');
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 1, 'owed again');
});

test('pause sync: an id an older heya stored without applying is applied once it is upgraded and the id comes again', async t => {
  const { a, b, ctxA, paused } = pair(t);
  setPause(a.store, 'agent:claude-api', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  const [envelope] = due(a.store.db, 'B');
  // The older B stored it as seen, applied nothing, and its answer was lost.
  b.store.db.exec("CREATE TABLE IF NOT EXISTS computer_seen (peer TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(peer, id))");
  b.store.db.prepare('INSERT INTO computer_seen VALUES(?,?,?)').run('A', envelope!.id, 1);
  // Upgraded B gets the same id again.
  const hb = new Handoff({ store: b.store, heyaHome: b.home, kinds: ['codex'], now: () => 1, taskDir: () => b.home, log() {}, outlet: () => 'app', poke() {},
    taskAction: async () => {}, policy: () => buildGuard({}, [], 60000), send: async () => [] });
  const body = hb.inbox('A', { envelopes: [envelope] }).body as { stored: string[]; pauses: string[] };
  assert.deepEqual([body.stored, body.pauses], [[envelope!.id], [envelope!.id]]);
  assert.deepEqual(paused(b), ['agent:claude-api']);
});


// Same catalog id can name unrelated accounts on two Macs. The credential's provider and agent
// decide ownership; neither the catalog id, billing type nor a matching config key does.
function managedConfig(): Pick<PauseSyncContext, 'catalog' | 'accounts'> {
  return { catalog: { codex: { label: 'Codex', runner: 'codex', accounts: {
    'api-2': { ...account('gpt'), credential: 'provider-credential', cost: 'metered' },
    'api-3': { ...account('gpt'), credential: 'other-provider', cost: 'metered' },
    ordinary: { ...account('gpt'), credential: 'manual-key', cost: 'metered' },
    chatgpt: { ...account('gpt'), credential: 'subscription' },
  } } }, accounts: {
    'provider-credential': { kind: 'api', agent: 'codex', provider: 'example' },
    'other-provider': { kind: 'api', agent: 'codex', provider: 'example-two' },
    'api-2': { kind: 'chatgpt' }, // decoy: the catalog name is not the credential name
    'manual-key': { kind: 'api' }, subscription: { kind: 'chatgpt' },
  } };
}

test('pause sync: provider account and model flags never leave by name; ordinary switches still do', async t => {
  const config = managedConfig(), { a, b, ctxA, settle, paused } = pair(t, config, config);
  const targets = ['account:codex/api-2', 'model:codex/api-2:gpt@high', 'agent:codex', 'model:codex/ordinary:gpt@high', 'account:codex/ordinary', 'account:codex/chatgpt'];
  for (const target of targets) setPause(a.store, target, true, 1_000);
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 4);
  assert.ok(due(a.store.db, 'B').every(e => !targets.slice(0, 2).includes(String(e.target))));
  await settle();
  assert.deepEqual(paused(b), targets.slice(2).sort());
  assert.ok(paused(a).includes(targets[0]!));
});

for (const target of ['account:codex/api-2', 'model:codex/api-2:gpt', 'model:codex/api-2:gpt@high']) test(`pause sync: incoming ${target} cannot change a provider switch or its clock`, async t => {
  const receiver = managedConfig(), sender = managedConfig();
  delete sender.accounts!['provider-credential']!.provider;
  const { a, b, settle, paused } = pair(t, sender, receiver);
  // B's provider is on: A's newer off must not reach its pauses or pause_clock.
  setPause(a.store, target, true, 1_000);
  await settle();
  assert.deepEqual(paused(b), []);
  assert.equal(b.store.db.prepare('SELECT at FROM pause_clock WHERE target=?').get(target), undefined);
  // B's provider is now off, managed locally/by uid. A's newer on must not undo that either.
  setPause(b.store, target, true, 1_100);
  const before = b.store.db.prepare('SELECT * FROM pause_clock WHERE target=?').get(target);
  setPause(a.store, target, false, 2_000);
  await settle();
  assert.deepEqual(paused(b), [target]);
  assert.deepEqual(b.store.db.prepare('SELECT * FROM pause_clock WHERE target=?').get(target), before);
});

test('pause sync: initial push excludes provider accounts and models, preserving their versions and all model tiers', t => {
  const config = managedConfig(), { a } = pair(t, config, config), target = 'account:codex/api-2';
  setPause(a.store, target, true, 1_000);
  setPause(a.store, 'model:codex/api-2:gpt@high', true, 1_000);
  const before = a.store.db.prepare('SELECT * FROM pause_clock WHERE target=?').get(target);
  const result = stampAll(a.store, config.catalog, 2_000, config.accounts);
  // One tool + two ordinary accounts + their two models with six tiers each.
  assert.deepEqual(result, { switches: 17, off: 0 });
  assert.deepEqual(a.store.db.prepare('SELECT * FROM pause_clock WHERE target=?').get(target), before);
  assert.equal(a.store.db.prepare('SELECT at FROM pause_clock WHERE target=?').get('account:codex/api-3'), undefined);
  assert.equal(a.store.db.prepare('SELECT at FROM pause_clock WHERE target=?').get('model:codex/api-2:gpt@ultra'), undefined);
  assert.equal(a.store.db.prepare('SELECT at FROM pause_clock WHERE target=?').get('model:codex/api-2:gpt@high')?.at, 1_000);
  assert.equal(a.store.db.prepare('SELECT at FROM pause_clock WHERE target=?').get('model:codex/ordinary:gpt@ultra')?.at, 2_000);
});

for (const duringOpen of [false, true]) test(`pause sync: queued provider account is held when adopted ${duringOpen ? 'during' : 'before'} opening a session`, async t => {
  const config = managedConfig();
  delete config.accounts!['provider-credential']!.provider;
  const { a, ctxA } = pair(t, config, config);
  setPause(a.store, 'account:codex/api-2', true, 1_000);
  setPause(a.store, 'model:codex/api-2:gpt', true, 1_000);
  setPause(a.store, 'model:codex/api-2:gpt@high', true, 1_000);
  setPause(a.store, 'account:codex/ordinary', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  const task = enqueue(a.store.db, 'B', { task: 1, epoch: 0, kind: 'message', text: 'ordinary task' }, 1);
  const all = due(a.store.db, 'B');
  if (!duringOpen) config.accounts!['provider-credential']!.provider = 'example';
  let posted: typeof all = [];
  await sendChecked(a.store.db, 'B', all, () => true, async () => {
    config.accounts!['provider-credential']!.provider = 'example';
    return 'session';
  }, async (_session, envelopes) => { posted = envelopes; return envelopes.map(e => e.id); }, ctxA);
  assert.deepEqual(posted.filter(e => e.kind === 'pause').map(e => e.target), ['account:codex/ordinary']);
  assert.ok(posted.some(e => e.id === task), 'ordinary task envelopes are preserved');
  assert.ok(due(a.store.db, 'B').every(e => !String(e.target).includes('codex/api-2')), 'old account/model envelopes removed from outbox');
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 0, 'not requeued after adoption');
});

test('pause sync M1: codex/api with the same model but different providers stays local', async t => {
  const config = (provider: string): Pick<PauseSyncContext, 'catalog' | 'accounts'> => ({
    catalog: { codex: { label: 'Codex', runner: 'codex', accounts: { api: { ...account('gpt-5'), credential: 'key' } } } },
    accounts: { key: { kind: 'api', agent: 'codex', provider } },
  });
  const { a, b, settle, paused } = pair(t, config('p-one'), config('p-two'));
  const targets = ['account:codex/api', 'model:codex/api:gpt-5', 'model:codex/api:gpt-5@high'];
  for (const target of targets) setPause(a.store, target, true, 1_000);
  await settle();
  assert.deepEqual(paused(a), targets);
  assert.deepEqual(paused(b), []);
  setPause(b.store, 'model:codex/api:gpt-5@low', true, 2_000);
  await settle();
  assert.deepEqual(paused(a), targets);
  assert.deepEqual(paused(b), ['model:codex/api:gpt-5@low']);
});

for (const target of ['account:codex/api-2', 'model:codex/api-2:gpt@high']) test(`pause sync L1: removing provider resends the current ${target} state`, async t => {
  const sender = managedConfig(), receiver = managedConfig();
  delete sender.accounts!['provider-credential']!.provider;
  delete receiver.accounts!['provider-credential']!.provider;
  const { a, b, fromA, paused, ctxA } = pair(t, sender, receiver);
  setPause(a.store, target, true, 1_000);
  await fromA();
  assert.deepEqual(paused(b), [target]);
  sender.accounts!['provider-credential']!.provider = 'example';
  setPause(a.store, target, false, 2_000);
  await fromA();
  assert.deepEqual(paused(a), []);
  assert.deepEqual(paused(b), [target]);
  const sent = a.store.db.prepare('SELECT at, acked FROM pause_sent2 WHERE peer=? AND target=?').get('B', target);
  assert.ok(sent?.at !== 2_000 || sent.acked !== 1, 'skipped version is not acknowledged');
  delete sender.accounts!['provider-credential']!.provider;
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 3_000), 1);
  await fromA();
  assert.deepEqual(paused(b), []);
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 3_001), 0, 'acknowledged only after delivery');
});

test('pause sync L1: skipped provider versions do not starve later ordinary switches', t => {
  const config = managedConfig(), { a, ctxA } = pair(t, config, config);
  for (let i = 0; i < 501; i++) {
    config.catalog!.codex!.accounts['api-2']!.models.push({ id: `m${i}`, label: `M${i}` });
    setPause(a.store, `model:codex/api-2:m${i}`, true, 1_000);
  }
  setPause(a.store, 'account:codex/ordinary', true, 2_000);
  assert.equal(sendOwedPauses(a.store, ['B'], ctxA(), 1), 1);
  assert.deepEqual(due(a.store.db, 'B').map(e => e.target), ['account:codex/ordinary']);
});

for (const agent of ['pi', 'claude'] as const) test(`pause sync L2: configured ${agent} ownership matches provider bindings even with a catalog alias`, async t => {
  const config: Pick<PauseSyncContext, 'catalog' | 'accounts'> = {
    catalog: { alias: { label: 'Tool', runner: agent === 'pi' ? 'aiw' : 'claude', template: agent,
      accounts: { api: { ...account('model'), credential: 'key', cost: 'metered' } } } },
    accounts: { key: { kind: 'api', agent, provider: 'example' } },
  };
  const { a, b, settle, paused } = pair(t, config, config);
  const targets = ['account:alias/api', 'model:alias/api:model@high'];
  for (const target of targets) setPause(a.store, target, true, 1_000);
  await settle();
  assert.deepEqual(paused(b), agent === 'pi' ? targets : []);
  const result = stampAll(a.store, config.catalog, 2_000, config.accounts);
  assert.equal(result.switches, agent === 'pi' ? 9 : 1);
});

test('pause sync L3: an unreadable config never blocks a task-only send or reads its config', async t => {
  const { a } = pair(t);
  const task = enqueue(a.store.db, 'B', { task: 1, epoch: 0, kind: 'message', text: 'task' }, 1);
  let reads = 0;
  const stored = await sendChecked(a.store.db, 'B', due(a.store.db, 'B'), () => true, async () => 'session',
    async (_session, envelopes) => envelopes.map(e => e.id), () => { reads++; throw new Error('config unreadable'); });
  assert.deepEqual(stored, [task]);
  assert.equal(reads, 0);
});

test('pause sync L3: a mixed send reads config once after opening; failure retains switches and sends tasks', async t => {
  const { a, ctxA } = pair(t);
  setPause(a.store, 'agent:codex', true, 1_000);
  setPause(a.store, 'account:codex/chatgpt', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  const task = enqueue(a.store.db, 'B', { task: 1, epoch: 0, kind: 'message', text: 'task' }, 1);
  const all = due(a.store.db, 'B');
  let reads = 0, opened = false;
  const stored = await sendChecked(a.store.db, 'B', all, () => true, async () => { opened = true; return 'session'; },
    async (_session, envelopes) => envelopes.map(e => e.id), () => {
      reads++;
      assert.ok(opened);
      throw new Error('config unreadable');
    });
  assert.equal(reads, 1);
  assert.deepEqual(stored, [task]);
  assert.deepEqual(due(a.store.db, 'B'), all, 'failed context must not delete queued switches');
  const retried = await sendChecked(a.store.db, 'B', all, () => true, async () => 'session',
    async (_session, envelopes) => envelopes.map(e => e.id), ctxA);
  assert.deepEqual(retried, all.map(e => e.id));
});

test('pause sync L3: receiving reads config once outside transactions; failure leaves tasks and retries switches', t => {
  const { a, b, ctxA, paused } = pair(t);
  setPause(a.store, 'agent:codex', true, 1_000);
  setPause(a.store, 'account:codex/chatgpt', true, 1_000);
  sendOwedPauses(a.store, ['B'], ctxA(), 1);
  const task = { id: 'task-envelope', task: 1, epoch: 0, kind: 'message', text: 'task' };
  const switches = due(a.store.db, 'B'), all = [...switches, task];
  let reads = 0, fail = true, inTransaction = false;
  const transaction = b.store.transaction.bind(b.store);
  b.store.transaction = fn => transaction(() => {
    inTransaction = true;
    try { return fn(); } finally { inTransaction = false; }
  });
  bindPauseSync(b.store, () => {
    reads++;
    assert.equal(inTransaction, false);
    if (fail) throw new Error('config unreadable');
    return { self: 'B', catalog: catalogB() };
  });
  assert.deepEqual(takePauses(b.store, 'A', all), { stored: [], rest: [task] });
  assert.equal(reads, 1);
  assert.deepEqual(paused(b), []);
  fail = false;
  assert.deepEqual(takePauses(b.store, 'A', all), { stored: switches.map(e => e.id), rest: [task] });
  assert.equal(reads, 2);
  assert.deepEqual(paused(b), ['account:codex/chatgpt', 'agent:codex']);
  takePauses(b.store, 'A', [task]);
  assert.equal(reads, 2, 'task-only inbox does not read config');
});
