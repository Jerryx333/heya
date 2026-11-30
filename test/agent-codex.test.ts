import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentConfig } from '../src/config/index.ts';
import type { StartCodexOptions } from '../src/agent/herdr.ts';
import { contextUsage } from '../src/agent/rotation.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { parseTaskStart } from '../src/agent/tasks.ts';
import { turnOutcome } from '../src/agent/transcript.ts';
import { Store } from '../src/store/index.ts';

// Rollout lines in the shape codex 0.163 wrote on 2026-10-21 (mac-a).
const at = (ms: number) => new Date(ms).toISOString();
const rollout = (lines: unknown[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-codex-rollout-'));
  const path = join(dir, 'rollout-2026-10-21T18-50-51-thread.jsonl');
  writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  return { path, done: () => rmSync(dir, { recursive: true, force: true }) };
};

test('codex rollout: context usage from the last token_count, turn outcome from task_complete / turn_aborted', t => {
  const now = Date.parse('2026-10-21T12:10:00Z');
  const file = rollout([
    { timestamp: at(now - 300_000), type: 'session_meta', payload: { id: 'thread' } },
    { timestamp: at(now - 290_000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    { timestamp: at(now - 280_000), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 20047, cached_input_tokens: 19000 } } } },
    { timestamp: at(now - 270_000), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: 'A1' } },
    { timestamp: at(now - 100_000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
    { timestamp: at(now - 90_000), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 20140 } } } },
    { timestamp: at(now - 89_000), type: 'event_msg', payload: { type: 'token_count', info: null } },
    { timestamp: at(now - 80_000), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 't2', reason: 'interrupted' } },
    { timestamp: at(now - 10_000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't3' } },
    { timestamp: at(now - 5_000), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't3', last_agent_message: 'C3' } },
  ]);
  t.after(file.done);
  assert.equal(contextUsage(file.path), 20140);
  assert.deepEqual(turnOutcome(file.path, { promptId: 't1', prompt: 'x' }, now), { state: 'complete', text: 'A1' });
  assert.deepEqual(turnOutcome(file.path, { promptId: 't2', prompt: 'x' }, now), { state: 'interrupted' });
  assert.deepEqual(turnOutcome(file.path, { promptId: 't3', prompt: 'x' }, now), { state: 'unknown' }, 'too fresh: a late Stop may still come');
  assert.deepEqual(turnOutcome(file.path, { promptId: 't3', prompt: 'x' }, now, 0), { state: 'complete', text: 'C3' });
  assert.deepEqual(turnOutcome(file.path, { promptId: 't9', prompt: 'x' }, now, 0), { state: 'unknown' });
  assert.deepEqual(turnOutcome(file.path, { promptId: null, prompt: 'x' }, now, 0), { state: 'unknown' });
});

function sessionFixture(t: TestContext, kind: 'claude' | 'codex') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-codex-session-')));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const starts: StartCodexOptions[] = [];
  let agent: { pane_id: string; agent_status: string } | undefined;
  let terminal: string | undefined = 't1';
  // The status a start reports: blocked when codex sits on a popup it reports no status for.
  const start = { status: 'idle' };
  const config: AgentConfig = { kind, effort: 'max', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
    rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };
  const manager = new AgentSessionManager({ home, store, config, repoRoot: resolve(fileURLToPath(new URL('..', import.meta.url))),
    approvalTtlMs: 3_600_000, userSettingsPath: join(home, 'no-user-settings.json'), now: () => 1000, log: () => {}, ingest: () => {}, notice: () => {}, context: () => ({}),
    task: () => ({ cwd: home, kind: 'codex', model: null, effort: 'low' }),
    herdr: {
      async createWorkspace() { return { paneId: 'w1:p1', workspaceId: 'w1', terminalId: 't1' }; },
      async paneTerminal() { return terminal; }, async closeWorkspace() { agent = undefined; terminal = undefined; },
      async startClaude() { throw new Error('not claude'); },
      async startCodex(options) {
        starts.push(options);
        agent = { pane_id: options.paneId, agent_status: start.status };
        return start.status === 'blocked' ? { status: 'blocked', code: 'agent_not_ready' } : { status: 'ready', agent: agent as never };
      },
      async getAgent(name: string) { return name === store.currentAgentSession('main')?.agentName || name.startsWith('heya-task') ? agent as never : undefined; },
      async readAgent() { return ''; },
    } });
  return { home, store, manager, starts, start, agent: () => agent };
}

