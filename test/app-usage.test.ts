// The Usage page's back end: Claude's 5-hour and per-model weekly windows, each
// ChatGPT sign-in's limits from heya's own Codex sessions, magpie's balances, GET /app/usage.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { Quota, claudeUsage } from '../src/channels/app/quota.ts';
import { BalanceCache, balanceCache, chatgptAccounts, usageJson, BALANCE_STALE_MS } from '../src/channels/app/usage-routes.ts';
import { codexLimits, codexWindowName } from '../src/agent/codex-limits.ts';
import { ingestSpool } from '../src/agent/ingest.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { codexHome } from '../src/config/accounts.ts';
import { codexQuotas, saveCodexQuota } from '../src/store/codex-quota.ts';
import { ApiProviders } from '../src/providers/service.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { MemoryKeychain } from '../src/providers/keychain.ts';

const NOW = Date.parse('2026-11-21T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const H = 3_600_000, D = 86_400_000;

function temp(t: TestContext, prefix = 'heya-usage-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function write(path: string, value: unknown, at: number) {
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  utimesSync(path, at / 1000, at / 1000);
}

test('usage: Claude shows the windows ccstatusline has, a null or missing one is left out', t => {
  const dir = temp(t), cache = join(dir, 'usage.json');
  write(cache, { sessionUsage: 16, sessionResetAt: iso(NOW + H), weeklyUsage: 40.4, weeklyResetAt: iso(NOW + D),
    weeklyOpusUsage: null, weeklyOpusResetAt: null, fableUsage: 7, fableResetAt: iso(NOW + 2 * D), tokenHash: 'usage-fake-token' }, NOW - 60_000);
  const read = claudeUsage(cache, undefined, NOW)!;
  assert.equal(read.at, NOW - 60_000);
  assert.deepEqual(read.windows, [
    { window: '5h', used: 16, resetsAt: NOW + H, model: null },
    { window: 'week', used: 40, resetsAt: NOW + D, model: null },
    { window: 'week', used: 7, resetsAt: NOW + 2 * D, model: 'Fable' }]);
  assert.doesNotMatch(JSON.stringify(read), /usage-fake-token/);
  // No session window (a plan without one): no 5-hour row, nothing guessed; Opus and Sonnet when there.
  write(cache, { weeklyUsage: 10, weeklyResetAt: iso(NOW + D), weeklyOpusUsage: 30, weeklyOpusResetAt: iso(NOW + D),
    weeklySonnetUsage: 5, weeklySonnetResetAt: iso(NOW + D) }, NOW - 60_000);
  assert.deepEqual(claudeUsage(cache, undefined, NOW)!.windows.map(found => [found.window, found.model]), [['week', null], ['week', 'Opus'], ['week', 'Sonnet']]);
  // ccstatusline's 0 with no reset time on a plan without the 5-hour limit (老板 #1294): no 5-hour row.
  write(cache, { sessionUsage: 0, weeklyUsage: 31, weeklyResetAt: iso(NOW + D), weeklyOpusUsage: 0 }, NOW - 60_000);
  assert.deepEqual(claudeUsage(cache, undefined, NOW)!.windows.map(found => [found.window, found.model]), [['week', null], ['week', 'Opus']]);
  // A passed reset reads 0 with no reset time; nothing at all is no row.
  write(cache, { sessionUsage: 90, sessionResetAt: iso(NOW - 1000) }, NOW - 60_000);
  assert.deepEqual(claudeUsage(cache, undefined, NOW)!.windows, [{ window: '5h', used: 0, resetsAt: null, model: null }]);
  write(cache, { tokenHash: 'x' }, NOW - 60_000);
  assert.equal(claudeUsage(cache, undefined, NOW), undefined);
  assert.equal(claudeUsage(undefined, undefined, NOW), undefined);
});

test('usage: of the two Claude sources the newer gives a window both have; the row is as old as the oldest used', t => {
  const dir = temp(t), cache = join(dir, 'usage.json'), limits = join(dir, 'claude-rate-limits.json');
  write(cache, { sessionUsage: 16, sessionResetAt: iso(NOW + H), weeklyUsage: 40, weeklyResetAt: iso(NOW + D), weeklyOpusUsage: 30, weeklyOpusResetAt: iso(NOW + D) }, NOW - H);
  write(limits, { week: { used: 44, resetsAt: (NOW + D) / 1000 }, fiveHour: { used: 20, resetsAt: (NOW + H) / 1000 } }, NOW - 60_000);
  assert.deepEqual(claudeUsage(cache, limits, NOW), { at: NOW - H, cacheAt: NOW - H, windows: [
    { window: '5h', used: 20, resetsAt: NOW + H, model: null }, { window: 'week', used: 44, resetsAt: NOW + D, model: null },
    { window: 'week', used: 30, resetsAt: NOW + D, model: 'Opus' }] });
  // The old heya-statusline file (the week alone) still reads.
  write(limits, { used: 50, resetsAt: (NOW + D) / 1000 }, NOW - 60_000);
  assert.deepEqual(claudeUsage(undefined, limits, NOW)!.windows, [{ window: 'week', used: 50, resetsAt: NOW + D, model: null }]);
  // Limits older than the cache: every window from the cache, so its time.
  write(limits, { week: { used: 44, resetsAt: (NOW + D) / 1000 }, fiveHour: null }, NOW - 2 * H);
  const read = claudeUsage(cache, limits, NOW)!;
  assert.equal(read.at, NOW - H);
  assert.equal(read.windows.find(found => found.window === 'week' && !found.model)!.used, 40);
});

test('usage: ccstatusline is refreshed by its own cache\'s age, even while heya\'s limits file is fresh', t => {
  const dir = temp(t), cache = join(dir, 'usage.json'), limits = join(dir, 'claude-rate-limits.json'), runs: string[][] = [];
  const quota = new Quota({ claude: { file: cache, refresh: ['/bin/claude-refresh'] } }, argv => runs.push(argv), limits);
  write(cache, { weeklyUsage: 40, weeklyResetAt: iso(NOW + D), weeklyOpusUsage: 30, weeklyOpusResetAt: iso(NOW + D) }, NOW - H);
  write(limits, { week: { used: 44, resetsAt: (NOW + D) / 1000 }, fiveHour: { used: 20, resetsAt: (NOW + H) / 1000 } }, NOW - 30_000);
  assert.ok(quota.claudeUsage(NOW)!.windows.some(found => found.model === 'Opus'));
  assert.deepEqual(runs, [['/bin/claude-refresh']], 'the per-model shares come from ccstatusline alone');
  // A fresh ccstatusline cache is left alone, whatever the limits file says.
  write(cache, { weeklyUsage: 40, weeklyResetAt: iso(NOW + D) }, NOW - 60_000);
  quota.claudeUsage(NOW + 60_000);
  assert.equal(runs.length, 1);
});

// A Codex rollout as codex 0.170 writes it: token_count events with rate_limits.
const limitsEvent = (at: number, limits: unknown) => JSON.stringify({ timestamp: iso(at), type: 'event_msg',
  payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 1200 } }, rate_limits: limits } });
