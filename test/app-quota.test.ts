import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel } from '../src/channels/app/index.ts';
import { Quota, claudeLimits, claudeQuota, codexQuota, runRefresh } from '../src/channels/app/quota.ts';
import { readConfig } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';

const NOW = Date.parse('2026-10-30T02:00:00+07:00');
const iso = (ms: number) => new Date(ms).toISOString();

function caches(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-quota-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const claude = join(dir, 'usage.json'), codex = join(dir, 'relay-quota.json');
  return {
    dir, claude, codex,
    // ccstatusline's cache has no fetch time: the file's own is used.
    writeClaude(value: unknown, at = NOW - 60_000) {
      writeFileSync(claude, JSON.stringify(value));
      utimesSync(claude, at / 1000, at / 1000);
    },
    writeCodex(value: unknown) { writeFileSync(codex, JSON.stringify(value)); },
  };
}

const ACCOUNT = 'quota-fake-account-name-123';
const claudeCache = { sessionUsage: 16, sessionResetAt: iso(NOW + 3_600_000), weeklyUsage: 40.4, weeklyResetAt: iso(NOW + 86_400_000),
  extraUsageEnabled: false, fableUsage: 0, fableResetAt: iso(NOW + 86_400_000), tokenHash: 'quota-fake-token-hash' };
const codexCache = (fetched: number, items: unknown[]) => ({ fetched_at: fetched / 1000, items });
const item = (week: number, resets: number) => ({ name: ACCOUNT, platform: 'openai', type: 'oauth', updated_at: NOW / 1000 - 60,
  five_hour: { utilization: 3, resets_at: NOW / 1000 + 600 }, seven_day: { utilization: week, resets_at: resets / 1000 } });

test('quota: Claude week only, Codex week from the busiest account, with nothing private', t => {
  const c = caches(t);
  c.writeClaude(claudeCache);
  assert.deepEqual(claudeQuota(c.claude, NOW), { name: 'claude', at: NOW - 60_000, windows: [
    { window: 'week', used: 40, resetsAt: NOW + 86_400_000 }] });
  c.writeCodex(codexCache(NOW - 30_000, [item(9, NOW + 5 * 86_400_000), item(61, NOW + 2 * 86_400_000), { name: 'broken' }]));
  const codex = codexQuota(c.codex, NOW);
  assert.deepEqual(codex, { name: 'codex', at: NOW - 30_000, windows: [{ window: 'week', used: 61, resetsAt: NOW + 2 * 86_400_000 }] });
  assert.doesNotMatch(JSON.stringify(codex), new RegExp(ACCOUNT));
  assert.doesNotMatch(JSON.stringify(claudeQuota(c.claude, NOW)), /quota-fake-token-hash/);
});

test('quota: a passed reset starts from nothing, old or broken caches show nothing', t => {
  const c = caches(t);
  c.writeClaude({ ...claudeCache, weeklyResetAt: iso(NOW - 1000) });
  assert.deepEqual(claudeQuota(c.claude, NOW)?.windows[0], { window: 'week', used: 0, resetsAt: null });
  // Hours old (ccstatusline rate-limited all day, #529) still shows, with its read time; over a week is too old.
  c.writeClaude(claudeCache, NOW - 14 * 3_600_000);
  assert.equal(claudeQuota(c.claude, NOW)?.at, NOW - 14 * 3_600_000);
  c.writeClaude(claudeCache, NOW - 7 * 86_400_000 - 1);
  assert.equal(claudeQuota(c.claude, NOW), undefined);
  c.writeClaude({ tokenHash: 'x' });
  assert.equal(claudeQuota(c.claude, NOW), undefined);
  writeFileSync(c.claude, '{');
  assert.equal(claudeQuota(c.claude, NOW), undefined);
  assert.equal(claudeQuota(join(c.dir, 'missing.json'), NOW), undefined);

  c.writeCodex(codexCache(NOW - 3_600_000, [item(9, NOW + 86_400_000)]));
  assert.equal(codexQuota(c.codex, NOW)?.at, NOW - 3_600_000);
  c.writeCodex(codexCache(NOW - 7 * 86_400_000 - 1, [item(9, NOW + 86_400_000)]));
  assert.equal(codexQuota(c.codex, NOW), undefined);
  c.writeCodex(codexCache(NOW, [item(9, NOW - 1000)]));
  assert.deepEqual(codexQuota(c.codex, NOW)?.windows, [{ window: 'week', used: 0, resetsAt: null }]);
  for (const value of [codexCache(NOW, []), { items: [item(9, NOW + 1000)] }, { fetched_at: NOW / 1000, error: 'http' }, []]) {
    c.writeCodex(value);
    assert.equal(codexQuota(c.codex, NOW), undefined);
  }
});

