import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configurePersonal } from '../src/agent/personal.ts';
import { taskRules, tierSteps } from '../src/agent/task-rules.ts';
import { TASK_RULE_DIVIDER, taskAllowLine, taskPrompt, taskSpecLine } from '../src/agent/task-paragraphs.ts';
import { lockedPrompt } from '../src/agent/task-lock.ts';

test('任务提示词包含操作预期、日期出处及关联更新检查', () => {
  const prompt = taskRules('report', 'heya')!;
  assert.match(prompt, /要你做：.*每步写清做完会看到什么，没看到就停下、截图回报；几样东西长得像时，点名是哪一个/);
  assert.match(tierSteps('complex', 'heya'), /日期须在原输入里找到出处，否则写「日期待定」；核对所有受影响的表、通知和交接/);
  // 任务回报不替别的任务挂待办，那些只在「等你」栏统一列出。
  assert.match(prompt, /回报只写本任务的事：别的任务还在等.*一律不写，「等你」栏会统一列出/);
  assert.doesNotMatch(prompt, /history task <编号>\` 查实际状态/);
});

test('task prompts scope authorization and reuse valid approvals', () => {
  const prompts = [taskPrompt(1, 'P'), taskPrompt(1, 'P', undefined, undefined, false, true)];
  for (const prompt of [...prompts, lockedPrompt(1, 'P', { makers: ['test'] }, [], undefined, false, [])]) {
    assert.match(prompt, /具体动作、对象和范围的授权/);
    const lines = taskRules('authorize', 'heya')!.split('\n');
    const actionIndex = lines.findIndex(line => line.startsWith('合入主线用 heya merge。准备合入主线、上线、发布、对外发送'));
    assert.notEqual(actionIndex, -1);
    const action = lines[actionIndex]!;
    assert.match(action, /删除.*的文件或数据、改变对外名称或地址/);
    assert.match(action, /核对这个具体动作、对象、范围是否已有有效授权/);
    assert.match(action, /只有缺授权或超出授权范围时才请求确认：先做完已获准且不依赖回答的准备工作，再请求确认，停在该动作之前结束本轮/);
    assert.match(action, /已有审批卡能完整表达同一动作的，用那张卡，不另加一次同义的文字确认.*其他门禁照常/);
    const scope = lines[actionIndex + 1]!;
    assert.match(scope, /选设计底子或方案，只批准那份建议明确写的范围，不自动批准上线或对外发布/);
    assert.match(scope, /决定本里「定了要做」不能替代具体动作的授权/);
    assert.match(scope, /有效批准按原规则沿用，不因换了一轮就重新问/);
    assert.match(scope, /本单已获准、可恢复的本地改名，不因「改名」二字单独触发确认/);
    assert.doesNotMatch(prompt, /这一轮没明说要做这一步|以前的决定不代替本轮对撤不回动作的授权|定了要做的照着做/);
  }
  for (const prompt of prompts) {
    assert.match(taskRules('decision', 'heya')!, /decision search <关键词>.*定了要做的，核实适用范围后沿用；涉及具体执行权限仍按授权规则/);
  }
});


test('空人设的三种开场最多 1500 字，原话前仅有身份行', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-task-prompt-'));
  configurePersonal({ callName: '老板', personal: home }, home);
  t.after(() => { configurePersonal({}, home); rmSync(home, { recursive: true, force: true }); });
  const body = '改两行文案';
  const allow = { write: 'a+b', review: 'c', draft: 'd' };
  const spec = '/x/docs/spec.md';
  // 第一份是老板亲开：名单行用「开任务时老板选的派单」的说法（DeepSeek 评审 #1337）。
  for (const [index, prompt] of [
    taskPrompt(1, body, allow, spec, true, true, ['example-mac-b']),
    taskPrompt(2, body, allow, spec, true, false, ['example-mac-b'], true, 1),
    lockedPrompt(3, body, { makers: ['test'] }, ['a', 'b', 'c', 'd'], spec, true, ['example-mac-b'], false, allow),
  ].entries()) {
    const [head, words, specLine, allowLine] = prompt.split(TASK_RULE_DIVIDER)[0]!.split('\n\n');
    assert.match(head!, /^\[heya 任务 #\d+\] [^\n]+$/);
    assert.equal(words, body);
    assert.equal(specLine, taskSpecLine(spec));
    assert.equal(allowLine, taskAllowLine(allow, index === 0));
    assert.ok([...prompt].length - [...body + specLine + allowLine].length <= 1500);
  }
});
