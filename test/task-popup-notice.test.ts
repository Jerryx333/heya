import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskPopupNotice } from '../src/agent/popup.ts';

const QUOTA = [
  'Ran 2 shell commands', 'Bash(python3)', 'Updated private-file.md',
  "You've hit your weekly limit · resets Nov 14 at 3am (Asia/Jakarta)",
  'What do you want to do?', ' ❯ 1. Stop and wait for limit to reset',
  '   2. Wait here, then continue automatically at Nov 14 at 3am',
  '   3. Switch to usage credits', 'Enter to confirm · Esc to cancel',
].join('\n');

function clean(notice: string) {
  assert.doesNotMatch(notice, /```|HC_SESSION|herdr|Bash\(|shell commands|private-file|Switch to|What do you|heya task list|Enter to/);
}

test('weekly limit task report explains the pause without terminal output or paid action', () => {
  const notice = taskPopupNotice(QUOTA, [], '任务的会话');
  assert.match(notice, /本周使用额度已用完/);
  assert.match(notice, /不会自动切到付费额度/);
  clean(notice);
});

test('unknown popup and quoted or old quota text never echo the screen', () => {
  for (const [screen, prompts, kind] of [
    ['Bash(python3)\nprivate-file.md\nUnknown question?', [], 'claude'],
    [QUOTA, [QUOTA], 'claude'],
    [QUOTA + '\n'.repeat(2) + Array(16).fill('working').join('\n'), [], 'claude'],
    [QUOTA, [], 'codex'],
  ] as const) {
    const notice = taskPopupNotice(screen, prompts, '任务的会话', kind);
    assert.match(notice, /无法自动处理的确认窗口/);
    clean(notice);
  }
});

test('permission and trust task reports keep the reason without shell instructions', () => {
  const permission = taskPopupNotice('Bash command\n检查文件\n──────────\ncat private-file.md\nDangerous rm operation\nDo you want to proceed?\n ❯ 1. Yes\n   2. No\nEsc to cancel', [], '任务的会话');
  assert.match(permission, /安全检查拦下/);
  assert.match(permission, /误删东西/);
  assert.doesNotMatch(permission, /cat |private-file|终端|回车/);
  for (const [screen, kind] of [
    ['Quick safety check\nYes, I trust this folder', 'claude'],
    ['Trust this folder?\n1. Trust and continue\n2. Quit', 'codex'],
    ['Allow external CLAUDE.md file imports?', 'claude'],
  ]) {
    const notice = taskPopupNotice(screen, [], '任务的会话', kind);
    assert.match(notice, /自动处理未能完成/);
    clean(notice);
  }
});
