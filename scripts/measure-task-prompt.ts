// 量任务开场提示词字数：用老板的人设目录拼一份派来的任务和一份老板亲开的任务，按段输出字数。
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.HEYA_HOME = mkdtempSync(join(tmpdir(), 'heya-measure-'));
const { configurePersonal } = await import('../src/agent/personal.ts');
const { taskPrompt } = await import('../src/agent/task-paragraphs.ts');
const persona = process.argv[2] ?? join(process.env.HOME!, '.heya/persona');
configurePersonal({ callName: '老板', personal: persona }, process.env.HEYA_HOME);
const allow = { write: 'a,b', review: 'c', draft: 'd' } as never;
const body = '改两行文案';
for (const [name, text] of [
  ['派来的任务', taskPrompt(1, body, allow, '/x/docs/spec.md', false, false, ['example-mac-b'], true, 2)],
  ['老板亲开', taskPrompt(1, body, allow, '/x/docs/spec.md', true, true, ['example-mac-b'])],
] as const) {
  const total = [...text].length - body.length;
  console.log(`${name}: ${total} 字（不含派单正文），${text.split('\n').length} 行`);
  if (process.argv.includes('--dump')) console.log(text);
}
