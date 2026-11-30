import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, parsePickKey, pickKey, validPick, validateCatalog, validateRun } from '../src/agents/catalog.ts';
import { combineAiw, readAiwInput } from '../src/agents/aiw-input.ts';
import { migrate } from '../src/agents/legacy.ts';
import { fixture, FAKE_SECRET, snapshot } from './agents-fixture.ts';

test('no configured dispatch table means no ambient aiw accounts in the Agent page', t => {
  const f = fixture(t), old = process.env.AIW_CONFIG;
  process.env.AIW_CONFIG = f.config.aiwConfig;
  t.after(() => { if (old === undefined) delete process.env.AIW_CONFIG; else process.env.AIW_CONFIG = old; });
  assert.deepEqual(readAiwInput({}).seats, {});
  assert.ok(Object.keys(readAiwInput({}, { localPath: f.config.aiwConfig }).seats).length > 0);
});
import { parseConfig } from '../src/config/index.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('catalog: optional config, exact schema, credentials and pick round trips', t => {
  const f = fixture(t), report = migrate(f.store, f.inputs, { dryRun: true });
  assert.equal(loadCatalog({}), null);
  const cat = validateCatalog(report.catalog, f.config.accounts);
  assert.equal(Object.keys(cat).length, 7);
  const config = JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8'));
  assert.deepEqual(parseConfig({ ...config, agents: cat }).agents, cat);
  const first = parsePickKey('codex/example-chatgpt:vendor%2Fmodel%3Aname%40v1@low')!;
  assert.equal(first.model, 'vendor/model:name@v1'); assert.equal(pickKey(first), 'codex/example-chatgpt:vendor%2Fmodel%3Aname%40v1@low');
  for (const value of ['bad', 'codex/a:m@invalid', 'codex/a:%ZZ', 'codex/a:%00', '../a:m', 'codex/a:m@', 'codex/a:']) assert.equal(parsePickKey(value), null);
  for (const modify of [
    (c: typeof cat) => { c.codex.runner = 'aiw'; },
    (c: typeof cat) => { c.codex.accounts['example-chatgpt'].credential = 'example-key'; },
    (c: typeof cat) => { c.codex.accounts['example-chatgpt'].models.push(c.codex.accounts['example-chatgpt'].models[0]); },
    (c: typeof cat) => { c.codex.accounts['example-chatgpt'].run = { env: { KEY: FAKE_SECRET } }; },
  ]) { const copy = structuredClone(cat); modify(copy); assert.throws(() => validateCatalog(copy, f.config.accounts), e => e instanceof Error && !e.message.includes(FAKE_SECRET)); }
  assert.equal(JSON.stringify(report).includes(FAKE_SECRET), false);
});

test('aiw merge mirrors recursive dictionary, replacement lists and public-only base expansion', () => {
  const pub = { seats: { base: { model: 'old', argv_ro: ['read'], env: { A: 'a', B: 'b' } } }, roles: { write: ['a', 'b'] } };
  const local = { seats: { extra: { base: 'base', model: 'new', env: { A: 'new' } }, base: { argv_ro: ['replacement'] } }, roles: { write: ['c'] } };
  const before = JSON.stringify([pub, local]), result = combineAiw(pub, local);
  assert.deepEqual(result.seats.extra, { model: 'new', argv_ro: ['read'], env: { A: 'new', B: 'b' } });
  assert.deepEqual(result.seats.base.argv_ro, ['replacement']); assert.deepEqual(JSON.parse(JSON.stringify(result.roles)), { write: ['c'] });
  assert.equal(JSON.stringify([pub, local]), before);
});

test('validPick: read-only evidence, model/effort membership, main runner and disabled credentials', t => {
  const f = fixture(t); delete f.aiw.seats['example-pi-one'].argv_ro;
  const r = migrate(f.store, f.inputs, { dryRun: true });
  const pick = (name: string) => parsePickKey(r.aliases.find(a => a.name === name)!.pickKey)!;
  assert.equal(validPick(r.catalog, pick('example-pi-one'), 'check'), 'no-readonly-runner');
  assert.equal(validPick(r.catalog, pick('example-pi-one'), 'research'), 'no-readonly-runner');
  assert.equal(validPick(r.catalog, pick('example-pi-one'), 'change'), null);
  assert.equal(validPick(r.catalog, pick('example-doubao'), 'research'), null);
  assert.equal(validPick(r.catalog, pick('example-pi-two'), 'main'), 'cannot-main');
  assert.equal(validPick(r.catalog, { ...pick('example-sol'), model: 'missing' }, 'check'), 'unknown-model');
  const p = pick('example-sol'); r.catalog.codex.accounts[p.account].models.find(m => m.id === p.model)!.efforts = ['low'];
  assert.equal(validPick(r.catalog, { ...p, effort: 'ultra' }, 'check'), 'invalid-effort');
  r.catalog.codex.accounts[p.account].models.find(m => m.id === p.model)!.defaultEffort = 'low';
  f.config.accounts!['example-chatgpt'].disabled = true;
  const c = loadCatalog({ agents: r.catalog, accounts: f.config.accounts })!;
  assert.equal(validPick(c, p, 'main'), 'disabled');
  assert.ok(snapshot(f.store));
});

