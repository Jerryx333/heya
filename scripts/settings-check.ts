// Every Heya setting has a command and a line in the bundled skill: run by
// `npm run typecheck` and the pre-commit hook. It fails when something that changes a
// setting is not in src/settings/items.ts (or listed there as not a setting):
//   - an App write route (APP_ROUTE_NAMES; a new kind of route already fails tsc through ROUTE_KINDS),
//   - a Mac settings tab (the tab* constants in apps/desktop),
//   - a file the Mac App keeps in ~/.config/heya, an iPhone @AppStorage / UserDefaults key,
// and when an item has neither a command nor a reason only a person can do it, names a
// command heya does not have, or skills/heya-use/settings.md is not what the list makes.
// `--update` writes settings.md anew (`npm run settings -- --update`).
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isMacScreen } from './feature-map.ts';
import { APP_ROUTE_NAMES } from '../src/channels/app/index.ts';
import { LOCAL_NOT_SETTINGS, MAC_TABS, NOT_SETTINGS, SETTINGS, settingsTable, type SettingItem } from '../src/settings/items.ts';

const repo = join(import.meta.dirname, '..');
export const SKILL_TABLE = 'skills/heya-use/settings.md';
const files = (dir: string, match: RegExp): string[] => readdirSync(join(repo, dir)).flatMap(name => {
  if (name.startsWith('.') || name === 'build' || name.endsWith('.xcodeproj') || name === 'Tests') return [];
  const path = join(dir, name);
  return statSync(join(repo, path)).isDirectory() ? files(path, match) : match.test(name) ? [path] : [];
});
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
let all = '';
const source = () => all ||= files('src', /\.ts$/).map(read).join('\n');

export function skillTableText(): string {
  return `# Heya 设置项 → 怎么改

（由 \`src/settings/items.ts\` 生成，别手改：改了清单跑 \`npm run settings -- --update\`。）

用户要改 Heya 设置时，先跑 \`heya settings\` 看现在是什么，再照下表改；改完再跑一次核对，告诉用户改了什么、在设置页哪里能看到（Heya 开着的话一两秒内就变）。
「要用户点头」那一格有字的命令，跑的时候 Heya 会弹卡，等用户点了才执行，不要换写法绕过；「只能用户做」的告诉用户去哪点、点完你再查。
座位、来源、账号的名字不要猜：先 \`heya ai list\`、\`heya account list\` 看。

${settingsTable()}
`;
}

