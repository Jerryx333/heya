import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { cutoverAgents } from '../src/agents/cutover.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';
import { readConfig } from '../src/config/index.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';

test('historical tasks preserve explicit models and never inherit an unrelated main account', t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  const task = (seat: string | null, kind = 'codex') => f.store.createAgentTask({ title: 'Old', cwd: f.home, kind, seat, model: 'historic-model', effort: 'high', outlet: 'example' }, () => 'example');
  const explicit = task('custom'), unnamed = task(null), mismatch = task('custom', 'claude');
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const config = readConfig(f.home), kept = f.store.agentTask(explicit.id)!;
  assert.ok(kept.lead?.endsWith(':historic-model@high'));
  assert.ok(Object.values(config.agents!).some(a => Object.values(a.accounts).some(a => a.models.some(m => m.id === 'historic-model'))));
  assert.equal(f.store.agentTask(unnamed.id)!.lead, null);
  assert.equal(f.store.agentTask(unnamed.id)!.seat, null);
  assert.equal(f.store.agentTask(mismatch.id)!.lead, null);
});

for (const stop of ['db-done', 'files-done', 'config-done']) test(`cutover resumes after ${stop} and drops legacy storage only when done`, t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  const before = readFileSync(f.inputs.configPath, 'utf8');
  const tools: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: {} };
  assert.throws(() => cutoverAgents(f.store, f.inputs, tools, stage => { if (stage === stop) throw new Error('interrupted'); }), /interrupted/);
  cutoverAgents(f.store, f.inputs, tools);
  const result = JSON.parse(readFileSync(f.inputs.configPath, 'utf8'));
  assert.equal(result.seats, undefined); assert.equal(result.agentCatalogVersion, 1);
  const active = readConfig(f.home);
  assert.equal(active.agent?.kind, 'codex'); assert.equal(active.agent?.model, 'model');
  assert.equal(active.seats, undefined);
  const page = activePage(f.store, active);
  assert.equal(page.rev, '0');
  const updated = writeActiveTeam(f.store, active, { rev: page.rev, lanes: { change: { primary: { kind: 'pick', pick: page.team.main }, backups: [] } } });
  assert.equal(updated.rev, '1');
  assert.throws(() => writeActiveTeam(f.store, active, { rev: page.rev, main: page.team.main }), /Conflict/);
  assert.equal(readFileSync(join(f.home, 'backup/config.pre-agents.json'), 'utf8'), before);
  assert.equal(f.store.prepare("SELECT 1 FROM sqlite_master WHERE name='seat_roles'").get(), undefined);
  const final = readFileSync(f.inputs.configPath, 'utf8');
  cutoverAgents(f.store, f.inputs, tools);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), final);
});

test('active task creation and changes pin the complete identity; legacy tables stay frozen', t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const task = f.store.createAgentTask({ title: 'Pinned', cwd: f.home, kind: 'codex', seat: 'custom', model: 'model', effort: null, outlet: 'example' }, () => 'example');
  assert.ok(task.lead?.endsWith(':model'));
  assert.equal(task.seat, task.lead);
  assert.throws(() => f.store.setAgentTaskOptions(task.id, { seat: 'custom', kind: 'codex', model: 'other', effort: 'high' }), /task-agent/);
  assert.ok(f.store.agentTask(task.id)!.lead?.endsWith(':model'));
  assert.equal(f.store.openAgentTasks()[0].seat, f.store.agentTask(task.id)!.lead);
  const active = readConfig(f.home), before = activePage(f.store, active);
  for (const lanes of [{ change: { extra: true } }, { check: { primary: { kind: 'self', pick: before.team.main } } }, { research: { backups: 'bad' } }]) {
    assert.throws(() => writeActiveTeam(f.store, active, { rev: before.rev, lanes }), /invalid/);
    assert.equal(activePage(f.store, active).rev, before.rev);
  }
});

