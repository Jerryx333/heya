// a moved task names the origin's Agent (its catalog, its account ids). A host whose
// catalog has no such Agent starts it on its own main instead of refusing it back home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { Handoff, policyField } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { due } from '../src/computers/outbox.ts';

function hostWithApiMain(t: { after: (fn: () => void) => void }, defaults: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-peer-agent-'));
  const raw = starterConfig({ agent: 'claude', home }, undefined, home) as Record<string, any>;
  raw.accounts = { ...raw.accounts, api: { kind: 'api', agent: 'claude', label: 'Claude 官方 API', baseUrl: 'https://api.example.com', apiKeyCommand: ['/usr/bin/true'] } };
  raw.agents['claude-code'].accounts.sub = { label: 'Claude 订阅', credential: 'main', cost: 'subscription', private: false,
    models: [{ id: 'opus', label: 'opus', efforts: ['medium'] }, { id: 'sonnet', label: 'sonnet', efforts: ['low'] }] };
  raw.agents['claude-code'].accounts.api = { label: 'Claude 官方 API', credential: 'api', cost: 'metered', private: false,
    models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }] };
  writeFileSync(join(home, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(home, raw);
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  store.prepare("UPDATE agent_choice SET value='claude-code/api:claude-opus-5-5' WHERE key='main'").run();
  for (const [key, value] of Object.entries(defaults)) store.prepare('INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES (?,?,0)').run(key, value);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const logs: string[] = [];
  const host = new Handoff({ now: () => 1_000, kinds: ['claude', 'codex'], log: line => logs.push(line), outlet: () => 'app', policy: () => buildGuard({}, [], 60_000),
    store, heyaHome: home, taskDir: () => join(home, 'tasks'), poke: () => {}, taskAction: async () => {}, send: async () => [] });
  return { logs, host, store };
}

// removes same-account/model/effort/main fallback. These are refusals even on a subscription main.
for (const [seat, model, effort] of [
  ['codex/unknown:gpt-origin-only@high', 'gpt-origin-only', 'high'],
  ['claude-code/sub:claude-fable-5-2', 'claude-fable-5-2', 'high'],
  ['claude-code/sub:sonnet@high', 'sonnet', 'high'],
  ['claude-code/missing:claude-opus-5-5', 'claude-opus-5-5', null],
  ['claude-code/local-qwen:qwen-local', 'qwen-local', null],
] as const) test(`旧 start 找不到精确座位就拒收：${seat}`, t => {
  const { host, store } = hostWithApiMain(t, { 'default:claude-code/sub': 'opus@medium' });
  const envelope = { id: 'e1', task: 7, epoch: 0, kind: 'start', title: '搬来的', kindOf: 'claude', seat, model, effort, prompt: '开始',
    ...policyField(() => buildGuard({}, [], 60_000)) };
  assert.equal(host.inbox('A', { envelopes: [envelope] }).status, 200);
  assert.deepEqual(store.openAgentTasks(), []);
  assert.deepEqual(due(store.db, 'A').map(e => [e.kind, e.reason]), [['refused', 'model-missing']]);
});
test('旧 start 仍能使用确实存在的座位，不改型号和强度', t => {
  const { host, store } = hostWithApiMain(t);
  host.inbox('A', { envelopes: [{ id: 'e1', task: 7, epoch: 0, kind: 'start', title: '搬来的', kindOf: 'claude',
    seat: 'claude-code/sub:sonnet@low', model: 'sonnet', effort: 'low', prompt: '开始', ...policyField(() => buildGuard({}, [], 60_000)) }] });
  const task = store.openAgentTasks()[0]!;
  assert.equal(task.seat, 'claude-code/sub:sonnet@low'); assert.equal(task.via, 'peer');
  assert.equal(due(store.db, 'A')[0]!.kind, 'started');
});
test('本地模型走 start-exact，缺少该型号时立即拒收', t => {
  const { host, store } = hostWithApiMain(t);
  host.inbox('A', { envelopes: [{ id: 'e1', task: 7, epoch: 0, kind: 'start-exact', title: '本地模型',
    selection: { model: { ns: 'local', id: 'qwen-local' }, effort: null }, prompt: '开始', ...policyField(() => buildGuard({}, [], 60_000)) }] });
  assert.deepEqual(store.openAgentTasks(), []);
  assert.deepEqual(due(store.db, 'A').map(e => [e.kind, e.reason]), [['refused', 'model-missing']]);
});
