// Seats made from accounts: what planSeats makes of a friend's accounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig } from '../src/config/index.ts';
import { starterConfig } from '../src/setup/init.ts';
import { planSeats, withPlannedSeats } from '../src/seats/plan.ts';

// A starter config from before the Agent catalog: new ones carry agentCatalogVersion 1 and
// never take the planned-seat path, but configs written by older Heya builds still do.
const friend = (agent: 'claude' | 'codex', accounts: Record<string, unknown> = {}) => {
  const { agentCatalogVersion: _version, agents: _agents, ...raw }: Record<string, unknown> = starterConfig({ agent, home: '/Users/friend' });
  return { ...raw, accounts: { ...(raw.accounts as Record<string, unknown>), ...accounts } } as Record<string, unknown>;
};
const READY = { aiwConfig: '/Users/friend/.heya/runtime/aiw-seats.json', aiwState: '/Users/friend/.heya/runtime/aiw-state', aiwCommand: '/Users/friend/.heya/runtime/bin/aiw' };
const relay = (extra: Record<string, unknown> = {}) => ({ kind: 'api', label: '国产模型', agent: 'claude', baseUrl: 'https://relay.example', apiKeyCommand: ['/bin/cat', '/k'], ...extra });

test('one Claude subscription makes a large and a small seat: dispatch with one account', () => {
  const raw = friend('claude');
  const plan = planSeats(raw)!;
  assert.deepEqual(Object.keys(plan.seats), ['main', 'main-small']);
  assert.equal(plan.main, 'main');
  assert.equal(plan.seats.main!.model, undefined, 'the large seat keeps Claude Code\'s own default');
  assert.equal(plan.seats['main-small']!.model, 'claude-haiku-5-5');
  assert.equal(plan.seats.main!.label, 'Claude 订阅 · 默认模型');
  assert.deepEqual(plan.seatRoles, { write: ['main'], review: ['main-small'], draft: ['main-small', 'main'] });
  const config = parseConfig(withPlannedSeats(raw, READY));
  assert.equal(config.agent!.seat, 'main');
  assert.equal(config.agent!.kind, 'claude');
  assert.equal(config.seats!.main!.account, 'main');
  assert.equal(config.seats!.main!.canMain, true);
  assert.equal(config.aiwConfig, READY.aiwConfig, 'aiw reads the seat table heya keeps for it');
  assert.equal(config.app!.aiwState, READY.aiwState);
  assert.match(config.agent!.instructions!, /`\/Users\/friend\/\.heya\/runtime\/bin\/aiw <座位>/, 'dispatch by its full path: PATH may not have it');
});

test('one seat is nothing to dispatch to: the config stays as it is', () => {
  for (const raw of [friend('codex'), { ...friend('claude'), accounts: { main: relay() }, agent: { ...friend('claude').agent as object, runtime: 'hc' } }]) {
    assert.equal(planSeats(raw), undefined);
    assert.equal(withPlannedSeats(raw, READY), raw);
  }
});

test('nothing changes before dispatch can run here, nor for a config with seats of its own', () => {
  const raw = friend('claude');
  assert.equal(withPlannedSeats(raw, false), raw);
  const owner = { ...raw, seats: { cc: { adapter: 'claude', label: 'cc', private: true, cost: 'paid' } }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/x' } };
  assert.equal(withPlannedSeats(owner, READY), owner);
  const noAccounts = { ...raw, accounts: undefined };
  assert.equal(withPlannedSeats(noAccounts, READY), noAccounts);
});

test('a relay with a small model of its own makes its second seat; the main model moves onto the main seat', () => {
  const base = friend('claude');
  const raw = { ...base, accounts: { main: relay({ smallModel: 'glm-air' }) }, agent: { ...(base.agent as object), model: 'glm-5' } };
  const plan = planSeats(raw)!;
  assert.deepEqual(Object.keys(plan.seats), ['main', 'main-small']);
  assert.equal(plan.seats.main!.model, 'glm-5');
  assert.equal(plan.seats['main-small']!.model, 'glm-air');
  assert.match(String(plan.seats.main!.label), /glm-5/, 'the planned seat is named by its model');
  const config = parseConfig(withPlannedSeats(raw, READY));
  assert.equal(config.agent!.model, undefined);
  assert.equal(config.seats![config.agent!.seat!]!.model, 'glm-5');
});

test('review goes to another maker first; a stopped account keeps its identities outside dispatch order', () => {
  const raw = friend('claude', { gpt: { kind: 'chatgpt', label: 'ChatGPT 订阅', home: '/Users/friend/.heya/codex/gpt' }, off: { kind: 'chatgpt', label: '停了', home: '/Users/friend/.heya/codex/off', disabled: true } });
  const plan = planSeats(raw)!;
  assert.deepEqual(Object.keys(plan.seats), ['main', 'main-small', 'gpt', 'off']);
  assert.deepEqual(plan.seatRoles.review, ['gpt', 'main-small']);
  assert.deepEqual(plan.seatRoles.write, ['main', 'gpt'], 'ties go to the main seat');
  assert.deepEqual(planSeats(raw), plan, 'the same accounts make the same seats');
  parseConfig(withPlannedSeats(raw, READY));
});

test('a small seat never takes the name of an account: the account keeps its seat (codex-sol #490)', () => {
  const raw = friend('claude', { 'main-small': { kind: 'chatgpt', label: 'ChatGPT 订阅', home: '/Users/friend/.heya/codex/x' } });
  const plan = planSeats(raw)!;
  assert.deepEqual(Object.keys(plan.seats), ['main', 'main-small']);
  assert.equal(plan.seats['main-small']!.account, 'main-small');
  assert.equal(plan.seats['main-small']!.adapter, 'codex');
});

test('a long model name still makes a label of at most 40 (codex-sol #490)', () => {
  const base = friend('claude');
  const model = 'vendor-model-with-a-very-long-name-0123456789-abcdef';
  const raw = { ...base, accounts: { main: relay({ smallModel: 'small' }) }, agent: { ...(base.agent as object), model, runtime: 'hc' } };
  const config = parseConfig(withPlannedSeats(raw, READY));
  assert.ok([...config.seats!.main!.label].length <= 40);
  assert.equal(config.seats!.main!.model, model);
});
