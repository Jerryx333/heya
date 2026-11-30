import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksDecide, asksQuestion } from '../src/agent/report-parts.ts';

// only a line opening with 「要你定：」 asks; a passing, quoted or mid-sentence mention does not.
test('asksDecide counts only a line opening with 要你定 and a colon', () => {
  for (const text of ['这件已经在做了。做完或有要你定的事，我在这里告诉你。', '我猜是之前那条「要你定」下面的按钮一直没消失。',
    '要拍板的以「要你定：」开头。', '有两处要你定：第一……', '现在只认紧跟冒号的「要你定：」，顺口提到的不算。',
    '例子：\n```\n要你定：用哪个\n```\n就这样。', '要定：没有称呼不算'])
    assert.equal(asksDecide(text), false, text);
  for (const text of ['要你定：要不要绑域名？', '做完了。\n\n要你定：推不推？', '**要你定：**任务往来要不要默认展开', '**要你定**：用哪个',
    '> 要你定：用哪个', '\n> 要你定：用哪个\n> 第二行', '- 要你定：用哪个', '1. 要你定：用哪个', '要你定:用哪个',
    '1）要你定：用哪个', '（2）要你定：用哪个', '一、要你定：用哪个', '• 要你定：用哪个', '　要你定 ：用哪个', '要你决定：用哪个', '做完了。\n\n要你定：推不推？\n\n收工'])
    assert.equal(asksDecide(text), true, text);
  // allows a quote prefix; a ~~~ block remains an example.
  for (const text of ['例子：\n~~~\n要你定：用哪个\n~~~\n就这样。'])
    assert.equal(asksDecide(text), false, text);
});

// a report often says what it did first and asks in a later paragraph; 问你 on any line counts,
// with the same markdown the 要你定 rule allows, and a fenced example still does not.
test('asksQuestion counts 问你 opening any line, not only the report\'s first', () => {
  for (const text of ['做完了。\n\n问你：用哪个邮箱？', '这边先改了。\n\n- 问你：推不推？', '**问你：**用哪个', '**问你**：用哪个',
    '> 问你：用哪个', '\n> 问你:用哪个？', '1. 问你：用哪个', '1）问你：用哪个', '（2）问你：用哪个', '一、问你：用哪个', '　问你 ：用哪个', '问你:用哪个'])
    assert.equal(asksQuestion(text), true, text);
  // 评审: the question may sit on the lines under a bare 「问你：」.
for (const text of ['改好了。\n\n**问你：**\n- 要不要一起发版？', '问你：\n\n用哪个邮箱？'])
  test(`问你 with its question underneath: ${JSON.stringify(text)}`, () => assert.equal(asksQuestion(text), true));
test('a bare 问你： followed only by a quote asks nothing', () => assert.equal(asksQuestion('问你：\n> 用哪个邮箱？'), false));
// An empty 「问你：」 asks nothing; a ~~~ block is an example.
  for (const text of ['我猜是之前那条「问你」下面的按钮没消失。', '有两处问你：第一……', '现在不问你：先这样。',
    '做完了。\n\n```\n问你：用哪个\n```\n就这样。', '问你', '问你：', '问你：   ', '**问你：**',
    '例子：\n~~~\n问你：用哪个\n~~~\n就这样。'])
    assert.equal(asksQuestion(text), false, text);
});

test('asksDecide follows the configured name and leaves an empty one out', async () => {
  const { configurePersonal } = await import('../src/agent/personal.ts');
  configurePersonal({ callName: '老板' }, '/nonexistent-test-home');
  try {
    assert.equal(asksDecide('要老板决定：推不推？'), true);
    assert.equal(asksDecide('需要老板决定：推不推？'), true);
    configurePersonal({ callName: '' }, '/nonexistent-test-home');
    assert.equal(asksDecide('要定：推不推？'), false);
    assert.equal(asksDecide('要你定：推不推？'), true);
  } finally { configurePersonal({}, '/nonexistent-test-home'); }
});
