import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { checkLocalAlert, enqueueLocalAlert } from '../src/store/local-alerts.ts';
import { Store } from '../src/store/index.ts';
import { listenHookSocket } from '../src/agent/hook-socket.ts';
import { renderWatchdogAgent } from '../src/daemon/launchd.ts';

const label = 'ai.heya.peer-daemon';
function fixture(t: TestContext) {
  const user = mkdtempSync('/tmp/heya-wd-');
  t.after(() => rmSync(user, { recursive: true, force: true }));
  const home = join(user, '.heya-peer'), bin = join(user, 'bin');
  const agents = join(user, 'Library', 'LaunchAgents');
  mkdirSync(bin);
  mkdirSync(home);
  mkdirSync(agents, { recursive: true });
  const plist = join(agents, label + '.plist');
  writeFileSync(plist, '');
  const script = join(bin, 'heya-watchdog');
  copyFileSync(new URL('../bin/heya-watchdog', import.meta.url), script);
  chmodSync(script, 0o755);
  copyFileSync(new URL('../bin/launchd-safe', import.meta.url), join(bin, 'launchd-safe'));
  chmodSync(join(bin, 'launchd-safe'), 0o755);
  function fake(name: string, text: string) { writeFileSync(join(bin, name), '#!/bin/sh\n' + text, { mode: 0o755 }); }
  fake('launchctl', `
case $1 in
  print-disabled) [ ! -f "$HEYA_HOME/disabled" ] || echo '"${label}" => disabled' ;;
  print) [ "$2" = "gui/$(id -u)/${label}" ] || exit 99
         cat "$HEYA_HOME/loaded" 2>/dev/null ;;
  bootstrap) [ "$2" = "gui/$(id -u)" ] && [ "$3" = "$HOME/Library/LaunchAgents/${label}.plist" ] || exit 99
             echo bootstrap >> "$HEYA_HOME/calls"
             if [ -f "$HEYA_HOME/fail-once" ]; then
               rm "$HEYA_HOME/fail-once"
               echo '5: Input/output error' >&2
               exit 5
             fi
             echo 'pid = 2345' > "$HEYA_HOME/loaded" ;;
  kickstart) [ "$2" = -k ] && [ "$3" = "gui/$(id -u)/${label}" ] || exit 99
             echo kickstart >> "$HEYA_HOME/calls"
             [ ! -f "$HEYA_HOME/kickstart-fails" ] ;;
  *) exit 99 ;;
esac
`);
  fake('heya', 'echo "$*" >> "$HEYA_HOME/notifications"; exit "${ALERT_RC:-0}"\n');
  fake('osascript', 'echo fallback >> "$HEYA_HOME/notifications"\n');
  fake('sleep', 'exit 0\n');
  fake('ps', `case "$4" in
  etime=) if [ -f "$HEYA_HOME/age" ]; then cat "$HEYA_HOME/age"; else echo 10:00; fi ;;
  lstart=) [ -f "$HEYA_HOME/process-start" ] && cat "$HEYA_HOME/process-start" ;;
esac
`);
  const env = { HOME: user, HEYA_HOME: home, LAUNCHD_SAFE_WAIT: '3', PATH: `${bin}:/usr/bin:/bin` };
  const run = (overrides: Record<string, string> = {}) => execFileSync(script, [label], { env: { ...env, ...overrides } });
  const runWhilePausedLockHeld = () => execFileSync('/bin/sh', ['-c',
    'exec 7>> "$HEYA_HOME/watchdog.pause.lock"; lockf -t 0 7 && "$1" "$2"', 'sh', script, label], { env });
  const runHook = (mode = 'hook') => new Promise<void>((ok, fail) => {
    const child = spawn(script, [label, mode], { env, stdio: 'ignore' });
    child.on('error', fail);
    child.on('exit', code => code === 0 ? ok() : fail(new Error(`watchdog exit ${code}`)));
  });
  const put = (name: string, content = '') => writeFileSync(join(home, name), content);
  const remove = (name: string) => rmSync(join(home, name), { force: true });
  const read = (name: string) => {
    try { return readFileSync(join(home, name), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
  };
  return { home, user, run, runHook, runWhilePausedLockHeld, put, remove, read };
}

test('未加载时 bootstrap，alert 返回 2 时发系统通知', t => {
  const f = fixture(t);
  f.run({ ALERT_RC: '2' });
  assert.equal(f.read('calls'), 'bootstrap\n');
  assert.match(f.read('logs/watchdog.log'), /bootstrap 已恢复注册/);
  assert.match(f.read('notifications'), /alert heya-watchdog\..*\nfallback\n$/);
});

test('首次 bootstrap 报 I/O 错误，重试成功', t => {
  const f = fixture(t);
  f.put('fail-once');
  f.run();
  assert.equal(f.read('calls'), 'bootstrap\nbootstrap\n');
  assert.match(f.read('logs/watchdog.log'), /5: Input\/output error[\s\S]*bootstrap 已恢复注册/);
});

test('连续四次无 PID 才 kickstart，健康巡检清除计数', t => {
  const f = fixture(t);
  f.put('loaded');
  f.run();
  f.put('loaded', 'pid = 2345\n');
  f.run();
  f.put('loaded');
  for (let i = 0; i < 3; i++) f.run();
  assert.equal(f.read('calls'), '');
  f.run();
  assert.equal(f.read('calls'), 'kickstart\n');
});

test('备用机、launchd 停用及未到期的暂停文件阻止恢复', t => {
  const f = fixture(t);
  const standby = join(f.user, '.heya-standby');
  mkdirSync(standby);
  writeFileSync(join(standby, 'ACTIVE'), '');
  f.run();
  rmSync(join(standby, 'ACTIVE'));
  f.put('disabled');
  f.run();
  f.remove('disabled');
  f.put('watchdog.pause', String(Math.floor(Date.now() / 1000) + 60));
  f.run();
  assert.equal(f.read('calls'), '');
  assert.equal(f.read('notifications'), '');
  f.put('watchdog.pause', String(Math.floor(Date.now() / 1000) - 1));
  f.run();
  assert.equal(f.read('calls'), 'bootstrap\n');
});

test('滚动十分钟内同一动作最多三轮，限流只提示一次', t => {
  const f = fixture(t);
  for (let i = 0; i < 5; i++) { f.remove('loaded'); f.run(); }
  assert.equal(f.read('calls'), 'bootstrap\n'.repeat(3));
  assert.equal(f.read('logs/watchdog.log').match(/达到 10 分钟内 3 次上限/g)?.length, 1);
  f.put(`.watchdog-${label}.bootstrap`, String(Math.floor(Date.now() / 1000) - 601));
  f.run();
  assert.equal(f.read('calls'), 'bootstrap\n'.repeat(4));
});

test('实际 Unix socket 探活不交给守卫、不唤醒路由，关闭后连续四次失败触发恢复', async t => {
  const f = fixture(t);
  f.put('loaded', 'pid = 2345\n');
  f.put('watchdog.mode', '2345 hook\n');
  let requests = 0, wakes = 0;
  const socket = await listenHookSocket(f.home, () => { wakes++; }, async () => {
    requests++;
    return { decision: 'deny' };
  });
  try { for (let i = 0; i < 4; i++) await f.runHook('auto'); }
  finally { await socket.close(); }
  assert.equal(requests, 0);
  assert.equal(wakes, 0);
  assert.equal(f.read('calls'), '');
  for (let i = 0; i < 4; i++) await f.runHook('auto');
  assert.equal(f.read('calls'), 'kickstart\n');
});

test('peer watchdog 模板使用 peer 的状态目录、标签和探活方式', () => {
  const plist = renderWatchdogAgent('/tmp/peer & state', { checkout: '/tmp/heya-live', peer: true, executable: '/node' });
  assert.match(plist, /<key>Label<\/key><string>ai\.heya\.peer-watchdog<\/string>/);
  assert.match(plist, /heya-watchdog<\/string><string>ai\.heya\.peer-daemon<\/string><string>auto<\/string>/);
  assert.match(plist, /<key>StartInterval<\/key><integer>30<\/integer>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(plist, /StandardErrorPath<\/key><string>\/tmp\/peer &amp; state\/logs\/watchdog.err.log/);
});

test('远程安装从现有 peer daemon 的 plist 取 Node、checkout 和 HEYA_HOME', async t => {
  const { peerWatchdogSetup } = await import('../src/agent/remote-setup.ts');
  const f = fixture(t);
  const checkout = join(f.user, 'live checkout');
  const node = join(f.user, 'peer-node');
  mkdirSync(join(checkout, 'bin'), { recursive: true });
  writeFileSync(join(checkout, 'bin', 'heya-watchdog'), '', { mode: 0o755 });
  writeFileSync(node, `#!/bin/sh
set -eu
[ "$1" = "$PWD/src/cli.ts" ] && [ "$2" = launchd ] && [ "$3" = render ] && [ "$4" = peer-watchdog ]
[ "$HEYA_HOME" = "$HOME/.heya-peer" ]
printf '%s\\n' '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>ai.heya.peer-watchdog</string></dict></plist>'
`, { mode: 0o755 });
  const agents = join(f.user, 'Library', 'LaunchAgents');
  writeFileSync(join(agents, label + '.plist'), `<?xml version="1.0"?><plist version="1.0"><dict>
<key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>gate</string><string>peer-daemon</string><string>${node}</string><string>${checkout}/src/cli.ts</string><string>daemon</string></array>
<key>EnvironmentVariables</key><dict><key>HEYA_HOME</key><string>${f.home}</string></dict></dict></plist>`);
  assert.equal(execFileSync('/bin/sh', ['-s'], { input: peerWatchdogSetup, env: { HOME: f.user, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }), 'rendered\n');
  assert.match(readFileSync(join(agents, 'ai.heya.peer-watchdog.plist'), 'utf8'), /ai\.heya\.peer-watchdog/);
});

test('冷备让位、干净退出和启动宽限不触发 kickstart', async t => {
  const f = fixture(t);
  f.put('standby.json', '{"host":"peer","marker":"takeover"}');
  f.put('loaded', 'state = not running\nlast exit code = 0\n');
  for (let i = 0; i < 5; i++) f.run();
  f.remove('loaded');
  f.put('standby.yielded');
  f.run();
  assert.equal(f.read('calls'), '');
  f.remove('standby.yielded');
  f.put('loaded', 'pid = 2345\n');
  f.put('age', '04:59');
  for (let i = 0; i < 5; i++) await f.runHook();
  assert.equal(f.read('calls'), '');
});

test('已脱离注册的旧进程仍在时，ensure 不尝试注册', t => {
  const f = fixture(t);
  f.put('loaded', 'pid = 2345\n');
  f.put('process-start', 'Fri Nov 27 09:00:00 2026    \n');
  f.run();
  f.remove('loaded');
  assert.throws(() => f.run());
  assert.equal(f.read('calls'), '');
  f.remove('process-start');
  f.run();
  assert.equal(f.read('calls'), 'bootstrap\n');
});

test('恢复失败单独告警，返回 3 时发系统通知', t => {
  const f = fixture(t);
  f.put('loaded');
  f.run({ HEYA_WATCHDOG_FAILURES: '1' });
  f.put('kickstart-fails');
  assert.throws(() => f.run({ HEYA_WATCHDOG_FAILURES: '1', ALERT_RC: '3' }));
  const keys = [...f.read('notifications').matchAll(/^alert (\S+)/gm)].map(match => match[1]!);
  assert.deepEqual(keys, ['heya-watchdog.peer.kickstart.ok', 'heya-watchdog.peer.kickstart.failed']);
  assert.match(f.read('notifications'), /fallback\n$/);
  const store = new Store(join(f.home, 'heya.db'));
  t.after(() => store.close());
  store.setEventOutlets({ ownerUserId: 'owner' });
  const now = Date.now();
  for (const [i, key] of keys.entries()) {
    assert.equal(checkLocalAlert(key, '标题', '正文'), undefined);
    assert.equal(enqueueLocalAlert(store, { key, title: '标题', body: '正文', outlet: 'owner' }, now + i).status, 'queued');
  }
});

test('坏暂停文件记一次告警，日志达到上限时轮转', t => {
  const f = fixture(t);
  f.put('watchdog.pause', 'invalid');
  mkdirSync(join(f.home, 'logs'));
  f.put('logs/watchdog.log', 'x'.repeat(1024 * 1024));
  f.run();
  f.run();
  assert.equal(f.read('logs/watchdog.log.1').length, 1024 * 1024);
  assert.equal(f.read('logs/watchdog.log').match(/格式无效/g)?.length, 1);
  assert.match(f.read('notifications'), /heya-watchdog.peer.pause.invalid/);
  assert.equal(f.read('calls'), '');
});

test('墙钟回拨后限流窗口不会因未来时间无限延长', t => {
  const f = fixture(t);
  const history = `.watchdog-${label}.bootstrap`;
  const future = Math.floor(Date.now() / 1000) + 3600;
  f.put(history, (future + '\n').repeat(3));
  f.run();
  assert.equal(f.read('calls'), '');
  assert.ok(f.read(history).trim().split('\n').every(value => Number(value) < future));
});

test('维护方持有暂停锁时 watchdog 不恢复', t => {
  const f = fixture(t);
  f.runWhilePausedLockHeld();
  assert.equal(f.read('calls'), '');
  f.run();
  assert.equal(f.read('calls'), 'bootstrap\n');
});
