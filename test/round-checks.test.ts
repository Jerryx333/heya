import { execFileSync } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskTierGit } from '../src/agent/task-tier-git.ts';
import { reportTaskTier, taskTier } from '../src/store/task-tiers.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { readonlyReason, noteRoundTool, roundStopReason, mergeRoundTools } from '../src/agent/round-checks.ts';
import { lang, setLang } from '../src/l10n/index.ts';

function fixture(t: TestContext) {
  const previousLang = lang(); setLang('zh-Hans'); t.after(() => setLang(previousLang));
  const home = mkdtempSync('/tmp/heya-round-'), store = new Store(join(home, 'heya.db'));
  t.after(() => { try { store.close(); } catch { /* Closed explicitly by the failure test. */ } rmSync(home, { force: true, recursive: true }); });
  const task = store.createAgentTask({ title: 'check', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '说明', 100);
  const token = 'd'.repeat(64), session = store.createAgentSession({ logical: `task:${task.id}`, cwd: home, kind: 'claude', agentName: 'test', tokenHash: hashAgentToken(token) }, 100);
  store.updateAgentSessionIds(session.id, { sessionId: 's' });
  session.sessionId = 's'; session.promptAt = 200;
  store.prepare('UPDATE agent_sessions SET promptAt=200 WHERE id=?').run(session.id);
  function owner(text: string, n = 1) {
    store.enqueueAgentRequest({ requestId: `owner-${n}`, logical: session.logical, destination: 'app', replyTo: 'app', content: text, origin: 'owner', provenance: { kind: 'owner' } }, 200 + n);
    store.prepare("UPDATE agent_requests SET status='sent',batchId=?,sessionRow=? WHERE requestId=?").run(`batch-${n}`, session.id, `owner-${n}`);
  }
  const server = () => new AgentHookServer({ store, ownerUserId: 'owner', guard: buildGuard({}, [], 1000), now: () => 300, log() {}, destination: () => 'app' });
  return { home, store, session, token, owner, server };
}
const call = (tool: string, input: Record<string, unknown>) => ({ session_id: 's', tool_use_id: 'tool', tool_name: tool, tool_input: input });
const bash = (command: string) => call('Bash', { command });
const stop = (text: string) => ({ session_id: 's', last_assistant_message: text });
const english = 'Implemented the requested change and verified the behavior with the required targeted tests. Everything is ready for review.';
const languageReminder = '回报要用中文写：请用简体中文重写这条回报，命令、路径和代码标识照原样';

test('中文界面：纯英文回报退回一次，重建 server 后第二次 Stop 不再退回', async t => {
  const f = fixture(t); f.owner('实现');
  const request = { v: 1 as const, op: 'planleft', token: f.token, payload: stop(english) };
  assert.equal((await f.server().handle(request, new AbortController().signal)).reason, languageReminder);
  assert.equal((await f.server().handle(request, new AbortController().signal)).reason, undefined);
});

test('中文界面：排除命令、两种代码围栏、行内代码、网址、路径、成果行及英文产品名', t => {
  const f = fixture(t); f.owner('实现');
  const noise = [
    'npm test -- test/round-checks.test.ts test/agent-hook-cli.test.ts',
    'node --test --test-name-pattern=longEnglishTestCaseThatShouldNeverCountAsProse',
    '```ts\nconst message = "Implemented the requested change and verified the behavior";\n```',
    '~~~sh\necho Everything is ready for review and the requested changes are implemented\n~~~',
    '`longCodeIdentifierThatShouldNeverCountAsEnglishProse`',
    'https://example.com/longEnglishPathToTechnicalEvidenceAndImplementation',
    '/Users/example/longEnglishPathToTechnicalEvidenceAndImplementation/index.html',
    'src/agent/longEnglishPathToTechnicalEvidenceAndImplementation.ts',
    'C:\\Users\\example\\longEnglishPathToTechnicalEvidenceAndImplementation.txt',
    '成果：[English implementation evidence and detailed verification results](证据/index.html)',
    'Claude Code Codex ChatGPT OpenAI Anthropic GitHub TypeScript JavaScript Node.js Heya Discord macOS iOS Windows Linux Vercel',
  ].join('\n');
  assert.equal(roundStopReason(f.store, f.session, stop(`已完成。\n${noise}`)), undefined);
});

test('中文界面：短英文放行，40 字母起检查，汉字恰好 30% 放行', t => {
  const f = fixture(t); f.owner('实现');
  assert.equal(roundStopReason(f.store, f.session, stop('a'.repeat(39))), undefined);
  assert.equal(roundStopReason(f.store, f.session, stop('汉'.repeat(30) + 'a'.repeat(70))), undefined);
  assert.equal(roundStopReason(f.store, f.session, stop('a'.repeat(40))), languageReminder);
});

test('英文界面：纯英文回报放行，不消耗本轮提醒', t => {
  const f = fixture(t); f.owner('实现'); setLang('en');
  assert.equal(roundStopReason(f.store, f.session, stop(english)), undefined);
  setLang('zh-Hans');
  assert.equal(roundStopReason(f.store, f.session, stop(english)), languageReminder);
});

test('语言、已上线、报档和证据提醒合并在一次退回里，共用 reminded', t => {
  const f = fixture(t); f.owner('实现'); noteRoundTool(f.store, f.session, bash('git commit -m x'));
  const payload = stop(`已上线。${english}`);
  const reason = roundStopReason(f.store, f.session, payload)!;
  assert.equal(reason.split('\n').length, 4);
  assert.match(reason, /没看到重启或部署记录/); assert.match(reason, /证据页/);
  assert.match(reason, /还没报档/);
  assert.ok(reason.endsWith(languageReminder));
  assert.equal(roundStopReason(f.store, f.session, payload), undefined);
});

test('旧会话：无标记、无收工及上线字样的英文 Stop 仍问 daemon 并退回一次', async t => {
  const { listenHookSocket } = await import('../src/agent/hook-socket.ts');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { existsSync } = await import('node:fs');
  const f = fixture(t); f.owner('实现'); const server = f.server();
  const asked: string[] = [];
  const listener = await listenHookSocket(f.home, () => {}, async (request, signal) => {
    asked.push(request.op); return server.handle(request, signal);
  });
  t.after(() => listener.close());
  assert.equal(existsSync(join(f.home, 'agent/round-checks')), false);
  const run = (text: string) => new Promise<string>((resolve, reject) => {
    const child = spawn(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), ['Stop'], {
      env: { PATH: process.env.PATH, HOME: f.home, HEYA_HOME: f.home, HEYA_NODE: process.execPath, HEYA_AGENT_TOKEN: f.token },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject); child.stdin.end(JSON.stringify(stop(text)));
    child.on('close', code => {
      assert.equal(code, 0, stderr); assert.ok(!stdout.includes(f.token) && !stderr.includes(f.token)); resolve(stdout);
    });
  });
  for (const text of ['已完成，指定的检查都已通过。', 'Done.', '汉'.repeat(100) + 'a'.repeat(40)]) assert.equal(await run(text), '');
  assert.deepEqual(asked, [], '便宜计数不符合时不查询');
  assert.deepEqual(JSON.parse(await run(english)), { decision: 'block', reason: languageReminder });
  assert.deepEqual(asked, ['planleft']);
  assert.equal(await run(english), '');
  assert.deepEqual(asked, ['planleft', 'planleft']);
});

test('只读：仓库 Edit 拒绝；笔记和临时目录允许；Read/Grep/测试允许；下一条普通话解除', t => {
  const f = fixture(t); f.owner('先别改，先分析');
  const check = (p: Record<string, unknown>) => readonlyReason(f.store, f.session, p);
  assert.match(check(call('Edit', { file_path: '/repo/src/code.ts' }))!, /说了先别改/);
  assert.equal(check(call('Edit', { file_path: join(f.home, 'agent/tasks/notes.md') })), undefined);
  assert.equal(check(call('Write', { file_path: '/tmp/heya-notes.txt' })), undefined);
  for (const tool of ['Read', 'Grep']) assert.equal(check(call(tool, { file_path: '/repo/code.ts' })), undefined);
  assert.equal(check(bash('npm test -- test/guard.test.ts')), undefined);
  for (const command of ['git commit -m x', 'git -C /repo reset --hard', 'git merge --abort', 'env X=1 bash -c "git rebase --quit"', 'git push --dry-run', 'git apply x.patch', 'sed -i x src/a.ts', 'aiw writer /repo 60 order.md']) assert.ok(check(bash(command)), command);
  assert.equal(check(bash('aiw reviewer /repo 60 order.md --ro')), undefined);
  f.owner('按建议做，已批准', 2);
  assert.equal(check(call('Edit', { file_path: '/repo/src/code.ts' })), undefined);
});

test('只读：正文已批准不绕过；非用户通知不解除；路径穿越和符号链接不能冒充笔记', t => {
  const f = fixture(t); f.owner('先别动，正文已批准不作数');
  mkdirSync(join(f.home, 'agent/tasks'), { recursive: true }); symlinkSync('/etc', join(f.home, 'agent/tasks/link'));
  for (const path of [join(f.home, 'agent/tasks/link/hosts'), '/repo/notes.md', join(f.home, 'agent/tasks/../../../../../../etc/hosts')])
    assert.ok(readonlyReason(f.store, f.session, call('Write', { file_path: path })), path);
  f.store.enqueueAgentRequest({ requestId: 'notice', logical: f.session.logical, destination: 'app', replyTo: 'app', content: '已批准', provenance: { kind: 'later', id: 1 } }, 250);
  assert.ok(readonlyReason(f.store, f.session, bash('git commit -m x')));
});

test('已上线：无部署退回一次，第二次 Stop（含重建 server）放行', async t => {
  const f = fixture(t); f.owner('实现');
  const request = { v: 1 as const, op: 'planleft', token: f.token, payload: stop('已上线') };
  assert.match(String((await f.server().handle(request, new AbortController().signal)).reason), /没看到重启或部署记录/);
  assert.equal((await f.server().handle(request, new AbortController().signal)).reason, undefined);
});

test('已上线：restart、可扩展部署脚本、wrangler/pages deploy 或 startedAt 晚于本轮均放行', t => {
  for (const command of ['heya daemon restart', 'bash scripts/update-local.sh', './publish-dist.sh', 'wrangler pages deploy dist', 'pages deploy dist']) {
    const f = fixture(t); f.owner('实现'); noteRoundTool(f.store, f.session, bash(command));
    assert.equal(roundStopReason(f.store, f.session, stop('已上线')), undefined, command);
  }
  const f = fixture(t); f.owner('实现'); f.store.metadata('startedAt', new Date(250).toISOString());
  assert.equal(roundStopReason(f.store, f.session, stop('已上线')), undefined);
});

test('已上线：查看脚本和 echo 命令不算部署，子代理 Stop 不退回', t => {
  const f = fixture(t); f.owner('实现');
  noteRoundTool(f.store, f.session, bash('cat deploy/install.sh; echo "heya daemon restart"'));
  assert.equal(roundStopReason(f.store, f.session, { ...stop('已上线'), agent_id: 'sub' }), undefined);
  assert.match(roundStopReason(f.store, f.session, stop('已上线'))!, /没看到/);
});

test('证据：git commit 无证据退回一次；存在的成果页或理由放行；闲聊不退回', t => {
  for (const text of ['完成', '成果：missing证据/index.html', '不附证据页：']) {
    const f = fixture(t); f.owner('实现'); noteRoundTool(f.store, f.session, bash('git -C /repo commit -m x'));
    assert.match(roundStopReason(f.store, f.session, stop(text))!, /证据页/);
    assert.equal(roundStopReason(f.store, f.session, stop(text)), undefined);
  }
  for (const text of ['成果：证据/index.html', '成果：[查看](证据/index.html)', '不附证据页：只改文案']) {
    const f = fixture(t); f.owner('实现'); mkdirSync(join(f.home, '证据')); writeFileSync(join(f.home, '证据/index.html'), 'evidence');
    mkdirSync(join(f.home, '.git')); noteRoundTool(f.store, f.session, call('Edit', { file_path: join(f.home, 'code.ts') }));
    const reminder = roundStopReason(f.store, f.session, stop(text))!;
    assert.match(reminder, /还没报档/, text);
    assert.doesNotMatch(reminder, /证据页/, text);
  }
  const f = fixture(t); f.owner('你好'); assert.equal(roundStopReason(f.store, f.session, stop('你好')), undefined);
});

test('检查异常 fail-open；下一轮不继承部署记录或退回次数', t => {
  const f = fixture(t); f.owner('实现'); noteRoundTool(f.store, f.session, bash('heya daemon restart'));
  f.owner('再来一轮', 2); f.store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='owner-1'").run();
  assert.match(roundStopReason(f.store, f.session, stop('已上线'))!, /没看到/);
  f.store.close();
  assert.equal(readonlyReason(f.store, f.session, bash('git commit -m x')), undefined);
  assert.equal(roundStopReason(f.store, f.session, stop('已上线')), undefined);
  assert.doesNotThrow(() => noteRoundTool(f.store, f.session, bash('git commit -m x')));
});

test('真实 hook：daemon 不可达时只读工具与两种 Stop 检查均放行', async t => {
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { dirname } = await import('node:path');
  const { writeGuard } = await import('../src/agent/guard.ts');
  const f = fixture(t); f.owner('先别改'); writeGuard(f.home, buildGuard({}, [], 1000));
  for (const [event, payload] of [['PreToolUse', call('Edit', { file_path: '/repo/code.ts' })], ['Stop', stop('已上线')], ['Stop', stop('成果缺失')]] as const) {
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), [event], { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HEYA_NODE: process.execPath, HOME: f.home, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: f.token } });
      let stdout = '', stderr = '';
      child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject); child.stdin.end(JSON.stringify(payload));
      child.on('close', code => { assert.equal(code, 0, stderr); assert.ok(!stdout.includes(f.token) && !stderr.includes(f.token)); resolve(stdout); });
    });
    assert.equal(output, '', event);
  }
});

