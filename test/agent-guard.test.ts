import { settingsGuardRules } from '../src/settings/items.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiwCalls, buildGuard, dangerToolRules, guardPath, matchGuard, parseGuard, readGuard, simpleCommands, taskCloseCommand, writeGuard, type GuardFile } from '../src/agent/guard.ts';
import { scanDispatch } from '../src/agent/dispatch-scan.ts';
import { lockedToolRefusal } from '../src/agent/task-lock.ts';
import type { ToolConfig } from '../src/config/index.ts';

const tool = (level: ToolConfig['level'], argv: string[]): ToolConfig =>
  ({ description: 'x', argv, parameters: {}, required: [], level, timeoutMs: 1, maxOutputChars: 1 });
const tools: Record<string, ToolConfig> = {
  gate_read: tool('read', ['/opt/homebrew/bin/python3', '/x/gate-position-vouchers.py', '--cdp-port', '9471', '--dry-run', '--max', '{m}']),
  gate_use: tool('danger', ['/opt/homebrew/bin/python3', '/x/gate-position-vouchers.py', '--cdp-port', '9471', '--max', '{m}']),
  x_reply: tool('write', ['/opt/homebrew/bin/python3', '/x/x_use.py', 'reply', '--', '{tweet}', '{text}']),
  x_post: tool('danger', ['/opt/homebrew/bin/python3', '/x/x_use.py', 'post', '--', '{text}']),
  tap: tool('write', ['/x/phone-gateway', 'cmd', 'tap', '--args', '{args}']),
  tap_confirm: tool('danger', ['/x/phone-gateway', 'cmd', 'tap', '--args', '{args}']),
  notify: tool('danger', ['/usr/bin/env', 'A=1', '/x/notify-admin', '--actor', 'heya', 'person-archive', '{id}']),
};
const guard: GuardFile = buildGuard(tools, [{ label: 'deploy', tool: '^Bash$', command: '^deploy\\b' },
  { label: 'mcp send', tool: '^mcp__mail__', input: '"action":"send"' },
  { id: 'mail-send', label: '发邮件', tool: '^Bash$', command: String.raw`^mail-use\b.*\bemail\s+(?:send|reply)\b` }], 60_000);
const hit = (command: string) => matchGuard(guard, 'Bash', { command })?.id;

test('guard: aiw capabilities is a query, including paths and shell wrappers', () => {
  const configured = buildGuard({}, [], 1000, { seats: true });
  for (const command of ['aiw capabilities', './bin/aiw capabilities', '/opt/tools/aiw capabilities',
    'aiw capabilities --json', 'env aiw capabilities', 'bash -c "aiw capabilities"',
    'aiw status && aiw capabilities | cat']) {
    assert.equal(matchGuard(configured, 'Bash', { command }), undefined, command);
    assert.deepEqual(aiwCalls(command)?.calls, [], command);
    assert.deepEqual(scanDispatch(command, '/tmp', () => false, {}), { action: 'none' }, command);
  }
});

test('guard: capabilities does not exempt other commands or unknown names', () => {
  const configured = buildGuard({}, [], 1000, { seats: true });
  for (const command of ['aiw capabilities; aiw missing /tmp 30 brief.txt',
    'aiw capabilities && bash -c "aiw missing /tmp 30 brief.txt"',
    'aiw capabilities --json "$(aiw missing /tmp 30 brief.txt)"']) {
    assert.deepEqual(matchGuard(configured, 'Bash', { command })?.seats, ['missing'], command);
    assert.deepEqual(aiwCalls(command)?.calls.map(call => call.argv[1]), ['missing'], command);
    assert.equal(scanDispatch(command, '/tmp', () => false, {}).action, 'deny', command);
  }
  assert.deepEqual(matchGuard(configured, 'Bash', { command: 'aiw capabilities-extra' })?.seats, ['capabilities-extra']);
  assert.equal(matchGuard(configured, 'Bash', { command: 'aiw capabilities; sudo whoami' })?.id, 'sudo');
  assert.equal(matchGuard(configured, 'Bash', { command: 'aiw capabilities "' })?.id, 'unparseable');
  assert.match(lockedToolRefusal({ makers: ['openai'] }, [], 'Bash', { command: 'aiw capabilities' })!, /锁定任务不能用这个派单入口.*没有执行/);
});