const defaultBucket = (five: number, week: number, plan: string | null = 'plus') => ({ limit_id: 'codex', limit_name: null,
  primary: { used_percent: five, window_minutes: 300, resets_at: (NOW + 2 * H) / 1000 },
  secondary: { used_percent: week, window_minutes: 10080, resets_at: (NOW + 3 * D) / 1000 }, credits: null, plan_type: plan, rate_limit_reached_type: null });
function rollout(home: string, lines: string[], name = 'rollout-2026-11-21T10-00-00-fake.jsonl') {
  const dir = join(home, 'sessions', '2026', '11', '21');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), lines.join('\n') + '\n');
  return join(dir, name);
}

test('usage: a Codex rollout gives its sign-in 5h and week from the last default-bucket reading', t => {
  const dir = temp(t), home = join(dir, 'codex-a');
  const path = rollout(home, [
    JSON.stringify({ timestamp: iso(NOW - 5 * 60_000), type: 'session_meta', payload: { id: 'x' } }),
    limitsEvent(NOW - 4 * 60_000, defaultBucket(10, 20)),
    limitsEvent(NOW - 3 * 60_000, defaultBucket(12.6, 21)),
    // Another bucket (a limit of some models of its own) is skipped, as is one with no window.
    limitsEvent(NOW - 2 * 60_000, { ...defaultBucket(90, 90), limit_id: 'codex_other', limit_name: 'GPT-6.1-Sol' }),
    limitsEvent(NOW - 60_000, { limit_id: 'codex', primary: null, secondary: null, plan_type: null }),
  ]);
  assert.deepEqual(codexLimits(path, NOW), { home: codexHome(home), at: NOW - 3 * 60_000, plan: 'Plus', windows: [
    { window: '5h', used: 13, resetsAt: NOW + 2 * H }, { window: 'week', used: 21, resetsAt: NOW + 3 * D }] });
  // No rate_limits at all, a rollout not under a sign-in's sessions, an unknown window length: nothing.
  assert.equal(codexLimits(rollout(home, [JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: null } })], 'rollout-b.jsonl'), NOW), undefined);
  writeFileSync(join(dir, 'loose.jsonl'), limitsEvent(NOW, defaultBucket(1, 2)) + '\n');
  assert.equal(codexLimits(join(dir, 'loose.jsonl'), NOW), undefined);
  const odd = { ...defaultBucket(1, 2), primary: { used_percent: 5, window_minutes: 60, resets_at: NOW / 1000 } };
  assert.deepEqual(codexLimits(rollout(home, [limitsEvent(NOW, odd)], 'rollout-c.jsonl'), NOW)!.windows.map(found => found.window), ['week']);
  assert.deepEqual([299, 330, 331, 10080, 9072, 11088, 1440, 'x'].map(codexWindowName), ['5h', '5h', undefined, 'week', 'week', 'week', undefined, undefined]);
});

