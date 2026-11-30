// 「Claude API 直连」 in the Agent catalog. It leads and chats in-process; aiw never gets a row for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { activeSeats, bindActiveConfig } from '../src/agents/compat.ts';
import { buildRuntimeTable, transportName } from '../src/agents/aiw-table.ts';
import { loadCatalog, validateCatalog, validPick } from '../src/agents/catalog.ts';
import { offeredSeats } from '../src/agents/offered.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import { readConfig } from '../src/config/index.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';

const FAKE_KEY = 'sk-ant-example-never-in-config';
const pick = (model: string, effort?: string) => ({ agent: 'claude-api', account: 'direct', model, ...(effort ? { effort } : {}) }) as Pick;

async function fresh(t: Parameters<typeof fixture>[0]) {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const account = await import('../src/setup/account.ts');
  const raw = starterConfig({ agent: 'codex', home: f.home });
  f.store.prepare('DELETE FROM agent_choice').run();
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(f.home, raw);
  return { ...f, account, raw: () => JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8')) };
}

test('a native account joins the catalog as its own agent, with the key reference of the official account it names', async t => {
  const f = await fresh(t), { addAccount, accountCli, removeAccount } = f.account;
  addAccount(f.home, { name: 'official', kind: 'api', agent: 'claude', baseUrl: 'https://api.anthropic.com', smallModel: 'claude-test', key: FAKE_KEY });
  addAccount(f.home, { name: 'relay', kind: 'api', agent: 'claude', baseUrl: 'https://relay.example.invalid', smallModel: 'claude-test', key: FAKE_KEY });
  // A relay's key is not an official key: nothing is added.
  assert.throws(() => addAccount(f.home, { name: 'direct', kind: 'native-api', keyFrom: 'relay' }), { code: 'invalid' });
  assert.throws(() => addAccount(f.home, { name: 'direct', kind: 'native-api', keyFrom: 'missing' }), { code: 'invalid' });
  const lines: string[] = [];
  const io = { out: (line: string) => { lines.push(line); }, err: (line: string) => { lines.push(line); }, stdin: () => '', agent: true, run: () => 0 };
  assert.notEqual(accountCli(f.home, ['add', 'direct', 'native-api'], io as never), 0, 'one way to give the key is required');
  assert.notEqual(accountCli(f.home, ['add', 'direct', 'native-api', '--key-stdin'], io as never), 0, 'an AI never carries the key');
  assert.equal(accountCli(f.home, ['add', 'direct', 'native-api', '--key-from', 'official'], io as never), 0, lines.join('\n'));
  const raw = f.raw();
  assert.deepEqual(raw.accounts.direct, { kind: 'native-api', label: 'Claude API 直连', protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com', apiKeyCommand: raw.accounts.official.apiKeyCommand });
  assert.equal(raw.agents['claude-api'].runner, 'native-api');
  assert.equal(raw.agents['claude-api'].accounts.direct.credential, 'direct');
  assert.deepEqual(raw.agents['claude-api'].accounts.direct.models.map((m: { id: string }) => m.id),
    ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5']);
  for (const text of [JSON.stringify(raw), lines.join('\n')]) assert.equal(text.includes(FAKE_KEY), false);
  // The official account keeps its key file when the native one that shares it goes.
  const keyFiles = () => readdirSync(f.home).filter(name => name.includes('key')).length;
  const before = keyFiles();
  removeAccount(f.home, 'direct');
  assert.equal(f.raw().agents['claude-api'], undefined);
  assert.equal(keyFiles(), before);
  // And the other way round: the file stays while the native account still reads it, and goes with the last of them.
  addAccount(f.home, { name: 'direct', kind: 'native-api', keyFrom: 'official' });
  removeAccount(f.home, 'official');
  assert.equal(keyFiles(), before);
  removeAccount(f.home, 'direct');
  assert.equal(keyFiles(), before - 1);
});

test('it can be the main chat and lead tasks, never a dispatch seat', async t => {
  const f = await fresh(t), { addAccount } = f.account;
  addAccount(f.home, { name: 'direct', kind: 'native-api', key: FAKE_KEY });
  const config = readConfig(f.home), cat = loadCatalog(config)!;
  const opus = pick('claude-opus-5-5');
  assert.equal(validPick(cat, opus, 'main'), null);
  for (const use of ['change', 'check', 'research'] as const) assert.equal(validPick(cat, opus, use), 'cannot-dispatch');
  assert.equal(validPick(cat, pick('claude-opus-5-5', 'high'), 'main'), 'invalid-effort');
  assert.equal(validPick(cat, pick('@default'), 'main'), 'unknown-model');
  const seats = activeSeats(f.store, cat), name = 'claude-api/direct:claude-opus-5-5';
  assert.deepEqual({ adapter: seats[name]!.adapter, account: seats[name]!.account, model: seats[name]!.model, effort: seats[name]!.effort, canMain: seats[name]!.canMain, canLead: seats[name]!.canLead },
    { adapter: 'native-api', account: 'direct', model: 'claude-opus-5-5', effort: undefined, canMain: true, canLead: true });
  for (const mode of ['rw', 'ro', 'text'] as const) assert.equal(seats[transportName(opus, mode)], undefined);
  const offered = offeredSeats(f.store, seats);
  assert.ok(offered.lead.has(name));
  assert.equal([...offered.dispatch].some(row => row === name || seats[row]?.adapter === 'native-api'), false);
  // aiw's table has no row for it, alone or beside other agents.
  const only = { 'claude-api': cat['claude-api'] } as Catalog;
  assert.deepEqual(Object.keys(buildRuntimeTable(only, [], { version: 1, capabilities: ['tool-templates-v1'], tools: {} }, config.accounts).seats), []);

  // Chosen as the main chat: the daemon's config names the native runtime, its account and model.
  bindActiveConfig(f.store, config);
  const page = activePage(f.store, config);
  assert.ok(page.agents.some(agent => agent.id === 'claude-api' && agent.label === 'Heya 直连'));
  const nativeKeys = Object.keys(page.labels).filter(key => key.startsWith('claude-api/'));
  assert.ok(nativeKeys.length > 0 && nativeKeys.every(key => page.labels[key]!.startsWith('Heya 直连 · ')), 'model and source labels use the Agent name');
  assert.throws(() => writeActiveTeam(f.store, config, { rev: page.rev, lanes: { change: { primary: { kind: 'pick', pick: opus } } } }), /改东西.*不能派给任务/);
  writeActiveTeam(f.store, config, { rev: page.rev, main: opus, defaults: [pick('claude-sonnet-5-5')] });
  const next = readConfig(f.home);
  assert.deepEqual({ kind: next.agent!.kind, account: next.agent!.account, model: next.agent!.model, effort: next.agent!.effort },
    { kind: 'native-api', account: 'direct', model: 'claude-opus-5-5', effort: undefined });
  bindActiveConfig(f.store, next);
  assert.equal(next.agent!.seat, name);
  assert.equal(next.seats![name]!.adapter, 'native-api');
});

test('the catalog refuses a native account without a key of its own, with tiers or the tool default model', () => {
  const accounts = { direct: { kind: 'native-api', label: 'Direct', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/bin/cat', '/example/key'] },
    sub: { kind: 'claude', label: 'Sub' } } as never;
  const agent = (account: Record<string, unknown>) => ({ 'claude-api': { label: 'Claude API 直连', runner: 'native-api',
    accounts: { direct: { label: 'Direct', cost: 'metered', private: true, credential: 'direct', models: [{ id: 'claude-opus-5-5', label: 'Opus' }], ...account } } } });
  assert.doesNotThrow(() => validateCatalog(agent({}), accounts));
  for (const bad of [{ credential: undefined }, { credential: 'sub' }, { models: [{ id: '@default', label: 'Default' }] },
    { models: [{ id: 'claude-opus-5-5', label: 'Opus', efforts: ['high'] }] }, { modelSource: 'claude' }, { run: { workspace: true } }])
    assert.throws(() => validateCatalog(agent(bad), accounts), /Invalid config: agents/, JSON.stringify(bad));
});

// codex-sol 评审 #917: the paths below each took the native runtime for a CLI, or let it in where it must not go.
test('a config still on the old seat table refuses the account instead of keeping a key nothing can pick', async t => {
  const f = fixture(t), { addAccount } = await import('../src/setup/account.ts');
  const before = readFileSync(join(f.home, 'config.json'), 'utf8'), files = readdirSync(f.home).length;
  assert.throws(() => addAccount(f.home, { name: 'direct', kind: 'native-api', key: FAKE_KEY }), { code: 'invalid', message: /旧的座位表/ });
  assert.equal(readFileSync(join(f.home, 'config.json'), 'utf8'), before);
  assert.equal(readdirSync(f.home).length, files, 'no key file is left behind');
});

test('an old native main seat moves into the catalog as a native account, with no aiw recipe', async t => {
  const f = fixture(t), { migrate } = await import('../src/agents/legacy.ts');
  const config = structuredClone(f.config);
  config.accounts!.direct = { kind: 'native-api', label: 'Direct', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/bin/cat', '/example/key'] };
  config.seats!['example-direct'] = { adapter: 'native-api', label: 'Direct', model: 'claude-opus-5-5', account: 'direct', private: true, cost: 'paid', canMain: true, canLead: true };
  const report = migrate(f.store, { ...f.inputs, config }, { dryRun: true });
  const agent = report.catalog['claude-api'];
  assert.equal(agent.runner, 'native-api'); assert.equal(agent.label, 'Heya 直连');
  assert.deepEqual(Object.values(agent.accounts).map(a => ({ credential: a.credential, run: a.run, cost: a.cost, models: a.models.map(m => m.id) })),
    [{ credential: 'direct', run: undefined, cost: 'metered', models: ['claude-opus-5-5'] }]);
  assert.doesNotThrow(() => validateCatalog(report.catalog, config.accounts));
});

test('the Agents page marks it lead-only, a one-shot plugin call does not start a CLI by its name, and a task from another computer never falls back to it', async t => {
  const f = await fresh(t), { addAccount } = f.account;
  addAccount(f.home, { name: 'direct', kind: 'native-api', key: FAKE_KEY });
  const config = readConfig(f.home); bindActiveConfig(f.store, config);
  const page = activePage(f.store, config);
  assert.deepEqual(page.agents.map(agent => [agent.id, agent.leadOnly ?? false]), [['codex', false], ['claude-api', true]]);
  writeActiveTeam(f.store, config, { rev: page.rev, main: pick('claude-opus-5-5') });

  const { aiOnce } = await import('../src/agent/once.ts');
  const shell = join(f.home, 'never-run');
  await assert.rejects(aiOnce({ agent: readConfig(f.home).agent, cwd: f.home, prompt: 'offline', timeoutMs: 1000, signal: new AbortController().signal, shell }), /ai-unavailable/);

  // This computer's main is the native runtime; the other computer names a Claude Code Agent that is not here.
  const { Handoff } = await import('../src/computers/handoff.ts'), { buildGuard } = await import('../src/agent/guard.ts'), { due } = await import('../src/computers/outbox.ts');
  const handoff = new Handoff({ store: f.store, heyaHome: f.home, taskDir: () => join(f.home, 'tasks'), now: () => 1000, kinds: ['native-api', 'claude', 'codex'], log: () => {},
    outlet: () => 'app', policy: () => buildGuard({}, [], 60000), poke: () => {}, taskAction: async () => {}, send: async () => [] } as never);
  const start = { id: 'start-1', task: 91, epoch: 0, kind: 'start', kindOf: 'claude', seat: 'claude-code/absent:claude-example', model: null, effort: null, title: 'peer', prompt: 'offline', policy: buildGuard({}, [], 60000) };
  for (let i = 0; i < 5; i++) handoff.inbox('peer-a', { envelopes: [start] } as never);
  assert.deepEqual(f.store.openAgentTasks().filter(task => task.kind === 'native-api'), []);
  // Second review round: an envelope that names no kind defaulted to this computer's main kind, the native one.
  // It now runs as a CLI Agent here (or is refused), never as native, whatever seat it names.
  for (const [n, seat] of [[92, 'claude-api/direct:claude-opus-5-5'], [93, undefined]] as const) {
    const { kindOf: _kind, seat: _seat, ...bare } = start;
    for (let i = 0; i < 5; i++) handoff.inbox('peer-a', { envelopes: [{ ...bare, id: `start-${n}`, task: n, ...(seat ? { seat } : {}) }] } as never);
  }
  assert.deepEqual(f.store.openAgentTasks().filter(task => task.kind === 'native-api'), []);
  for (const task of f.store.openAgentTasks()) assert.notEqual(task.kind, 'native-api');
  const replies = due(f.store.db, 'peer-a').map(reply => `${reply.task}:${reply.kind}`);
  assert.ok(replies.includes('91:refused'), `the origin is told, so it runs the task itself: ${replies}`);
});

test('a catalog saved with the old default name shows the Agent as 「Heya 直连」, a renamed one keeps its name', async () => {
  const { agentLabel } = await import('../src/agents/accounts.ts');
  assert.equal(agentLabel({ runner: 'native-api', label: 'Claude API 直连' }), 'Heya 直连');
  assert.equal(agentLabel({ runner: 'native-api', label: '我的直连' }), '我的直连');
  assert.equal(agentLabel({ runner: 'claude', label: 'Claude API 直连' }), 'Claude API 直连');
});