test('active runtime refresh reflects pauses and keeps task and lane identities independent', async t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const { initializeTeam, changePause } = await import('../src/team/service.ts');
  const { currentRoster } = await import('../src/team/context.ts');
  const { bindActiveConfig } = await import('../src/agents/compat.ts');
  const config = readConfig(f.home); bindActiveConfig(f.store, config); initializeTeam(f.store, config, 1);
  const key = config.agent!.seat!;
  changePause(f.store, currentRoster(f.store), { seat: key }, true, 2);
  const table = JSON.parse(readFileSync(config.aiwConfig!, 'utf8'));
  assert.ok(Object.values(table.seats).filter((row: any) => row.agent_pick === key).every((row: any) => row.disabled));
  changePause(f.store, currentRoster(f.store), { seat: key }, false, 3);
  assert.equal(currentRoster(f.store).models.find(m => m.seat === key)?.paused, false);
  assert.equal(f.store.prepare("SELECT 1 FROM sqlite_master WHERE name='seat_roles'").get(), undefined);
  f.store.replaceSeatRoles({ write: ['custom'], review: [], draft: [] });
  const { transportName } = await import('../src/agents/aiw-table.ts');
  assert.deepEqual(f.store.seatRoles(), { write: [transportName(activePage(f.store, config).team.main, 'rw')], review: [], draft: [] });
  assert.equal(f.store.prepare("SELECT 1 FROM sqlite_master WHERE name='seat_roles'").get(), undefined);
  const { pickTeam } = await import('../src/team/pick.ts');
  const { defaultPolicy } = await import('../src/team/policy.ts');
  const policy = defaultPolicy();
  policy.rules.push({ id: 1, revision: 1, kind: 'code', lane: 'write', seats: [key], origin: 'typed', uses: 0, lastUsedAt: null, updatedAt: 1 });
  const picked = pickTeam({ kind: 'code', policy, roster: currentRoster(f.store), dispatchOff: false });
  assert.equal(picked.allow.write, transportName(activePage(f.store, config).team.main, 'rw'));
  const visible = currentRoster(f.store).models.filter(m => !m.compatibilityOnly);
  assert.equal(visible.length, 1);
});

test('deleted historical task names remain readable after activation', t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: 'Old', cwd: f.home, kind: 'codex', seat: 'gone-seat', model: 'old', effort: null, outlet: 'example' }, () => 'example');
  f.store.prepare("INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  assert.equal(f.store.agentTask(task.id)!.seat, 'gone-seat');
  assert.equal(f.store.openAgentTasks().length, 1);
});

test('native task kind without a seat keeps its local login', t => {
  const f = fixture(t);
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  f.store.prepare("INSERT INTO agent_choice VALUES('main','claude-code/main:claude-example@medium',0)").run();
  const task = f.store.createAgentTask({ title: 'Other', cwd: f.home, kind: 'codex', model: 'gpt-example', effort: null, outlet: 'example' }, () => 'example');
  assert.equal(task.seat, null); assert.equal(task.lead, null); assert.equal(task.kind, 'codex');
});