test('usage: a Codex session heya runs stores its sign-in\'s limits on Stop; two sign-ins each their own', t => {
  const dir = temp(t), store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  const stop = (n: number, codex: string, five: number, transcript?: string) => {
    const token = `usage-fake-token-${n}`;
    const session = store.createAgentSession({ logical: `task:${n}`, kind: 'codex', agentName: `heya-${n}`, cwd: dir, tokenHash: hashAgentToken(token) }, NOW - H);
    store.updateAgentSessionIds(session.id, { sessionId: `session-${n}` });
    store.setAgentSessionStatus(session.id, 'active', NOW - H);
    const spool = join(dir, 'agent', 'spool');
    mkdirSync(spool, { recursive: true });
    writeFileSync(join(spool, `stop-${n}.json`), JSON.stringify({ v: 1, event: 'Stop', token, receivedAt: NOW,
      payload: { session_id: `session-${n}`, turn_id: `turn-${n}`, last_assistant_message: '好的',
        transcript_path: transcript ?? rollout(join(dir, codex), [limitsEvent(NOW - 60_000, defaultBucket(five, 30))], `rollout-${n}.jsonl`) } }));
    ingestSpool(dir, store, { now: () => NOW, log: () => {}, defaultDestination: () => 'app:test' });
  };
  stop(1, 'codex-a', 10);
  stop(2, 'codex-b', 70);
  // A rollout without limits changes nothing; nor does a broken one.
  stop(3, 'codex-a', 0, rollout(join(dir, 'codex-a'), ['{"type":"event_msg","payload":{"type":"token_count"'], 'rollout-3.jsonl'));
  const rows = new Map(codexQuotas(store.db).map(row => [row.home, row.windows.find(found => found.window === '5h')!.used]));
  assert.deepEqual(rows, new Map([[codexHome(join(dir, 'codex-a')), 10], [codexHome(join(dir, 'codex-b')), 70]]));
});

