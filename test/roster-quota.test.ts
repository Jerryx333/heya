// /app/ais quota with the agent catalog.
// The caches read Claude Code's and Codex's own login on this Mac; with the catalog every source's vendor
// is its runner, so the old rule (one account of that vendor, or the one marked own) matched none.
// Accounts on that one login are one sign-in and share it; another home or an API key gets none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRoster, withRosterQuota } from '../src/team/roster.ts';
import { activeRoster } from '../src/agents/roster.ts';
import { Store } from '../src/store/index.ts';

const week = (used: number) => [{ window: 'week' as const, used, resetsAt: 2_000_000_000_000 }];
const quota = [{ name: 'claude' as const, at: 1, windows: week(8) }, { name: 'codex' as const, at: 2, windows: week(30) }];

function store(t: { after(fn: () => void): void }): Store {
  const home = mkdtempSync(join(tmpdir(), 'heya-roster-quota-')), s = new Store(join(home, 'heya.db'));
  t.after(() => { s.close(); rmSync(home, { recursive: true, force: true }); });
  return s;
}

test('catalog: the quota goes to the accounts on the tool’s own login, not to another login or a key', t => {
  const opus = [{ id: 'opus', label: 'opus', efforts: ['low', 'high'] }, { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'high'] }];
  const gpt = [{ id: 'gpt-6-sol', label: 'GPT-6-Sol', efforts: ['low', 'medium'] }];
  const roster = withRosterQuota(activeRoster(store(t), { accounts: {
    claude: { kind: 'claude', label: 'Claude 订阅' },
    chatgpt: { kind: 'chatgpt', label: 'ChatGPT 订阅' },
    work: { kind: 'chatgpt', label: '公司 ChatGPT', home: '/tmp/heya-test-other-codex' },
    relay: { kind: 'api', agent: 'claude', label: '中转', baseUrl: 'https://example.test/anthropic', apiKeyCommand: ['/bin/echo', 'x'] },
  }, agents: {
    'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
      claude: { label: 'Claude', cost: 'subscription', private: false, models: opus },
      named: { label: 'Claude 订阅', credential: 'claude', cost: 'subscription', private: true, models: opus },
      elsewhere: { label: '另一个登录', cost: 'subscription', private: false, models: opus, run: { env: { CLAUDE_CONFIG_DIR: '/tmp/heya-test-other-claude' } } },
      key: { label: '中转', credential: 'relay', cost: 'metered', private: true, models: opus },
    } },
    codex: { label: 'Codex', runner: 'codex', accounts: {
      chatgpt: { label: 'ChatGPT 订阅', credential: 'chatgpt', cost: 'subscription', private: true, models: gpt },
      work: { label: '公司 ChatGPT', credential: 'work', cost: 'subscription', private: true, models: gpt },
    } },
  } } as never), quota);
  const used = new Map(roster.sources.map(source => [source.id, source.quota?.[0]?.used]));
  assert.equal(used.get('claude-code/claude'), 8);
  assert.equal(used.get('claude-code/named'), 8, 'the named account is the same ~/.claude login');
  assert.equal(used.get('claude-code/elsewhere'), undefined, 'another CLAUDE_CONFIG_DIR is another account');
  assert.equal(used.get('claude-code/key'), undefined);
  // Codex's cache is a relay's busiest upstream: no account's.
  assert.equal(used.get('codex/chatgpt'), undefined);
  assert.equal(used.get('codex/work'), undefined);
  assert.equal(roster.sources.find(source => source.id === 'codex/chatgpt')?.quotaAt, undefined);
});

test('before the catalog: one account of the vendor gets it; two, neither ; Codex’s relay cache, no account', t => {
  const s = store(t);
  const codex = withRosterQuota(buildRoster(s, { accounts: { gpt: { kind: 'chatgpt', label: 'ChatGPT 订阅' } } } as never), quota);
  assert.equal(codex.sources.find(source => source.id === 'account:gpt')?.quota, undefined);
  const one = withRosterQuota(buildRoster(s, { accounts: { sub: { kind: 'claude', label: 'Claude 订阅' } } } as never), quota);
  assert.equal(one.sources.find(source => source.id === 'account:sub')?.quota?.[0]?.used, 8);
  const two = withRosterQuota(buildRoster(s, { accounts: { a: { kind: 'claude', label: '甲' }, b: { kind: 'claude', label: '乙', home: '/tmp/x' } } } as never), quota);
  assert.deepEqual(two.sources.map(source => source.quota), [undefined, undefined]);
});
