import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffCommand } from '../src/agent/handoff.ts';

test('handoffCommand: the code block right under 「交给 heya：」, the first one only', () => {
  assert.equal(handoffCommand('结论。\n\n交给 heya：\n```bash\nheya task close 3 做完了\n```\n'), 'heya task close 3 做完了');
  assert.equal(handoffCommand('**交给 heya：**\n\n~~~\nheya schedule add --title x --daily 08:00 \'a\nb\'\n~~~'), "heya schedule add --title x --daily 08:00 'a\nb'");
  assert.equal(handoffCommand('交给heya:\n```\none\n```\n交给 heya：\n```\ntwo\n```'), 'one');
  for (const text of ['交给 heya：heya task list', '交给 heya：\n说一句话\n```\nx\n```', '交给 heya：\n```\n\n```', '交给 heya：\n```\nx', '先交给 heya：\n```\nx\n```', '没有标记\n```\nx\n```', `交给 heya：\n\`\`\`\n${'x'.repeat(4001)}\n\`\`\``])
    assert.equal(handoffCommand(text), undefined, text);
});