test('a codex session starts with its hooks and trust as overrides, counts as active at once, and resumes its thread', async t => {
  const f = sessionFixture(t, 'codex');
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  const [start] = f.starts;
  assert.equal(start.effort, 'max', 'codex takes max as it is (and ultra)');
  const session = f.store.currentAgentSession('main')!;
  assert.equal(session.kind, 'codex');
  assert.equal(session.status, 'active', 'SessionStart only comes with the first prompt');
  const hooks = start.config.filter(value => value.startsWith('hooks.'));
  assert.deepEqual(hooks.map(value => value.slice(6, value.indexOf('='))), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd', 'PreToolUse']);
  assert.equal(hooks[0], `hooks.SessionStart=[{hooks=[{type="command",command="'${resolve('bin/heya-hook')}' SessionStart ${session.startGen}",timeout=30}]}]`);
  assert.match(hooks.at(-1)!, /heya-hook' PreToolUse \d+ 3605000 codex",timeout=3665\}\]\}\]$/);
  assert.ok(start.config.includes(`projects.${JSON.stringify(join(f.home, 'agent', 'home'))}.trust_level="trusted"`));
  assert.ok(start.config.includes('check_for_update_on_startup=false'));
  assert.equal((await f.manager.ensure('main')).state, 'ready');
  // The thread ID arrives with the first prompt; a restart resumes it.
  f.store.updateAgentSessionIds(session.id, { sessionId: '01a15e59-f9f3' });
  assert.equal(await f.manager.restart(f.store.currentAgentSession('main')!), true);
  assert.equal((await f.manager.ensure('main')).state, 'starting');
  assert.equal(f.starts.length, 2);
  assert.equal(f.starts.at(-1)!.resumeSessionId, '01a15e59-f9f3');
  // A task of the other kind runs as codex in its own directory.
  assert.equal((await f.manager.ensure('task:1')).state, 'starting');
  assert.equal(f.starts.at(-1)!.effort, 'low');
  assert.ok(f.starts.at(-1)!.config.includes(`projects.${JSON.stringify(f.home)}.trust_level="trusted"`));
});

test('a codex start that stopped on a popup becomes active once the popup is gone (task #98)', async t => {
  const f = sessionFixture(t, 'codex');
  f.start.status = 'blocked';
  assert.equal((await f.manager.ensure('task:1')).state, 'blocked');
  assert.equal(f.store.currentAgentSession('task:1')!.status, 'starting');
  // Still on the popup: no SessionStart comes and no prompt can go in.
  assert.equal((await f.manager.ensure('task:1')).state, 'blocked');
  // Someone answered it; codex waits at its prompt and sends SessionStart only with the first one.
  f.agent()!.agent_status = 'idle';
  assert.equal((await f.manager.ensure('task:1')).state, 'ready');
  assert.equal(f.store.currentAgentSession('task:1')!.status, 'active');
  assert.equal(f.starts.length, 1, 'the running codex is kept');
});

test('heya-hook speaks codex for PreToolUse: an allow carries no permissionDecision, a deny does', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-codex-hook-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const hook = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
  const run = (args: string[], input: unknown) => new Promise<string>(done => {
    const child = execFile(hook, args, { env: { PATH: `${resolve(process.execPath, '..')}:/usr/bin:/bin`, HOME: home, HEYA_HOME: home, HEYA_AGENT_TOKEN: 'a'.repeat(64) } },
      (_error, stdout) => done(stdout));
    child.stdin!.end(JSON.stringify(input));
  });
  // No guard file: the hook denies in both dialects.
  const call = { session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'u' };
  for (const dialect of [[], ['codex']]) {
    const out = JSON.parse(await run(['PreToolUse', '1', '5000', ...dialect], call));
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  }
  const { preToolUseOutput } = await import('../src/agent/hook-output.ts');
  assert.deepEqual(preToolUseOutput('allow', true, undefined, '老板已批准'), { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: '老板已批准' } });
  assert.deepEqual(preToolUseOutput('allow', false, undefined, '老板已批准'),
    { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', additionalContext: '老板已批准' } });
});

test('heya task start accepts --kind codex when the daemon offers it', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'heya-codex-kind-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal((parseTaskStart({ title: 'T', prompt: 'x', kind: 'codex' }, dir, ['claude', 'codex']) as { kind: string }).kind, 'codex');
  assert.deepEqual(parseTaskStart({ title: 'T', prompt: 'x', kind: 'codex' }, dir, ['claude']), { error: 'kind-unsupported' });
});

test('Codex 启动配置将 rm 指向回收站，并拒绝递归删除受保护的目录', { skip: process.platform !== 'darwin' }, async t => {
  const f = sessionFixture(t, 'codex');
  await f.manager.ensure('main');
  const { config, pathPrefix } = f.starts[0];
  assert.ok(pathPrefix);
  assert.ok(config.includes('allow_login_shell=false'));
  const path = `${pathPrefix}:/usr/bin:/bin`;
  assert.equal(path.split(':')[0], resolve('bin/agent'));
  const protectedDir = join(f.home, 'keep'), ordinary = join(protectedDir, 'ordinary.txt');
  mkdirSync(protectedDir); writeFileSync(ordinary, 'recoverable');
  const env = { HOME: f.home, HEYA_HOME: f.home, PATH: path };
  // The rm wrapper deliberately skips system temporary paths. A fixture under
  // the writable checkout exercises its normal path, with a separate fake HOME.
  const area = mkdtempSync(join(resolve('.'), '.heya-trash-test-'));
  t.after(() => rmSync(area, { recursive: true, force: true }));
  const file = join(area, 'sample.txt'); writeFileSync(file, 'recoverable');
  assert.equal(spawnSync('/bin/sh', ['-c', 'rm "$1"', '--', file], { env }).status, 0);
  assert.equal(existsSync(file), false);
  const trash = join(f.home, 'trash');
  assert.ok(readdirSync(trash).some(entry => existsSync(join(trash, entry, 'data', 'sample.txt'))));
  assert.equal(spawnSync('/bin/sh', ['-c', 'rm -r "$1"', '--', protectedDir], { env }).status, 1);
  assert.ok(existsSync(ordinary));
});