// routes, items: what a test puts in place of the App's routes and the list.
export function settingsProblems({ routes = APP_ROUTE_NAMES, items = SETTINGS }: { routes?: readonly string[]; items?: readonly SettingItem[] } = {}): string[] {
  const problems: string[] = [];
  const writes = new Set(routes.filter(name => !name.startsWith('GET ')));
  const covered = new Set(items.flatMap(item => item.routes ?? []));
  for (const name of writes) if (!covered.has(name) && !Object.hasOwn(NOT_SETTINGS, name))
    problems.push(`${name} 没登记进 src/settings/items.ts（是设置就写进某项的 routes，配命令和技能说明；不是就写进 NOT_SETTINGS 并写理由）`);
  for (const name of [...covered, ...Object.keys(NOT_SETTINGS)]) if (!writes.has(name)) problems.push(`src/settings/items.ts 里的 ${name} 不是 App 的写接口（APP_ROUTE_NAMES 里没有）`);
  const pages = new Set(items.map(item => item.page));
  for (const file of files('apps/desktop', /\.go$/).filter(file => isMacScreen(relative('apps/desktop', file))))
    for (const [, tab] of read(file).matchAll(/\btab[A-Z]\w*\s*=\s*"([^"]+)"/g)) {
      if (!Object.hasOwn(MAC_TABS, tab!)) problems.push(`Mac 设置分页 "${tab}"（${file}）没写进 src/settings/items.ts 的 MAC_TABS`);
      else if (MAC_TABS[tab!] && !pages.has(MAC_TABS[tab!]!)) problems.push(`Mac 设置分页 "${tab}" 对的「${MAC_TABS[tab!]}」页在清单里没有一项`);
    }
  const local = new Set(items.flatMap(item => item.local ?? []));
  const known = (key: string) => local.has(key) || Object.hasOwn(LOCAL_NOT_SETTINGS, key);
  // A name kept in a constant counts too: `x = "…"`, `x := "…"`, `let x = "…"` in the same file; one the
  // check cannot read fails, so a new setting does not slip by behind a variable.
  const value = (text: string, name: string) => new RegExp(String.raw`\b${name}\s*:?=\s*"([^"]+)"`).exec(text)?.[1];
  for (const file of files('apps/desktop', /\.go$/).filter(file => !file.endsWith('_test.go'))) {
    const text = read(file);
    for (const [, literal, variable] of text.matchAll(/"\.config",\s*"heya",\s*(?:"([^"]+)"|([A-Za-z_]\w*))/g)) {
      const name = literal ?? value(text, variable!);
      if (!name) problems.push(`Mac 本机文件 ~/.config/heya/<${variable}>（${file}）的名字检查读不出：写成字面量或同一文件里的常量`);
      else if (!known(name)) problems.push(`Mac 本机文件 ~/.config/heya/${name}（${file}）没登记：是设置就写进某项的 local，不是就写进 LOCAL_NOT_SETTINGS`);
    }
  }
  const swift = files('apps/ios', /\.swift$/);
  // Type.name: the constant in the file that declares the type; name or Self.name: this file's.
  const swiftValue = (text: string, variable: string) => {
    const [type, name] = variable.includes('.') && variable.split('.')[0] !== 'Self' ? variable.split('.') : [null, variable.split('.').pop()!];
    const home = type ? swift.map(read).find(other => new RegExp(String.raw`\b(?:enum|struct|class|extension)\s+${type}\b`).test(other)) : text;
    return home ? value(home, name!) : undefined;
  };
  for (const file of swift) {
    const text = read(file);
    // UserDefaults only: a Codable container's forKey: is a field, not a stored key.
    for (const match of text.matchAll(/@AppStorage\((?:"([^"]+)"|([A-Za-z_][\w.]*))|(?:[Dd]efaults|\.standard)\S*\(\s*(?:[^()]*?,\s*)?forKey:\s*(?:"([^"]+)"|([A-Za-z_][\w.]*))/g)) {
      const variable = match[2] ?? match[4], key = match[1] ?? match[3] ?? swiftValue(text, variable!);
      if (!key) { problems.push(`iPhone 本机设置 <${variable}>（${file}）的键名检查读不出：写成字面量或同一文件里的常量`); continue; }
      if (!known(key)) problems.push(`iPhone 本机设置 "${key}"（${file}）没登记：是设置就写进某项的 local，不是就写进 LOCAL_NOT_SETTINGS`);
    }
  }
  const cli = read('src/cli.ts'), ids = new Set<string>();
  for (const item of items) {
    if (ids.has(item.id)) problems.push(`清单里 ${item.id} 重复了`);
    ids.add(item.id);
    if (!item.command && !item.personOnly) problems.push(`${item.id}「${item.label}」没有命令，也没写为什么只能人做（personOnly）`);
    for (const [, word, sub] of (item.command ?? '').matchAll(/(?:^|\|\s*|（也可 )heya (\w[\w-]*)(?: ([a-z][\w-]*))?/g)) {
      if (!cli.includes(`args[0] === '${word}'`)) problems.push(`${item.id} 的命令 heya ${word} 不存在（src/cli.ts 里没有）`);
      else if (sub && !source().includes(`'${sub}'`)) problems.push(`${item.id} 的命令 heya ${word} ${sub} 不存在（src 里没有 '${sub}'）`);
    }
    for (const danger of item.danger ?? []) {
      try { new RegExp(danger.command); } catch { problems.push(`${item.id} 的 danger 正则写错了`); }
      if (!danger.command.startsWith('^heya\\s+')) problems.push(`${item.id} 的 danger 要以 ^heya\\s+ 开头，对整条命令匹配`);
    }
  }
  let table = '';
  try { table = read(SKILL_TABLE); } catch { /* Reported below. */ }
  if (items === SETTINGS && table !== skillTableText()) problems.push(`${SKILL_TABLE} 和清单不一致，跑 npm run settings -- --update`);
  return problems;
}

if (process.argv[1] && relative(process.argv[1], import.meta.filename) === '') {
  if (process.argv.includes('--update')) writeFileSync(join(repo, SKILL_TABLE), skillTableText());
  const problems = settingsProblems();
  for (const problem of problems) console.error(`settings: ${problem}`);
  process.exit(problems.length ? 1 : 0);
}