test('usage: balances are read in the background, one read at a time, failures say unreadable with no text', async t => {
  let now = NOW, calls = 0, fail = false, release!: () => void;
  const source = { balances: async () => {
    calls++;
    await new Promise<void>(resolve => { release = resolve; });
    if (fail) throw new Error('magpie quota failed: sk-usage-fake-key HTTP 502');
    return [{ provider: 'deepseek', label: 'DeepSeek', balance: '¥12.34' }, { provider: 'bad', label: 'Bad', balance: '', error: 'HTTP 502', at: iso(NOW - H) }];
  } };
  const cache = new BalanceCache(source, () => now);
  assert.deepEqual(cache.read(), []);
  assert.deepEqual(cache.read(), []);
  assert.equal(calls, 1, 'one read at a time');
  assert.equal(cache.reading(), true);
  release(); await cache.settled();
  assert.equal(cache.reading(), false);
  assert.deepEqual(cache.read(), [
    { provider: 'deepseek', label: 'DeepSeek', balance: '¥12.34', error: null, at: NOW },
    { provider: 'bad', label: 'Bad', balance: null, error: 'unreadable', at: NOW - H }]);
  now += BALANCE_STALE_MS - 1;
  cache.read();
  assert.equal(calls, 1, 'fresh enough');
  now += 1; fail = true;
  cache.read(); release(); await cache.settled();
  assert.equal(calls, 2);
  const rows = cache.read();
  assert.deepEqual(rows.map(row => [row.provider, row.balance, row.error]), [['deepseek', null, 'unreadable'], ['bad', null, 'unreadable']]);
  assert.doesNotMatch(JSON.stringify(rows), /sk-usage|502|failed/);
  // Without a magpie there is nothing, and nothing to start.
  const none = new BalanceCache(undefined, () => now);
  assert.deepEqual(none.read(), []);
  assert.equal(none.reading(), false);
});

test('usage: a ChatGPT sign-in named by run.env.CODEX_HOME under ~ is found as run.account.codex_home is', () => {
  const agents = { codex: { runner: 'codex', accounts: {
    alt: { cost: 'subscription', label: '备用号', run: { env: { CODEX_HOME: '~/usage-fake-codex-env' } } },
    other: { cost: 'subscription', label: '另一个', run: { account: { codex_home: '~/usage-fake-codex-run' } } } } } };
  const homes = chatgptAccounts({ agents } as never);
  assert.deepEqual(homes.get(codexHome(join(homedir(), 'usage-fake-codex-env'))), { account: 'alt', label: '备用号' });
  assert.deepEqual(homes.get(codexHome(join(homedir(), 'usage-fake-codex-run'))), { account: 'other', label: '另一个' });
});

function channel(t: TestContext, options: { config?: unknown; providers?: ApiProviders; limits?: string } = {}) {
  const home = temp(t, 'heya-usage-home-'), store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  if (options.config) writeFileSync(join(home, 'config.json'), JSON.stringify(options.config));
  const app = new AppChannel({ store, config: { port: 0 }, toolkitHome: home, now: () => NOW, log: () => {},
    ...(options.providers ? { providers: options.providers } : {}), ...(options.limits ? { claudeLimits: options.limits } : {}) });
  t.after(() => app.stop());
  const key = deviceKey(), device = 'u'.repeat(22);
  store.createAppPairing(appCodeHash('code'), NOW + 1000, NOW);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'test', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, NOW);
  store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => NOW, startedAt: 0 });
  const get = async (signed = true) => {
    let result!: { status: number; body: unknown };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method: 'GET', pathname: '/app/usage', path: '/app/usage', query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1', body: Buffer.alloc(0),
      headers: signed ? signedHeaders(key, 'GET', '/app/usage', { device, timestamp: NOW, body: '' }) : {} }, response, new AbortController().signal);
    return result;
  };
  return { app, store, home, get };
}

test('GET /app/usage: signed only; with nothing read both lists are empty', async t => {
  const f = channel(t);
  assert.equal((await f.get(false)).status, 401);
  assert.deepEqual(await f.get(), { status: 200, body: { accounts: [], balances: [], balancesReading: false } }, 'no magpie: nothing to read');
});

