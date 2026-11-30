import { callName } from '../agent/personal.ts';
// `heya feishu pause | resume | status | log [条数] | try <消息 ID> [--config <文件>] [--chat <chatId 或 name>] | crop <图> --box x,y,w,h [--local] [--out 路径]`:
// the Feishu group watcher's switch and record (docs/design/core.md「飞书群自动回复」).
// The switch is a file the daemon reads before every judging turn, so it works
// whether the daemon runs or not.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { APP_OUTLET, defaultOutlet } from '../channels/outlet.ts';
import { Store } from '../store/index.ts';
import { validateFeishu, type FeishuConfig } from './config.ts';
import { claudeJudge } from './judge.ts';
import { larkCli } from './lark.ts';
import { feishuLog, readLog, readPause, readState, setPause } from './state.ts';
import { cropImage } from './crop.ts';
import { imageBox } from './images.ts';
import { FeishuWatcher } from './watch.ts';
const USAGE = 'feishu: 用法 heya feishu pause | resume | status | log [条数] | try <消息 ID> [--config <文件>] [--chat <chatId 或 name>] | crop <图> --box x,y,w,h [--local] [--out 路径]';

export async function feishuCli(home: string, args: string[], env: NodeJS.ProcessEnv = process.env, out = console.log, err = console.error,
  trialDeps = { larkCli, claudeJudge }): Promise<number> {
  const [action, value] = args;
  if (action === 'crop') {
    // Default: the whole picture with the box in red; --local cuts out just the area.
    const rest = args.slice(2), local = rest.includes('--local'), flags = rest.filter(a => a !== '--local');
    const raw = flags[1];
    const box = raw && /^[\d.]+,[\d.]+,[\d.]+,[\d.]+$|^-?\d+,-?\d+,\d+,\d+$/.test(raw) ? imageBox(raw.split(',').map(Number)) : undefined;
    if (!value || flags[0] !== '--box' || !box || rest.filter(a => a === '--local').length > 1 || !(flags.length === 2 || (flags.length === 4 && flags[2] === '--out' && flags[3]))) {
      err(USAGE); return 1;
    }
    try { out(await cropImage(value, box, flags[3], join(home, 'feishu', 'work', 'crops'), local ? 'crop' : 'mark')); return 0; }
    catch { err('feishu: 标红框失败'); return 1; }
  }
  const by = env.HEYA_AGENT_TOKEN ? 'session' : 'cli';
  if ((action === 'pause' || action === 'resume') && args.length === 1) {
    const was = readPause(home).paused;
    setPause(home, action === 'pause', by, Date.now());
    out(action === 'pause' ? `飞书群自动回复${was ? '本来就暂停着' : '已暂停'}：新消息只记日志，不判断也不回；等你批的草稿照旧有效。`
      : `飞书群自动回复${was ? '已恢复' : '本来就开着'}；暂停期间的消息不补回。`);
    return 0;
  }
  if (action === 'status' && args.length === 1) {
    const pause = readPause(home);
    let projects: FeishuConfig['projects'] | undefined;
    try { projects = readConfig(home).feishu?.projects ?? []; }
    catch { /* The saved state can still provide a summary. */ }
    const state = readState(home, projects);
    out(`${pause.paused ? '暂停中' : '开着'}${pause.at ? `（${new Date(pause.at).toLocaleString('zh-CN', { hour12: false })} 由 ${pause.by} 改）` : ''}`);
    const chats = projects?.map(project => project.chatId) ?? [...new Set([
      ...Object.keys(state?.projects ?? {}), ...Object.keys(state?.asks ?? {}), ...(state?.waits ?? []).map(wait => wait.chat),
    ])];
    for (const chat of chats) {
      const project = projects?.find(project => project.chatId === chat);
      const cursor = state?.projects[chat] ?? state?.asks?.[chat];
      const drafts = state?.projects[chat]?.drafts?.length ?? 0;
      const waits = state?.waits?.filter(wait => wait.chat === chat).length ?? 0;
      const mode = project ? (project.autoSend ? '直接发；' : '先审批；') : '';
      out(`${project?.name ?? chat}：${mode}等你批的草稿 ${drafts} 条；位置 ${cursor?.position ?? '—'}；上次读 ${cursor?.readAt ? new Date(cursor.readAt).toLocaleString('zh-CN', { hour12: false }) : '—'}；在等的回复 ${waits} 条`);
    }
    if (projects) out(`日志：${feishuLog(home)}`);
    return 0;
  }
  if (action === 'log' && (args.length === 1 || (args.length === 2 && /^[1-9]\d{0,3}$/.test(value!)))) {
    for (const entry of readLog(home, Number(value ?? 20))) out(JSON.stringify(entry));
    return 0;
  }
  if (action === 'try' && value && /^om_[\w-]{1,100}$/.test(value)) {
    const options = new Map<string, string>();
    for (let i = 2; i < args.length; i += 2) {
      const flag = args[i]!, arg = args[i + 1];
      if (!['--config', '--chat'].includes(flag) || !arg || arg.startsWith('--') || options.has(flag)) { err(USAGE); return 1; }
      options.set(flag, arg);
    }
    if (env.HEYA_AGENT_TOKEN) { err(`feishu: 试跑会给${callName()}发审批卡，只能在终端里跑`); return 1; }
    let config: FeishuConfig | undefined;
    const full = readConfig(home), configFile = options.get('--config');
    try { config = configFile ? validateFeishu(JSON.parse(readFileSync(configFile, 'utf8'))) : full.feishu; }
    catch (error) { err(`feishu: ${error instanceof Error && error.message.startsWith('Invalid config') ? error.message : '读不了 --config 给的文件'}`); return 1; }
    if (!config) { err('feishu: config.json 里没有 feishu 一节，用 --config 指一个'); return 1; }
    return trial(home, config, full.app ? APP_OUTLET : defaultOutlet({ ownerUserId: full.discord.ownerUserId, homeChannelId: full.discord.transport === 'discord' ? full.discord.homeChannelId : undefined }), value, options.get('--chat'), out, err, trialDeps);
  }
  err(USAGE);
  return 1;
}

