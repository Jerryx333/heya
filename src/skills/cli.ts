import { callName } from '../agent/personal.ts';
// `heya skills …`: Heya's skills page as commands (: whatever the page does, a
// task's AI can do with one command). Parsing and plain words only: everything is
// src/skills/home.ts's, the functions the App's routes call, straight on <HEYA_HOME>/skills,
// so the daemon need not be running; the App sees it through settings_rev. A skill that
// needs the person's go-ahead (program files, replacing one of their own) is not installed
// by `add`: it prints what was found and the `apply … --confirm` to run, which the guard
// holds for the person (src/settings/items.ts danger).
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { settingsChanged } from '../settings/notify.ts';
import { SkillError, type SkillErrorCode, type Uses } from './bundle.ts';
import { httpFetch, type Fetch } from './catalog.ts';
import { CONFIRMS, apply, borrow, plan, planUpdates, readPlan, refresh, remove, setEnabled, unborrow, view, type Confirm, type ElsewhereRoot, type Home, type Installed, type Plan } from './home.ts';
export type CliIo = { out(line: string): void; err(line: string): void };
export const SKILLS_USAGE = 'heya skills [--json] | add <商店里的名字|文件夹|GitHub 链接> | apply <预览编号> [--confirm scripts,unsigned,replace-own,replace-changed] | update [<名字>|--all] | on|off <名字> | borrow|unborrow <名字> | remove <名字> | refresh';
const SAY: Record<SkillErrorCode, string> = {
  invalid: '这不是一个能装的技能', 'unsafe-path': '里面有不安全的文件（链接、特殊文件或越界的路径），没有安装', 'too-large': '太大了，没有安装',
  signature: '商店目录的签名不对，没有安装', integrity: '安装包和商店登记的不一致，没有安装', rollback: '商店目录比这台 Mac 见过的旧，先不用',
  network: '连不上（商店或 GitHub），稍后再试', 'unknown-skill': '没有这个技能', conflict: '同名的技能已经有了，或刚被改过；重新看一遍再装',
  get 'needs-confirm'() { return `这个技能要${callName()}点头才能装`; }, 'plan-gone': '这次预览过期了，重新 add 一次', blocked: '商店已撤下这个技能，不能打开',
  unmanaged: '这台 Mac 的技能由现有配置管理，不在这里装', 'local-only': '文件夹只能在这台 Mac 上导入', busy: '另一个技能改动正在进行，稍后再试', incompatible: '这个技能要更新版的 Heya',
  builtin: 'Heya 自带的技能不能卸载，也不能关',
};
const PROGRAM_WORDS: Record<'claude' | 'codex' | 'agents', string> = { claude: 'Claude Code', codex: 'Codex', agents: '通用目录' };
const CONFIRM_WORDS: Record<Confirm, string> = { scripts: '带程序文件', unsigned: '不是商店里的（没人替它担保）', 'replace-own': '会盖掉你自己加的同名技能', 'replace-changed': '会盖掉你改过的商店技能' };
const answer = (value: Uses['network'], declared: boolean): string => (value === 'yes' ? (declared ? '会' : '看起来会') : value === 'no' ? '不会' : '未核实');

