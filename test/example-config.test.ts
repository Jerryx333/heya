import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemon } from '../src/daemon/index.ts';
import { doctor, EMPTY_MANIFEST, type Run } from '../src/setup/index.ts';
import type { Channel } from '../src/channels/types.ts';
import type { Store } from '../src/store/index.ts';
import { waitFor } from './prelaunch-helpers.ts';

const MODEL_KEY = 'sk-ant-fakeExampleKey000111222';
const BOT_TOKEN = 'fake.example.discord-token-333';

// deploy/config.example.json is what a new owner starts from: with nothing but its
// two secrets it must pass heya doctor and bring the daemon up (a fake Discord
// here, the real one needs a real bot token), with no private repo anywhere.
test('example config: doctor passes it and the daemon starts on it', { timeout: 20_000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-example-'));
  const home = join(root, 'home'), heyaHome = join(home, '.heya');
  mkdirSync(heyaHome, { recursive: true });
  copyFileSync(new URL('../deploy/config.example.json', import.meta.url), join(heyaHome, 'config.json'));
  const saved = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, HEYA_DISCORD_TOKEN: process.env.HEYA_DISCORD_TOKEN, HEYA_PRIVATE: process.env.HEYA_PRIVATE };
  process.env.ANTHROPIC_API_KEY = MODEL_KEY;
  process.env.HEYA_DISCORD_TOKEN = BOT_TOKEN;
  delete process.env.HEYA_PRIVATE;
  const logs: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { logs.push(args.join(' ')); });
  t.mock.method(process, 'exit', () => { throw new Error('Daemon shutdown deadline exceeded in test'); });
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  });

  const sent: string[] = [];
  const discord: Channel = {
    async receive() { /* Nothing comes in. */ },
    async send(message) { sent.push(message.content); return { messageId: String(sent.length) }; },
    stop() {}, async close() {},
  };
  const before = new Set(process.listeners('SIGTERM'));
  let store: Store | undefined, ended = false;
  const running = daemon(heyaHome, { channel: (_config, daemonStore) => { store = daemonStore; return discord; } });
  void running.then(() => { ended = true; }, () => { ended = true; });
  await waitFor(() => store || ended);
  assert.ok(store && !ended, `daemon did not start: ${logs.join('\n')}`);

  // Everything doctor checks passes, but the LaunchAgent, which only `heya setup --start` loads.
  const run: Run = argv => ({ status: argv[0] === 'launchctl' ? 113 : 0, stdout: '' });
  const checks = doctor({ home, heyaHome, manifest: EMPTY_MANIFEST, run, uid: 501, user: 'me', launchAgents: join(home, 'LaunchAgents'), nodeVersion: '26.0.0', env: {} });
  assert.deepEqual(checks.filter(check => !check.ok).map(check => check.name), ['LaunchAgent ai.heya.daemon']);
  assert.ok(!checks.some(check => check.name.startsWith('私有配置')));

  const stop = process.listeners('SIGTERM').find(listener => !before.has(listener)) as () => void;
  stop();
  await running;
  assert.ok(ended);
  for (const secret of [MODEL_KEY, BOT_TOKEN]) assert.ok(!logs.join('\n').includes(secret));
});

