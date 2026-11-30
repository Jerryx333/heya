import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppChannel, APP_ROUTE_NAMES } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import { appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { legacySeatModels } from '../src/agents/migration-tables.ts';
import { agentsCli, previewStore } from '../src/agents/cli.ts';
import { cutoverAgents } from '../src/agents/cutover.ts';
import { fixture, snapshot, FAKE_SECRET } from './agents-fixture.ts';
import { catalogFixture } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';

// One account backed by a named credential (the /api/accounts name), one with none.
const pairingCatalog: Catalog = { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
  main: { label: 'Main', credential: 'my-claude', cost: 'subscription', private: true, models: [{ id: 'claude-opus-5-5', label: 'Opus' }] },
  plain: { label: 'Plain', cost: 'subscription', private: true, models: [{ id: 'claude-opus-5-5', label: 'Opus' }] },
} } };
const pairingMain: Pick = { agent: 'claude-code', account: 'main', model: 'claude-opus-5-5' } as unknown as Pick;
const pairingAccounts = {
  'my-claude': { kind: 'claude' as const, label: 'My Claude' },
  key: { kind: 'api' as const, agent: 'claude' as const, label: 'Key', baseUrl: 'https://example.invalid', apiKeyCommand: ['/bin/cat', '/example/private-key-file'] },
};

