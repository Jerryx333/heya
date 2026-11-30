import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, type DiscordConfig } from '../src/config/index.ts';
import { resolveDiscordToken, resolveDiscordTokenWithRetry } from '../src/config/key.ts';
import { redact } from '../src/security/redact.ts';

const primaryToken = 'fake-primary-token-8493', fallbackToken = 'fake-fallback-token-4827';
function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-token-'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });
  const script = (name: string, body: string) => {
    const path = join(home, name);
    writeFileSync(path, '#!/bin/sh\n' + body + '\n', { mode: 0o700 });
    return [path];
  };
  const fail = script('primary', `echo '${primaryToken}'; echo '${fallbackToken}' >&2; exit 1`);
  const fallback = script('fallback', `echo '${fallbackToken}'`);
  const config: DiscordConfig = { transport: 'discord', ownerUserId: '111', tokenCommand: fail, tokenFallbackCommand: fallback };
  return { home, script, config };
}
function noSecrets(text: string) {
  for (const token of [primaryToken, fallbackToken]) assert.ok(!text.includes(token));
}

test('token fallback config accepts argv with either environment or command source', t => {
  const { home } = fixture(t);
  for (const source of [{ tokenEnv: 'HEYA_TEST_TOKEN' }, { tokenCommand: ['/fake/primary'] }]) {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
      discord: { transport: 'discord', ownerUserId: '111', ...source, tokenFallbackCommand: ['/fake/fallback', 'arg'] } }));
    const discord = readConfig(home).discord;
    assert.equal(discord.transport, 'discord');
    if (discord.transport === 'discord') assert.deepEqual(discord.tokenFallbackCommand, ['/fake/fallback', 'arg']);
  }
});

for (const invalid of [[], ['ok', 1], ['ok', '\0']]) test(`token fallback config rejects invalid argv ${JSON.stringify(invalid)}`, t => {
  const { home } = fixture(t);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
    discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_TEST_TOKEN', tokenFallbackCommand: invalid } }));
  assert.throws(() => readConfig(home), { message: 'Invalid config: discord.tokenFallbackCommand must be a nonempty argv array' });
});

test('token fallback returns and remembers fallback after primary failure or empty output', async t => {
  const { config, script } = fixture(t);
  assert.equal(await resolveDiscordToken(config), fallbackToken);
  assert.equal(await resolveDiscordToken({ ...config, tokenCommand: script('empty', 'echo "  "') }), fallbackToken);
  assert.equal(redact(fallbackToken), '***');
});

test('token primary success never executes fallback', async t => {
  const { home, config, script } = fixture(t);
  const marker = join(home, 'called');
  config.tokenCommand = script('success', `echo '${primaryToken}'`);
  config.tokenFallbackCommand = script('unused', `touch '${marker}'; exit 1`);
  assert.equal(await resolveDiscordToken(config), primaryToken);
  assert.ok(!existsSync(marker));
  assert.equal(redact(primaryToken), '***');
});

test('token failures report exact command or environment sources without token output', async t => {
  const { config, script } = fixture(t);
  config.tokenFallbackCommand = script('fallback-failed', `echo '${fallbackToken}' >&2; exit 1`);
  const check = async (value: DiscordConfig, message: string) => {
    await assert.rejects(resolveDiscordToken(value), (error: Error) => {
      assert.equal(error.message, message); noSecrets(String(error)); return true;
    });
  };
  await check(config, 'Discord token unavailable: command primary; fallback fallback-failed');
  await check({ ...config, tokenFallbackCommand: undefined }, 'Discord token unavailable: command primary');
  const env = 'HEYA_TEST_FALLBACK_TOKEN';
  const previous = process.env[env]; process.env[env] = '  ';
  t.after(() => { if (previous === undefined) delete process.env[env]; else process.env[env] = previous; });
  const fromEnv = { ...config, tokenCommand: undefined, tokenEnv: env };
  await check(fromEnv, `Discord token unavailable: environment ${env}; fallback fallback-failed`);
  await check({ ...fromEnv, tokenFallbackCommand: undefined }, `Discord token unavailable: environment ${env}`);
  assert.equal(await resolveDiscordToken({ ...fromEnv, tokenFallbackCommand: script('env-fallback', `echo '${fallbackToken}'`) }), fallbackToken);
});

test('token retry uses 10/20/40/60 second backoff, rate limits failures and logs recovery', async t => {
  const { config, script } = fixture(t);
  const primary = config.tokenCommand![0], sleeps: number[] = [], logs: string[] = [];
  config.tokenFallbackCommand = script('fallback-failed', `echo '${fallbackToken}' >&2; exit 1`);
  const start = Date.parse('2026-10-19T00:00:00Z'); let instant = start;
  const token = await resolveDiscordTokenWithRetry(config, {
    now: () => instant, log: line => logs.push(line),
    sleep: async ms => {
      sleeps.push(ms); instant += ms;
      if (sleeps.length === 6) writeFileSync(primary, `#!/bin/sh\necho '${primaryToken}'\n`);
    },
  });
  assert.equal(token, primaryToken);
  assert.deepEqual(sleeps, [10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
  const error = 'Discord token unavailable: command primary; fallback fallback-failed';
  assert.deepEqual(logs, [
    `[2026-10-19T00:00:00.000Z] ${error}`,
    `[2026-10-19T00:01:10.000Z] ${error} (retrying; 2 suppressed)`,
    `[2026-10-19T00:02:10.000Z] ${error} (retrying; 0 suppressed)`,
    `[2026-10-19T00:03:10.000Z] ${error} (retrying; 0 suppressed)`,
    '[2026-10-19T00:04:10.000Z] Discord token recovered after 6 failures',
  ]);
  noSecrets(logs.join('\n'));
});

test('token retry succeeds immediately without logging or sleeping', async t => {
  const { config, script } = fixture(t), logs: string[] = [];
  config.tokenCommand = script('success', `echo '${primaryToken}'`);
  assert.equal(await resolveDiscordTokenWithRetry(config, { log: line => logs.push(line),
    sleep: async () => { assert.fail('unexpected sleep'); } }), primaryToken);
  assert.deepEqual(logs, []); noSecrets(logs.join('\n'));
});