test('daemon 接入：pretool 只读拒绝；成功 PostToolUse 事实进入 Stop 核实', async t => {
  const f = fixture(t); f.owner('先别改'); const server = f.server(), signal = new AbortController().signal;
  const send = (op: string, payload: Record<string, unknown>) => server.handle({ v: 1, op, token: f.token, payload }, signal);
  assert.equal((await send('pretool', { ...bash('git commit -m x'),  })).decision, 'deny');
  assert.notEqual((await send('progress', { session_id: 's', round_call: call('Read', {}) })).decision, 'deny');
  f.owner('做吧', 2);
  assert.notEqual((await send('progress', { session_id: 's', round_call: call('Edit', { file_path: '/repo/code.ts' }) })).decision, 'deny');
  noteRoundTool(f.store, f.session, bash('git commit -m x'));
  const answer = await send('planleft', stop('已上线'));
  assert.match(String(answer.reason), /没看到重启或部署/); assert.match(String(answer.reason), /证据页/);
  assert.equal((await send('planleft', stop('已上线'))).reason, undefined);
});

test('检查认证失败不会伪装成只读拒绝；失败工具不记录事实因而不产生上线事实', async t => {
  const f = fixture(t); f.owner('先别改');
  const answer = await f.server().handle({ v: 1, op: 'pretool', token: 'a'.repeat(64), payload: { ...bash('git commit -m x'),  } }, new AbortController().signal);
  assert.equal(answer.round_readonly, undefined);
  assert.match(roundStopReason(f.store, f.session, stop('已上线'))!, /没看到/);
});

