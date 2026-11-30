// The relay service must not restart when the rest of heya changes, nor load what it
// does not need (docs/design/relay-service.md): its import closure stays out of the
// store, the core, the agent, Discord and the full config, and loads nothing later.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { relayClosure, ROOT } from '../src/relay/owner.ts';

const FORBIDDEN = [/^src\/store\/index\.ts$/, /^src\/core\//, /^src\/agent\//, /^src\/channels\/discord\//, /^src\/config\/index\.ts$/, /^src\/channels\/app\/index\.ts$/];
const { files } = relayClosure();
const bad = files.filter(file => FORBIDDEN.some(rule => rule.test(file)));
const late = files.filter(file => /\bawait import\(|\bimport\(\s*['"`]/.test(readFileSync(join(ROOT, file), 'utf8')));
if (bad.length || late.length) {
  if (bad.length) console.error(`relay-boundary: 常驻中转进程带进了不该带的模块：${bad.join('、')}`);
  if (late.length) console.error(`relay-boundary: 常驻中转进程里有运行中途才加载的模块（朋友版更新会整包替换）：${late.join('、')}`);
  process.exit(1);
}
console.log(`relay-boundary: ${files.length} 个文件`);