test('quota: a cache older than 3 minutes is refreshed by its own command, at most once a minute', t => {
  const c = caches(t), runs: string[][] = [];
  const quota = new Quota({ claude: { file: c.claude, refresh: ['/bin/claude-refresh'] }, codex: { file: c.codex } }, argv => runs.push(argv));
  c.writeClaude(claudeCache, NOW - 60_000);
  quota.read(NOW);
  assert.deepEqual(runs, []);
  c.writeClaude(claudeCache, NOW - 200_000);
  assert.equal(quota.read(NOW)[0]?.name, 'claude');
  assert.deepEqual(runs, [['/bin/claude-refresh']]);
  quota.read(NOW + 59_000);
  assert.equal(runs.length, 1);
  // Gone or too old to show still refreshes; Codex has no command and is never run.
  rmSync(c.claude);
  assert.deepEqual(quota.read(NOW + 60_000), []);
  assert.equal(runs.length, 2);
});

test('quota: the refresh command gets {} on stdin and only PATH, HOME, LANG, HEYA_HOME', async t => {
  const c = caches(t), out = join(c.dir, 'out'), script = join(c.dir, 'refresh.sh');
  writeFileSync(script, `#!/bin/sh\n{ cat; echo; env | grep -c QUOTA_FAKE_SECRET; } > "${out}"\n`, { mode: 0o700 });
  process.env.QUOTA_FAKE_SECRET = 'quota-fake-secret-value';
  t.after(() => { delete process.env.QUOTA_FAKE_SECRET; });
  runRefresh([script]);
  for (let i = 0; i < 100; i++) {
    try { if (/\n0\n$/.test(readFileSync(out, 'utf8'))) break; } catch { /* Not yet. */ }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(readFileSync(out, 'utf8'), '{}\n0\n');
  // A missing command is no crash.
  runRefresh([join(c.dir, 'missing')]);
});

test('quota: on GET /api/seats/status when configured, and config validation', t => {
  const c = caches(t), home = mkdtempSync(join(tmpdir(), 'heya-quota-home-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  c.writeClaude(claudeCache);
  c.writeCodex(codexCache(NOW - 30_000, [item(9, NOW + 86_400_000)]));
  const channel = new AppChannel({ store, now: () => NOW, quotaRun: () => assert.fail('fresh caches are not refreshed'),
    config: { port: 0, quota: { claude: { file: c.claude, refresh: ['/bin/true'] }, codex: { file: c.codex } } } });
  t.after(() => channel.stop());
  const json = (channel as unknown as { seatStatusJson(): { quota: { name: string }[] } }).seatStatusJson();
  assert.deepEqual(json.quota.map(entry => entry.name), ['claude', 'codex']);

  const config = (quota: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app: { port: 8790, quota } }));
    return readConfig(home);
  };
  assert.deepEqual(config({ claude: { file: '/c/usage.json', refresh: ['/bin/ccstatusline'] }, codex: { file: '/c/q.json' } }).app?.quota,
    { claude: { file: '/c/usage.json', refresh: ['/bin/ccstatusline'] }, codex: { file: '/c/q.json' } });
  assert.equal(config(undefined).app?.quota, undefined);
  for (const quota of [[], { gemini: { file: '/x' } }, { claude: { file: 'rel' } }, { claude: '/x' }, { claude: { file: '/x', extra: 1 } },
    { codex: { file: '/x', refresh: [] } }, { codex: { file: '/x', refresh: ['python3'] } }, { codex: { file: '/x', refresh: ['/bin/x', ''] } }])
    assert.throws(() => config(quota), /app\.quota/);
});

