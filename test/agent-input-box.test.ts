import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexInputHasMarker, shouldPressEnter } from '../src/agent/input-box.ts';
import { DELIVERY_NOTE } from '../src/agent/delivery.ts';

const MARK = '[heya-delivery:v1:0123456789abcdef0123456789abcdef]';
const OLD = '[heya-delivery:v1:ffffffffffffffffffffffffffffffff]';
const STATUS = '  ⏵⏵ bypass permissions on (shift+tab to cycle)';
const box = (...content: string[]) => ['────────────────', ...content, '────────────────', STATUS].join('\n');

// The three screens measured on example-mac-a (Claude Code 2.1.323, tmux capture; hc's readAgent is
// plain text too), 2026-11-17.
const EMPTY = box('❯ Try "fix lint errors"');
const SHORT = box('❯ [老板在任务里说] 短短一句试试', `  ${DELIVERY_NOTE}`, `  ${MARK}`);
const PASTED = box('❯ [Pasted text #1 +62 lines]');

test('input box: the batch\'s own marker in a short prompt is recognized', () => {
  assert.equal(shouldPressEnter(SHORT, MARK, 3), true);
});

test('input box: an empty box (the grey example) is not the batch', () => {
  assert.equal(shouldPressEnter(EMPTY, MARK, 1), false);
  assert.equal(shouldPressEnter(box('❯ '), MARK, 1), false);
  assert.equal(shouldPressEnter(box('❯'), MARK, 1), false);
});

test('input box: another batch\'s marker is not this batch', () => {
  assert.equal(shouldPressEnter(SHORT, OLD, 3), false);
  assert.equal(shouldPressEnter(box('❯ some other words entirely'), MARK, 1), false);
});

test('input box: a pasted placeholder matching this batch\'s line count is recognized', () => {
  // Claude counts the paste's lines; a trailing line or the inline first line may make it one
  // fewer or one more, so both neighbours of our count are this same text.
  assert.equal(shouldPressEnter(PASTED, MARK, 62), true);
  assert.equal(shouldPressEnter(PASTED, MARK, 61), true);
  assert.equal(shouldPressEnter(PASTED, MARK, 63), true);
});

test('input box: a pasted placeholder with a different line count is not pressed', () => {
  assert.equal(shouldPressEnter(PASTED, MARK, 60), false);
  assert.equal(shouldPressEnter(PASTED, MARK, 64), false);
});

test('input box: a placeholder followed by other words is not pressed', () => {
  assert.equal(shouldPressEnter(box('❯ [Pasted text #1 +62 lines]', '  and some more'), MARK, 62), false);
});

test('input box: a popup or menu is not an input box', () => {
  const menu = box('❯ 1. Stop and wait for limit to reset', '  2. Wait here, then continue automatically');
  assert.equal(shouldPressEnter(menu, MARK, 1), false);
  const trust = box(' Do you trust this folder?', '❯ 1. Yes, I trust this folder', '  2. No, exit');
  assert.equal(shouldPressEnter(trust, MARK, 1), false);
});

test('input box: "Pasted" in the status line is not the box\'s content', () => {
  const screen = ['────────────────', '❯', '────────────────', '  [Pasted text #1 +62 lines]'].join('\n');
  assert.equal(shouldPressEnter(screen, MARK, 62), false);
});

test('input box: no rules, several candidate boxes, or a rule below are not acted on', () => {
  assert.equal(shouldPressEnter('❯ hello', MARK, 1), false);
  const two = [
    '────────────────', `❯ ${MARK}`, '────────────────',
    '────────────────', '❯ second', '────────────────', STATUS,
  ].join('\n');
  assert.equal(shouldPressEnter(two, MARK, 1), false, 'two candidates: which is live is not guessed');
  const below = box(`❯ ${MARK}`, '  more') + '\n────────────────\n  output below';
  assert.equal(shouldPressEnter(below, MARK, 2), false);
});

test('input box: a marker quoted mid-line is not a submitted marker line', () => {
  assert.equal(shouldPressEnter(box(`❯ say ${MARK} now`), MARK, 1), false);
});

// review: below the closing rule is the status area, and only what reads as one is
// acted on. These are the measured forms (Claude Code 2.1.323, 2026-11-17).
test('input box: a status line below the closing rule is still pressed', () => {
  const below = (line: string) => ['────────────────', `❯ ${MARK}`, '────────────────', line].join('\n');
  for (const status of [
    STATUS,
    '  paste again to expand',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)   ✔ Update installed · /restart to apply',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)   ctrl+g to edit in VS Code',
  ]) assert.equal(shouldPressEnter(below(status), MARK, 1), true, status);
});

test('input box: a menu or list below the closing rule is not pressed', () => {
  const below = (...lines: string[]) => ['────────────────', `❯ ${MARK}`, '────────────────', ...lines].join('\n');
  assert.equal(shouldPressEnter(below('  /compact   Compact the conversation', '  /config    Open config'), MARK, 1), false,
    'slash command candidates');
  assert.equal(shouldPressEnter(below('  @src/a.ts', '  @src/b.ts'), MARK, 1), false, 'mention candidates');
  assert.equal(shouldPressEnter(below('  1. Yes', '  2. No'), MARK, 1), false, 'numbered options');
  assert.equal(shouldPressEnter(below('  - one', '  - two'), MARK, 1), false, 'bulleted options');
  assert.equal(shouldPressEnter(below('  Yes, allow', '  No, deny'), MARK, 1), false, 'candidates at one indentation');
  assert.equal(shouldPressEnter(below('  ❯ 1. Yes'), MARK, 1), false, 'even one option is a menu');
});

