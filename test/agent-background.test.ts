import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backgroundItems, commandKey, commandLabel, holdsSession, listProcesses, outsideScope, parseBackground, parseProcesses, shellRuns, shellsUnder, stopBackground } from '../src/agent/background.ts';
import { rememberSecret } from '../src/security/redact.ts';

const at = (minute: number) => Date.parse(`2026-11-03T02:${String(minute).padStart(2, '0')}:00.000Z`);
// As Claude Code 2.1.308 lists them in a main-thread Stop (measured 2026-11-03).
const shell = (id: string, description: string, command: string, status = 'running') => ({ id, type: 'shell', status, description, command });
const subagent = (id: string, description: string, status = 'running') => ({ id, type: 'subagent', status, description, agent_type: 'general-purpose' });

test('background from a Stop: running shells are commands, subagents agents; an item keeps when it was first listed', () => {
  const first = stopBackground([shell('b3mz88q14', 'Sleep 40 seconds then echo done', 'sleep 40; echo done'),
    subagent('a3ab2c15118282ce7', '研究员1：Mika 源码与实现'), shell('bdone', 'x', 'make', 'completed')], [], at(1));
  assert.deepEqual(first, [{ id: 'b3mz88q14', kind: 'command', label: 'Sleep 40 seconds then echo done', startedAt: at(1), key: commandKey('sleep 40; echo done') },
    { id: 'a3ab2c15118282ce7', kind: 'agent', label: '研究员1：Mika 源码与实现', startedAt: at(1) }]);
  const next = stopBackground([subagent('a3ab2c15118282ce7', '研究员1：Mika 源码与实现'), { id: 'w1', type: 'workflow', status: 'running' },
    { id: 't1', type: 'teammate', status: 'running', description: '' }, { id: 'm1', type: 'monitor', status: 'running', command: 'tail -f log' }], first, at(5));
  assert.deepEqual(next.map(item => [item.id, item.kind, item.label, item.startedAt]), [['a3ab2c15118282ce7', 'agent', '研究员1：Mika 源码与实现', at(1)],
    ['w1', 'agent', 'agent', at(5)], ['t1', 'agent', 'agent', at(5)], ['m1', 'command', 'command', at(5)]]);
  // Nothing listed, or not a list: nothing runs.
  assert.deepEqual(stopBackground([], next, at(6)), []);
  assert.deepEqual(stopBackground('x', next, at(6)), []);
  assert.deepEqual(stopBackground([{ id: '../x', type: 'shell', status: 'running' }, null, 3], [], at(6)), []);
});

test('background labels: what the agent said it is for, else the program, cut to 40 and redacted', () => {
  const label = (task: Record<string, unknown>) => stopBackground([{ id: 'b1', status: 'running', type: 'shell', ...task }], [], 0)[0]!.label;
  assert.equal(label({ command: 'aiw codex-sol /w 1800 brief.md', description: 'Dispatch review to codex-sol, qoder' }), 'Dispatch review to codex-sol, qoder');
  assert.equal(label({ command: 'aiw qoder /w 1800 brief.md', description: '  ' }), 'aiw qoder');
  assert.equal(label({ command: 'sleep 9' }), 'command');
  const long = label({ description: '等负载降到 20 以下再派三个座位做只读评审，然后把三份意见逐条汇总成一份报告交回主会话等老板看' });
  assert.equal(Array.from(long).length, 40);
  assert.ok(long.endsWith('…'));
  const secret = 'bgfakesecret1234567890'; rememberSecret(secret);
  assert.equal(label({ description: `用 ${secret} 登录` }).includes(secret), false);
});

test('background items: the stored list oldest first, past twelve hours dropped; undefined when none was recorded', () => {
  const stored = JSON.stringify([{ id: 'a2', kind: 'agent', label: '研究员2', startedAt: at(3) }, { id: 'b1', kind: 'command', label: 'tsc', startedAt: at(1) }]);
  assert.deepEqual(backgroundItems(stored, at(30))!.map(item => item.id), ['b1', 'a2']);
  assert.deepEqual(backgroundItems(stored, at(1) + 12 * 3_600_000)!.map(item => item.id), ['a2']);
  assert.deepEqual(backgroundItems('[]', at(30)), []);
  for (const bad of [null, undefined, '', '{', '{}']) assert.equal(backgroundItems(bad, at(30)), undefined);
  assert.deepEqual(parseBackground('[{"id":"x","kind":"other","label":"y","startedAt":1},{"id":"b","kind":"command","label":"l","startedAt":2}]')!.map(item => item.id), ['b']);
});