function usesLines(uses: Uses): string[] {
  return [
    uses.scripts.length === 0 ? '  内容：只有说明文件' : `  内容：带程序文件 ${uses.scripts.slice(0, 12).join('、')}${uses.scripts.length > 12 ? ` 等 ${uses.scripts.length} 个` : ''}`,
    `  使用时联网：${answer(uses.network, uses.declared)}　使用时要密钥：${answer(uses.secrets, uses.declared)}`,
    ...uses.notes.map(note => `  发布者说明：${note}`), ...uses.hints.slice(0, 6).map(hint => `  线索：${hint}`),
  ];
}
function originWord(skill: Pick<Installed, 'origin'>): string {
  const origin = skill.origin;
  return origin.kind === 'store' ? `商店 v${origin.version}` : origin.kind === 'github' ? `GitHub ${origin.source.owner}/${origin.source.repo}@${origin.source.commit.slice(0, 7)}`
    : origin.kind === 'folder' ? '文件夹导入' : origin.kind === 'builtin' ? '自带' : origin.kind === 'borrowed' ? `来自 ${PROGRAM_WORDS[origin.program]}` : '自己加的';
}
const elsewhereWord = (program: ElsewhereRoot['program']): string => `来自 ${PROGRAM_WORDS[program]}`;
function planLines(made: Plan): string[] {
  return [`${made.name}（${originWord(made)}）：${made.description || '还没有说明'}`, `  ${made.files.length} 个文件，${made.bytes} 字节`, ...usesLines(made.uses),
    ...(made.replaces ? [`  会替换现有的 ${made.name}（${made.replaces.group === 'store' ? `商店 v${made.replaces.version}` : '自己加的'}${made.replaces.changed ? '，本地改过' : ''}）`] : [])];
}
// Installed at once when nothing needs the person; else what to show them and the command the guard will hold.
function settle(h: Home, made: Plan, io: CliIo): boolean {
  for (const line of planLines(made)) io.out(line);
  if (made.confirm.length === 0) { apply(h, made.id, []); io.out(`已安装 ${made.name}，下一个新任务起可用。`); return true; }
  io.out(`还没有安装：${made.confirm.map(item => CONFIRM_WORDS[item]).join('、')}，要${callName()}点头。`);
  io.out('安装时不会运行里面的代码；用的时候，AI 可能照技能说的跑命令。上面写的不是权限限制。');
  io.out(`把上面的内容告诉${callName()}，他同意后跑（会弹卡让他确认）：heya skills apply ${made.id} --confirm ${made.confirm.join(',')}`);
  return false;
}