test('aiw-only explicit accounts keep full reference identity, never merge by endpoint or model', t => {
  const f = fixture(t);
  const first = { api: { base_url: 'https://example.invalid', key_command: ['/bin/cat', '/example/one'] } };
  const second = { api: { base_url: 'https://example.invalid', key_command: ['/bin/cat', '/example/two'] } };
  f.aiw.seats['example-extra-one'] = { kind: 'cli', bin: 'claude', model: 'claude-example', account: first, argv_ro: ['example-ro'] };
  f.aiw.seats['example-extra-two'] = { ...f.aiw.seats['example-extra-one'], account: second };
  const r = migrate(f.store, f.inputs, { dryRun: true });
  const p = ['example-extra-one', 'example-extra-two'].map(n => parsePickKey(r.aliases.find(a => a.name === n)!.pickKey)!);
  assert.notEqual(p[0].account, p[1].account);
  assert.deepEqual(r.catalog['claude-code'].accounts[p[0].account].run!.account, first);
  assert.deepEqual(r.catalog['claude-code'].accounts[p[1].account].run!.account, second);
  validateCatalog(r.catalog, f.config.accounts);
});

// aiw writes a key_command under the home folder as ~/…, and expands it itself.
test('catalog: an aiw account key command may start with ~/', () => {
  const api = (key_command: string[]) => ({ account: { api: { base_url: 'https://api.example.com', key_command } } });
  assert.doesNotThrow(() => validateRun(api(['~/.local/bin/key-helper', 'read'])));
  assert.doesNotThrow(() => validateRun(api(['/usr/bin/security', 'find-generic-password'])));
  assert.throws(() => validateRun(api(['key-helper'])), /apiKeyCommand/);
});

test('effective aiw table expands declared tools before permission checks', t => {
  const f = fixture(t), path = join(f.home, 'tools.json');
  writeFileSync(path, JSON.stringify({ version: 1, tools: { example: { kind: 'cli', argv_ro: ['read'], argv_rw: ['write'] } } }));
  writeFileSync(f.config.aiwConfig!, JSON.stringify({ seats: { generated: { template: 'example', model: 'model', force_mode: 'ro' } } }));
  const table = readAiwInput(f.config);
  assert.deepEqual(table.seats.generated.argv_ro, ['read']);
  assert.equal(table.seats.generated.force_mode, 'ro');
  writeFileSync(path, JSON.stringify({ version: 1, tools: {} }));
  assert.throws(() => readAiwInput(f.config), /template/);
});

test('account template overrides do not inherit another accounts readonly capability', t => {
  const f = fixture(t);
  const cat = { tool: { label: 'Tool', runner: 'aiw' as const, template: 'reading', accounts: {
    reader: { label: 'Reader', cost: 'free' as const, private: false, models: [{ id: 'model', label: 'Model' }] },
    writer: { label: 'Writer', cost: 'free' as const, private: false, run: { template: 'writing' }, models: [{ id: 'model', label: 'Model' }] },
  } } };
  writeFileSync(f.config.aiwConfig!, JSON.stringify({ seats: { reading: { kind: 'cli', argv_ro: ['read'] }, writing: { kind: 'cli' } } }));
  const loaded = loadCatalog({ agents: cat, aiwConfig: f.config.aiwConfig })!;
  assert.equal(validPick(loaded, parsePickKey('tool/reader:model')!, 'check'), null);
  assert.equal(validPick(loaded, parsePickKey('tool/writer:model')!, 'check'), 'no-readonly-runner');
});

test('migration keeps different execution restrictions on a shared credential separate', t => {
  const f = fixture(t);
  f.aiw.seats['example-sol'].local_only = true;
  const r = migrate(f.store, f.inputs, { dryRun: true });
  const main = parsePickKey(r.aliases.find(a => a.name === 'example-codex' && a.use === 'main')!.pickKey)!;
  const restricted = parsePickKey(r.aliases.find(a => a.name === 'example-sol')!.pickKey)!;
  assert.notEqual(main.account, restricted.account);
  assert.equal(r.catalog.codex.accounts[restricted.account].run?.local_only, true);
  assert.equal(r.catalog.codex.accounts[main.account].run?.local_only, undefined);
  assert.equal(r.catalog.codex.accounts[main.account].credential, r.catalog.codex.accounts[restricted.account].credential);
});

// a local model on this computer (port only) or on another through a tunnel (host and its port too); nothing in between.
test('catalog: a local model endpoint is this computer\'s port, or another\'s through a tunnel', () => {
  const cat = (endpoint: unknown) => ({ 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { lq: { label: '本机', cost: 'free', private: true, endpoint,
    models: [{ id: 'q', label: 'Q', maker: 'qwen', allowDefaultEffort: true }], run: { template: 'claude-code' } } } } });
  for (const ok of [{ localPort: 11434 }, { sshHost: 'mac-b', remotePort: 11434, localPort: 11435 }])
    assert.deepEqual(validateCatalog(cat(ok), undefined)['claude-code']!.accounts.lq!.endpoint, ok);
  for (const bad of [{ remotePort: 11434, localPort: 11435 }, { sshHost: 'mac-b', localPort: 11435 }, { localPort: 0 }, { sshHost: '', remotePort: 1, localPort: 2 }])
    assert.throws(() => validateCatalog(cat(bad), undefined), Error, JSON.stringify(bad));
});
