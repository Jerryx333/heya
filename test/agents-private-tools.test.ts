import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateTools, mergeTools } from '../src/agents/private-tools.ts';
import { fixture } from './agents-fixture.ts';
import { migrate } from '../src/agents/legacy.ts';
import { buildRuntimeTable } from '../src/agents/aiw-table.ts';
import { assertRuntimeCompatibility } from '../src/agents/runtime-compat.ts';

test('private templates preserve custom commands and separate distinct recipes', () => {
  const base = { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['write'], argv_ro: ['read'], model: 'm' };
  const input = { seats: { first: base, second: { ...base, bin: '/example/custom' }, same: { ...base, model: 'other' }, retired: { kind: 'agent_use', provider: 'retired', disabled: true } } };
  const result = privateTools(input);
  assert.notEqual(result.aiw.seats.first.template, result.aiw.seats.second.template);
  assert.equal(result.aiw.seats.first.template, result.aiw.seats.same.template);
  assert.equal(result.templates.tools[String(result.aiw.seats.second.template)].bin, '/example/custom');
  assert.equal(result.retired.retired.disabled, true);
  assert.equal(result.aiw.seats.retired, undefined);
  assert.equal('template' in base, false);
  assert.throws(() => mergeTools(result.templates, result.templates), /collision/);
});

test('private template extraction refuses inline environment values without exposing them', () => {
  const secret = 'example-sensitive-value';
  assert.throws(() => privateTools({ seats: { one: { kind: 'agent_use', env: { TOKEN: secret } } } }), e => e instanceof Error && !e.message.includes(secret));
  const result = privateTools({ seats: { one: { kind: 'agent_use', provider: 'example', model: 'm', env: { TOKEN: '${EXAMPLE_TOKEN}' } } } });
  assert.equal(JSON.stringify(result.templates).includes('EXAMPLE_TOKEN'), false);
  assert.deepEqual(result.aiw.seats.one.env, { TOKEN: '${EXAMPLE_TOKEN}' });
});

test('custom execution survives migration and readonly templates never become writable', t => {
  const f = fixture(t);
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  const before = { seats: { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['read'], argv_ro: ['read'], ro_only: true } } };
  const prepared = privateTools(before), report = migrate(f.store, { config: f.config, aiw: prepared.aiw }, { dryRun: true });
  const table = buildRuntimeTable(report.catalog, report.aliases, prepared.templates, f.config.accounts);
  assertRuntimeCompatibility(before, table);
  assert.ok(Object.values(table.seats).every(row => row.force_mode !== 'rw'));
  assert.equal(table.seats.custom.bin, '/example/custom');
});

test('standard execution uses installed templates while customized recipes stay private', () => {
  const recipe = { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: ['write'], argv_ro: ['read'] };
  const shipped = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: { codex: recipe } };
  const result = privateTools({ seats: { standard: { ...recipe, model: 'm' }, custom: { ...recipe, bin: '/custom/tool', model: 'm' } } }, shipped);
  assert.equal(result.aiw.seats.standard.template, 'codex');
  assert.match(String(result.aiw.seats.custom.template), /^private-/);
  assert.equal(Object.keys(result.templates.tools).length, 1);
});