test('command labels: the program after plumbing and wrappers, subcommands kept, redacted', () => {
  assert.equal(commandLabel('FOO=1 go test ./...'), 'go test');
  assert.equal(commandLabel('PATH=/opt/homebrew/bin:$PATH npm run typecheck'), 'npm run typecheck');
  assert.equal(commandLabel('npx playwright test'), 'playwright');
  assert.equal(commandLabel('sleep 30 && echo done'), '');
  assert.equal(commandLabel('until [ -f x ]; do sleep 30; done; ls -la out'), '');
  assert.equal(commandLabel('D=/tmp/s; (AIW_NO_FORWARD=1 /Users/alice/bin/aiw codex-sol /w 1800 $D/brief.md > $D/a.log 2>&1 &); wait'), 'aiw codex-sol');
  assert.equal(commandLabel('"$C" --headless=new'), '');
  const secret = 'bgfakesecret1234567890'; rememberSecret(secret);
  assert.equal(commandLabel(secret).includes(secret), false);
});

test('processes: ps rows parsed; the shells right under the agent, in groups of their own, count; MCP servers, hooks and grandchildren do not', async () => {
  // As mac-a listed #142's and #144's processes on 2026-11-01 (Claude Code 2.1.308).
  const rows = parseProcesses([
    '  PID  PPID  PGID COMMAND',
    '68500     1 68500 hc-server',
    '68530 68500 68530 claude --dangerously-skip-permissions --setting-sources project,local',
    '68541 68530 68530 /Applications/iPhoneUse.app/Contents/MacOS/iphone-use-mcp',
    '68542 68530 68530 caffeinate -i -t 300',
    '68550 68530 68550 node /Users/alice/code/ai/pal/src/agent/hook-cli.ts PreToolUse 1 3605000',
    '68551 68530 68551 /bin/sh /Users/alice/code/ai/pal/bin/pal-hook Stop 1',
    '68552 68530 68552 rtk hook claude',
    "68560 68530 68560 /bin/zsh -c source /Users/alice/.claude/shell-snapshots/snapshot-zsh-1-a.sh 2>/dev/null || true && eval 'until [ -f x ]; do sleep 60; done' < /dev/null",
    '68561 68560 68560 sleep 60',
    "68570 68530 68570 /bin/zsh -c source /Users/alice/.claude/shell-snapshots/snapshot-zsh-1-a.sh && eval 'node src/agent/hook-cli.ts Stop 1 < x.json'",
    '68580 68500 68580 /bin/zsh -c source /Users/alice/.claude/shell-snapshots/snapshot-zsh-2-b.sh',
    '   99     1    99',
  ].join('\n'));
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[0], { pid: 68500, ppid: 1, pgid: 68500, command: 'hc-server' });
  assert.deepEqual(rows.at(-1), { pid: 99, ppid: 1, pgid: 99, command: '' });
  assert.deepEqual(shellsUnder(rows, 68530)!.map(row => row.pid), [68560, 68570]);
  assert.deepEqual(shellsUnder(rows.filter(row => ![68560, 68570].includes(row.pid)), 68530), []);
  assert.equal(shellsUnder(rows, 4242), undefined, 'not listed');
  // The real ps lists this process with its parent.
  const me = (await listProcesses()).find(row => row.pid === process.pid);
  assert.equal(me?.ppid, process.ppid);
  assert.match(me!.command, /node/);
});