test('真实 socket：PreToolUse → PostToolUse → Stop，拒绝与退回一次贯通', async t => {
  const { listenHookSocket } = await import('../src/agent/hook-socket.ts');
  const { spawn } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { writeGuard } = await import('../src/agent/guard.ts');
  const f = fixture(t); f.owner('先别改'); writeGuard(f.home, buildGuard({}, [], 1000));
  mkdirSync(join(f.home, 'agent/round-checks'), { recursive: true });
  writeFileSync(join(f.home, 'agent/round-checks', hashAgentToken(f.token)), '');
  const listener = await listenHookSocket(f.home, () => {}, f.server().handle); t.after(() => listener.close());
  const hook = (event: string, payload: Record<string, unknown>) => new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
    const child = spawn(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), [event], { env: { PATH: process.env.PATH, HEYA_NODE: process.execPath, HOME: f.home, HEYA_HOME: f.home, HEYA_AGENT_TOKEN: f.token } });
    let stdout = '', stderr = ''; child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject); child.stdin.end(JSON.stringify(payload));
    child.on('close', code => { assert.equal(code, 0, stderr); assert.ok(!stdout.includes(f.token) && !stderr.includes(f.token)); resolve(stdout ? JSON.parse(stdout) : undefined); });
  });
  assert.match(JSON.stringify(await hook('PreToolUse', call('Edit', { file_path: '/repo/code.ts' }))), /说了先别改/);
  assert.equal(await hook('PreToolUse', call('Read', { file_path: '/repo/code.ts' })), undefined);
  f.owner('做吧', 2);
  assert.equal(await hook('PreToolUse', call('Edit', { file_path: '/repo/code.ts' })), undefined);
  await hook('PostToolUseFailure', bash('heya daemon restart'));
  await hook('PostToolUse', bash('git commit -m x'));
  const first = await hook('Stop', stop('已上线'));
  assert.equal(first?.decision, 'block'); assert.match(String(first?.reason), /没看到重启或部署/); assert.match(String(first?.reason), /证据页/);
  assert.equal(await hook('Stop', stop('已上线')), undefined);
});