test('guard: shell parsing keeps quoted text as data and follows nested commands', () => {
  assert.deepEqual(simpleCommands(`git commit -m "fix rm -rf handling" && echo 'sudo x'`),
    [['git', 'commit', '-m', 'fix rm -rf handling'], ['echo', 'sudo x']]);
  assert.deepEqual(simpleCommands(`echo "$(rm -rf /a)" | cat; ls\n pwd`), [['rm', '-rf', '/a'], ['echo', '$()'], ['cat'], ['ls'], ['pwd']]);
  assert.deepEqual(simpleCommands(`git commit -F - <<'EOF'\nrm -rf /\nsudo x\nEOF\ngit status 2>&1 >/dev/null`),
    [['git', 'commit', '-F', '-'], ['git', 'status']]);
  assert.equal(hit(`git commit -m "$(cat <<'EOF'\nrm -rf / and git push -f\nEOF\n)"`), undefined);
  assert.equal(hit('echo "unterminated'), 'unparseable');
});

test('guard: default rules and equivalent spellings', () => {
  // Recursive deletes are allowed. Sudo still requires approval.
  for (const command of ['rm -rf ~/x', 'rm -fr /Users/a', 'rm --recursive --force x', '/bin/rm -rf x', 'cd x && rm -rf build',
    'xargs -I {} rm -rf {}', 'find . -name x -delete', 'find . -exec rm -rf {} +', 'bash -c "rm -rf x"', 'eval rm -rf x', 'rm -rf "$TMPDIR/x"'])
    assert.equal(hit(command), undefined, command);
  assert.equal(hit('sudo rm -rf /'), 'sudo');
  for (const command of ['git push -f', 'git push --force origin main', 'git push --force-with-lease', 'git push origin +main',
    'git -C /repo push -uf origin x', 'git push origin main --force'])
    assert.equal(hit(command), 'git-force-push', command);
  for (const command of ['git push', 'git push -u origin feature-fix', 'git push --follow-tags', 'git push origin main', 'git -C /repo push origin main'])
    assert.equal(hit(command), 'repository-write', command);
  assert.equal(hit('git reset --hard HEAD~1'), 'git-reset-hard');
  assert.equal(hit('git reset --soft HEAD~1'), undefined);
  assert.equal(hit('git clean -fdx'), 'git-clean');
  assert.equal(hit('security find-generic-password -s x -w'), 'keychain-read');
  assert.equal(hit('security find-internet-password -gs x'), 'keychain-read');
  assert.equal(hit('security find-generic-password -s x'), undefined);
  assert.equal(hit('sudo ls'), 'sudo');
  // The remote command is one ssh argument; sudo inside it still asks.
  assert.equal(hit(`ssh oracle 'sudo -n sh ~/x.sh'`), 'remote-sudo');
  assert.equal(hit(`ssh -t host "cd /x && sudo systemctl reload nginx"`), 'remote-sudo');
  assert.equal(hit(`ssh host 'ls /etc/sudoers.d; cat ~/pseudo.txt'`), undefined);
  assert.equal(hit(`echo ssh host sudo`), undefined);
  assert.equal(hit(`rsync -rt --rsync-path='sudo -n rsync' oracle:/var/lib/x/ out/`), 'remote-sudo');
  // An owner's own tools are guarded by config rules; one with an id keeps it.
  assert.equal(hit('mail-use email send --to a'), 'mail-send');
  assert.equal(hit('/opt/x/bin/mail-use email reply 3'), 'mail-send');
  assert.equal(hit('mail-use email search --query x'), undefined);
  assert.equal(hit('deploy --prod'), 'config:0');
  assert.equal(matchGuard(guard, 'mcp__mail__run', { action: 'send', to: 'x' })?.id, 'config:1');
  // A named config rule comes before the danger tools' generic rules; numbered ones come last.
  assert.deepEqual(guard.rules.map(rule => rule.id).filter(id => !['task-close', 'autopilot-on', 'schedule-add', 'github-write', 'git-force-push', 'git-reset-hard', 'git-clean', 'keychain-read', 'sudo', 'remote-sudo', 'release', 'repository-write'].includes(id) && !id.startsWith('setting:')),
    ['mail-send', 'message-send', 'discord-send', 'wechat-send', 'feishu-send', 'feishu-chat-admin', 'bitwarden-read',
      'onepassword-read', 'profile-reveal', 'tool:gate_use', 'tool:x_post', 'tool:notify', 'config:0', 'config:1']);
  assert.equal(matchGuard(guard, 'Read', { file_path: '/etc/passwd' }), undefined);
});

