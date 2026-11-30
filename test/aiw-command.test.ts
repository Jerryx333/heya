import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiwCalls, buildGuard, matchGuard, commandTexts } from '../src/agent/guard.ts';
import { AIW_BUILTINS, AIW_VALUES, classifyAiw } from '../src/agent/aiw-command.ts';
import { readFileSync } from 'node:fs';
import { lockedToolRefusal } from '../src/agent/task-lock.ts';
import { parseShadowWire } from '../src/agent/shadow-act.ts';

const guard = buildGuard({}, [], 1000, { seats: true });
const hit = (command: string) => matchGuard(guard, 'Bash', { command });
test('消费方分类与执行端只读能力声明一致', () => {
  const contract = JSON.parse(readFileSync(process.env.AIW_CONTRACT_FILE ?? new URL('./fixtures/aiw-contract.json', import.meta.url), 'utf8'));
  assert.deepEqual([...AIW_BUILTINS].sort(), contract.commands);
  assert.deepEqual([...AIW_VALUES].sort(), contract.dispatch.values.sort());
  for (const flag of contract.dispatch.flags) assert.equal(classifyAiw(['aiw', flag, 'alpha', '/mock', '30', '/mock/p'])?.kind, 'dispatch');
});
test('查询与执行分开，version 不能冒充内置查询', () => {
  for (const command of ['aiw', 'aiw --help', 'aiw tokens', 'aiw findings status', 'aiw handoff --template', 'aiw board --once', 'aiw flow --help', 'aiw flow status /tmp', 'aiw capabilities',
    'find /mock/aiw -name x', 'find . -name aiw', 'arch -arm64 echo aiw', 'taskpolicy -b echo aiw', 'script -q /tmp/aiw echo ok', 'script -q /dev/null aiw status']) assert.equal(hit(command), undefined, command);
  assert.deepEqual(hit('aiw version /tmp 30 /tmp/p')?.seats, ['version']);
  assert.ok(hit('aiw freecheck run'));
  assert.ok(hit('aiw tui claude'));
  assert.ok(hit('printf x | xargs aiw'));
  for (const command of ['env -S "aiw alpha /mock 30 p"', 'arch -arm64 aiw alpha /mock 30 p',
    'taskpolicy -b aiw alpha /mock 30 p', 'script -q /dev/null aiw alpha /mock 30 p',
    'find . -exec aiw alpha /mock 30 p {} +']) assert.ok(hit(command), command);
  for (const command of ['arch -d AIW_CONFIG aiw alpha /mock 30 p', 'arch -c aiw alpha /mock 30 p']) assert.ok(hit(command), command);
});
test('前置开关、显式链和未知选项必须到守卫，保留原始命令', () => {
  const command = 'aiw --ro alpha /mock 30 /mock/p --chain beta,gamma --no-fallback';
  assert.deepEqual(hit(command)?.seats, ['alpha']);
  assert.equal(aiwCalls(command)?.calls[0].argv[1], '--ro');
  assert.equal(classifyAiw(['aiw', 'alpha', '--chain'])?.kind, 'invalid');
  assert.ok(hit('aiw --unknown alpha /tmp 30 /tmp/p'));
});
test('交回复用派单解析器的管理入口只接受固定形状', () => {
  for (const sub of ['doctor', 'enable']) {
    const command = `aiw ${sub} /mock 30 /mock/p --chain beta --no-fallback --no-findings`;
    assert.equal(classifyAiw(command.split(' '))?.kind, 'invalid');
    assert.ok(hit(command));
    assert.ok(lockedToolRefusal({ makers: ['openai'] }, ['alpha'], 'Bash', { command }));
  }
  assert.equal(hit('aiw doctor --fingerprint'), undefined);
  assert.ok(hit('aiw enable alpha'));
});
test('包装中的调用保持可见，内容扫描不能把包装当直派', () => {
  const command = 'aiw slot -- aiw alpha /tmp 30 /tmp/p';
  assert.deepEqual(hit(command)?.seats, ['alpha']);
  assert.equal(aiwCalls(command)?.calls[0].top, 0);
  assert.ok(commandTexts('aiw track label -- sudo rm /tmp/example')?.some(argv => argv[0] === 'rm'));
});
test('锁定策略复用分类但不扩大查询权限', () => {
  const check = (command: string) => lockedToolRefusal({ makers: ['openai'] }, ['alpha'], 'Bash', { command });
  assert.equal(check('aiw --help'), undefined);
  for (const command of ['aiw version /tmp 30 /tmp/p', 'aiw capabilities', 'aiw slot -- aiw alpha /tmp 30 /tmp/p', 'aiw alpha /tmp 30 /tmp/p --chain beta --no-fallback --no-findings']) assert.ok(check(command), command);
});
test('无法正确解析的 shell 引号不得把派单当成普通文本', () => {
  const dollar = String.fromCharCode(36);
  for (const command of [`${dollar}'aiw' alpha /mock 30 p`, `${dollar}'export' BASH_ENV=/mock/x; bash -c "aiw alpha . 30 p"`]) {
    assert.equal(hit(command)?.id, 'unparseable');
    assert.ok(lockedToolRefusal({ makers: ['openai'] }, ['alpha'], 'Bash', { command }));
  }
  assert.equal(hit('/usr/bin/find . -name aiw'), undefined);
});