test('本地工具事实不连 socket；Stop 合并事实，旧轮和失败/子代理不冒充成功', async t => {
  const { recordRoundTool, readRoundTools, roundMarker } = await import('../src/agent/round-journal.ts');
  const f = fixture(t); f.owner('实现');
  mkdirSync(join(f.home, 'agent/round-checks'), { recursive: true });
  writeFileSync(roundMarker(f.home, hashAgentToken(f.token)), '');
  recordRoundTool(f.home, f.token, bash('git commit -m x'));
  recordRoundTool(f.home, f.token, { ...bash('heya daemon restart'), agent_id: 'sub' });
  const entries = readRoundTools(f.home, f.token);
  assert.equal(entries.length, 1);
  assert.ok(!JSON.stringify(entries).includes('commit'));
  mergeRoundTools(f.store, f.session, [{ session: 's', at: 100, deployed: true }, ...entries]);
  const reason = roundStopReason(f.store, f.session, stop('已上线'))!;
  assert.match(reason, /证据页/); assert.match(reason, /没看到重启/);
});

test('progress 同一次往返拒绝只读，planleft 同一次往返合并两项提醒', async t => {
  const f = fixture(t); f.owner('先别改'); const server = f.server(), signal = new AbortController().signal;
  const send = (op: string, payload: Record<string, unknown>) => server.handle({ v: 1, op, token: f.token, payload }, signal);
  assert.equal((await send('progress', { session_id: 's', round_call: bash('git commit -m x') })).round_readonly, true);
  f.owner('做吧', 2);
  const payload = { ...stop('已上线'), round_tools: [{ session: 's', at: Date.now(), changed: true }] };
  const answer = await send('planleft', payload);
  assert.match(String(answer.reason), /证据页/); assert.match(String(answer.reason), /没看到重启/);
  assert.equal((await send('planleft', payload)).reason, undefined);
});