// hc ends every process carrying a terminal's HC_SCOPE with it: an App opened from a task keeps the task's session
//. ps -E joins the arguments and the environment with spaces: every HC_SCOPE word counts.
test('processes outside an agent\'s tree carrying its hc scope are told; its own tree, other scopes and a longer value are not', async () => {
  const rows = parseProcesses([
    '68530     1 68530 claude --model x HOME=/Users/alice HC_SCOPE=111',
    '68541 68530 68530 node mcp.js PATH=/usr/bin HC_SCOPE=111',
    '68560 68530 68560 /bin/zsh -c x',
    '68561 68560 68560 sleep 60 HC_SCOPE=111',
    // A value holding a later HC_SCOPE= does not hide the App's own.
    '68600     1 68600 /Applications/Heya.app/Contents/MacOS/Heya HC_SCOPE=111 NOTE=see HC_SCOPE=999',
    '68700     1 68700 claude HC_SCOPE=222',
    '68800     1 68800 node x.js HC_SCOPE=1111',
  ].join('\n'));
  assert.equal(outsideScope(rows, 68530), 'outside', 'the App');
  assert.equal(outsideScope(rows.filter(row => row.pid !== 68600), 68530), undefined, 'its own tree; 1111 is another scope');
  assert.equal(outsideScope(rows, 68700), undefined);
  // An agent whose environment names two: both are its.
  assert.equal(outsideScope([...rows, { pid: 68900, ppid: 1, pgid: 68900, command: 'claude HC_SCOPE=333 NOTE=x HC_SCOPE=999' }], 68900), 'outside');
  assert.equal(outsideScope(rows, 4242), 'no-process');
  assert.equal(outsideScope(parseProcesses('68530 1 68530 claude --model x'), 68530), 'no-scope', 'listed without the environment');
  // The real ps lists this process's environment.
  const me = (await listProcesses(5000, true)).find(row => row.pid === process.pid);
  assert.equal(me?.ppid, process.ppid);
  if (process.env.HC_SCOPE) assert.ok(me!.command.includes(` HC_SCOPE=${process.env.HC_SCOPE}`));
});

// 老板 2026-11-10 #649「这个任务到底是在干还是干完了」: what a command was said to be for no longer makes it a service.
test('background services: never guessed from words ; the Artifact watcher by name; what was seen of a shell is kept, an old guess is not; a dispatch keeps no key', () => {
  const aiw = 'AIW_NO_FORWARD=1 aiw codex /Users/x/code/pal-wt-team 3600 /tmp/impl-1.md';
  const items = stopBackground([shell('b1', '在本机重派服务端第一段', aiw), shell('b2', '在 8090 端口重新启动开发服务', 'cd /w && PORT=8090 npm run dev'),
    shell('b3', 'Start the API server', 'go run ./cmd/api'), shell('b4', 'live updates for artifact https://claude.ai/x', ''), subagent('a1', '起服务的研究员')], [], at(1));
  // b1 is a dispatch: no key, so no look can call it a service.
  assert.deepEqual(items.map(item => [item.id, item.service ?? false, typeof item.key]), [['b1', false, 'undefined'], ['b2', false, 'string'], ['b3', false, 'string'], ['b4', true, 'undefined'], ['a1', false, 'undefined']]);
  assert.equal(JSON.stringify(items).includes('npm'), false);
  // Seen listening (background-services.ts): the next Stop keeps it, while the command is the same one.
  const seen = items.map(item => item.id === 'b2' ? { ...item, service: true as const } : item);
  assert.equal(stopBackground([shell('b2', '在 8090 端口重新启动开发服务', 'cd /w && PORT=8090 npm run dev')], seen, at(5))[0]!.service, true);
  assert.equal(stopBackground([shell('b2', 'x', 'npm test')], seen, at(5))[0]!.service, undefined);
  // as an older pal stored it: a service by its words, no key.
  const old = [{ id: 'b1', kind: 'command' as const, label: '在本机重派服务端第一段', startedAt: at(0), service: true as const }];
  const again = stopBackground([shell('b1', '在本机重派服务端第一段', aiw)], old, at(5))[0]!;
  assert.deepEqual([again.service, again.startedAt, typeof again.key], [undefined, at(0), 'undefined']);
  // A clone up for hours is still work under way.
  const clone = stopBackground([shell('c1', '把 example-mac-b 独有的仓库克隆到本机', 'for r in $(cat list); do git clone example-mac-b:$r; done')], [], at(1));
  assert.deepEqual(backgroundItems(JSON.stringify(clone), at(1) + 3 * 3_600_000)!.map(item => item.service ?? false), [false]);
});

