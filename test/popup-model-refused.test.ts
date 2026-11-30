import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexModelRefused, popupNotice } from '../src/agent/popup.ts';

// the screen of a friend's Codex 0.149.1, signed in to ChatGPT, as the terminal wrapped it.
const SCREEN = [
  '› 这是什么', '',
  '⚠ Model metadata for `gpt-6.1-sol` not found. Defaulting to fallback metadata;',
  '  this can degrade performance and cause issues.', '',
  '■ {"type":"error","status":400,"error":',
  '{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not',
  'supported when using Codex with a ChatGPT account.","code":"model_not_found"}}', '',
  '› Ask Codex to do anything', '',
  '  gpt-6.1-sol xhigh · ~/.heya/agent/tasks'].join('\n');
const ATTACH = { run: 'HC_SESSION=heya /x/herdr-core attach heya-task-2', leave: '按 Ctrl+\\ 分离' };

test('a model the ChatGPT sign-in is refused is told in words, not as a popup to attach to', () => {
  assert.equal(codexModelRefused(SCREEN), 'gpt-6.1-sol');
  const notice = popupNotice(SCREEN, [], '任务 #2 的会话', ATTACH, 'codex');
  assert.match(notice, /^任务 #2 的会话停住了，不是弹窗：Codex 用 ChatGPT 账号请求模型 gpt-6\.1-sol 被拒绝/);
  assert.match(notice, /把 Codex 升到最新版/);
  for (const raw of ['attach', '```', 'invalid_request_error', '这是什么']) assert.ok(!notice.includes(raw), raw);
});

test('only the end of a Codex screen counts, and only for Codex', () => {
  // Scrolled far up: something else holds the session now.
  const later = `${SCREEN}\n${Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')}`;
  assert.equal(codexModelRefused(later), undefined);
  assert.match(popupNotice(later, [], '任务 #2 的会话', ATTACH, 'codex'), /卡在一个界面弹窗上/);
  // Claude showing the same words (a transcript of this very bug) is a popup as before.
  assert.match(popupNotice(SCREEN, [], '任务 #2 的会话', ATTACH, 'claude'), /卡在一个界面弹窗上/);
  // The sentence quoted in talk, another dialog below it: not Codex's own error (codex 评审 #803).
  const message = "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.";
  const quoted = `› 请解释这句报错：${message}\n请选择下一步\n› 1. Continue\n  2. Cancel`;
  assert.equal(codexModelRefused(quoted), undefined);
  // The whole error pasted in by the owner to ask about it.
  assert.equal(codexModelRefused(SCREEN, [`这是什么意思 ${message}`]), undefined);
  assert.match(popupNotice(SCREEN, [`这是什么意思 ${message}`], '任务 #2 的会话', ATTACH, 'codex'), /卡在一个界面弹窗上/);
  // Wrapped at any width, in the middle of a word too.
  const raw = `■ ${JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message, code: 'model_not_found' } })}`;
  for (const width of [40, 60, 80, 100, 120]) assert.equal(codexModelRefused(raw.match(new RegExp(`.{1,${width}}`, 'g'))!.join('\n')), 'gpt-6.1-sol', String(width));
  // A name that is not a model's is not said back.
  assert.equal(codexModelRefused(SCREEN.replace('gpt-6.1-sol\' model', '$(rm -rf) x\' model')), undefined);
});
