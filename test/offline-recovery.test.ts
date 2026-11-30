import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { offlineRecovery } from '../src/agent/offline-recovery.ts';

test('失联恢复白名单只接受一条完整且参数受限的命令', t => {
  const home = realpathSync(mkdtempSync('/tmp/heya-offline-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'checkout'), uid = 501;
  for (const dir of ['Library/LaunchAgents', '.heya-peer/logs', '.heya/logs']) mkdirSync(join(home, dir), { recursive: true });
  const plist = '~/Library/LaunchAgents/ai.heya.peer-daemon.plist';
  writeFileSync(join(home, plist.slice(2)), '');
  writeFileSync(join(home, '.heya-peer/logs/daemon.err.log'), '');
  writeFileSync(join(home, '.heya/logs/watchdog.log'), '');
  symlinkSync('/etc/passwd', join(home, '.heya/logs/outside.log'));
  const print = 'launchctl print gui/501/ai.heya.peer-daemon';
  const bootstrap = `launchctl bootstrap gui/501 ${plist}`;
  const allowed = [print, bootstrap, 'launchctl list ai.heya.daemon', '/bin/launchctl kickstart -k gui/501/ai.heya.daemon',
    'heya status', 'heya status --json', 'heya doctor --json', 'tail -n 100 ~/.heya-peer/logs/*', 'cat ~/.heya/logs/watchdog.log',
    'bin/heya-watchdog', './bin/heya-watchdog', join(root, 'bin/heya-watchdog')];
  const denied = [
    ...['; id', ' && id', ' | cat', ' || id', ' &', ' $(id)', ' `id`', '\nid', '\n', ' >file', ' # comment', '\\'].map(s => print + s),
    'launchctl print gui/502/ai.heya.daemon', 'launchctl print gui/501/com.apple.Finder',
    'launchctl list', 'launchctl bootout gui/501/ai.heya.daemon', 'launchctl kickstart -k system/ai.heya.daemon',
    `${bootstrap} ${plist}`, 'launchctl bootstrap gui/501 /tmp/ai.heya.daemon.plist',
    'launchctl bootstrap gui/501 ~/Library/LaunchAgents/../LaunchAgents/ai.heya.peer-daemon.plist',
    ...['hc', 'relay', 'standby-daemon'].map(label => `launchctl kickstart -k gui/501/ai.heya.${label}`),
    'heya doctor --heya --answer', 'heya daemon', 'HEYA_HOME=/tmp heya status --json',
    'cat ~/.heya/logs/outside.log', 'cat ~/.heya/logs/*', 'cat ~/.heya/logs/../config.json', 'tail -f ~/.heya/logs/watchdog.log',
    'cat ~/.heya-peer/logs/daemon.err.log /etc/passwd', '/tmp/bin/heya-watchdog', 'bin/heya-watchdog ai.heya.daemon',
  ];
  for (const command of allowed) assert.equal(offlineRecovery(command, home, root, root, uid), true, command);
  for (const command of denied) assert.equal(offlineRecovery(command, home, root, root, uid), false, command);
  assert.equal(offlineRecovery('bin/heya-watchdog', home, root, home, uid), false);
  assert.equal(offlineRecovery('bin/heya-watchdog', home, process.cwd(), '.', uid), true);
});

test('真实 hook 仅在失联时放行恢复命令，后台在线仍执行原有拒绝', async t => {
  const { spawn } = await import('node:child_process');
  const { dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { buildGuard, writeGuard } = await import('../src/agent/guard.ts');
  const { markHandsoffSession, setHandsoff } = await import('../src/agent/handsoff-flag.ts');
  const { hashAgentToken } = await import('../src/agent/token.ts');
  const { listenHookSocket } = await import('../src/agent/hook-socket.ts');
  const uid = process.getuid?.();
  if (uid === undefined) return t.skip('需要 POSIX 用户 ID');
  const root = realpathSync(mkdtempSync('/tmp/heya-guard-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.heya-peer');
  const logfile = join(home, 'logs/selfheal-test-1383.log');
  mkdirSync(join(home, 'logs'), { recursive: true });
  writeFileSync(logfile, 'fixture\n');
  const guard = buildGuard({}, [], 60_000);
  writeGuard(home, guard);
  setHandsoff(home, true);
  markHandsoffSession(home, hashAgentToken('test-only'));
  writeFileSync(join(home, 'agent/shadow-on'), '');
  const hook = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
  const runHook = (call: Record<string, unknown>, flags: string[]) => new Promise<string>((ok, fail) => {
    const child = spawn(hook, ['PreToolUse', '1', '2500', ...flags], {
      env: { HOME: root + '/', HEYA_HOME: home, HEYA_AGENT_TOKEN: 'test-only', HEYA_TEST_PRETOOL_RESTART_MS: '0',
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
    });
    let output = '', stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.on('error', fail);
    child.on('close', code => code === 0 ? ok(output) : fail(new Error(`hook exit ${code}: ${stderr}`)));
    child.stdin.end(JSON.stringify({ session_id: 'test', ...call }));
  });
  const commands = (command: string, flags = ['--locked'], description?: string) =>
    runHook({ tool_name: 'Bash', tool_input: { command, description } }, flags);
  const print = `launchctl print gui/${uid}/ai.heya.daemon`;
  const kickstart = `launchctl kickstart -k gui/${uid}/ai.heya.daemon`;
  const cat = `cat ${logfile}`;
  assert.equal(await commands(cat), '');
  assert.equal(await commands(cat, []), '');
  const watchdog = fileURLToPath(new URL('../bin/heya-watchdog', import.meta.url));
  assert.equal(await commands(watchdog, ['--locked']), '');
  assert.match(await commands(cat, ['--locked', '--hosted']), /后台暂时连不上/);
  assert.match(readFileSync(join(home, 'agent/guard-denied.log'), 'utf8'), /daemon-unreachable Bash/);
  assert.equal(await commands(print), '');
  assert.equal(await commands(kickstart), '');
  assert.match(await commands(print, ['--locked', '--hosted']), /后台暂时连不上/);
  assert.match(await commands(`${print} && id`), /后台暂时连不上/);
  const content = 'x'.repeat(1_100_000);
  assert.match(await commands(cat, [], content), /请求过大/);
  assert.match(await commands(kickstart, ['--locked'], content), /"permissionDecision":"deny"/);
  let readonly = false, receivedPath: unknown, receivedHandsoff: unknown;
  const socket = await listenHookSocket(home, () => {}, async request => {
    if (request.op !== 'progress') {
      receivedHandsoff = request.payload.handsoff;
      return { decision: 'deny', reason: '在线拒绝' };
    }
    const roundCall = request.payload.round_call as { tool_input?: { file_path?: string } } | undefined;
    receivedPath = roundCall?.tool_input?.file_path;
    return readonly ? { round_readonly: true, decision: 'deny', reason: '本轮只读' } : {};
  });
  try {
    assert.match(await commands(cat), /在线拒绝/);
    assert.match(await commands(watchdog, ['--locked']), /在线拒绝/);
    assert.equal(receivedHandsoff, true);
    setHandsoff(home, false);
    assert.match(await commands(print), /在线拒绝/);
    const file_path = join(root, 'big.json');
    const write = { tool_name: 'Write', tool_input: { file_path, content }, cwd: root };
    assert.equal(await runHook(write, []), '');
    assert.equal(receivedPath, file_path);
    const oversized = await runHook(write, ['--locked']);
    assert.match(oversized, /"permissionDecision":"deny"/);
    assert.match(oversized, /请求过大/);
    readonly = true;
    assert.match(await commands(cat, []), /本轮只读/);
    assert.match(await commands(cat), /本轮只读/);
    assert.match(await runHook(write, []), /本轮只读/);
    assert.match(await commands(kickstart, ['--locked'], content), /restart --if-idle/);
    assert.match(await commands(kickstart), /restart --if-idle/);
  } finally { await socket.close(); }
  writeFileSync(join(home, 'agent/guard.json'), JSON.stringify({
    ...guard, rules: [...guard.rules, { id: 'future', label: '新内置规则', tool: '^Bash$', builtin: 'future-rule' }],
  }));
  assert.equal(await commands(cat), '');
  assert.equal(await commands(cat, []), '');
  assert.match(await commands(`${cat} && id`, []), /看不懂新规则/);
  const disconnected = await listenHookSocket(home, () => {}, async () => { throw new Error('request cancelled'); });
  try {
    assert.match(await commands(print), /拒绝|后台/);
  } finally { await disconnected.close(); }
});