test('review-only task permission does not authorize writable transport of the same pick', async t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const { initializeTeam } = await import('../src/team/service.ts');
  const { bindActiveConfig } = await import('../src/agents/compat.ts');
  const { dispatchAdmission } = await import('../src/agent/hook-dispatch.ts');
  const { transportName } = await import('../src/agents/aiw-table.ts');
  const config = readConfig(f.home); bindActiveConfig(f.store, config); initializeTeam(f.store, config, 1);
  const page = activePage(f.store, config), key = config.agent!.seat!;
  const task = f.store.createAgentTask({ title: 'Review', cwd: f.home, kind: 'codex', seat: key, model: 'model', effort: null, outlet: 'example', allow: JSON.stringify({ review: key, write: null, draft: null }) }, () => 'example');
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: f.home, agentName: 'example', tokenHash: 'a'.repeat(64) }, 1);
  const name = transportName(page.team.main, 'rw');
  const result = dispatchAdmission({ store: f.store, seats: config.seats, aiwConfig: config.aiwConfig } as any, session,
    `aiw ${name} /example 30 /example/brief.md --no-fallback`, [name], undefined, task, undefined);
  assert.ok('reason' in result);
  assert.match(result.reason, /权限超过/);
  const flow = dispatchAdmission({ store: f.store, seats: config.seats, aiwConfig: config.aiwConfig } as any, session,
    'aiw flow run /example/flow.json', [name], { seats: [name], texts: [], invocations: [{ seat: name, text: false, fallback: false }] },
    { ...task, allow: JSON.stringify({ draft: key }) }, undefined);
  assert.ok('reason' in flow); assert.match(flow.reason, /权限超过/);
  // A writable primary cannot borrow this review-only permission for a backup.
  const read = transportName(page.team.main, 'ro');
  f.store.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify({ write: 'custom', review: key }), task.id);
  const updatedTask = f.store.agentTask(task.id)!;
  // Separate primary identity, same executable recipe; keep this test offline.
  const { buildRuntimeTable, writeRuntimeTable } = await import('../src/agents/aiw-table.ts');
  const cat = structuredClone(config.agents!);
  cat[page.team.main.agent].accounts[page.team.main.account].models.push({ id: 'another', label: 'Another' });
  const p = { ...page.team.main, model: 'another' }, first = transportName(p, 'rw');
  const tools = JSON.parse(readFileSync(join(f.home, 'agent-tools.json'), 'utf8'));
  writeRuntimeTable(config.aiwConfig!, buildRuntimeTable(cat, [], tools, config.accounts));
  config.agents = cat; bindActiveConfig(f.store, config); initializeTeam(f.store, config, 2);
  updatedTask.allow = JSON.stringify({ write: first, review: read });
  const backup = dispatchAdmission({ store: f.store, seats: config.seats, aiwConfig: config.aiwConfig } as any, session,
    `aiw ${first} /example 30 /example/brief.md --chain ${first},${name}`, [first], undefined, updatedTask, undefined);
  assert.ok('reason' in backup, 'backup must obey the review grant too');
  const owner = f.store.createAgentTask({ title: 'Owner', cwd: f.home, kind: 'codex', seat: key, model: 'model', effort: null,
    outlet: 'example', ownerText: 'do it', allow: JSON.stringify({ review: key }) }, () => 'example');
  const ownerSession = f.store.createAgentSession({ logical: `task:${owner.id}`, kind: 'codex', cwd: f.home, agentName: 'owner', tokenHash: 'b'.repeat(64) }, 2);
  const ownerResult = dispatchAdmission({ store: f.store, seats: config.seats, aiwConfig: config.aiwConfig } as any, ownerSession,
    `aiw ${first} /example 30 /example/brief.md --no-fallback`, [first], undefined, owner, undefined);
  assert.ok('chains' in ownerResult, JSON.stringify(ownerResult));

});

test('restoring only the old config cannot silently mix with a committed catalog database', t => {
  const f = fixture(t);
  const before = readFileSync(f.inputs.configPath, 'utf8');
  f.store.prepare("INSERT INTO migration_state VALUES('agent-catalog-cutover-v1','done')").run();
  assert.throws(() => cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} }), /cutover-config-database-mismatch/);
  assert.equal(readFileSync(f.inputs.configPath, 'utf8'), before);
});

test('an interrupted database backup cannot be silently accepted for cutover', t => {
  const f = fixture(t);
  const home = join(f.home, 'backup');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'heya.pre-agents.db'), 'partial');
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  assert.throws(() => cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} }), /cutover-database-backup-invalid/);
  assert.equal(f.store.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1'").get(), undefined);
});

import { DatabaseSync } from 'node:sqlite';
test('each fresh cutover preserves the latest database even after an earlier backup', t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  mkdirSync(join(f.home, 'backup'));
  f.store.backup(join(f.home, 'backup/heya.pre-agents.db'));
  const task = f.store.createAgentTask({ title: 'After old backup', kind: 'codex', seat: 'custom', model: 'model', effort: null, cwd: f.home, outlet: 'test' }, () => 'test');
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const db = new DatabaseSync(join(f.home, 'backup/heya.pre-agents.db'), { readOnly: true });
  try { assert.ok(db.prepare('SELECT id FROM agent_tasks WHERE id=?').get(task.id)); } finally { db.close(); }
});