// a dispatch keeps its task working however long the seat runs and whatever port it opens.
test('background: a dispatch to a seat has no key, so it is never seen as a service; other commands keep theirs; an old service mark goes on the next Stop', () => {
  const aiw = 'AIW_NO_FORWARD=1 aiw codex /Users/x/code/pal-wt-team 3600 /tmp/impl-1.md';
  const items = stopBackground([shell('d1', '派给 codex', aiw), shell('d2', '派给 qoder', 'cd /w && AIW_NO_FORWARD=1 /Users/alice/bin/aiw qoder /w 1800 brief.md > /tmp/a.log 2>&1'),
    shell('d3', '派到另一台', 'zsh -lc "~/code/ai/pal/bin/pal-aiw codex-sol /w 900 brief.md"'), shell('d4', '说了一声 aiw', 'echo aiw codex'),
    shell('d5', '跑测试', 'npm test')], [], at(1));
  assert.deepEqual(items.map(item => [item.id, typeof item.key]), [['d1', 'undefined'], ['d2', 'undefined'], ['d3', 'undefined'], ['d4', 'string'], ['d5', 'string']]);
  // Stored before #993 as a service, with what was seen of its shell: the next Stop drops the mark and the key.
  const old = [{ id: 'd1', kind: 'command' as const, label: '派给 codex', startedAt: at(0), service: true as const, key: commandKey(aiw) }];
  const again = stopBackground([shell('d1', '派给 codex', aiw)], old, at(5))[0]!;
  assert.deepEqual([again.service, again.key], [undefined, undefined]);
  assert.equal(again.startedAt, at(0));
});

test('command keys: a shell as ps writes it runs the command, every character of it; a longer or another command, or no Bash-tool shell, does not', () => {
  const zsh = (command: string) => `/bin/zsh -c source /Users/x/.claude/shell-snapshots/snapshot-zsh-1-a.sh 2>/dev/null || true && { \\builtin unalias -- 'which'; } >/dev/null 2>&1 || true && eval '${command}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`;
  // As measured on 2026-11-10: each ' written '"'"', a newline \012, the rest as it is.
  const key = commandKey(`echo 'NASTY a_b+c 服务端' "q\\"uo\\\\te" 'it'\\''s' >/dev/null\nsleep 40`)!;
  assert.match(key, /^[0-9a-f]{24}$/);
  assert.equal(shellRuns(zsh(`echo '"'"'NASTY a_b+c 服务端'"'"' "q\\"uo\\\\te" '"'"'it'"'"'\\'"'"''"'"'s'"'"' >/dev/null\\012sleep 40`), key), true);
  assert.equal(shellRuns(zsh(`echo '"'"'NASTY ab+c 服务端'"'"' "q\\"uo\\\\te" '"'"'it'"'"'\\'"'"''"'"'s'"'"' >/dev/null\\012sleep 40`), key), false);
  // codex-sol 评审: one that only starts the same, or differs by a character the old key dropped, is another.
  assert.equal(shellRuns(zsh('echo hello; sleep 60'), commandKey('echo hello')!), false);
  assert.equal(shellRuns(zsh('node server.js --name ab'), commandKey('node server.js --name a_b')!), false);
  assert.equal(shellRuns(zsh('node server.js --name a_b'), commandKey('node server.js --name a_b')!), true);
  assert.equal(shellRuns(zsh(`a && eval '"'"'b'"'"' < /dev/null && c`), commandKey(`a && eval 'b' < /dev/null && c`)!), true);
  assert.equal(shellRuns(`node x.mjs eval 'echo hello' < /dev/null`, commandKey('echo hello')!), false);
  assert.equal(shellRuns(`/bin/zsh -c source /x/shell-snapshots/a && eval 'echo hello'`, commandKey('echo hello')!), false);
  assert.equal(commandKey(' \n'), undefined);
  assert.equal(typeof commandKey('ls'), 'string');
});

// the Artifact tool's watcher holds no session open; any other item does.
test('holdsSession leaves out only the Artifact watcher', () => {
  const item = (kind: 'command' | 'agent', label: string) => ({ id: 'x', kind, label, startedAt: 0 });
  assert.equal(holdsSession(item('command', 'live updates for artifact https://claud…')), false);
  assert.equal(holdsSession(item('command', 'npm run dev')), true);
  assert.equal(holdsSession(item('command', 'live updates for artifact-backup')), true);
  assert.equal(holdsSession(item('command', 'Live updates for artifact https://x')), true);
  assert.equal(holdsSession(item('agent', 'live updates for artifact')), true);
});
