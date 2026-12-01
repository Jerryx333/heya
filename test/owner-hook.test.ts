import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { ownerHook } from '../src/owner-hook.ts';
const script = fileURLToPath(new URL('../deploy/owner-session-hook.sh', import.meta.url));
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-owner-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.heya/owner-sessions');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, HEYA_HOME: join(home, '.heya'), HEYA_OWNER_HOOK_TTY: 'ttys001', HEYA_HOOK_AGENT_PID: String(process.pid) };
  delete env.HEYA_AGENT_TOKEN; delete env.AIW_NESTED; delete env.CLAUDE_PROJECT_DIR;
  function run(event: string, extra: Record<string, unknown> = {}, vars: NodeJS.ProcessEnv = {}) {
    const input = JSON.stringify({ session_id: 'one', hook_event_name: event, cwd: '/repo/heya', ...extra });
    const r = spawnSync('/bin/sh', [script, 'claude'], { env: { ...env, ...vars }, input, encoding: 'utf8' });
    assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, ''); return r;
  }
  const state = () => readFileSync(join(root, 'one/state'), 'utf8').split('\n');
  return { home, root, env, run, state };
}
test('all transitions, denial, metadata, body selection and byte limits; timing', t => {
  const f = fixture(t);
  f.run('SessionStart');
  f.run('UserPromptSubmit'); assert.equal(f.state()[0], 'working');
  const begin = performance.now();
  f.run('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'echo <hello> & "world"' } });
  t.diagnostic(`单事件 PermissionRequest: ${(performance.now() - begin).toFixed(2)} ms`);
  assert.equal(f.state()[0], 'waiting'); assert.equal(f.state().slice(7).join('\n'), 'echo <hello> & "world"');
  const waiting = f.state(); f.run('SessionStart'); assert.deepEqual(f.state(), waiting);
  // No post-tool event after a rejected approval: state stays waiting.
  assert.equal(f.state()[0], 'waiting'); f.run('UserPromptSubmit'); assert.equal(f.state()[0], 'working');
  for (const event of ['PostToolUse', 'PostToolUseFailure']) {
    f.run('PermissionRequest'); f.run(event); assert.equal(f.state()[0], 'working');
    const old = f.state(); f.run(event); assert.deepEqual(f.state(), old);
  }
  f.run('PermissionRequest', { tool_name: 'Edit', tool_input: { file_path: '/a\nb' } });
  assert.equal(f.state().slice(7).join('\n'), '/a\nb');
  f.run('PermissionRequest', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'first?' }, { question: 'second?' }] } });
  assert.equal(f.state().slice(7).join('\n'), 'first?');
  f.run('Stop', { last_assistant_message: 'x'.repeat(4000) });
  assert.equal(f.state()[0], 'done'); assert.equal(Buffer.byteLength(f.state().slice(7).join('\n')), 2000);
  f.run('StopFailure'); assert.equal(f.state().slice(7).join('\n'), '出错停下');
  f.run('SessionEnd'); assert.ok(!existsSync(join(f.root, 'one'))); assert.ok(existsSync(join(f.root, 'done.log')));
});
test('skip conditions, ps failure, invalid and oversized stdin, secret confinement', t => {
  const f = fixture(t);
  for (const vars of [{ HEYA_AGENT_TOKEN: 'fake' }, { AIW_NESTED: '1' }, { HEYA_OWNER_HOOK_TTY: '??' }]) {
    f.run('UserPromptSubmit', {}, vars); assert.ok(!existsSync(join(f.root, 'one/state')));
    if (vars.HEYA_OWNER_HOOK_TTY) assert.ok(existsSync(join(f.root, 'one/skip')));
  }
  rmSync(join(f.root, 'one'), { recursive: true });
  for (const agent_id of ['nested', null, {}, []]) { f.run('UserPromptSubmit', { agent_id }); assert.ok(!existsSync(join(f.root, 'one/state'))); }
  const vars: NodeJS.ProcessEnv = { ...f.env, HEYA_HOOK_AGENT_PID: '99999999' }; delete vars.HEYA_OWNER_HOOK_TTY;
  const r = spawnSync('/bin/sh', [script, 'codex'], { env: vars, input: JSON.stringify({ session_id: 'failed-ps', hook_event_name: 'UserPromptSubmit' }), encoding: 'utf8' });
  assert.equal(r.stdout + r.stderr, ''); assert.equal(r.status, 0);
  assert.ok(!existsSync(join(f.root, 'failed-ps/skip'))); assert.ok(existsSync(join(f.root, 'failed-ps/state')));
  for (const input of ['not json', '{', JSON.stringify({ session_id: '../escape', hook_event_name: 'Stop' })]) {
    const bad = spawnSync('/bin/sh', [script, 'claude'], { env: f.env, input, encoding: 'utf8' });
    assert.equal(bad.status, 0); assert.equal(bad.stdout + bad.stderr, '');
  }
  f.run('Stop', { last_assistant_message: 'z'.repeat(1100000) });
  assert.equal(f.state()[0], 'done');
  const secret = 'fake-owner-secret-123456';
  f.run('PermissionRequest', { tool_name: 'Bash', tool_input: { command: secret, ignored: 'never stored' } });
  assert.ok(readFileSync(join(f.root, 'one/state'), 'utf8').includes(secret));
  assert.equal(statSync(join(f.root, 'one/state')).mode & 0o777, 0o600);
  assert.equal(statSync(join(f.root, 'one')).mode & 0o777, 0o700);
  assert.ok(!readFileSync(join(f.root, 'one/state'), 'utf8').includes('never stored'));
  assert.deepEqual(readdirSync(join(f.root, 'one')), ['state']);
  assert.ok(!existsSync(join(f.root, 'done.log')) || !readFileSync(join(f.root, 'done.log'), 'utf8').includes(secret));
});
test('concurrent whole writes, log append and trim, cleanup throttle and dump liveness', async t => {
  const f = fixture(t); f.run('PermissionRequest');
  const begin = performance.now();
  await Promise.all(Array.from({ length: 10 }, (_, i) => new Promise<void>((resolve, reject) => {
    const child = spawn('/bin/sh', [script, 'claude'], { env: f.env });
    let output = ''; child.stdout.on('data', x => output += x); child.stderr.on('data', x => output += x);
    child.on('error', reject); child.on('close', code => { try { assert.equal(code, 0); assert.equal(output, ''); resolve(); } catch (e) { reject(e); } });
    child.stdin.end(JSON.stringify({ session_id: 'one', hook_event_name: i % 2 ? 'Stop' : 'PostToolUse', cwd: '/repo/heya', last_assistant_message: 'complete' }));
  })));
  t.diagnostic(`10 并发事件: ${(performance.now() - begin).toFixed(2)} ms`);
  assert.equal(f.state().length, 8); assert.ok(['done', 'working'].includes(f.state()[0]));
  assert.equal(readFileSync(join(f.root, 'done.log'), 'utf8').trim().split('\n').length, 5);
  writeFileSync(join(f.root, 'done.log'), '1\tone\tclaude\theya\n'.repeat(18000));
  f.run('Stop'); assert.ok(statSync(join(f.root, 'done.log')).size <= 65536);
  assert.ok(readFileSync(join(f.root, 'done.log'), 'utf8').split('\n').slice(0, -1).every(line => /^\d+\tone\tclaude\theya$/.test(line)));
  assert.ok(readFileSync(join(f.root, 'done.log'), 'utf8').endsWith('\tone\tclaude\theya\n'));
  const expired = join(f.root, 'expired'); mkdirSync(expired);
  const expiredState = f.state(); expiredState[1] = '1'; writeFileSync(join(expired, 'state'), expiredState.join('\n'));
  const dead = join(f.root, 'dead'); mkdirSync(dead); writeFileSync(join(dead, 'state'), 'working\n1\nclaude\n99999999\nwrong\n/repo\n\n');
  writeFileSync(join(f.root, '.cleaned'), String(Date.now()));
  f.run('SessionStart', { session_id: 'fresh' }); assert.ok(existsSync(dead));
  writeFileSync(join(f.root, '.cleaned'), '0'); f.run('SessionStart', { session_id: 'fresh' });
  // Cleanup runs in the background so the agent's start is not held up.
  for (let i = 0; i < 100 && (existsSync(dead) || existsSync(expired)); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(!existsSync(dead)); assert.ok(!existsSync(expired));
  f.run('UserPromptSubmit');
  const dump = (since?: string) => spawnSync('/bin/sh', [script, 'dump', ...since === undefined ? [] : [since]], { env: f.env, encoding: 'utf8' });
  let r = dump('0'); assert.equal(r.stderr, '');
  const parts = r.stdout.split('\0'); assert.equal(parts[0], 'state'); assert.equal(parts[1], 'one'); assert.equal(parts[2], readFileSync(join(f.root, 'one/state'), 'utf8')); assert.equal(parts[3], 'done');
  let lines = f.state(); lines[4] = 'wrong start'; writeFileSync(join(f.root, 'one/state'), lines.join('\n'));
  assert.equal(dump().stdout, '');
  lines[0] = 'done'; writeFileSync(join(f.root, 'one/state'), lines.join('\n')); assert.ok(dump().stdout.includes('one\0done'));
  assert.ok(!dump(String(Date.now() + 10000)).stdout.split('\0').at(-2));
});
test('install/uninstall preserve other hooks, backups, repeatability, missing script command', t => {
  const f = fixture(t);
  const original = { env: { KEEP: 'yes' }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }], Stop: [{ matcher: '*', hooks: [{ type: 'command', command: ': other-agent-hook-form=1; ' + 'x'.repeat(50000) }] }] } };
  for (const [dir, file] of [['.claude', 'settings.json'], ['.codex', 'hooks.json']]) {
    mkdirSync(join(f.home, dir)); writeFileSync(join(f.home, dir, file), JSON.stringify(original));
  }
  const run = (action: string) => { const r = spawnSync('/bin/sh', [script, action], { env: f.env, encoding: 'utf8' }); assert.equal(r.status, 0); assert.equal(r.stdout + r.stderr, ''); };
  run('install');
  const installed = readFileSync(join(f.home, '.claude/settings.json'), 'utf8'); run('install'); assert.equal(readFileSync(join(f.home, '.claude/settings.json'), 'utf8'), installed);
  const value = JSON.parse(installed); assert.deepEqual(value.hooks.PreToolUse, original.hooks.PreToolUse); assert.deepEqual(value.hooks.Stop[0], original.hooks.Stop[0]); assert.deepEqual(value.env, original.env);
  assert.equal(Object.keys(value.hooks).length, 9);
  const hook = value.hooks.SessionStart[0].hooks[0]; assert.equal(hook.timeout, 5); assert.ok(hook.command.startsWith(': heya-owner-session-hook=1;'));
  rmSync(join(f.root, 'hook.sh'));
  const missing = spawnSync('/bin/sh', ['-c', hook.command], { env: f.env, encoding: 'utf8' }); assert.equal(missing.status, 0); assert.equal(missing.stdout + missing.stderr, '');
  run('uninstall'); run('uninstall');
  for (const [dir, file] of [['.claude', 'settings.json'], ['.codex', 'hooks.json']]) {
    const final = JSON.parse(readFileSync(join(f.home, dir, file), 'utf8'));
    assert.deepEqual(final.env, original.env); assert.deepEqual(final.hooks.PreToolUse, original.hooks.PreToolUse); assert.deepEqual(final.hooks.Stop, original.hooks.Stop);
    assert.ok(!JSON.stringify(final).includes('heya-owner-session-hook=1'));
    assert.ok(readdirSync(join(f.home, dir)).filter(x => x.includes('.heya-backup-')).length >= 4);
  }
  // Missing configs get valid minimal structures and the copied script is private.
  rmSync(join(f.home, '.claude'), { recursive: true }); rmSync(join(f.home, '.codex'), { recursive: true }); run('install');
  assert.equal(statSync(join(f.root, 'hook.sh')).mode & 0o777, 0o600);
  assert.equal(Object.keys(JSON.parse(readFileSync(join(f.home, '.codex/hooks.json'), 'utf8')).hooks).length, 6);
});
test('install fails as a whole: a bad second config leaves the first untouched and exits non-zero', t => {
  const f = fixture(t);
  const claude = JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } });
  mkdirSync(join(f.home, '.claude')); writeFileSync(join(f.home, '.claude/settings.json'), claude);
  mkdirSync(join(f.home, '.codex')); writeFileSync(join(f.home, '.codex/hooks.json'), '{"hooks": [not json');
  for (const action of ['install', 'uninstall']) {
    const r = spawnSync('/bin/sh', [script, action], { env: f.env, encoding: 'utf8' });
    assert.notEqual(r.status, 0); assert.equal(r.stdout + r.stderr, '');
    assert.equal(readFileSync(join(f.home, '.claude/settings.json'), 'utf8'), claude);
    assert.equal(readFileSync(join(f.home, '.codex/hooks.json'), 'utf8'), '{"hooks": [not json');
    assert.deepEqual(readdirSync(join(f.home, '.claude')).sort(), ['settings.json']);
  }
});
test('CLI local and remote argument vectors, invalid hosts never execute', async () => {
  const calls: [string, string[]][] = [];
  const exec = async (file: string, args: string[]) => { calls.push([file, args]); };
  assert.match(await ownerHook(['install'], exec), /已安装/); assert.deepEqual(calls.pop(), ['/bin/sh', [script, 'install']]);
  for (const action of ['install', 'uninstall']) {
    await ownerHook([action, '--host', 'mac-b'], exec);
    assert.deepEqual(calls.splice(0), [
      ['/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'mac-b', 'mkdir -p -m 700 ~/.heya/owner-sessions']],
      ['/usr/bin/scp', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', script, 'mac-b:.heya/owner-sessions/hook.sh']],
      ['/usr/bin/ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'mac-b', `/bin/sh ~/.heya/owner-sessions/hook.sh ${action}`]],
    ]);
  }
  for (const host of ['-oProxyCommand=x', 'a;b', 'user@host', 'a b', 'a/b', '']) await assert.rejects(ownerHook(['install', '--host', host], exec), /用法/);
  assert.equal(calls.length, 0);
});
test('transcript path: kept for the conversation view, validated, rewritten only on change, kept when absent', t => {
  const f = fixture(t), path = join(f.root, 'one/transcript');
  const transcript = '/Users/x/.claude/projects/-repo-heya/one.jsonl';
  f.run('SessionStart', { transcript_path: transcript });
  assert.equal(readFileSync(path, 'utf8'), transcript + '\n');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const before = statSync(path);
  f.run('UserPromptSubmit', { transcript_path: transcript });
  assert.equal(statSync(path).ino, before.ino);
  for (const bad of ['relative/one.jsonl', '/x/one.json', '/x/a\nb.jsonl', '/x/a\tb.jsonl', '/' + 'a'.repeat(1100) + '.jsonl', 42]) {
    f.run('UserPromptSubmit', { transcript_path: bad });
    assert.equal(readFileSync(path, 'utf8'), transcript + '\n', String(bad));
  }
  f.run('Stop');
  assert.equal(readFileSync(path, 'utf8'), transcript + '\n');
  f.run('UserPromptSubmit', { transcript_path: '/Users/x/.codex/sessions/2026/10/29/rollout-one.jsonl' });
  assert.equal(readFileSync(path, 'utf8'), '/Users/x/.codex/sessions/2026/10/29/rollout-one.jsonl\n');
  assert.deepEqual(readdirSync(f.root).filter(name => /^\.(input|fields)\./.test(name)), []);
});

test('directory: where the session started, not where a cd took it; CLAUDE_PROJECT_DIR first', t => {
  const f = fixture(t);
  const done = () => readFileSync(join(f.root, 'done.log'), 'utf8').trim().split('\n').at(-1)!.split('\t')[3];
  f.run('SessionStart', { cwd: '/repo/heya-confirm' });
  f.run('UserPromptSubmit', { cwd: '/repo/heya-confirm' });
  f.run('Stop', { cwd: '/repo/heya-confirm/apps/desktop' });
  assert.equal(f.state()[5], '/repo/heya-confirm');
  assert.equal(done(), 'heya-confirm');
  f.run('UserPromptSubmit', { cwd: '/repo/heya-confirm/apps/desktop' }, { CLAUDE_PROJECT_DIR: '/repo/heya' });
  assert.equal(f.state()[5], '/repo/heya');
  f.run('Stop', { cwd: '/elsewhere' }, { CLAUDE_PROJECT_DIR: 'relative' });
  assert.equal(f.state()[5], '/repo/heya');
  assert.equal(done(), 'heya');
});