test('交付目录是协议参数，仍识别为需要守卫的派单，不当附件或只读开关', () => {
  const command = "aiw alpha /mock 30 /mock/p --deliver '/mock/output --ro' --no-fallback";
  assert.deepEqual(hit(command)?.seats, ['alpha']);
  const parsed = classifyAiw(aiwCalls(command)!.calls[0]!.argv);
  assert.equal(parsed?.kind, 'dispatch');
  if (parsed?.kind !== 'dispatch') return;
  assert.deepEqual(parsed.positional, ['alpha', '/mock', '30', '/mock/p']);
  assert.deepEqual(parsed.attach, []); assert.equal(parsed.flags.has('--ro'), false);
  assert.ok(lockedToolRefusal({ makers: ['openai'] }, ['alpha'], 'Bash', { command }));
  assert.equal(classifyAiw(['aiw', 'alpha', '/mock', '30', '/mock/p', '--deliver'])?.kind, 'invalid');
});

test('heya 产生的座位名都能过格式关，带 shell 语法的照拦', () => {
  const dispatch = (seat: string) => classifyAiw(['aiw', seat, '/mock', '30', '/mock/p', '--ro']);
  for (const seat of ['claude-code/claude:claude-opus-5-5@high', 'codex/chatgpt:gpt-6.1-sol@medium', 'claude-code/main:%40default',
    'claude-code/deepseek-b85b6506:deepseek-v4-pro@high', `agent-${'0'.repeat(32)}`, 'deepseek-lead']) {
    const parsed = dispatch(seat);
    assert.equal(parsed?.kind, 'dispatch', seat);
    if (parsed?.kind === 'dispatch') assert.equal(parsed.seat, seat);
  }
  const bad = ['agent x', 'agent;rm', 'agent`id`', 'agent|cat', 'agent$HOME', "agent'x", 'agent"x', 'agent&x', 'agent>x', 'agent(x)', 'agent\nx',
    'agent*', '/abs', '-flag', '@x', 'a'.repeat(201)];
  for (const seat of bad) assert.equal(dispatch(seat)?.kind, 'invalid', JSON.stringify(seat));
  assert.equal(classifyAiw(['aiw', 'alpha', '/mock', '30', '/mock/p', '--chain', 'alpha,codex/chatgpt:gpt-6.1-sol@medium'])?.kind, 'dispatch');
  assert.equal(classifyAiw(['aiw', 'alpha', '/mock', '30', '/mock/p', '--chain', 'alpha,beta;rm'])?.kind, 'invalid');
  assert.deepEqual(parseShadowWire({ id: 'x', tool: 'Bash', acts: ['dispatch'], seats: ['claude-code/claude:claude-opus-5-5@high', 'agent x'] })?.seats,
    ['claude-code/claude:claude-opus-5-5@high']);
  // Quoted or escaped shell syntax reaches the seat word and is refused there.
  for (const command of ['aiw "agent x" /mock 30 /mock/p', String.raw`aiw agent\;rm /mock 30 /mock/p`, String.raw`aiw agent\|cat /mock 30 /mock/p`])
    assert.ok(aiwCalls(command)?.calls.every(({ argv }) => classifyAiw(argv)?.kind === 'invalid'), command);
});