test('input box: more than three lines below the closing rule is not pressed', () => {
  const below = ['  a', '  b', '  c', '  d'];
  assert.equal(shouldPressEnter(['────────────────', `❯ ${MARK}`, '────────────────', ...below].join('\n'), MARK, 1), false);
});

test('input box: a batch whose text is a slash command is not pressed', () => {
  // A slash command is sent as typed; its own menu makes a blind Enter unsafe.
  assert.equal(shouldPressEnter(box(`❯ /compact`, `  ${MARK}`), MARK, 2), false);
  assert.equal(shouldPressEnter(box(`❯ /restart ${MARK}`), MARK, 1), false);
});

test('Codex supplemental Enter looks only at the live composer', () => {
  const footer = '  gpt-test · 99% context left';
  const long = `› ${'长'.repeat(2000)}\n  ${MARK}\n\n${footer}`;
  assert.equal(codexInputHasMarker(long, MARK), true);
  assert.equal(codexInputHasMarker(long, OLD), false);
  assert.equal(codexInputHasMarker(`${long}\n› Try a prompt`, MARK), false);
  assert.equal(codexInputHasMarker(`› /plan\n  ${MARK}`, MARK), false);
});

test('Codex supplemental Enter accepts a lone paste placeholder of the recorded size', () => {
  const placeholder = '› [Pasted Content 2048 chars]';
  assert.equal(codexInputHasMarker(`${placeholder}\n\n  gpt-test · 99% context left`, MARK, 2048), true);
  assert.equal(codexInputHasMarker(`${placeholder} #2`, MARK, 2048), true);
  assert.equal(codexInputHasMarker(placeholder, MARK, 2049), false);
  assert.equal(codexInputHasMarker(placeholder, MARK, null), false);
  assert.equal(codexInputHasMarker(`${placeholder}\n  edited`, MARK, 2048), false);
  assert.equal(codexInputHasMarker(`${placeholder}\n› Try a prompt`, MARK, 2048), false);
});

test('Windows Codex recognizes the wrapped marker in the captured long paste', () => {
  const marker = '[heya-delivery:v1:c57b5944574f9849ff65b26967a657dc]';
  // The capture contains the tail of the composer. Add its prompt row above the captured text.
  const screen = [
    '› 长消息',
    '  充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填',
    '  充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填',
    '  充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充填充（下一行是传输记号，不用回应，也不要复述）[heya-',
    '  delivery:v1:c57b5944574f9849ff65b26967a657dc]',
    '  GPT-6.1-Sol xhigh · ~\\HeyaTest\\带 空格\\home\\agent\\home · 评审修复并复测短消息',
    ' '.repeat(174) + '⚠ 4 warnings · f2 to view',
  ].join('\n');
  assert.equal(codexInputHasMarker(screen, marker, 1836), true);
  assert.equal(codexInputHasMarker(screen, OLD, 1836), false);
  assert.equal(codexInputHasMarker(screen + '\n› Try a prompt', marker, 1836), false);
  assert.equal(codexInputHasMarker(screen.replace('  delivery:', 'delivery:'), marker, 1836), false);
  assert.equal(codexInputHasMarker(screen + '\n  unexpected menu item', marker, 1836), false);
});

test('Codex composer recognizes the exact trailing marker after Windows paste', () => {
  const note = '（下一行是传输记号，不用回应，也不要复述）';
  for (const separator of ['\n  ', '\r\n  ', '', ' ', '\r']) {
    const screen = `› 测试\n  ${note}${separator}${MARK}`;
    assert.equal(codexInputHasMarker(screen, MARK), true);
    assert.equal(codexInputHasMarker(screen, OLD), false);
  }
});

test('Windows Codex truncated live composer matches at least 40 characters of the current paste', () => {
  const heading = '长消息测试：下面是一段填充文字，请忽略内容，最后只回 LONG6-OK。填充填充';
  const continuation = '填充填充填充填充填充填充';
  const footer = '  GPT-6.1-Sol xhigh · ~ HeyaTest';
  const screen = `› ${heading}\n  ${continuation}\n${footer}`;
  const matches = (visible: string) => (heading + continuation + '填充'.repeat(900)).startsWith(visible);
  assert.equal(codexInputHasMarker(screen, MARK, 1836, matches), true);
  assert.equal(codexInputHasMarker(screen.replace('LONG6', 'LONG5'), MARK, 1836, matches), false);
  assert.equal(codexInputHasMarker(screen + '\n› Try a prompt', MARK, 1836, matches), false);
  assert.equal(codexInputHasMarker(`› ${heading.slice(0, 39)}\n${footer}`, MARK, 1836, matches), false);
});
