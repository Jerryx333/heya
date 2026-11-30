// /app/ais accounts: Settings → AI → 供应商 lists 号s. A catalog the size of 老板's Mac:
// one Claude login named by three entries, one ChatGPT credential named twice beside entries on the same
// ~/.codex, another Codex home, keys inline and in the credential table, a free tool; each model a seat
// per effort, opus beside Opus 5.5. The keys are fake and must not come out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeRoster } from '../src/agents/roster.ts';
import { withRosterQuota } from '../src/team/roster.ts';
import { providerAccounts } from '../src/agents/provider-accounts.ts';
import { Store } from '../src/store/index.ts';

const FAKE = 'sk-test-FAKE-KEY-never-shown-0001';
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const claude = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', maker: 'anthropic', efforts }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', maker: 'anthropic', efforts },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', maker: 'anthropic', efforts }, { id: 'claude-haiku-5-5', label: 'Haiku 5.5', maker: 'anthropic', efforts }];
const opus = { id: 'opus', label: 'opus', allowDefaultEffort: true, efforts };
const gpt = ['GPT-6-Astra', 'GPT-6.1-Sol', 'GPT-6-Sol', 'GPT-6-Luna'].map(label => ({ id: label.toLowerCase(), label, maker: 'openai', efforts: [...efforts, 'ultra'] }));

function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-provider-accounts-')), store = new Store(join(home, 'heya.db'));
  const work = join(home, 'codex-work'); mkdirSync(work); writeFileSync(join(work, 'auth.json'), JSON.stringify({ tokens: { account_id: 'fixture-work' } }));
  const codexHome = process.env.CODEX_HOME; process.env.CODEX_HOME = join(home, 'codex-own'); // no auth.json: signed out
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (codexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = codexHome; });
  const accounts = {
    claude: { kind: 'claude', label: 'Claude 订阅' },
    chatgpt: { kind: 'chatgpt', label: 'ChatGPT 订阅' },
    work: { kind: 'chatgpt', label: '公司 ChatGPT', home: work },
    'anthropic-api': { kind: 'api', agent: 'claude', label: 'Claude 官方 API', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/bin/echo', FAKE, 'a'] },
    deepseek: { kind: 'api', agent: 'claude', label: 'DeepSeek 官方', baseUrl: 'https://api.deepseek.com/anthropic', apiKeyCommand: ['/bin/echo', FAKE, 'd'] },
  };
  const agents = {
    'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
      claude: { label: 'Claude', cost: 'subscription', private: false, models: [opus, ...claude] },
      'claude-api': { label: 'Claude · Opus 5.5', cost: 'credits', private: true, models: claude,
        run: { account: { api: { base_url: 'https://api.anthropic.com', key_command: ['/bin/echo', FAKE, 'inline'] } } } },
      'anthropic-api': { label: 'Claude 官方 API', credential: 'anthropic-api', cost: 'metered', private: true, models: claude },
      'claude-93cd71a3': { label: 'Claude 订阅', credential: 'claude', cost: 'subscription', private: true, models: [claude[2], claude[0], claude[1], claude[3]] },
      'claude-30c3d2e8': { label: 'Claude · Opus', cost: 'subscription', private: false, models: [opus] },
      'deepseek-b85b6506': { label: 'DeepSeek 官方', credential: 'deepseek', cost: 'metered', private: true,
        models: [{ id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', maker: 'deepseek', efforts: ['low', 'high'] }] },
    } },
    codex: { label: 'Codex', runner: 'codex', accounts: {
      chatgpt: { label: 'ChatGPT 订阅', credential: 'chatgpt', cost: 'subscription', private: true, models: gpt },
      'chatgpt-bb0d6e1f': { label: 'Codex · astra', cost: 'subscription', private: false, models: [{ id: 'gpt-6-astra', label: 'gpt-6-astra', maker: 'openai', efforts: ['medium'] }] },
      'chatgpt-e9bffd83': { label: 'ChatGPT 订阅', credential: 'chatgpt', cost: 'subscription', private: true, models: [gpt[1], gpt[0], gpt[2], gpt[3]] },
      'chatgpt-73ab64cd': { label: 'Codex · sol 本机对照', cost: 'subscription', private: false, models: [{ id: 'gpt-6.1-sol', label: 'gpt-6.1-sol', maker: 'openai', efforts: ['low'] }] },
      work: { label: '公司 ChatGPT', credential: 'work', cost: 'subscription', private: true, models: [gpt[2]] },
    } },
    pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: {
      xhz: { label: '小浣熊', cost: 'free', private: false, models: [{ id: 'SenseNova-6.8-Flash', label: 'SenseNova-6.8-Flash' }] },
    } },
  };
  const roster = withRosterQuota(activeRoster(store, { accounts, agents } as never), [
    { name: 'claude', at: 1, windows: [{ window: 'week', used: 8, resetsAt: 2_000_000_000_000 }] },
    { name: 'codex', at: 2, windows: [{ window: 'week', used: 100, resetsAt: 2_000_000_000_000 }] }]);
  return { roster, list: providerAccounts(agents as never, accounts as never, roster, () => 'idle') };
}

