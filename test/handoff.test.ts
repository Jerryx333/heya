import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffCommand } from '../src/agent/handoff.ts';

test('handoffCommand: the code block right under 「交给 pal：」, the first one only', () => {
  assert.equal(handoffCommand('结论。\n\n交给 pal：\n```bash\npal task close 3 做完了\n```\n'), 'pal task close 3 做完了');
  assert.equal(handoffCommand('**交给 pal：**\n\n~~~\npal schedule add --title x --daily 08:00 \'a\nb\'\n~~~'), "pal schedule add --title x --daily 08:00 'a\nb'");
  assert.equal(handoffCommand('交给pal:\n```\none\n```\n交给 pal：\n```\ntwo\n```'), 'one');
  for (const text of ['交给 pal：pal task list', '交给 pal：\n说一句话\n```\nx\n```', '交给 pal：\n```\n\n```', '交给 pal：\n```\nx', '先交给 pal：\n```\nx\n```', '没有标记\n```\nx\n```', `交给 pal：\n\`\`\`\n${'x'.repeat(4001)}\n\`\`\``])
    assert.equal(handoffCommand(text), undefined, text);
});