test('GET /app/agents is registered, signed, reads the active catalog and writes nothing', async t => {
  const f = fixture(t), now = 1000000;
  const app = new AppChannel({ store: f.store, config: { port: 0 }, toolkitHome: f.home, now: () => now, log() {} });
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('example'), now + 1000, now);
  f.store.claimAppPairing(appCodeHash('example'), { id: device, name: 'example', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  // Device heartbeat writes are independent of this route; suppress their cadence.
  (app as unknown as { touched: Map<string, number> }).touched.set(device, now);
  const before = snapshot(f.store), file = readFileSync(f.inputs.configPath, 'utf8');
  assert.ok(APP_ROUTE_NAMES.includes('GET /app/agents'));
  let result: { status: number; body: any } | undefined;
  const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
  const call = async (method: string) => {
    const path = '/app/agents';
    await internals.handle({ method, pathname: path, path, query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1', body: Buffer.alloc(0),
      headers: signedHeaders(key, method, path, { device, timestamp: now, body: '' }) }, response, new AbortController().signal);
  };
  // Before the cutover the daemon does not serve the active catalog; the route refuses and writes nothing.
  await call('GET'); assert.equal(result!.status, 503);
  assert.equal(snapshot(f.store), before); assert.equal(readFileSync(f.inputs.configPath, 'utf8'), file);
  // A single-tool pre-cutover install is enough for the route contract.
  f.config.seats = { custom: { adapter: 'codex', label: 'Custom', model: 'model', private: true, cost: 'paid', canMain: true, canLead: true } };
  f.config.agent!.seat = 'custom';
  f.config.seatRoles = { write: ['custom'], review: [], draft: [] };
  f.aiw.seats = { custom: { kind: 'cli', adapter: 'codex', bin: '/example/custom', model: 'model', argv_rw: ['write'], argv_ro: ['read'] } };
  writeFileSync(f.inputs.configPath, JSON.stringify(f.config));
  writeFileSync(f.config.aiwConfig!, JSON.stringify(f.aiw));
  cutoverAgents(f.store, f.inputs, { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  const migrated = snapshot(f.store), cut = readFileSync(f.inputs.configPath, 'utf8');
  await call('GET'); assert.equal(result!.status, 200);
  assert.equal(result!.body.agents.length, 1); assert.equal(result!.body.team.main.model, 'model');
  assert.ok(result!.body.agents.every((a: any) => a.installed === null && a.signedIn === null));
  assert.ok(!JSON.stringify(result!.body).includes(FAKE_SECRET));
  assert.equal(snapshot(f.store), migrated); assert.equal(readFileSync(f.inputs.configPath, 'utf8'), cut);
  await call('POST'); assert.equal(result!.status, 404); assert.equal(snapshot(f.store), migrated);
  await app.stop();
});

test('GET /app/agents pairs an account with its credential and never with the credential contents', async t => {
  const f = catalogFixture(t, { catalog: pairingCatalog, accounts: pairingAccounts, main: pairingMain, aliases: { main: pairingMain } });
  const now = 1000000;
  const app = new AppChannel({ store: f.store, config: { port: 0 }, toolkitHome: f.home, now: () => now, log() {} });
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('pairing'), now + 1000, now);
  f.store.claimAppPairing(appCodeHash('pairing'), { id: device, name: 'pairing', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  let result: { status: number; body: any } | undefined;
  const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
  const path = '/app/agents';
  await internals.handle({ method: 'GET', pathname: path, path, query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1', body: Buffer.alloc(0),
    headers: signedHeaders(key, 'GET', path, { device, timestamp: now, body: '' }) }, response, new AbortController().signal);
  assert.equal(result!.status, 200);
  const accounts = result!.body.agents[0].accounts as { id: string; credential?: string }[];
  assert.equal(accounts.find(a => a.id === 'main')?.credential, 'my-claude');
  assert.equal('credential' in accounts.find(a => a.id === 'plain')!, false, 'an account with no credential carries no field');
  // The field is the account name, not its key: no account secret or key command leaks here.
  const text = JSON.stringify(result!.body);
  assert.ok(!text.includes('/example/private-key-file') && !text.includes('apiKeyCommand'));
  assert.equal('credential' in result!.body.agents[0].accounts[0], true);
  await app.stop();
});

// on 11-18 the page answered 500 for a quarter hour and the log said only cause=Error.
// The catalog refresh it runs on the side now fails alone; the page is served from the catalog as it is.
test('GET /app/agents still lists the agents when the catalog model refresh fails, and logs only the step', async t => {
  const catalog: Catalog = { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    main: { label: 'Main', cost: 'subscription', private: true, modelSource: 'claude', models: [{ id: 'claude-opus-5-5', label: 'Opus' }] },
  } } };
  const main = { agent: 'claude-code', account: 'main', model: 'claude-opus-5-5' } as unknown as Pick;
  const f = catalogFixture(t, { catalog, main, aliases: { main } });
  // The live Claude list adds Sonnet, Fable and Haiku, so the refresh rewrites the runtime table,
  // which needs the tool templates: gone, it throws (with a path that must not reach the log).
  rmSync(join(f.heyaHome, 'agent-tools.json'));
  const now = 1000000, logs: string[] = [];
  const app = new AppChannel({ store: f.store, config: { port: 0 }, toolkitHome: f.heyaHome, now: () => now, log: line => logs.push(line) });
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('refresh'), now + 1000, now);
  f.store.claimAppPairing(appCodeHash('refresh'), { id: device, name: 'refresh', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  const file = readFileSync(join(f.heyaHome, 'config.json'), 'utf8');
  let result: { status: number; body: any } | undefined;
  const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
  const path = '/app/agents';
  await internals.handle({ method: 'GET', pathname: path, path, query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1', body: Buffer.alloc(0),
    headers: signedHeaders(key, 'GET', path, { device, timestamp: now, body: '' }) }, response, new AbortController().signal);
  assert.equal(result!.status, 200);
  assert.deepEqual(result!.body.agents[0].accounts[0].models.map((m: { id: string }) => m.id), ['claude-opus-5-5']);
  assert.equal(readFileSync(join(f.heyaHome, 'config.json'), 'utf8'), file, 'the failed refresh wrote nothing');
  assert.ok(logs.some(line => /^app agents: model refresh failed cause=Error at src\/agents\/runtime\.ts:\d+$/.test(line)), logs.join('\n'));
  assert.ok(!logs.join('\n').includes('agent-tools') && !logs.join('\n').includes(f.heyaHome));
  await app.stop();
});

test('CLI dry-run supports JSON/local overrides and leaves HEYA_HOME byte-for-byte unchanged', t => {
  const f = fixture(t), before = snapshot(f.store), file = readFileSync(f.inputs.configPath, 'utf8');
  const output: string[] = [];
  assert.equal(agentsCli(f.home, ['migrate', '--dry-run', '--json'], s => output.push(s)), 0);
  const report = JSON.parse(output[0]); assert.equal(Object.keys(report.catalog).length, 7);
  assert.ok(report.unresolved.includes('example-missing')); assert.ok(!output[0].includes(FAKE_SECRET));
  assert.equal(snapshot(f.store), before); assert.equal(readFileSync(f.inputs.configPath, 'utf8'), file);
  const local = join(f.home, 'override.json'); writeFileSync(local, JSON.stringify({ seats: { ...f.aiw.seats, 'example-codex': { ...f.aiw.seats['example-codex'], model: 'gpt-example-cli' } } }));
  agentsCli(f.home, ['migrate', '--dry-run', '--aiw-local', local], s => output.push(s));
  assert.match(output[1], /改后分工/); assert.match(output[1], /gpt-example-cli/); assert.match(output[1], /备用/); assert.match(output[1], /unresolved/); assert.match(output[1], /differences/);
  assert.throws(() => agentsCli(f.home, ['migrate'], () => {}), /Usage/);
  const copied = previewStore(join(f.home, 'heya.db')); t.after(() => copied.close());
  assert.deepEqual(legacySeatModels(copied), legacySeatModels(f.store));
  assert.equal(snapshot(f.store), before);
});