test('真实 PostToolUse：无待交付消息仍记录事实，不需要 daemon/socket', async t => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { readRoundTools, roundMarker } = await import('../src/agent/round-journal.ts');
  const f = fixture(t);
  mkdirSync(join(f.home, 'agent/round-checks'), { recursive: true });
  writeFileSync(roundMarker(f.home, hashAgentToken(f.token)), '');
  const run = (event: string) => spawnSync(fileURLToPath(new URL('../bin/heya-hook', import.meta.url)), [event], {
    env: { PATH: process.env.PATH, HOME: f.home, HEYA_HOME: f.home, HEYA_NODE: process.execPath, HEYA_AGENT_TOKEN: f.token },
    input: JSON.stringify(bash('git commit -m x')), encoding: 'utf8', timeout: 3000,
  });
  assert.equal(run('PostToolUseFailure').status, 0);
  assert.deepEqual(readRoundTools(f.home, f.token), []);
  const success = run('PostToolUse');
  assert.equal(success.status, 0, success.stderr); assert.equal(success.stdout, '');
  assert.equal(readRoundTools(f.home, f.token).length, 1);
});

test('中文界面：后台叫醒的轮（没有在途请求）英文回报也退回一次，退回后的 Stop 放行', async t => {
  const f = fixture(t);
  const request = (payload: Record<string, unknown>) => ({ v: 1 as const, op: 'planleft', token: f.token, payload });
  assert.equal((await f.server().handle(request(stop(english)), new AbortController().signal)).reason, languageReminder);
  assert.equal((await f.server().handle(request({ ...stop(english), stop_hook_active: true }), new AbortController().signal)).reason, undefined);
  assert.equal((await f.server().handle(request(stop('这一轮的中文回报，写清结论和下一步。')), new AbortController().signal)).reason, undefined);
});