test('quota: heya sessions\' status line limits replace an older ccstatusline cache, and spare its request', t => {
  const c = caches(t), limits = join(c.dir, 'claude-rate-limits.json'), runs: string[][] = [];
  const quota = new Quota({ claude: { file: c.claude, refresh: ['/bin/claude-refresh'] } }, argv => runs.push(argv), limits);
  c.writeClaude(claudeCache, NOW - 3_600_000);
  writeFileSync(limits, JSON.stringify({ used: 12.6, resetsAt: (NOW + 86_400_000) / 1000 }));
  utimesSync(limits, (NOW - 30_000) / 1000, (NOW - 30_000) / 1000);
  assert.deepEqual(quota.read(NOW), [{ name: 'claude', at: NOW - 30_000, windows: [{ window: 'week', used: 13, resetsAt: NOW + 86_400_000 }] }]);
  assert.deepEqual(runs, []);
  // Older than ccstatusline's: that one wins; broken or missing: ccstatusline's.
  utimesSync(limits, (NOW - 7_200_000) / 1000, (NOW - 7_200_000) / 1000);
  assert.equal(quota.read(NOW)[0]?.at, NOW - 3_600_000);
  writeFileSync(limits, '{');
  assert.equal(quota.read(NOW + 60_000)[0]?.windows[0]?.used, 40);
});

test('quota: bin/heya-statusline keeps the 5-hour and weekly limits, prints nothing, keeps nothing else', t => {
  const c = caches(t), script = join(import.meta.dirname, '..', 'bin', 'heya-statusline');
  const run = (input: string, env: Record<string, string> = { HEYA_HOME: c.dir }) =>
    execFileSync(script, { input, env: { PATH: process.env.PATH ?? '', ...env } }).toString();
  const input = { session_id: 'quota-fake-session', model: { id: 'claude-opus-5-5' }, account: { email: 'quota-fake@example.test', organization: ACCOUNT },
    rate_limits: { five_hour: { used_percentage: 3, resets_at: 1794500000 }, seven_day: { used_percentage: 9, resets_at: 1794600000 }, seven_day_opus: { used_percentage: 50 } } };
  assert.equal(run(JSON.stringify(input)), '');
  const file = join(c.dir, 'claude-rate-limits.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { week: { used: 9, resetsAt: 1794600000 }, fiveHour: { used: 3, resetsAt: 1794500000 } });
  assert.doesNotMatch(readFileSync(file, 'utf8'), /quota-fake|example\.test|opus/i);
  for (const input of ['{}', 'not json', JSON.stringify({ rate_limits: null })]) assert.equal(run(input), '');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).week, { used: 9, resetsAt: 1794600000 });
  // Only the week given: the 5-hour one is null, not guessed.
  assert.equal(run(JSON.stringify({ rate_limits: { seven_day: { used_percentage: 10 } } })), '');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { week: { used: 10, resetsAt: null }, fiveHour: null });
  assert.equal(run('{}', {}), '');
});

test('quota: the seats read the week from both heya-statusline formats, never the 5-hour window', t => {
  const c = caches(t), limits = join(c.dir, 'claude-rate-limits.json');
  const at = (ms: number) => utimesSync(limits, ms / 1000, ms / 1000);
  writeFileSync(limits, JSON.stringify({ week: { used: 12, resetsAt: (NOW + 86_400_000) / 1000 }, fiveHour: { used: 70, resetsAt: (NOW + 3_600_000) / 1000 } }));
  at(NOW - 30_000);
  assert.deepEqual(claudeLimits(limits, NOW), { name: 'claude', at: NOW - 30_000, windows: [{ window: 'week', used: 12, resetsAt: NOW + 86_400_000 }] });
  writeFileSync(limits, JSON.stringify({ week: null, fiveHour: { used: 70, resetsAt: (NOW + 3_600_000) / 1000 } }));
  at(NOW - 30_000);
  assert.equal(claudeLimits(limits, NOW), undefined);
  writeFileSync(limits, JSON.stringify({ used: 12, resetsAt: (NOW + 86_400_000) / 1000 }));
  at(NOW - 30_000);
  assert.deepEqual(claudeLimits(limits, NOW)?.windows, [{ window: 'week', used: 12, resetsAt: NOW + 86_400_000 }]);
});
