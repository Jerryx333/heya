import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileOf } from '../src/agent/runners/index.ts';
import { posixCommands } from '../src/platform/posix.ts';

test('agy launches a trusted interactive conversation and passes hook metadata', () => {
  const profile = profileOf('agy'), resumeId = '760fae0f-f1ce-48af-ba51-005bfb851012';
  const argv = profile.startArgv({ cwd: '/w', resumeId, model: 'gemini-3.8-flash-low', firstPrompt: '-first' });
  assert.deepEqual(argv, ['agy', '--dangerously-skip-permissions', '--settings', '{"trustedWorkspaces":["/w"]}',
    '--model', 'gemini-3.8-flash-low', '--conversation', resumeId, '-i', '-first']);
  assert.deepEqual(profile.hookEnv({ gen: 3, rowId: 5, ttlSec: 99 }), { HEYA_HOOK_GEN: '3', HEYA_HOOK_TTL: '99', HEYA_SESSION_ROW: '5' });
  assert.equal(profile.sessionStartOnFirstPrompt, true);
  assert.doesNotMatch(posixCommands.agentLaunch(argv, undefined, '/bin/sh').argv[3], /'--'/);
  assert.throws(() => profile.startArgv({ cwd: '/w', resumeId: '--help' }));
  assert.throws(() => profile.startArgv({ cwd: '/w', model: '--help' }));
  for (const firstPrompt of ['x\0y', 'x'.repeat(256 * 1024 + 1)])
    assert.ok(!profile.startArgv({ cwd: '/w', firstPrompt }).includes('-i'));
});

test('heya init configures an agy main without an aiw lane', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { init } = await import('../src/setup/init.ts');
  const { readConfig } = await import('../src/config/index.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-agy-init-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  init(home, { agent: 'agy', home });
  const config = readConfig(home);
  assert.equal(config.agent?.kind, 'agy');
  assert.equal(config.agents?.agy?.runner, 'agy');
});

test('session manager verifies hooks, writes persona and delivers the first prompt through hc', async t => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { Store } = await import('../src/store/index.ts');
  const { AgentSessionManager } = await import('../src/agent/session.ts');
  const home = mkdtempSync(join(tmpdir(), 'heya-agy-session-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const starts: import('../src/agent/herdr.ts').StartAgentOptions[] = [];
  const manager = new AgentSessionManager({ home, store, agyHome: home, repoRoot: resolve('.'), approvalTtlMs: 60_000, now: Date.now,
    config: { kind: 'agy', runtime: 'hc', hcBin: '/fake/hc', herdrSession: 'heya', guard: { rules: [] }, instructions: 'agy fixture persona',
      rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } },
    log() {}, ingest() {}, notice() {}, context: () => ({}),
    herdr: {
      async createWorkspace() { return { paneId: 'p', workspaceId: 'w', terminalId: 't' }; },
      async paneTerminal() { return 't'; }, async closeWorkspace() {},
      async getAgent() { return undefined; }, async readAgent() { return ''; },
      async startClaude() { assert.fail('expected agy'); },
      async startAgent(options) { starts.push(options); return { status: 'ready', agent: { agent_status: 'idle' } }; },
    },
  });
  assert.equal((await manager.ensure('main', async () => 'hello')).state, 'starting');
  const row = store.currentAgentSession('main')!;
  assert.equal(row.status, 'starting');
  assert.deepEqual(starts[0].argv.slice(-2), ['-i', 'hello']);
  assert.equal(starts[0].env.HEYA_HOOK_BIN, resolve('bin/heya-hook'));
  assert.equal(starts[0].env.HEYA_HOOK_GEN, String(row.startGen));
  assert.equal(starts[0].env.HEYA_HOOK_TTL, '60');
  assert.equal(starts[0].env.HEYA_SESSION_ROW, String(row.id));
  assert.match(readFileSync(join(home, 'agent', `persona-${row.id}.md`), 'utf8'), /agy fixture persona/);
});