// One message judged as the daemon would, the card marked as a trial: nothing is
// sent whatever the owner clicks, and the watcher's own state is not touched.
async function trial(home: string, config: FeishuConfig, outlet: string, id: string, chat: string | undefined, out: (line: string) => void, err: (line: string) => void,
  deps: { larkCli: typeof larkCli; claudeJudge: typeof claudeJudge }): Promise<number> {
  const lark = deps.larkCli(config.lark);
  const byId = config.projects.find(project => project.chatId === chat);
  const projects = byId ? [byId] : config.projects.filter(project => chat === undefined || project.name === chat);
  if (!projects.length) { err('feishu: 找不到 --chat 指定的项目群'); return 1; }
  if (chat !== undefined && projects.length > 1) { err('feishu: 群名重复，请用 chatId'); return 1; }
  const since = Date.now() - 7 * 86_400_000;
  for (const project of projects) {
    const messages = await lark.list(project.chatId, since);
    const at = messages.findIndex(m => m.id === id);
    if (at < 0) continue;
    return trialMessage(home, config, outlet, lark, project.chatId, messages, at, out, err, deps.claudeJudge(config, join(home, 'feishu', 'work')));
  }
  err('feishu: 项目群最近 7 天里没有这条消息');
  return 1;
}

async function trialMessage(home: string, config: FeishuConfig, outlet: string, lark: ReturnType<typeof larkCli>, chat: string,
  messages: Awaited<ReturnType<typeof lark.list>>, at: number, out: (line: string) => void, err: (line: string) => void, judge: ReturnType<typeof claudeJudge>): Promise<number> {
  const store = new Store(join(home, 'heya.db'));
  try {
    const before = readLog(home, 1e9).length;
    const watcher = new FeishuWatcher({ home, config, store, lark, judge, outlet: () => outlet, now: () => Date.now(), log: err, persist: false });
    await watcher.trial(messages.slice(Math.max(0, at - 40), at), messages[at]!, chat);
    for (const entry of readLog(home, 1e9).slice(before)) out(JSON.stringify(entry));
    return 0;
  } finally { store.close(); }
}
