import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerMustDo, ownerParagraph } from '../src/agent/report-parts.ts';

// 老板 2026-11-17 #1054: a report that only sends the owner to 需要你 to approve cards must not hold the
// task there by itself — the pending cards are the app's own fact, and the report stays after they were
// approved.
test('要你做 that only sends the owner to approve cards is not something they must do', () => {
  assert.equal(ownerMustDo('要你做：去“需要你”里批掉 #1047 的那两张评审卡。'), false);
  assert.equal(ownerMustDo('要你做：#1047 派出评审后会弹出两张审批卡，请到“需要你”里把这两张都批了。'), false);
});

test('要你做 that asks for something else is the owner\'s', () => {
  assert.equal(ownerMustDo('要你做：用手机扫码登录微信。'), true);
  assert.equal(ownerMustDo('要你做：去需要你里批掉这两张评审卡。\n\n要你做：用手机扫码登录微信。'), true);
  assert.equal(ownerMustDo('结论。\n\n要你做：在手机上点一下确认。'), true);
});

test('no 要你做 paragraph means nothing for the owner to do', () => {
  assert.equal(ownerMustDo('已经改好了，没有别的事。'), false);
  assert.equal(ownerMustDo('要你定：要不要上线？'), false);
  assert.equal(ownerMustDo('回报里说「要你做：批掉卡」只是提一句。'), false);
});


test('owner items use the first effective paragraph and skip empty, fenced and approval-only paragraphs', () => {
  assert.equal(ownerParagraph('要你做：\n\n```\n要你做：示例\n```\n\n要你做：批审批卡。\n\n**要你做：**打开手机\n> 点确认\n要你定：用哪个？', 'do'),
    '打开手机 点确认');
  assert.equal(ownerParagraph('**问你：**用哪个邮箱？\n\n要你定：发不发？', 'ask'), '用哪个邮箱？');
  assert.equal(ownerMustDo('要你做：'), false);
});
