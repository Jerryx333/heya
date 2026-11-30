import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admit, modeOf, planRun, stricter, type TaskFacts } from '../src/agents/mode.ts';
import { migrate } from '../src/agents/legacy.ts';
import { resolveName } from '../src/agents/aliases.ts';
import { catalogCapabilities, pickKey, parsePickKey } from '../src/agents/catalog.ts';
import type { Mode, RunSpec } from '../src/agents/types.ts';
import { Conflict, defaultTeam, readTeam, writeDefault, writeLane, writeMain } from '../src/agents/team.ts';
import { fixture, snapshot } from './agents-fixture.ts';

test('modeOf/stricter/planRun never relax use or legacy ceilings', t => {
  const f = fixture(t), r = migrate(f.store, f.inputs, { dryRun: false });
  const modes: Mode[] = ['rw', 'ro', 'text'];
  for (const use of ['main', 'change', 'check', 'research'] as const) {
    assert.equal(modeOf(use), use === 'check' ? 'ro' : use === 'research' ? 'text' : 'rw');
    for (const ceiling of modes) {
      assert.equal(stricter(modeOf(use), ceiling), modes[Math.max(modes.indexOf(modeOf(use)), modes.indexOf(ceiling))]);
      const p = resolveName(f.store, 'example-sol', use)!;
      const run = planRun(r.catalog, f.store, p.pick, use, stricter(p.ceiling!, ceiling));
      assert.ok(modes.indexOf(run.mode) >= modes.indexOf(modeOf(use))); assert.ok(modes.indexOf(run.mode) >= 1);
      assert.equal(run.transport, 'example-sol');
    }
  }
  const cat = structuredClone(r.catalog), p = resolveName(f.store, 'example-pi-one', 'change')!.pick;
  assert.throws(() => planRun(cat, f.store, p, 'change', 'ro'), /no-readonly/);
});

test('admit rejects pause scopes, cross-vendor/unknown and lock mismatch; account privacy no longer refuses', t => {
  const f = fixture(t), r = migrate(f.store, f.inputs, { dryRun: true });
  const pick = parsePickKey(r.aliases.find(a => a.name === 'example-sol')!.pickKey)!;
  const run: RunSpec = { pick, mode: 'ro', use: 'check', transport: 'example-sol' };
  const facts: TaskFacts = { crossVendor: true, writerMakers: ['anthropic'], lockedMakers: ['openai'], pauses: new Set() };
  assert.equal(admit(r.catalog, run, facts), null);
  for (const key of [`agent:${pick.agent}`, `account:${pick.agent}/${pick.account}`, `model:${pickKey(pick)}`, `model:${pickKey({ ...pick, effort: undefined })}`]) assert.equal(admit(r.catalog, run, { ...facts, pauses: new Set([key]) }), 'paused');
  assert.equal(admit(r.catalog, run, { ...facts, pauses: new Set(['agent:unrelated']) }), null);
  // an account marked private without trust, and one marked private:false, both take private work.
  assert.equal(admit(r.catalog, run, facts), null);
  r.catalog.codex.accounts[pick.account].private = false;
  assert.equal(admit(r.catalog, run, facts), null);
  r.catalog.codex.accounts[pick.account].private = true;
  for (const writerMakers of [['openai'], [null], []]) assert.equal(admit(r.catalog, run, { ...facts, writerMakers }), 'same-or-unknown-maker');
  assert.equal(admit(r.catalog, run, { ...facts, crossVendor: false, writerMakers: ['openai'] }), null);
  assert.equal(admit(r.catalog, run, { ...facts, lockedMakers: ['anthropic'] }), 'locked');
  assert.equal(admit(r.catalog, run, { ...facts, lockedMakers: [] }), 'locked');
  delete r.catalog.codex.accounts[pick.account].models.find(m => m.id === pick.model)!.maker;
  assert.equal(admit(r.catalog, run, facts), null, 'a known model name still provides a maker');
  const unknown = { ...pick, model: 'unknown-model' };
  r.catalog.codex.accounts[pick.account].models.push({ id: unknown.model, label: 'Unknown' });
  catalogCapabilities(r.catalog, { readonly: new Set([pickKey(unknown)]) });
  assert.equal(admit(r.catalog, { ...run, pick: unknown }, facts), 'same-or-unknown-maker');
  assert.equal(admit(r.catalog, { ...run, pick: unknown }, { ...facts, crossVendor: false }), 'locked');
});

test('team defaults, partial writes and shared revision conflict preserve atomic state', t => {
  const f = fixture(t), r = migrate(f.store, f.inputs, { dryRun: false });
  const cat = r.catalog, team = readTeam(f.store, cat), old = snapshot(f.store);
  assert.throws(() => writeLane(f.store, cat, 'check', { primary: { kind: 'self' } }, 99), Conflict);
  assert.equal(snapshot(f.store), old);
  const next = writeLane(f.store, cat, 'check', { primary: { kind: 'self' } }, team.rev);
  assert.equal(next.rev, 1); assert.deepEqual(next.hand.check.backups, team.hand.check.backups);
  assert.throws(() => writeMain(f.store, cat, team.main, team.rev), Conflict);
  assert.equal(writeMain(f.store, cat, team.main, next.rev).rev, 2);
  const p = team.main; writeDefault(f.store, cat, p.agent, p.account, p.model, p.effort);
  assert.equal(readTeam(f.store, cat).rev, 3);
  assert.equal(f.store.db.prepare('SELECT value FROM agent_choice WHERE key=?').get(`default:${p.agent}/${p.account}`)!.value, `${p.model}@${p.effort}`);
  const d = defaultTeam({ codex: cat.codex }); assert.equal(d.main.agent, 'codex');
  assert.ok(Object.values(d.hand).every(l => l.primary.kind === 'self' && l.backups.length === 0));
});

test('a reloaded migration retains readonly evidence, and an omitted ceiling stays restricted', t => {
  const f = fixture(t); migrate(f.store, f.inputs, { dryRun: false });
  const r = migrate(f.store, f.inputs, { dryRun: false });
  const p = resolveName(f.store, 'example-sol', 'change')!;
  assert.equal(planRun(r.catalog, f.store, p.pick, 'change').mode, 'ro');
  const app = resolveName(f.store, 'example-doubao', 'research')!;
  assert.equal(planRun(r.catalog, f.store, app.pick, 'research').mode, 'text');
});

test('reloading a completed migration retains disabled account admission', t => {
  const f = fixture(t); f.config.accounts!['example-key'].disabled = true;
  const first = migrate(f.store, f.inputs, { dryRun: false });
  const p = resolveName(f.store, 'example-key', 'main')!.pick;
  assert.throws(() => planRun(first.catalog, f.store, p, 'main'), /disabled/);
  const again = migrate(f.store, f.inputs, { dryRun: false });
  assert.throws(() => planRun(again.catalog, f.store, p, 'main'), /disabled/);
});