test('guard: danger tools of config.tools keep the owner grading', () => {
  assert.deepEqual(dangerToolRules(tools).map(rule => rule.id), ['tool:gate_use', 'tool:x_post', 'tool:notify']);
  assert.equal(hit('/opt/homebrew/bin/python3 /x/gate-position-vouchers.py --cdp-port 9471 --dry-run --max 5'), undefined);
  assert.equal(hit('python3 /x/x_use.py post -- hello'), 'tool:x_post');
  assert.equal(hit('python3 /x/x_use.py reply -- 1 hi'), undefined);
  assert.equal(hit('/x/phone-gateway cmd tap --args {}'), undefined);
});

test('guard: file is atomic 0600, missing or invalid files read as unavailable', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-guard-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(readGuard(home), undefined);
  writeGuard(home, guard);
  assert.equal(statSync(join(home, 'agent', 'guard.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, 'agent')).mode & 0o777, 0o700);
  assert.deepEqual(readGuard(home), guard);
  for (const text of ['', '{', '{"v":1,"ttlMs":1,"rules":[]}', JSON.stringify({ ...guard, rules: [{ id: 'x', label: 'x', tool: '(' , command: 'x' }] }),
    JSON.stringify({ ...guard, v: 2 }), JSON.stringify({ ...guard, rules: [{ id: 'x', label: 'x', tool: 'x' }] })]) {
    assert.equal(parseGuard(text), undefined, text);
    writeFileSync(join(home, 'agent', 'guard.json'), text);
    assert.equal(readGuard(home), undefined);
  }
  rmSync(join(home, 'agent', 'guard.json'));
  writeFileSync(join(home, 'real.json'), JSON.stringify(guard));
  symlinkSync(join(home, 'real.json'), join(home, 'agent', 'guard.json'));
  assert.equal(readGuard(home), undefined);
});

test('guard: review regressions — control structures, wrapper long options, unquoted heredocs, git argv', () => {
  for (const command of ['if true; then git reset --hard; fi', 'for x in a; do git reset --hard; done', '! git reset --hard',
    'while false; do git push -f; done', 'if x; then :; else sudo ls; fi', '{ git reset --hard; }',
    'xargs --max-args 1 git reset --hard', 'env --chdir / git reset --hard', 'timeout --signal KILL 5 git push --force',
    'sudo --user root git reset --hard', 'nice -n 5 git clean -fd',
    'cat <<EOF\n$(git reset --hard)\nEOF', 'cat <<EOF\n`sudo ls`\nEOF', 'cat <<-EOF\n\tx $(git push -f) y\n\tEOF'])
    assert.ok(hit(command), command);
  for (const command of ["cat <<'EOF'\n$(git reset --hard)\nEOF", 'cat <<"EOF"\n`sudo ls`\nEOF', 'cat <<\\EOF\n$(sudo ls)\nEOF',
    'git commit -m "fix push -f regression"', 'git log --grep "reset --hard"', 'git -c core.x=y status', 'git show HEAD:push',
    'echo git push -f', 'xargs --max-args 1 echo hi'])
    assert.equal(hit(command), undefined, command);
  for (const command of ['git -c user.name=x push -f', 'git --git-dir=/r/.git push --force-with-lease=main', 'git push origin -- +main'])
    assert.equal(hit(command), 'git-force-push', command);
  assert.equal(hit('cat <<EOF\n$(git reset --hard\nEOF'), 'unparseable');
});

test('guard: heya task close is guarded under any path; only the bare command parses as a close request', () => {
  for (const command of ['/Users/demo/code/heya/bin/heya task close 3 已完成', 'heya task close 3', '"/path with space/bin/heya" task close 4',
    // First among the rules: chained with another guarded command, it is still the close that matches.
    'cd /x && heya task close 1', 'sudo heya task close 2', 'git reset --hard; heya task close 1', 'bash -c "heya task close 1"'])
    assert.equal(hit(command), 'task-close', command);
  for (const command of ['heya task list', 'heya task send 1 -', 'heya task start --title x -', 'echo heya task close 1',
    'git commit -m "heya task close 1"', 'heya task closeall 1', 'heyax task close 1'])
    assert.equal(hit(command), undefined, command);

  assert.deepEqual(taskCloseCommand('/Users/demo/code/heya/bin/heya task close 3 已完成'), { id: 3, reason: '已完成' });
  assert.deepEqual(taskCloseCommand('heya task close 12'), { id: 12, reason: '' });
  assert.deepEqual(taskCloseCommand('heya task close 7 "测试  都过了" 不用了 # 注释'), { id: 7, reason: '测试  都过了 不用了' });
  assert.deepEqual(taskCloseCommand('"/path with space/bin/heya" task close 999999999 好了'), { id: 999_999_999, reason: '好了' });
  for (const command of ['heya task close 1 && echo ok', 'heya task close 1; heya task close 2', 'heya task close 1\nheya task close 2',
    'echo 1 | heya task close 1', 'heya task close 1 "$(cat reason.txt)"', 'heya task close 1 `whoami`', 'bash -c "heya task close 1"',
    'eval heya task close 1', 'sudo heya task close 1', 'env A=1 heya task close 1', 'nohup heya task close 1', 'xargs heya task close 1',
    'heya task close', 'heya task close 0', 'heya task close 01', 'heya task close 1234567890', 'heya task close -1', 'heya task close x',
    'heya task close "1 2"', 'heya task close #1', 'heya task close 1 "unterminated', 'heya task list', 'heya task send 1 x', 'other task close 1', ''])
    assert.equal(taskCloseCommand(command), undefined, command);
});

test('guard: a close command with shell syntax outside quotes is no close request, even when it parses as one command', () => {
  for (const command of ['heya task close 1 &', '(heya task close 1)', 'heya task close 1 |', 'heya task close 1 > /dev/null', 'heya task close 1 "$X"',
    'heya task close 1 < reason.txt', 'heya task close 1 2>&1', 'heya task close 1 $X', 'heya task close 1 "`id`"', "heya task close 1 'x",
    // Backslashes: an escaped backslash leaves the next character live; inside single quotes a backslash is literal.
    'heya task close 1 \\\\; echo', 'heya task close 1 "\\\\$X"', "heya task close 1 'a\\' ; echo"])
    assert.equal(taskCloseCommand(command), undefined, command);
  assert.deepEqual(taskCloseCommand('heya task close 1 "a; b (c)"'), { id: 1, reason: 'a; b (c)' });
  assert.deepEqual(taskCloseCommand("heya task close 1 'x|y'"), { id: 1, reason: 'x|y' });
  assert.deepEqual(taskCloseCommand("heya task close 1 '$X `id` <@1>'"), { id: 1, reason: '$X `id` <@1>' });
  assert.deepEqual(taskCloseCommand('heya task close 1 a\\;b "\\$X" "x\\"; y"'), { id: 1, reason: 'a;b $X x"; y' }, 'escaped characters are literal');
});


test('guard defaults without seats; seat rule follows task-close only when configured', () => {
  const legacy = buildGuard({}, [], 1000);
  // The settings' risky changes  follow the kernel's own.
  assert.deepEqual(legacy.rules.map(rule => rule.id), ['task-close', 'autopilot-on', 'schedule-add', 'github-write', 'git-force-push', 'git-reset-hard', 'git-clean', 'keychain-read', 'sudo', 'remote-sudo',
    ...settingsGuardRules().map(rule => rule.id), 'mail-send', 'message-send', 'discord-send', 'wechat-send', 'feishu-send',
    'feishu-chat-admin', 'bitwarden-read', 'onepassword-read', 'profile-reveal', 'release', 'repository-write']);
  const configured = buildGuard({}, [], 1000, { seats: true });
  assert.deepEqual(configured.rules.map(rule => rule.id), ['task-close', 'aiw-seat', ...legacy.rules.slice(1).map(rule => rule.id)]);
  for (const command of ['aiw qoder . 30 f', 'printf x | xargs aiw']) assert.equal(matchGuard(legacy, 'Bash', { command }), undefined);
  // A guard.json written while recursive delete was still a rule stays readable, and the rule never matches.
  const old = parseGuard(JSON.stringify({ ...legacy, rules: [...legacy.rules, { id: 'rm-recursive', label: '递归删除', tool: '^Bash$', builtin: 'rm-recursive' }] }));
  assert.ok(old);
  for (const command of ['rm -rf ~/x', 'git reset --hard', 'find . -delete']) assert.equal(matchGuard(old, 'Bash', { command })?.id, command === 'git reset --hard' ? 'git-reset-hard' : undefined, command);
});

// A guard.json as the daemon wrote it on 2026-11-06, frozen: the hook reads the file on
// disk with new code before a restart rewrites it, and an unreadable file denies every
// tool of every session (10-30 #119, one builtin removed). Removing or tightening what
// this file uses must keep it readable; rewrite it only with a migration of the file.
const GUARD_2026_11_06 = String.raw`{"v":1,"ttlMs":60000,"rules":[{"id":"task-close","label":"关掉任务","tool":"^Bash$","command":"^heya\\s+task\\s+close\\b","why":"关掉后这个任务的会话就结束了，要接着做可以在 Heya 里重新打开它"},{"id":"aiw-seat","label":"派单座位","tool":"^Bash$","builtin":"aiw-seat"},{"id":"schedule-add","label":"排定时事项","tool":"^Bash$","command":"^heya\\s+schedule\\s+add\\b","why":"批准后 heya 到点会自己去做这件事，不用你再发话"},{"id":"git-force-push","label":"强推","tool":"^Bash$","builtin":"git-force-push","why":"会用本地分支覆盖远端分支，远端上已有的提交可能被冲掉"},{"id":"git-reset-hard","label":"git reset --hard","tool":"^Bash$","builtin":"git-reset-hard","why":"会丢掉仓库里还没提交的改动，找不回来"},{"id":"git-clean","label":"git clean","tool":"^Bash$","builtin":"git-clean","why":"会删掉仓库里没被 git 跟踪的文件，这些文件不在 git 里，删了找不回来"},{"id":"keychain-read","label":"读取钥匙串凭据","tool":"^Bash$","command":"^security\\s+find-(?:generic|internet)-password\\b.*\\s-[A-Za-z]*[wg][A-Za-z]*(?:\\s|$)","why":"会把钥匙串里的密码明文读出来，交给 heya 这一轮使用"},{"id":"sudo","label":"sudo","tool":"^Bash$","command":"^sudo\\b","why":"会用管理员权限执行命令，能改动系统里的任何东西"},{"id":"rm-recursive","label":"递归删除","tool":"^Bash$","builtin":"rm-recursive"}],"review":{"enabled":true}}`;
test('guard: a guard.json written by an earlier version stays readable', () => {
  const old = parseGuard(GUARD_2026_11_06);
  assert.ok(old, 'the guard.json on disk would deny every tool call');
  assert.equal(old.rules.length, 8, 'the removed built-in rule is ignored, the rest stand');
  assert.equal(matchGuard(old, 'Bash', { command: 'git reset --hard' })?.id, 'git-reset-hard');
  assert.equal(matchGuard(old, 'Bash', { command: 'rm -rf ~/x' }), undefined);
});

test('guard: only a retired built-in name is ignored; any other unknown name rejects the file', () => {
  const known = buildGuard({}, [], 1000);
  // A retired matcher (rm-recursive, removed 2026-10-30): its name is ignored, the rest of the rule still applies.
  const mixed = parseGuard(JSON.stringify({ ...known, rules: [
    ...known.rules, { id: 'gone', label: '旧的删除规则', tool: '^Bash$', builtin: 'rm-recursive' },
    { id: 'kept', label: '旧规则带命令', tool: '^Bash$', builtin: 'rm-recursive', command: '^echo keep\\b' },
  ] }));
  assert.ok(mixed, 'a retired built-in must not deny every tool');
  assert.equal(mixed.rules.some(rule => rule.id === 'gone'), false, 'the rule was only that matcher: dropped');
  assert.equal(matchGuard(mixed, 'Bash', { command: 'echo keep' })?.id, 'kept');
  // A file whose every rule is a retired matcher stands with no rule, as it did before the removal.
  const only = parseGuard(JSON.stringify({ ...known, rules: [{ id: 'gone', label: '旧的删除规则', tool: '^Bash$', builtin: 'rm-recursive' }] }));
  assert.ok(only);
  assert.deepEqual(only.rules, []);
  // Any other unknown name is a rule this code cannot evaluate: a name written wrong,
  // or one from a later version, must fail closed as the whole file being invalid.
  for (const builtin of ['git-force-pushh', 'rm-recursiv', 'some-future-rule']) {
    assert.equal(parseGuard(JSON.stringify({ ...known, rules: [{ id: 'typo', label: '写错的名字', tool: '^Bash$', builtin }] })), undefined, builtin);
    assert.equal(parseGuard(JSON.stringify({ ...known, rules: [...known.rules, { id: 'typo', label: '写错的名字', tool: '^Bash$', builtin }] })), undefined, builtin);
  }
});

test('wrapper spellings found in the 11-13 review cannot hide a dispatch or a nested command', () => {
  const guard = buildGuard({}, [], 3_600_000, { seats: true });
  const seats = (command: string) => (matchGuard(guard, 'Bash', { command }) as { seats?: string[] } | undefined)?.seats;
  const job = 'kimi /Users/x/code/p 600 /tmp/p.md';
  // env -S in any spelling: an unconfirmable dispatch.
  for (const command of [`env -S 'aiw ${job}'`, `env '-Saiw ${job}'`, `env -vS 'aiw ${job}'`, `env -S '"aiw" ${job}'`, `env -S 'aiw\\_kimi\\_/x'`, `env --split-string='aiw ${job}'`])
    assert.deepEqual(seats(command), ['?'], command);
  // Without aiw it is not read here: the unparseable path, not a silent pass.
  assert.ok(matchGuard(guard, 'Bash', { command: `env -vS 'rm -rf /x'` }), 'env -S without aiw is not passed silently');
  // taskpolicy options with a value, listed or not.
  for (const command of [`taskpolicy -m 1000 aiw ${job}`, `taskpolicy -j 10 aiw ${job}`, `taskpolicy -S x aiw ${job}`, `taskpolicy -P throttle aiw ${job}`])
    assert.deepEqual(seats(command), ['kimi'], command);
  // xargs -J substitutes a word: the checked seat is not the one run.
  assert.deepEqual(seats(`echo stranger | xargs -J first aiw first /x 30 /p.md --no-fallback`), ['?']);
  // sh -c after an option not known to take a value.
  for (const command of [`env -P /bin sh -c 'aiw ${job}'`, `/usr/bin/time -o /dev/null sh -c 'aiw ${job}'`])
    assert.deepEqual(seats(command), ['kimi'], command);
  assert.equal((matchGuard(guard, 'Bash', { command: `env -P /bin sh -c 'claude -p hi; sudo rm -rf /x'` }) as { id?: string } | undefined)?.id, 'sudo');
  // A locked task sees them too.
  const lock = { makers: ['openai'] } as Parameters<typeof lockedToolRefusal>[0];
  for (const command of [`taskpolicy -m 1000 aiw ${job}`, 'taskpolicy -m 1000 claude -p hi', `env -P /bin sh -c 'claude -p hi'`])
    assert.ok(lockedToolRefusal(lock, ['codexseat'], 'Bash', { command }), command);
});


test('guard: only the hook defers well-shaped future built-ins and the marker stays in memory', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-guard-skew-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const guard = buildGuard({}, [], 1000, { seats: true });
  const future = { id: 'future', label: '未来规则', tool: '^Bash$', builtin: 'future-rule', command: '^echo' };
  const serialize = (rule: unknown) => JSON.stringify({ ...guard, rules: [...guard.rules, rule] });
  const raw = serialize(future);
  writeGuard(home, guard);
  writeFileSync(guardPath(home), raw);
  assert.equal(readGuard(home), undefined);
  assert.deepEqual(readGuard(home, 'hook'), { ...guard, unjudged: true });
  assert.equal(matchGuard(readGuard(home, 'hook')!, 'Bash', { command: 'echo hi' }), undefined);
  for (const broken of [{ ...future, builtin: 'Future rule' }, { ...future, builtin: 42 },
    { ...future, builtin: 'a'.repeat(65) }, { ...future, label: null }, { ...future, tool: '[' },
    { ...future, command: '[' }]) assert.equal(parseGuard(serialize(broken), 'hook'), undefined);
  assert.equal(parseGuard(JSON.stringify({ ...JSON.parse(raw), ttlMs: 0 }), 'hook'), undefined);
  writeGuard(home, { ...guard, unjudged: true });
  assert.equal(JSON.parse(readFileSync(guardPath(home), 'utf8')).unjudged, undefined);
  assert.deepEqual(readGuard(home, 'hook'), guard);
});
