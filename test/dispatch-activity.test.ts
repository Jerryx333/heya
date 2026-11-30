import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { activityParseCountForTest, dispatchActivity, resetActivityCacheForTest } from '../src/channels/app/dispatch-activity.ts';
import { seatStatus, setProcessTableForTest } from '../src/channels/app/seat-status.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { Store } from '../src/store/index.ts';
import { resetLangForTest, say } from '../src/l10n/index.ts';

const at = (ms: number) => new Date(ms).toISOString();
const sessionId = '11111111-2222-3333-4444-555555555555';
const base = Date.parse('2026-11-17T09:00:00Z');

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-dispatch-activity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const claudeLine = (time: number, name: string, input: unknown) =>
  JSON.stringify({ type: 'assistant', timestamp: at(time), message: { content: [{ type: 'tool_use', name, input }] } });

function writeClaude(root: string, session: string, lines: string[]): string {
  const dir = join(root, 'projects', '-work-repo');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${session}.jsonl`);
  writeFileSync(path, lines.join('\n') + '\n');
  return path;
}

test('dispatchActivity: Claude transcript gives the five newest tool steps, newest first', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say();
  const path = writeClaude(root, sessionId, [
    claudeLine(base + 1000, 'Grep', { pattern: 'secret' }),
    claudeLine(base + 2000, 'Bash', { command: 'npm run build' }),
    claudeLine(base + 3000, 'Read', { file_path: '/Users/owner/project/guard.ts' }),
    claudeLine(base + 4000, 'Edit', { file_path: '/Users/owner/project/order-readonly.ts' }),
    claudeLine(base + 5000, 'Bash', { command: 'npm test -- --grep sk-ant-api03-' + 'a'.repeat(32) }),
    claudeLine(base + 6000, 'Bash', { command: 'git commit -m "sk-fakeSecretValue"' }),
    claudeLine(base + 7000, 'WebFetch', { url: 'https://example.test/?token=sk-abcdefghij' }),
  ]);
  const activity = dispatchActivity({ started: base, workdir: '/Users/owner/project', seat: 'claude-opus',
    claudeSession: sessionId, claudeConfigDir: root, home: root });
  assert.ok(activity);
  assert.deepEqual(activity.steps.map(step => step.text),
    [words.dispatchTool, words.dispatchCommit, words.dispatchTest, words.dispatchEdit('order-readonly.ts'), words.dispatchRead('guard.ts')]);
  assert.deepEqual(activity.steps.map(step => step.at), [7000, 6000, 5000, 4000, 3000].map(n => base + n));
  assert.equal(activity.lastAt, base + 7000);
  const json = JSON.stringify(activity);
  for (const leaked of ['/Users/owner', 'npm test', 'git commit', 'sk-ant', 'sk-fake', 'example.test', 'secret']) {
    assert.ok(!json.includes(leaked), leaked + ' must not be in activity: ' + json);
  }
  for (const step of activity.steps) assert.ok(Array.from(step.text).length <= 40);
  // The unchanged transcript is served from the cache.
  const parsed = activityParseCountForTest();
  assert.deepEqual(dispatchActivity({ started: base, claudeSession: sessionId, claudeConfigDir: root, home: root }), activity);
  assert.equal(activityParseCountForTest(), parsed);
  // A changed transcript is parsed again.
  writeFileSync(path, [claudeLine(base + 8000, 'Read', { file_path: '/x/new.ts' })].join('\n') + '\n');
  const changed = dispatchActivity({ started: base, claudeSession: sessionId, claudeConfigDir: root, home: root });
  assert.deepEqual(changed?.steps.map(step => step.text), [words.dispatchRead('new.ts')]);
  assert.ok(activityParseCountForTest() > parsed);
});

test('dispatchActivity: search shows as a category and file names are redacted', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say(), session = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  writeClaude(root, session, [
    claudeLine(base + 1000, 'Grep', { pattern: 'anything' }),
    claudeLine(base + 2000, 'Write', { file_path: '/x/sk-ant-api03-' + 'z'.repeat(30) + '.ts' }),
  ]);
  const activity = dispatchActivity({ started: base, claudeSession: session, claudeConfigDir: root, home: root });
  // A name redact rewrites is not shown at all, not even masked.
  assert.deepEqual(activity?.steps.map(step => step.text), [words.dispatchEdit(''), words.dispatchSearch]);
  assert.ok(!JSON.stringify(activity).includes('sk-ant'));
});

test('dispatchActivity: old aiw rows without a Claude session are not guessed at', t => {
  resetActivityCacheForTest();
  const root = home(t);
  writeClaude(root, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/x/a.ts' })]);
  assert.equal(dispatchActivity({ started: base, seat: 'claude-opus', claudeConfigDir: root, home: root }), undefined);
  assert.equal(dispatchActivity({ started: base, seat: 'agent-workbuddy', claudeConfigDir: root, home: root }), undefined);
});

test('dispatchActivity: a codex rollout is matched by session_meta cwd and start time', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw'), words = say();
  const dir = join(aiwState, 'codex-home', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  const rollout = (name: string, started: number, cwd: string, extra: unknown[] = []) => {
    const path = join(dir, name);
    writeFileSync(path, [
      JSON.stringify({ timestamp: at(started), type: 'session_meta', payload: { id: name, timestamp: at(started), cwd } }),
      ...extra,
    ].map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n');
    return path;
  };
  rollout('rollout-2026-11-17T09-05-00-thread.jsonl', base + 1000, '/work/repo', [
    { timestamp: at(base + 2000), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) } },
    { timestamp: at(base + 3000), type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /work/repo/order-readonly.ts\n+x\n*** End Patch' } },
    { timestamp: at(base + 4000), type: 'response_item', payload: { type: 'local_shell_call', action: { type: 'exec', command: ['bash', '-lc', 'git status'] } } },
    { timestamp: at(base + 5000), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'REPLY sk-ant-api03-' + 'q'.repeat(30) }] } },
  ]);
  const activity = dispatchActivity({ started: base, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root });
  assert.deepEqual(activity?.steps.map(step => step.text), [words.dispatchGit, words.dispatchEdit('order-readonly.ts'), words.dispatchTest]);
  assert.equal(activity?.lastAt, base + 4000);
  const json = JSON.stringify(activity);
  for (const leaked of ['/work/repo', 'npm test', 'git status', 'sk-ant', 'REPLY']) assert.ok(!json.includes(leaked), leaked + ' must not leak');
  // Not this dispatch's directory.
  assert.equal(dispatchActivity({ started: base, workdir: '/work/other', seat: 'codex-sol', aiwState, home: root }), undefined);
  // Two possible rollouts: say nothing rather than guess. A fresh cache makes it rescan.
  rollout('rollout-2026-11-17T09-06-00-second.jsonl', base + 1500, '/work/repo', [
    { timestamp: at(base + 2500), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: 'ls' }) } },
  ]);
  resetActivityCacheForTest();
  assert.equal(dispatchActivity({ started: base, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root }), undefined);
});

test('dispatchActivity: a rollout started before the dispatch does not match', t => {
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw');
  const dir = join(aiwState, 'codex-home', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rollout-2026-11-17T08-00-00-old.jsonl'), JSON.stringify(
    { timestamp: at(base - 60_000), type: 'session_meta', payload: { cwd: '/work/repo', timestamp: at(base - 60_000) } }) + '\n');
  assert.equal(dispatchActivity({ started: base, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root }), undefined);
});

test('seatStatus: running dispatches carry activity only when asked, and forwarded or unknown ones do not', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000, words = say();
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  const claudeRoot = join(root, '.claude');
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' })]);
  const row = (name: string, more: Record<string, unknown>) => writeFileSync(join(dir, 'inflight', name + '.json'), JSON.stringify({
    pid: 1, host: 'mac', session: 'main-id', seat: 'claude-opus', actual: 'claude-opus', workdir: '/work/repo',
    run_dir: '/runs/' + name, started: (now - 60_000) / 1000, timeout: 600, ro: false,
    claude_session: sessionId, claude_config_dir: claudeRoot, ...more }));
  row('live', {});
  row('forward-executor', { executor: 'forward' });
  row('forward-host', { forward_host: 'other-mac' });
  row('missing-session', { claude_session: undefined });
  row('missing-file', { claude_session: '99999999-8888-7777-6666-555555555555' });
  const input = { seats: { 'claude-opus': { adapter: 'aiw' as const, label: 'Claude', private: true, cost: 'paid' as const, canMain: true, canLead: true } },
    roles: { write: [] as string[], review: [] as string[], draft: [] as string[] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: (pid: number) => pid === 1, ownerSessions: { home: root, host: 'mac' }, activity: true,
    processes: () => [] };
  const running = seatStatus(input).dispatches.filter(dispatch => dispatch.state === 'running');
  assert.equal(running.length, 5);
  const shown = running.filter(dispatch => dispatch.state === 'running' && dispatch.activity);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0]!.state === 'running' && shown[0]!.activity?.steps.map(step => step.text), [words.dispatchRead('guard.ts')]);
  const json = JSON.stringify(shown[0]!.state === 'running' && shown[0]!.activity);
  for (const leaked of ['claude-opus', '/runs/live', sessionId, '/work/repo']) assert.ok(!json.includes(leaked), leaked + ' must not be in activity');
  // Without the App route's switch nothing reads session records.
  resetActivityCacheForTest();
  const quiet = seatStatus({ ...input, activity: false }).dispatches.filter(dispatch => dispatch.state === 'running');
  assert.equal(quiet.length, 5);
  assert.ok(quiet.every(dispatch => !(dispatch.state === 'running' && dispatch.activity)));
  assert.equal(activityParseCountForTest(), 0);
});

test('seatStatusJson: the App route turns activity on', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000;
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  const claudeRoot = join(root, '.claude');
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Edit', { file_path: '/work/repo/order-readonly.ts' })]);
  writeFileSync(join(dir, 'inflight', 'live.json'), JSON.stringify({ pid: process.pid, host: hostname(), session: 'main-id', seat: 'claude-opus',
    actual: 'claude-opus', workdir: '/work/repo', run_dir: '/runs/live', started: (now - 60_000) / 1000, timeout: 600, ro: false,
    claude_session: sessionId, claude_config_dir: claudeRoot }));
  // The route reads the process table; a fake aiw worker keeps ps out of the test.
  setProcessTableForTest(() => [{ pid: process.pid, ppid: 1, args: 'python3 ai_worker.py' }]);
  t.after(() => setProcessTableForTest(undefined));
  const store = new Store(join(root, 'heya.db'));
  t.after(() => store.close());
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, aiwState: dir, ownerSessions: { home: root, host: 'mac' } });
  t.after(() => channel.stop());
  const status = channel.seatStatusJson();
  const dispatch = status.dispatches.find(item => item.state === 'running');
  assert.deepEqual(dispatch?.state === 'running' && dispatch.activity?.steps.map(step => step.text), [say().dispatchEdit('order-readonly.ts')]);
});

test('dispatchActivity: a grandchild claude --session-id names the session, and its args never leave', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say();
  writeClaude(root, sessionId, [
    claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' }),
    claudeLine(base + 2000, 'Bash', { command: 'npm test' }),
  ]);
  let reads = 0;
  const table = [
    { pid: 10, ppid: 1, args: 'python3 /Users/owner/aiw/ai_worker.py dispatch --seat agent-workbuddy' },
    { pid: 11, ppid: 10, args: '/bin/zsh -lc cd /work/repo' },
    { pid: 12, ppid: 11, args: `/Users/owner/.local/bin/claude --session-id ${sessionId} --model claude-opus-5-5 -p secret prompt` },
  ];
  const input = { started: base, pid: 10, workdir: '/work/repo', seat: 'agent-workbuddy', actual: 'agent-workbuddy',
    claudeConfigDir: root, home: root, now: base, processes: () => { reads++; return table; } };
  const activity = dispatchActivity(input);
  assert.deepEqual(activity?.steps.map(step => step.text), [words.dispatchTest, words.dispatchRead('guard.ts')]);
  assert.ok(activity);
  const json = JSON.stringify(activity);
  for (const leaked of ['/Users/owner', 'ai_worker', '--session-id', sessionId, 'secret prompt', '/work/repo', 'claude-opus']) {
    assert.ok(!json.includes(leaked), leaked + ' must not be in activity: ' + json);
  }
  // Found sessions are cached by pid and started time.
  assert.deepEqual(dispatchActivity({ ...input, now: base + 600_000 }), activity);
  assert.equal(reads, 1);
});

test('dispatchActivity: an empty process table gives nothing and does not throw', t => {
  resetActivityCacheForTest();
  const root = home(t);
  assert.equal(dispatchActivity({ started: base, pid: 20, claudeConfigDir: root, home: root, processes: () => [] }), undefined);
  // No pid at all: nothing to walk, and ps is not consulted.
  assert.equal(dispatchActivity({ started: base, claudeConfigDir: root, home: root }), undefined);
});

test('dispatchActivity: codex exec JavaScript becomes one step per tools.xxx call', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw'), words = say();
  const dir = join(aiwState, 'codex-home', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  const exec = (time: number, input: string) =>
    ({ timestamp: at(time), type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input } });
  const patch = (path: string) => `*** Begin Patch\n*** Update File: ${path}\n@@ -1 +1 @@\n+new\n*** End Patch`;
  writeFileSync(join(dir, 'rollout-2026-11-17T09-00-00-exec.jsonl'), [
    JSON.stringify({ timestamp: at(base), type: 'session_meta', payload: { id: 'exec', timestamp: at(base), cwd: '/work/repo' } }),
    JSON.stringify(exec(base + 1000, 'text(await tools.exec_command({cmd:"cat docs/spec.md; git status --short","max_output_tokens":2000}))')),
    JSON.stringify(exec(base + 2000, `text(await tools.apply_patch("${patch('/Users/x/repo/src/models/identity.ts').replace(/\n/g, '\\n')}"))`)),
    JSON.stringify(exec(base + 3000, 'text(await tools.write_stdin({session_id:45587,chars:"","yield_time_ms":1000}))')),
    JSON.stringify(exec(base + 4000, 'text(await tools.exec_command({cmd:"git commit -m \\"the fix\\""})); text(await tools.apply_patch("' +
      patch('/Users/x/repo/src/models/created.ts').replace(/\n/g, '\\n') + '"))')),
    JSON.stringify(exec(base + 5000, 'text(await tools.something_else({x:1}))')),
  ].join('\n') + '\n');
  const activity = dispatchActivity({ started: base, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root });
  assert.deepEqual(activity?.steps.map(step => step.text), [
    words.dispatchTool, words.dispatchCommit, words.dispatchEdit('created.ts'),
    words.dispatchEdit('identity.ts'), words.dispatchRead('spec.md')]);
  assert.deepEqual(activity?.steps.map(step => step.at), [5000, 4000, 4000, 2000, 1000].map(n => base + n));
  const json = JSON.stringify(activity);
  for (const leaked of ['/Users/x', 'cat docs', 'max_output_tokens', 'write_stdin', '45587', 'git commit', 'the fix', '*** Begin Patch'])
    assert.ok(!json.includes(leaked), leaked + ' must not leak');
});

test('dispatchActivity: adjacent identical steps merge to the latest one', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say(), session = 'cccccccc-dddd-eeee-ffff-000000000000';
  writeClaude(root, session, [
    claudeLine(base + 1000, 'Edit', { file_path: '/work/repo/tasks.md' }),
    claudeLine(base + 2000, 'Edit', { file_path: '/work/repo/tasks.md' }),
    claudeLine(base + 3000, 'Edit', { file_path: '/work/repo/tasks.md' }),
    claudeLine(base + 4000, 'Read', { file_path: '/work/repo/a.ts' }),
    claudeLine(base + 5000, 'Grep', { pattern: 'x' }),
    claudeLine(base + 6000, 'Edit', { file_path: '/work/repo/b.ts' }),
  ]);
  const activity = dispatchActivity({ started: base, claudeSession: session, claudeConfigDir: root, home: root });
  assert.deepEqual(activity?.steps.map(step => step.text),
    [words.dispatchEdit('b.ts'), words.dispatchSearch, words.dispatchRead('a.ts'), words.dispatchEdit('tasks.md')]);
  assert.deepEqual(activity?.steps.map(step => step.at), [6000, 5000, 4000, 3000].map(n => base + n));
});

test('dispatchActivity: a dispatch with no Claude process is not looked at again for 30 seconds', t => {
  resetActivityCacheForTest();
  const root = home(t);
  let reads = 0;
  const input = { started: base, pid: 30, claudeConfigDir: root, home: root,
    processes: () => { reads++; return []; } };
  assert.equal(dispatchActivity({ ...input, now: base }), undefined);
  assert.equal(reads, 1);
  assert.equal(dispatchActivity({ ...input, now: base + 29_999 }), undefined);
  assert.equal(reads, 1);
  assert.equal(dispatchActivity({ ...input, now: base + 30_000 }), undefined);
  assert.equal(reads, 2);
});

test('seatStatus: the inflight pid reaches the process table, once for all dispatch rows', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000, words = say();
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  const claudeRoot = join(root, '.claude');
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' })]);
  const row = (name: string, pid: number) => writeFileSync(join(dir, 'inflight', name + '.json'), JSON.stringify({
    pid, host: 'mac', session: 'main-id', seat: 'agent-workbuddy', actual: 'agent-workbuddy', workdir: '/work/repo',
    run_dir: '/runs/' + name, started: (now - 60_000) / 1000, timeout: 600, ro: false, claude_config_dir: claudeRoot }));
  row('a', 100);
  row('b', 200);
  let reads = 0;
  const processes = () => {
    reads++;
    return [
      { pid: 100, ppid: 1, args: 'python3 ai_worker.py' },
      { pid: 101, ppid: 100, args: `/usr/local/bin/claude --session-id ${sessionId} --model x -p y` },
      { pid: 200, ppid: 1, args: 'python3 ai_worker.py' },
    ];
  };
  const input = { seats: { 'agent-workbuddy': { adapter: 'aiw' as const, label: 'Agent', private: true, cost: 'paid' as const, canMain: false, canLead: true } },
    roles: { write: [] as string[], review: [] as string[], draft: [] as string[] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: () => true, ownerSessions: { home: root, host: 'mac' }, activity: true, processes };
  const running = seatStatus(input).dispatches.filter(dispatch => dispatch.state === 'running');
  assert.equal(running.length, 2);
  const shown = running.filter(dispatch => dispatch.state === 'running' && dispatch.activity);
  assert.equal(shown.length, 1);
  assert.deepEqual(shown[0]!.state === 'running' && shown[0]!.activity?.steps.map(step => step.text),
    [words.dispatchRead('guard.ts')]);
  // The second row has no Claude below it but shares the same ps read.
  assert.equal(reads, 1);
});

test('seatStatus: a running dispatch whose started is the ISO time aiw writes is listed', t => {
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000;
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  writeFileSync(join(dir, 'inflight', '1.json'), JSON.stringify({ pid: 1, host: 'mac', session: 'main-id', seat: 'codex', actual: 'codex',
    workdir: '/work/repo', started: new Date(now - 120_000).toISOString(), timeout: 600, ro: false }));
  const running = seatStatus({ seats: {}, roles: { write: [], review: [], draft: [] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: pid => pid === 1, ownerSessions: { home: root, host: 'mac' } }).dispatches.filter(dispatch => dispatch.state === 'running');
  assert.equal(running.length, 1);
  assert.equal(running[0]!.startedAt, now - 120_000);
});

test('dispatchActivity: read-only commands name only a safe file from the first command', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say(), session = 'dddddddd-eeee-ffff-0000-111111111111';
  writeClaude(root, session, [
    claudeLine(base + 1000, 'Bash', { command: 'ls && export K=a.b' }),
    claudeLine(base + 2000, 'Bash', { command: 'cat <<EOF\nAPI=s3cr3t.val\nEOF' }),
    claudeLine(base + 3000, 'Bash', { command: 'cat > out.txt <<EOF\nAPI=s3cr3t.val\nEOF' }),
    claudeLine(base + 4000, 'Bash', { command: "sed -e 's/a/b/' x.ts" }),
    claudeLine(base + 5000, 'Bash', { command: "cat 'my file.ts'" }),
  ]);
  const activity = dispatchActivity({ started: base, claudeSession: session, claudeConfigDir: root, home: root });
  // Three consecutive plain reads merge into one; sed still names its real file.
  assert.deepEqual(activity?.steps.map(step => step.text),
    [words.dispatchRead(''), words.dispatchRead('x.ts'), words.dispatchRead('')]);
  const json = JSON.stringify(activity);
  for (const leaked of ['K=a.b', 'API', 's3cr3t', 'a/b', 'out.txt', 'my file.ts', 'EOF'])
    assert.ok(!json.includes(leaked), leaked + ' must not leak: ' + json);
});

test('dispatchActivity: unsafe file names keep no name at all', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), words = say(), session = 'eeeeeeee-ffff-0000-1111-222222222222';
  const longName = 'q'.repeat(23) + '.sk-ant-api03-' + 'z'.repeat(20) + '.ts';
  writeClaude(root, session, [
    claudeLine(base + 1000, 'Read', { file_path: '/x/my file.ts' }),
    claudeLine(base + 2000, 'Edit', { file_path: '/x/a$b.ts' }),
    claudeLine(base + 3000, 'Write', { file_path: '/x/' + longName }),
  ]);
  const activity = dispatchActivity({ started: base, claudeSession: session, claudeConfigDir: root, home: root });
  const texts = activity?.steps.map(step => step.text) ?? [];
  // The long name with a secret mid-word and the name with $ both show no name; adjacent equals merge.
  assert.deepEqual(texts, [words.dispatchEdit(''), words.dispatchRead('')]);
  assert.ok(!JSON.stringify(activity).includes('sk-ant'));
});

test('dispatchActivity: a rollout under ~/.codex is not adopted', t => {
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw');
  const dir = join(root, '.codex', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'rollout-2026-11-17T09-00-00-home.jsonl'), [
    JSON.stringify({ timestamp: at(base), type: 'session_meta', payload: { timestamp: at(base), cwd: '/work/repo' } }),
    JSON.stringify({ timestamp: at(base + 1000), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: 'ls' }) } }),
  ].join('\n') + '\n');
  assert.equal(dispatchActivity({ started: base, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root }), undefined);
});

test('dispatchActivity: a nested aiw dispatch below this pid is not read', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t);
  writeClaude(root, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' })]);
  const table = [
    { pid: 50, ppid: 1, args: 'python3 ai_worker.py dispatch --seat outer' },
    { pid: 51, ppid: 50, args: '/bin/zsh -lc dispatch' },
    { pid: 52, ppid: 51, args: 'python3 /Users/owner/aiw/ai_worker.py dispatch --seat inner' },
    { pid: 53, ppid: 52, args: `/usr/local/bin/claude --session-id ${sessionId} -p x` },
  ];
  assert.equal(dispatchActivity({ started: base, pid: 50, claudeConfigDir: root, home: root, now: base,
    processes: () => table }), undefined);
});

test('seatStatus: a stale inflight pid is not running in activity mode', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000;
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  const claudeRoot = join(root, '.claude');
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' })]);
  writeFileSync(join(dir, 'inflight', 'stale.json'), JSON.stringify({ pid: 60, host: 'mac', session: 'main-id', seat: 'codex',
    actual: 'codex', workdir: '/work/repo', run_dir: '/runs/stale', started: (now - 60_000) / 1000, timeout: 600, ro: false,
    claude_session: sessionId, claude_config_dir: claudeRoot }));
  const table = [
    { pid: 60, ppid: 1, args: 'python3 /opt/something-else.py' },
    { pid: 61, ppid: 60, args: `/usr/local/bin/claude --session-id ${sessionId} -p x` },
  ];
  const result = seatStatus({ seats: {}, roles: { write: [], review: [], draft: [] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: () => true, logicalBySessionId: (id: string) => id === 'main-id' ? 'main' : undefined,
    activity: true, processes: () => table });
  assert.equal(result.dispatches.filter(dispatch => dispatch.state === 'running').length, 0);
  // The reused pid gives no activity even though a claude process sits below it.
  assert.equal(dispatchActivity({ started: now - 60_000, pid: 60, claudeConfigDir: claudeRoot, home: root, now,
    processes: () => table }), undefined);
});

test('seatStatus: a failing process table or activity reader still returns the status', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), dir = join(root, 'aiw'), now = base + 60_000;
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(root, '.heya', 'owner-sessions', 'main-id'), { recursive: true });
  const claudeRoot = join(root, '.claude');
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/guard.ts' })]);
  writeFileSync(join(dir, 'inflight', 'live.json'), JSON.stringify({ pid: 1, host: 'mac', session: 'main-id', seat: 'codex',
    actual: 'codex', workdir: '/work/repo', run_dir: '/runs/live', started: (now - 60_000) / 1000, timeout: 600, ro: false,
    claude_session: sessionId, claude_config_dir: claudeRoot }));
  const input = { seats: {}, roles: { write: [] as string[], review: [] as string[], draft: [] as string[] }, tasks: [],
    now, aiwState: dir, host: 'mac', alive: () => true,
    logicalBySessionId: (id: string) => id === 'main-id' ? 'main' : undefined, activity: true };
  // A throwing process table reads as empty: the row stays listed.
  const failedTable = seatStatus({ ...input, processes: () => { throw new Error('ps failed'); } });
  assert.equal(failedTable.dispatches.filter(dispatch => dispatch.state === 'running').length, 1);
  // A throwing activity reader only drops the activity.
  const failedReader = seatStatus({ ...input, processes: () => [], activityOf: () => { throw new Error('activity failed'); } });
  const running = failedReader.dispatches.filter(dispatch => dispatch.state === 'running');
  assert.equal(running.length, 1);
  assert.ok(running.every(dispatch => !(dispatch.state === 'running' && dispatch.activity)));
});

test('dispatchActivity: a matched codex rollout path is cached by pid and started', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw'), words = say();
  const dir = join(aiwState, 'codex-home', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  const write = (name: string, file: string) => writeFileSync(join(dir, name), [
    JSON.stringify({ timestamp: at(base), type: 'session_meta', payload: { timestamp: at(base), cwd: '/work/repo' } }),
    JSON.stringify({ timestamp: at(base + 1000), type: 'response_item',
      payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', `cat ${file}`] }) } }),
  ].join('\n') + '\n');
  write('rollout-2026-11-17T09-00-00-one.jsonl', 'one.ts');
  const input = { started: base, pid: 70, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root, now: base + 60_000,
    processes: () => [{ pid: 70, ppid: 1, args: 'python3 /x/ai_worker.py codex-sol /work/repo' }] };
  const first = dispatchActivity(input);
  assert.deepEqual(first?.steps.map(step => step.text), [words.dispatchRead('one.ts')]);
  // A second matching rollout would make the answer ambiguous; the cached path wins.
  write('rollout-2026-11-17T09-00-01-two.jsonl', 'two.ts');
  assert.deepEqual(dispatchActivity(input), first);
});

test('dispatchActivity: a long file name with a secret mid-word shows no name at all', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), claudeRoot = join(root, '.claude'), words = say();
  const long = 'k'.repeat(20) + 'sk-test-FAKE123456789' + 'z'.repeat(20) + '.ts';
  writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Read', { file_path: '/work/repo/' + long }),
    claudeLine(base + 2000, 'Bash', { command: 'cat src/' + long })]);
  const activity = dispatchActivity({ started: base, claudeSession: sessionId, claudeConfigDir: claudeRoot, home: root, now: base + 60_000 });
  assert.deepEqual(activity?.steps.map(step => step.text), [words.dispatchRead('')]);
  assert.ok(!JSON.stringify(activity).includes('sk-test'));
});

test('dispatchActivity: comments, option values, argv elements with spaces and odd words never show as a file name', t => {
  resetLangForTest('zh-Hans');
  const root = home(t), claudeRoot = join(root, '.claude'), words = say();
  const one = (input: unknown): string | undefined => {
    resetActivityCacheForTest();
    writeClaude(claudeRoot, sessionId, [claudeLine(base + 1000, 'Bash', input)]);
    return dispatchActivity({ started: base, claudeSession: sessionId, claudeConfigDir: claudeRoot, home: root, now: base + 60_000 })?.steps[0]?.text;
  };
  const plain = words.dispatchRead('');
  for (const command of ['ls # hunter2secret', 'ls -la # token hunter2.secret', 'less -p hunter2abc', 'less +/hunter2abc', 'nl -s hunter2.abc',
    'ls --hide hunter2abc', 'ls\rhunter2.abc', 'cat ghp_abcdefghijklmnopqrstuvwx', 'cat 0123456789abcdef0123456789abcdef',
    'cat eyJhbGciOiJIUzI1NiJ9.eyJzdWIi', 'cat README'])
    assert.equal(one({ command }), plain, command);
  assert.equal(one({ command: ['sed', '-n', 's/a b/hunter2abc x.y/p', 'file'] }), plain);
  assert.equal(one({ command: ['cat', 'my hunter2abc file.ts'] }), plain);
  assert.equal(one({ command: 'less +/secret.val' }), plain);
  assert.equal(one({ command: ['bash', '-lc', "sed -e 'a b.c'"] }), plain);
  assert.equal(one({ command: ['bash', '-lc', 'cd /r && cat a.ts'] }), words.dispatchRead('a.ts'));
  // What is still named: the last argument with an ordinary extension, or a dotfile.
  assert.equal(one({ command: 'less -p hunter2abc notes.md' }), words.dispatchRead('notes.md'));
  assert.equal(one({ command: 'head -c 100K big.bin' }), words.dispatchRead('big.bin'));
  assert.equal(one({ command: "sed -n '1,5p' src/a.test.ts" }), words.dispatchRead('a.test.ts'));
  assert.equal(one({ command: 'cd /repo && cat src/guard.ts # look' }), words.dispatchRead('guard.ts'));
  assert.equal(one({ command: 'cat ./.env' }), words.dispatchRead('.env'));
  assert.equal(one({ command: ['bash', '-lc', 'cat x.ts && echo S=hunter2abc'] }), words.dispatchRead('x.ts'));
  // A pathological line is classified in bounded time.
  const from = Date.now();
  one({ command: 'cd' + ' '.repeat(20_000) + 'x' + ' '.repeat(20_000) });
  assert.ok(Date.now() - from < 500, 'took ' + (Date.now() - from) + ' ms');
});

test('dispatchActivity: a dispatch with no codex rollout is not searched for again within 30 seconds', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), aiwState = join(root, 'aiw'), words = say();
  const dir = join(aiwState, 'codex-home', 'sessions', '2026', '11', '17');
  mkdirSync(dir, { recursive: true });
  const input = { started: base, pid: 71, workdir: '/work/repo', seat: 'codex-sol', aiwState, home: root,
    processes: () => [{ pid: 71, ppid: 1, args: 'python3 /x/ai_worker.py codex-sol /work/repo' }] };
  assert.equal(dispatchActivity({ ...input, now: base + 5_000 }), undefined);
  writeFileSync(join(dir, 'rollout-2026-11-17T09-00-00-late.jsonl'), [
    JSON.stringify({ timestamp: at(base), type: 'session_meta', payload: { timestamp: at(base), cwd: '/work/repo' } }),
    JSON.stringify({ timestamp: at(base + 1000), type: 'response_item',
      payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'cat one.ts'] }) } }),
  ].join('\n') + '\n');
  assert.equal(dispatchActivity({ ...input, now: base + 20_000 }), undefined);
  assert.deepEqual(dispatchActivity({ ...input, now: base + 40_000 })?.steps.map(step => step.text), [words.dispatchRead('one.ts')]);
});

test('dispatchActivity: steps read earlier stay when a long tool result pushes them out of the tail', t => {
  resetLangForTest('zh-Hans');
  resetActivityCacheForTest();
  const root = home(t), claudeRoot = join(root, '.claude'), words = say();
  const input = { started: base, claudeSession: sessionId, claudeConfigDir: claudeRoot, home: root, now: base + 60_000 };
  const first = [claudeLine(base + 1000, 'Read', { file_path: '/w/a.ts' }), claudeLine(base + 2000, 'Read', { file_path: '/w/b.ts' })];
  writeClaude(claudeRoot, sessionId, first);
  assert.deepEqual(dispatchActivity(input)?.steps.map(step => step.text), [words.dispatchRead('b.ts'), words.dispatchRead('a.ts')]);
  // A tool result larger than the tail that is read, then one more step.
  const big = JSON.stringify({ type: 'user', timestamp: at(base + 3000), message: { role: 'user', content: 'x'.repeat(300 * 1024) } });
  writeClaude(claudeRoot, sessionId, [...first, big, claudeLine(base + 4000, 'Grep', { pattern: 'p' })]);
  assert.deepEqual(dispatchActivity(input)?.steps.map(step => step.text),
    [words.dispatchSearch, words.dispatchRead('b.ts'), words.dispatchRead('a.ts')]);
});