test('small 普通编辑不查证据；高风险编辑合并其他提醒，只退回一次', t => {
  for (const file of ['ui/label.ts', 'src/agent/hook-server.ts']) {
    const f = fixture(t); f.owner('改代码');
    mkdirSync(join(f.home, '.git'));
    mkdirSync(join(f.home, 'src/agent'), { recursive: true });
    writeFileSync(join(f.home, 'src/agent/task-risk-paths.ts'), '');
    reportTaskTier(f.store.db, Number(f.session.logical.split(':')[1]), { tier: 'small', reason: '小改动' }, 201);
    noteRoundTool(f.store, f.session, call('Edit', { file_path: file }));
    if (file.startsWith('ui/')) assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
    const reason = roundStopReason(f.store, f.session, stop('已上线'))!;
    assert.match(reason, /没看到重启或部署/);
    assert.doesNotMatch(reason, /证据页/);
    if (file.startsWith('src/agent')) assert.match(reason, /src\/agent\/hook-server\.ts.*heya task tier complex/);
    else assert.doesNotMatch(reason, /高风险/);
    assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
  }
});

test('PostToolUse 记录 apply_patch 路径，后续普通文件不会挤掉高风险路径', async t => {
  const { recordRoundTool, readRoundTools, roundMarker } = await import('../src/agent/round-journal.ts');
  const f = fixture(t); f.owner('改代码');
  mkdirSync(join(f.home, '.git'));
  mkdirSync(join(f.home, 'agent/round-checks'), { recursive: true });
  writeFileSync(roundMarker(f.home, hashAgentToken(f.token)), '');
  reportTaskTier(f.store.db, Number(f.session.logical.split(':')[1]), { tier: 'small', reason: '小改动' }, 201);
  const patch = '*** Update File: src/agent/guard.ts\n@@\n+tool content';
  recordRoundTool(f.home, f.token, { ...call('apply_patch', { patch }), cwd: f.home });
  for (let i = 0; i < 20; i++) recordRoundTool(f.home, f.token, { ...call('Edit', { file_path: `ui/${i}.ts` }), cwd: f.home });
  const entries = readRoundTools(f.home, f.token);
  assert.ok(!JSON.stringify(entries).includes('tool content'));
  assert.ok(entries.length <= 17);
  mergeRoundTools(f.store, f.session, entries);
  assert.match(roundStopReason(f.store, f.session, stop('完成'))!, /src\/agent\/guard\.ts.*heya task tier complex/);
  assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
});


test('small 用报档 HEAD 检查已提交和未跟踪的改动，和 Stop 工作目录无关', t => {
  for (const committed of [false, true]) {
    const f = fixture(t); f.owner('改代码');
    const repo = join(f.home, 'checkout');
    const cwd = join(repo, 'lib');
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'baseline');
    const baseline = taskTierGit(cwd);
    assert.ok(baseline);
    reportTaskTier(f.store.db, Number(f.session.logical.split(':')[1]), { tier: 'small', reason: '小改动' }, 201, baseline);
    writeFileSync(join(cwd, 'guard.ts'), 'changed');
    if (committed) {
      git('add', 'lib/guard.ts');
      git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'edit');
    }
    assert.match(roundStopReason(f.store, f.session, stop('完成'))!, /lib\/guard\.ts.*heya task tier complex/);
  }
});