test('GET /app/usage: Claude, two ChatGPT sign-ins by their names, and magpie\'s balances with nothing private', async t => {
  const dir = temp(t);
  const work = join(dir, 'codex-work'), spare = join(dir, 'codex-spare'), unknown = join(dir, 'codex-unknown');
  const config = { model: { provider: 'faux', responses: ['hello'] },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
    agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app: { port: 8790 },
    accounts: { me: { kind: 'claude', label: 'Claude 订阅' }, work: { kind: 'chatgpt', label: '工作号', home: work },
      spare: { kind: 'chatgpt', label: 'ChatGPT 订阅 2', home: spare } } };
  const limits = join(dir, 'claude-rate-limits.json');
  write(limits, { week: { used: 44, resetsAt: (NOW + D) / 1000 }, fiveHour: { used: 20, resetsAt: (NOW + H) / 1000 } }, NOW - 60_000);
  const keys = new MemoryKeychain();
  await keys.write('deepseek', 'sk-usage-generated-fake');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ providers: {
    deepseek: { name: 'DeepSeek', keyMasked: '***', endpoints: { chat: 'https://api.deepseek.com' } },
    openrouter: { name: 'OpenRouter', keyMasked: '***', endpoints: { responses: 'https://openrouter.ai/api/v1' } },
    badrelay: { name: 'Bad relay', keyMasked: '***', endpoints: { chat: 'https://api.moonshot.cn/v1' } },
  } }));
  const providers = new ApiProviders({ heyaHome: dir, keychain: keys, changed: () => {}, fetch: async () => Response.json({ balance_infos: [{ currency: 'CNY', total_balance: '12.34' }] }) });
  const f = channel(t, { config, providers, limits });
  saveCodexQuota(f.store.db, { home: codexHome(work), at: NOW - 5 * 60_000, plan: 'Plus', windows: [{ window: '5h', used: 13, resetsAt: NOW + 2 * H }, { window: 'week', used: 21, resetsAt: NOW + 3 * D }] });
  saveCodexQuota(f.store.db, { home: codexHome(spare), at: NOW - 10 * 60_000, plan: null, windows: [{ window: 'week', used: 80, resetsAt: NOW - 1000 }] });
  // An older reading never replaces a newer one; a sign-in no account names is not shown.
  saveCodexQuota(f.store.db, { home: codexHome(spare), at: NOW - 20 * 60_000, plan: null, windows: [{ window: 'week', used: 1, resetsAt: null }] });
  saveCodexQuota(f.store.db, { home: codexHome(unknown), at: NOW, plan: null, windows: [{ window: 'week', used: 5, resetsAt: null }] });
  const first = await f.get();
  assert.equal(first.status, 200);
  assert.deepEqual((first.body as { balances: unknown[] }).balances, [], 'the first read is under way');
  assert.equal((first.body as { balancesReading: boolean }).balancesReading, true, 'and says so');
  await balanceCache(f.app).settled();
  const { status, body } = await f.get();
  assert.equal(status, 200);
  assert.deepEqual(body, {
    accounts: [
      { account: 'me', kind: 'claude', label: 'Claude 订阅', plan: null, at: NOW - 60_000, windows: [
        { window: '5h', used: 20, resetsAt: NOW + H, model: null }, { window: 'week', used: 44, resetsAt: NOW + D, model: null }] },
      { account: 'work', kind: 'chatgpt', label: 'ChatGPT 订阅 · 工作号', plan: 'Plus', at: NOW - 5 * 60_000, windows: [
        { window: '5h', used: 13, resetsAt: NOW + 2 * H, model: null }, { window: 'week', used: 21, resetsAt: NOW + 3 * D, model: null }] },
      { account: 'spare', kind: 'chatgpt', label: 'ChatGPT 订阅 2', plan: null, at: NOW - 10 * 60_000, windows: [{ window: 'week', used: 0, resetsAt: null, model: null }] }],
    balances: [
      { provider: 'deepseek', label: 'DeepSeek', balance: '¥12.34', error: null, at: (body as any).balances[0].at },
      { provider: 'openrouter', label: 'OpenRouter', balance: null, error: 'unsupported', at: (body as any).balances[1].at },
      { provider: 'badrelay', label: 'Bad relay', balance: null, error: 'unreadable', at: (body as any).balances[2].at }],
    balancesReading: false });
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /HTTP 502|sk-fixture|codex-work|codex-spare/);
  assert.ok(!text.includes('sk-usage-generated-fake'));
  assert.equal(usageJson(f.app).accounts.length, 3);
});