test('one item a 号: subscriptions use verified accounts and stable names; API credentials keep their labels', t => {
  const { list } = fixture(t);
  assert.deepEqual(list.map(a => [a.label, a.billing, a.entries]), [
    ['Claude 订阅', 'subscription', ['claude-code/claude-93cd71a3', 'claude-code/claude', 'claude-code/claude-30c3d2e8']],
    ['Claude', 'metered', ['claude-code/claude-api']], // 「Claude · Opus 5.5」: its model is on its line, not in its name
    ['Claude 官方 API', 'metered', ['claude-code/anthropic-api']],
    ['DeepSeek 官方', 'metered', ['claude-code/deepseek-b85b6506']],
    ['ChatGPT 订阅', 'subscription', ['codex/chatgpt', 'codex/chatgpt-e9bffd83', 'codex/chatgpt-bb0d6e1f', 'codex/chatgpt-73ab64cd']],
    ['ChatGPT 订阅', 'subscription', ['codex/work']],
    ['小浣熊', 'free', ['pi/xhz']],
  ]);
  assert.equal(list[0]!.id, 'claude-code/claude-93cd71a3', 'details open the entry that names it');
  assert.deepEqual(list[0]!.agents, [{ id: 'claude-code', label: 'Claude Code' }]);
  assert.equal(list[0]!.credential, 'claude');
  assert.equal(list.filter(a => a.label === 'ChatGPT 订阅').length, 2, 'the known ChatGPT account is separate from the family fallback');
  assert.ok(!JSON.stringify(list).includes(FAKE), 'no key comes out');
});

test('each model once: opus is Opus 5.5, efforts and entries fold into one', t => {
  const { list } = fixture(t);
  for (const account of list) assert.equal(new Set(account.models.map(m => m.id)).size, account.models.length, account.label);
  assert.deepEqual(list[0]!.models.map(m => m.label), ['Fable 5.2', 'Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5']);
  assert.deepEqual(list[4]!.models.map(m => m.label), ['GPT-6-Astra', 'GPT-6.1-Sol', 'GPT-6-Sol', 'GPT-6-Luna']);
});

test('quota only where it is surely the 号’s: Claude’s own login; never Codex’s relay cache; signed in by the auth file', t => {
  const { list } = fixture(t);
  assert.equal(list[0]!.quota?.[0]?.used, 8);
  assert.deepEqual(list.slice(1).map(a => a.quota), list.slice(1).map(() => undefined));
  assert.equal(list[4]!.signedIn, false);
  assert.equal(list[5]!.signedIn, true);
  assert.equal(list[0]!.signedIn, null, 'Claude keeps its sign-in in the keychain: heya cannot tell');
});