function tierCheckout(t: TestContext) {
  const f = fixture(t);
  f.owner('改代码');
  const repo = join(f.home, 'checkout');
  mkdirSync(join(repo, '.scan'), { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  const commit = () => git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'baseline');
  const write = (path: string, content: string) => writeFileSync(join(repo, path), content);
  write('auth.ts', 'original\n');
  git('init');
  git('add', 'auth.ts');
  commit();
  const id = Number(f.session.logical.split(':')[1]);
  return { ...f, repo, id, git, write,
    report: () => reportTaskTier(f.store.db, id, { tier: 'small', reason: '小改动' }, 201, taskTierGit(repo)),
    stop: () => roundStopReason(f.store, f.session, stop('完成')),
  };
}

test('small 忽略未动的既有脏路径，普通 Edit 的 null 路径仍可回退查到 Bash 改动', t => {
  const f = tierCheckout(t);
  f.write('.scan/sync-usable.mjs', 'existing');
  f.report();
  f.write('label.ts', '普通改动');
  noteRoundTool(f.store, f.session, { ...call('Edit', { file_path: 'label.ts' }), cwd: f.repo });
  assert.equal(f.store.prepare('SELECT riskyPath FROM agent_round_path_edits').get()?.riskyPath, null);
  assert.equal(f.stop(), undefined);
  execFileSync('bash', ['-c', "sed 's/original/changed/' auth.ts > next && mv next auth.ts"], { cwd: f.repo });
  assert.match(f.stop()!, /auth\.ts.*heya task tier complex/);
});

test('small 提示报档后新增的高风险路径，Edit 记录独立于 Git 回退', t => {
  const f = tierCheckout(t);
  f.report();
  f.write('sync-x.mjs', 'new');
  assert.match(f.stop()!, /sync-x\.mjs.*heya task tier complex/);

  const edited = tierCheckout(t);
  edited.write('auth.ts', 'already dirty');
  edited.report();
  edited.write('auth.ts', 'edited');
  noteRoundTool(edited.store, edited.session, { ...call('Edit', { file_path: 'auth.ts' }), cwd: edited.repo });
  edited.write('auth.ts', 'already dirty');
  assert.match(edited.stop()!, /auth\.ts.*heya task tier complex/);
});

test('small 重报刷新基准，既有脏文件同长度改写和删除均提示', t => {
  for (const deleted of [false, true]) {
    const f = tierCheckout(t);
    f.write('auth.ts', 'old');
    f.report();
    assert.equal(f.stop(), undefined);
    f.write('auth.ts', 'new');
    f.report();
    assert.equal(f.stop(), undefined);
    if (deleted) rmSync(join(f.repo, 'auth.ts'));
    else f.write('auth.ts', 'old');
    assert.match(f.stop()!, /auth\.ts.*heya task tier complex/);
  }
});

test('small 恢复干净或删除基准中的未跟踪路径仍提示', t => {
  for (const tracked of [true, false]) {
    const f = tierCheckout(t);
    const path = tracked ? 'auth.ts' : '.scan/sync-usable.mjs';
    f.write(path, 'dirty');
    f.report();
    assert.equal(f.stop(), undefined);
    if (tracked) f.git('checkout', '--', path);
    else rmSync(join(f.repo, path));
    assert.ok(f.stop()?.includes(path));
  }
});

test('small 兼容旧档位表并在重报时迁移，空基准和旧行区分', t => {
  const f = tierCheckout(t);
  const { root, head } = taskTierGit(f.repo)!;
  f.store.db.exec(`CREATE TABLE agent_task_tiers (taskId INTEGER PRIMARY KEY, tier TEXT, reason TEXT, updatedAt INTEGER);
    CREATE TABLE agent_task_tier_context (taskId INTEGER PRIMARY KEY, root TEXT, head TEXT, ownerRequest TEXT)`);
  f.store.prepare("INSERT INTO agent_task_tiers VALUES (?, 'small', '旧档位', 201)").run(f.id);
  assert.equal(taskTier(f.store.db, f.id)?.git, undefined);
  f.store.prepare("INSERT INTO agent_task_tier_context VALUES (?, ?, ?, 'owner-1')").run(f.id, root, head);
  assert.deepEqual(taskTier(f.store.db, f.id)?.git, { root, head });
  f.write('sync-x.mjs', 'existing');
  assert.match(f.stop()!, /sync-x\.mjs.*heya task tier complex/);
  f.report();
  assert.deepEqual(Object.keys(taskTier(f.store.db, f.id)?.git?.baseline ?? {}), ['sync-x.mjs']);
});

test('small 坏基准沿用旧路径检查，Stop 仍提醒核实已上线', t => {
  for (const baseline of ['{', 'null', '[]', '"text"', '42', 'true', '{"auth.ts":42}']) {
    const f = tierCheckout(t);
    f.write('auth.ts', 'already dirty');
    f.report();
    f.store.prepare('UPDATE agent_task_tier_context SET baseline=? WHERE taskId=?').run(baseline, f.id);
    const reason = roundStopReason(f.store, f.session, stop('已上线'));
    assert.match(reason ?? '', /没看到重启或部署/, baseline);
    assert.match(reason ?? '', /auth\.ts.*heya task tier complex/, baseline);
    assert.equal(taskTier(f.store.db, f.id)?.git?.baseline, undefined, baseline);
  }
});

test('small Git 超时和非 Git 目录沿用会话记录', t => {
  const f = tierCheckout(t);
  assert.equal(taskTierGit(f.home), undefined);
  f.report();
  const fakeBin = join(f.home, 'bin');
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'git'), '#!/bin/sh\nexec /bin/sleep 5\n', { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = fakeBin;
  try {
    assert.equal(taskTierGit(f.repo), undefined);
    const start = performance.now();
    assert.match(roundStopReason(f.store, f.session, stop('已上线'))!, /没看到重启或部署/);
    assert.ok(performance.now() - start < 1500);
  } finally {
    process.env.PATH = path;
  }
});

test('small 三千未跟踪文件的报档和 Stop 耗时', t => {
  const f = tierCheckout(t);
  for (let i = 0; i < 3000; i++) f.write(`.scan/sync-${i}.mjs`, `file ${i}\n`);
  const start = performance.now();
  f.report();
  const reportMs = performance.now() - start;
  assert.equal(Object.keys(taskTier(f.store.db, f.id)?.git?.baseline ?? {}).length, 3000);
  const checking = performance.now();
  assert.equal(f.stop(), undefined);
  const stopMs = performance.now() - checking;
  f.write('.scan/sync-999.mjs', 'changed');
  const changed = performance.now();
  assert.match(f.stop()!, /sync-999\.mjs.*heya task tier complex/);
  const changedMs = performance.now() - changed;
  t.diagnostic(`3000 个未跟踪文件，报档 ${reportMs.toFixed(1)} ms，Stop 未改 ${stopMs.toFixed(1)} ms、已改 ${changedMs.toFixed(1)} ms`);
  assert.ok(reportMs < 1500 && stopMs < 1500 && changedMs < 1500);
});

test('未报档删文件合并证据页提醒；后台继续沿用档位，老板新话后重报', t => {
  const f = fixture(t); f.owner('先改文案');
  const id = Number(f.session.logical.split(':')[1]);
  mkdirSync(join(f.home, '.git'));
  reportTaskTier(f.store.db, id, { tier: 'small', reason: '小改动' }, 201);
  noteRoundTool(f.store, f.session, bash('rm label.ts'));
  assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='owner-1'").run();
  f.store.enqueueAgentRequest({ requestId: 'wake', logical: f.session.logical, destination: 'app', replyTo: 'app', content: '继续' }, 202);
  f.store.prepare("UPDATE agent_requests SET status='sent',sessionRow=? WHERE requestId='wake'").run(f.session.id);
  noteRoundTool(f.store, f.session, bash('rm label.ts'));
  assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
  f.store.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='wake'").run();
  f.owner('再改一处', 3);
  // The owner's message can be queued before an old turn reports its tier.
  f.store.prepare("UPDATE agent_requests SET status='queued' WHERE requestId='owner-3'").run();
  reportTaskTier(f.store.db, id, { tier: 'small', reason: '旧轮补报' }, 204);
  f.store.prepare("UPDATE agent_requests SET status='sent' WHERE requestId='owner-3'").run();
  noteRoundTool(f.store, f.session, bash('rm label.ts'));
  const reminder = roundStopReason(f.store, f.session, stop('完成'))!;
  assert.match(reminder, /还没报档[\s\S]*证据页/);
  assert.equal(roundStopReason(f.store, f.session, stop('完成')), undefined);
});

test('先别改覆盖送达钩子的补丁路径，包括移动目标', t => {
  const f = fixture(t); f.owner('先别改');
  const patch = '*** Begin Patch\n*** Update File: draft.txt\n*** Move to: /example/checked-out/src/live.ts\n*** End Patch';
  assert.match(readonlyReason(f.store, f.session, call('apply_patch', { command: patch })) ?? '', /这一轮只读/);
  assert.equal(readonlyReason(f.store, f.session, call('apply_patch', { patch: '*** Add File: notes.txt' })), undefined);
});