export async function skillsCli(home: string, args: string[], io: CliIo, options: { managed?: boolean; fetch?: Fetch; cwd?: string; now?: () => number; roots?: string[]; keys?: ReadonlyMap<string, string>; builtin?: string | null; elsewhere?: readonly ElsewhereRoot[] } = {}): Promise<number> {
  const h: Home = { home, managed: options.managed ?? true, now: options.now ?? Date.now, fetch: options.fetch ?? httpFetch, ...(options.roots ? { roots: options.roots } : {}), ...(options.keys ? { keys: options.keys } : {}),
    ...(options.builtin !== undefined ? { builtin: options.builtin } : {}), ...(options.elsewhere ? { elsewhere: options.elsewhere } : {}) };
  const [verb, ...rest] = args;
  try {
    if (verb === undefined || verb === 'list' || verb === '--json') {
      const json = verb === '--json' || rest[0] === '--json';
      if (rest.length > (verb === 'list' && json ? 1 : 0)) throw new Error('usage');
      const seen = view(h);
      if (json) { io.out(JSON.stringify(seen)); return 0; }
      const row = (skill: Installed): string => `  ${skill.enabled ? '开' : '关'}  ${skill.name}（${originWord(skill)}${skill.update ? `，有新版 v${skill.update.version}` : ''}${skill.changed ? '，本地改过' : ''}${skill.withdrawn ? `，已下架：${skill.withdrawn.reason}` : ''}${skill.problem === 'too-many' ? '，超过 100 个没进会话' : skill.problem ? '，读不全' : ''}）${skill.description ? `：${skill.description.slice(0, 80)}` : ''}`;
      const builtin = seen.installed.filter(skill => skill.group === 'builtin'), own = seen.installed.filter(skill => skill.group === 'own'), store = seen.installed.filter(skill => skill.group === 'store');
      if (builtin.length) { io.out(`自带（${builtin.length}）`); builtin.forEach(skill => io.out(row(skill))); }
      io.out(`自己加的（${own.length}）`); own.forEach(skill => io.out(row(skill)));
      io.out(`从商店装的（${store.length}）`); store.forEach(skill => io.out(row(skill)));
      if (seen.elsewhere.length) {
        io.out(`没给 Heya 用的（${seen.elsewhere.length}）`);
        seen.elsewhere.forEach(item => io.out(`  ${item.name}（${elsewhereWord(item.program)}）：${item.description.slice(0, 80)}　给 Heya 用：heya skills borrow ${item.name}`));
      }
      io.out(`可安装（${seen.available.length}）${seen.catalog.error ? `　暂时连不上技能商店（${seen.catalog.error}）` : seen.catalog.fetchedAt ? '' : '　还没取过商店目录：heya skills refresh'}`);
      seen.available.forEach(entry => io.out(`  ${entry.name} v${entry.version}：${entry.description.slice(0, 80)}${entry.uses.scripts.length ? '（带程序文件）' : ''}`));
      return 0;
    }
    if (verb === 'refresh' && rest.length === 0) {
      const failed = await refresh(h); settingsChanged(home);
      if (failed) { io.err(`没取到新的商店目录（${failed}）${failed === 'signature' ? '：目录的签名不对，没有采用' : failed === 'rollback' ? '：比这台 Mac 见过的旧，没有采用' : ''}；还用原来的。`); return 1; }
      io.out('商店目录已更新。'); return 0;
    }
    if (verb === 'add' && rest.length === 1) {
      const word = rest[0]!;
      const from = /^https?:\/\//.test(word) ? { github: word }
        : word.includes('/') || word.startsWith('~') || word.startsWith('.') ? { path: word.startsWith('~') ? resolve(homedir(), `.${word.slice(1)}`) : isAbsolute(word) ? word : resolve(options.cwd ?? process.cwd(), word) }
        : { store: word };
      if ('store' in from) await refresh(h);
      const installed = settle(h, await plan(h, from, { local: true }), io);
      if (installed) settingsChanged(home);
      return 0;
    }
    if (verb === 'apply' && (rest.length === 1 || (rest.length === 3 && rest[1] === '--confirm'))) {
      const confirmed = rest.length === 3 ? rest[2]!.split(',') : [];
      if (confirmed.some(item => !CONFIRMS.includes(item as Confirm))) throw new Error('usage');
      const made = readPlan(h, rest[0]!);
      apply(h, made.id, confirmed as Confirm[]); settingsChanged(home);
      io.out(`已安装 ${made.name}，下一个新任务起可用。`); return 0;
    }
    if (verb === 'update' && rest.length <= 1) {
      await refresh(h);
      const plans = await planUpdates(h, rest[0] === undefined || rest[0] === '--all' ? undefined : [rest[0]]);
      if (plans.length === 0) { io.out('没有要更新的。'); return 0; }
      let any = false;
      for (const made of plans) any = settle(h, made, io) || any;
      if (any) settingsChanged(home);
      return 0;
    }
    if ((verb === 'on' || verb === 'off') && rest.length === 1) {
      setEnabled(h, rest[0]!, verb === 'on'); settingsChanged(home);
      io.out(`${rest[0]} 已${verb === 'on' ? '打开' : '关掉'}，下一个新任务起生效。`); return 0;
    }
    if (verb === 'borrow' && rest.length === 1) {
      borrow(h, rest[0]!); settingsChanged(home);
      io.out(`${rest[0]} 已给 Heya 用，下一个新任务起生效。`); return 0;
    }
    if (verb === 'unborrow' && rest.length === 1) {
      unborrow(h, rest[0]!); settingsChanged(home);
      io.out(`${rest[0]} 已不给 Heya 用，原来的文件夹没动，下一个新任务起生效。`); return 0;
    }
    if (verb === 'remove' && rest.length === 1) {
      remove(h, rest[0]!); settingsChanged(home);
      io.out(`${rest[0]} 已卸载，下一个新任务起没有它。`); return 0;
    }
    throw new Error('usage');
  } catch (error) {
    if (error instanceof SkillError) { io.err(`${SAY[error.code]}（${error.code}）`); return 1; }
    if (error instanceof Error && error.message === 'usage') { io.err(`用法：${SKILLS_USAGE}`); return 2; }
    throw error;
  }
}
