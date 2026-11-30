// 从 magpie 源码生成 Heya 的独立预设表，保留默认区域，去掉推广参数。
// 运行：node scripts/provider-presets.ts <magpie源码目录> [输出文件]
// 依赖：Node >= 22.19；只读源代码，不运行 Go，不联网。版权见 src/providers/MAGPIE-LICENSE。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Preset } from '../src/providers/presets.ts';

// 只取 Go 的字符串、标识符和标点；注释中的括号、字符串中的逗号不参与配对。
function tokens(source: string): string[] {
  return [...source.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[A-Za-z_]\w*|[^\s]/g)]
    .map(match => match[0]).filter(token => !token.startsWith('//') && !token.startsWith('/*'));
}
function split(parts: string[], delimiter: string): string[][] {
  const out: string[][] = [], stack: string[] = [];
  let start = 0;
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if ('({['.includes(token)) stack.push(token);
    else if (')}]'.includes(token)) {
      if (stack.pop() !== ({ ')': '(', '}': '{', ']': '[' } as Record<string, string>)[token]) throw new Error('Go 括号不匹配');
    } else if (token === delimiter && stack.length === 0) { out.push(parts.slice(start, i)); start = i + 1; }
  }
  if (stack.length) throw new Error('Go 括号未闭合');
  if (start < parts.length) out.push(parts.slice(start));
  return out;
}
function fields(entry: string[]): Map<string, string[]> {
  if (entry[0] !== '{' || entry.at(-1) !== '}') throw new Error('无法解析预设结构');
  return new Map(split(entry.slice(1, -1), ',').map(part => {
    if (part[1] !== ':') throw new Error('无法解析预设字段');
    return [part[0], part.slice(2)];
  }));
}
function literal(value: string): string {
  return value.startsWith('`') ? value.slice(1, -1) : JSON.parse(value) as string;
}
export function cleanUrl(raw: string): string {
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(aff(?:iliate)?|aff_id|ref|referral|referrer|invite|invite_code|utm_.+)$/i.test(key)) url.searchParams.delete(key);
  }
  // URL 会替纯 host 加 /，其余保留路径和控制台的 hash 路由。
  return url.href;
}

export function extractPresets(source: string, packageSources: string[] = []): Preset[] {
  const constants = new Map<string, string>();
  for (const text of [source, ...packageSources]) {
    const parts = tokens(text);
    for (let i = 0; i < parts.length - 2; i++) {
      if (/^[A-Za-z_]\w*$/.test(parts[i]) && parts[i + 1] === '=' && /^["`]/.test(parts[i + 2])) {
        constants.set(parts[i], parts[i + 2]);
      }
    }
  }
  const funcs = new Map<string, { argument: string; expression: string[] }>();
  for (const match of source.matchAll(/func\s+(\w+)\((\w+)\s+string\)\s+string\s*\{\s*return\s+([^\n]+)\s*\}/g)) {
    funcs.set(match[1], { argument: match[2], expression: tokens(match[3]) });
  }
  const resolve = (expression: string[], variables = new Map<string, string>(), depth = 0): string => {
    if (depth > 10) throw new Error('预设表达式递归过深');
    const terms = split(expression, '+');
    if (terms.length > 1) return terms.map(term => resolve(term, variables, depth + 1)).join('');
    if (expression.length === 1) {
      const token = expression[0];
      if (/^["`]/.test(token)) return literal(token);
      const variable = variables.get(token);
      if (variable !== undefined) return variable;
      const value = constants.get(token);
      if (value !== undefined) return literal(value);
    }
    const fn = funcs.get(expression[0]);
    if (fn && expression[1] === '(' && expression.at(-1) === ')') {
      const argument = resolve(expression.slice(2, -1), variables, depth + 1);
      return resolve(fn.expression, new Map([[fn.argument, argument]]), depth + 1);
    }
    throw new Error(`未核实的预设表达式：${expression.join(' ')}`);
  };
  const marker = /var\s+presets\s*=\s*\[\]PresetDef\s*\{/g.exec(source);
  if (!marker) throw new Error('presets.go 没有 presets 列表');
  const all = tokens(source.slice(marker.index + marker[0].length));
  let depth = 1, end = 0;
  for (; end < all.length; end++) {
    if (all[end] === '{') depth++;
    if (all[end] === '}' && --depth === 0) break;
  }
  if (depth !== 0) throw new Error('presets 列表未闭合');
  const rows: Preset[] = [];
  for (const entry of split(all.slice(0, end), ',')) {
    const row = fields(entry), kind = row.get('Kind')?.join('');
    if (kind === 'KindLocal' || kind === 'KindRemote') continue;
    if (kind !== 'KindVendor' && kind !== 'KindRelay') throw new Error('未知预设分组');
    const required = (name: string) => { const value = row.get(name); if (!value) throw new Error(`缺少 ${name}`); return resolve(value); };
    const id = required('ID');
    if (id === 'remote-magpie') continue;
    if (rows.some(row => row.id === id)) throw new Error(`重复预设 ${id}`);
    const preset: Preset = { id, name: required('Name'), group: kind === 'KindVendor' ? 'vendors' : 'relays', source: 'magpie presets.go', checked: '2026-11-23' };
    // 顶层字段就是 magpie 默认区域；绝不从非默认 Regions 中捞取缺失能力。
    for (const [field, target] of [['Chat', 'chat'], ['Responses', 'responses'], ['Anthropic', 'anthropic'], ['KeysURL', 'keysUrl']] as const) {
      const value = row.get(field);
      if (value) { const url = resolve(value); if (url) preset[target] = cleanUrl(url); }
    }
    rows.push(preset);
  }
  if (!rows.length) throw new Error('没有提取到任何预设');
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2];
  if (!root) throw new Error('用法：node scripts/provider-presets.ts <magpie源码目录> [输出文件]');
  const dir = join(root, 'internal', 'provider');
  const source = readFileSync(join(dir, 'presets.go'), 'utf8');
  const others = readdirSync(dir).filter(file => file.endsWith('.go') && !file.endsWith('_test.go') && file !== 'presets.go')
    .map(file => readFileSync(join(dir, file), 'utf8'));
  const rows = extractPresets(source, others);
  const out = process.argv[3] ?? new URL('../src/providers/presets.json', import.meta.url);
  writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`);
  console.log(`已生成 ${rows.length} 条预设`);
}
