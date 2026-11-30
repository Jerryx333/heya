// `heya settings | team | ai | dispatch`: Heya's settings from a task or the terminal (// docs/design/app.md「设置都让 AI 能配」). Parsing only: every change goes through the
// function Heya's own page calls (team/change.ts, team/service.ts, seats/…), straight on
// heya.db the way `heya seat` does, so the daemon need not be running; the App sees it at
// once through settings_rev. What needs the owner's nod is the guard's (settings/items.ts
// danger), not this file's: a command that got here was allowed.
import { join } from 'node:path';
import { readConfig, type Config } from '../config/index.ts';
import { Store } from '../store/index.ts';
import { initializeTeam, changeFallback, changePause, syncTeam } from '../team/service.ts';
import { currentRoster } from '../team/context.ts';
import { pausedSeats } from '../team/admission.ts';
import { changePolicy, changeRule } from '../team/change.ts';
import { policy } from '../team/policy.ts';
import { GUARDS } from '../team/pick.ts';
import { LANES, type GuardId, type Lane, type Roster } from '../team/types.ts';
import { claudeAliasModels, CLAUDE_MODELS, codexModels, newestClaude, runClaudeAlias, runCodexModels, seatModelOptions, setSeatModel, SeatModelError } from '../seats/models.ts';
import { DISPATCH_SPANS, switchDispatch, type DispatchSpan } from '../seats/dispatch.ts';
import { chatSeatCommand } from '../agent/seat-command.ts';
import { settingsChanged } from './notify.ts';
import { AccountError } from '../setup/account.ts';
import { settingsSnapshot, settingsText } from './overview.ts';
import { setSmallModel } from './small-model.ts';

export type CliIo = { out(line: string): void; err(line: string): void };
const LANE_WORDS: Record<Lane, string> = { write: '写代码动手', review: '检查', draft: '查资料起草' };
export const USAGE: Record<string, string> = {
  settings: 'heya settings [--json]',
  team: 'heya team guard cross-vendor-review on|off | first write|review|draft <座位> | rules [--json] | rule add <种类> write|review|draft <座位>… | rule set <编号> <座位>… | rule rm <编号>',
  ai: 'heya ai list [--json] | pause|resume <来源或座位> | model <座位> <模型> [<强度>] | chat <座位> | small-model auto|off|<账号>',
  dispatch: 'heya dispatch on | off [--for midnight|2h|forever]',
};

type Context = { config: Config; store: Store; roster: Roster; now: number };
function open(home: string): Context {
  const config = readConfig(home), now = Date.now(), store = new Store(join(home, 'heya.db'));
  try {
    initializeTeam(store, config, now);
    return { config, store, roster: currentRoster(store, config.seats), now };
  } catch (error) { store.close(); throw error; }
}
// A source by its id (account:relay, tool:codex), the name after the colon, or its label.
function source(roster: Roster, word: string) {
  return roster.sources.find(item => item.id === word) ?? roster.sources.find(item => item.id.split(':')[1] === word)
    ?? roster.sources.find(item => item.label === word);
}
const onOff = (word: string | undefined) => word === 'on' ? true : word === 'off' ? false : undefined;
// The team's own error codes, said plainly.
const CODES: Record<string, string> = { 'not-found': '没有这一项（先 heya ai list 或 heya team rules 看名字）', seats: '里面有接不了这类活、或不在名单里的 AI（heya ai list 看能用的）',
  rule: '规则要写种类和 write|review|draft', revision: '这条刚被改过，重跑一次', 'source-paused': '来源已暂停，先 heya ai resume 来源', pause: '要写一个来源或一个座位',
  guard: `底线只有 ${Object.keys(GUARDS).join('、')}` };

export async function settingsCli(home: string, command: 'settings' | 'team' | 'ai' | 'dispatch', args: string[], io: CliIo): Promise<number> {
  const fail = (text: string) => { io.err(`${command}: ${text}`); return 1; };
  let context: Context;
  try { context = open(home); } catch { return fail('读不到 Heya 的配置或数据'); }
  const { store } = context;
  try {
    const result = command === 'settings' ? overview(home, context, args, io)
      : command === 'team' ? team(context, args, io)
      : command === 'dispatch' ? dispatch(home, context, args, io)
      : await ai(home, context, args, io);
    if (result === 'usage') return fail(`用法 ${USAGE[command]}`);
    if (typeof result === 'string') return fail(result);
    return 0;
  } catch (error) {
    if (error instanceof AccountError) return fail(error.message);
    const code = error instanceof Error ? error.message : '';
    if (error instanceof SeatModelError) return fail({ seat: '没有这个座位', 'seat-model': '这个座位的模型不能换', model: '没有这个模型（heya ai list 看可选的）', effort: '没有这个思考强度',
      'aiw-config': '派单配置写不进去', 'model-sync': '模型没同步过去，没换', 'seat-busy': '这个座位正在换，等一下再试' }[error.code]);
    return fail(CODES[code] ?? '没改成');
  } finally { store.close(); }
}

function overview(home: string, context: Context, args: string[], io: CliIo): number | 'usage' {
  if (args.length > 1 || (args[0] !== undefined && args[0] !== '--json')) return 'usage';
  const snapshot = settingsSnapshot(home, context);
  io.out(args[0] ? JSON.stringify(snapshot) : settingsText(snapshot));
  return 0;
}

function team(context: Context, args: string[], io: CliIo): number | string | 'usage' {
  const { store, roster, now, config } = context, [sub, ...rest] = args;
  if (sub === 'guard' && rest[0] === 'private-to-trusted' && rest.length === 2 && onOff(rest[1]) !== undefined) {
    io.out('账号隐私已取消，密钥仍会遮罩'); return 0;
  }
  if (sub === 'guard' && rest.length === 2 && Object.hasOwn(GUARDS, rest[0]!) && onOff(rest[1]) !== undefined) {
    const id = rest[0] as GuardId, enabled = onOff(rest[1])!;
    changePolicy(store, { guard: id, enabled }, 'latest', now); io.out(`底线「${GUARDS[id]!.label}」${enabled ? '打开了' : '关掉了'}`); return 0;
  }
  if (sub === 'first' && rest.length === 2 && LANES.includes(rest[0] as Lane)) {
    const lane = rest[0] as Lane, seat = rest[1]!, fallback = policy(store).fallback, model = roster.models.find(item => item.seat === seat);
    if (!model || model.paused || model.dispatchable === false || lane === 'write' && !model.canWrite) return `${seat} 现在接不了「${LANE_WORDS[lane]}」的活（heya ai list 看能用的）`;
    // Heya's 换一个 writes all three lanes back, so it is only offered when none is empty; the same here.
    if (LANES.some(other => !fallback[other].length)) return '默认分工没把三类活都排上，改不了单独一类；要某类活固定交给谁，用 heya team rule add，或开底线 heya team guard';
    const roles = Object.fromEntries(LANES.map(other => [other, other === lane ? [seat, ...fallback[other].filter(name => name !== seat)].slice(0, 10) : fallback[other]])) as Record<Lane, string[]>;
    changeFallback(store, roles, config.seats && config.aiwConfig ? config.seatRoles : undefined, now); syncTeam(store);
    io.out(`「${LANE_WORDS[lane]}」先交给 ${model.label}（${seat}），其余顺序不变`); return 0;
  }
  if (sub === 'rules' && (!rest.length || (rest.length === 1 && rest[0] === '--json'))) {
    const rules = policy(store).rules;
    if (rest[0]) io.out(JSON.stringify({ rules }));
    else if (!rules.length) io.out('还没有规则');
    else for (const rule of rules) io.out(`${rule.id}  「${rule.kind}」的${LANE_WORDS[rule.lane]}：${rule.seats.join(' → ')}（用过 ${rule.uses} 次）`);
    return 0;
  }
  if (sub === 'rule') {
    const [verb, ...more] = rest;
    if (verb === 'add' && more.length >= 3 && LANES.includes(more[1] as Lane)) {
      const saved = changeRule(store, roster, { kind: more[0], lane: more[1], seats: more.slice(2) }, 'latest', now);
      if ('conflict' in saved) return '这条刚被改过，重跑一次';
      io.out(`记下了：「${more[0]}」的${LANE_WORDS[more[1] as Lane]}交给 ${more.slice(2).join(' → ')}（编号 ${'id' in saved ? saved.id : ''}）`); return 0;
    }
    if ((verb === 'set' && more.length >= 2 || verb === 'rm' && more.length === 1) && /^[1-9]\d{0,8}$/.test(more[0]!)) {
      const saved = changeRule(store, roster, verb === 'rm' ? { id: Number(more[0]), delete: true } : { id: Number(more[0]), seats: more.slice(1) }, 'latest', now);
      if ('conflict' in saved) return '这条刚被改过，重跑一次';
      io.out(verb === 'rm' ? `删掉了规则 ${more[0]}` : `规则 ${more[0]} 改成 ${more.slice(1).join(' → ')}`); return 0;
    }
  }
  return 'usage';
}

function dispatch(home: string, context: Context, args: string[], io: CliIo): number | string | 'usage' {
  const stateDir = context.config.app?.aiwState;
  const off = args[0] === 'off', span = args[1] === '--for' ? args[2] : undefined;
  if (!(args[0] === 'on' && args.length === 1) && !(off && (args.length === 1 || (args.length === 3 && (DISPATCH_SPANS as readonly string[]).includes(span!))))) return 'usage';
  if (!stateDir) return '这台没有转活开关（没有接派单）';
  const result = switchDispatch(off, (span ?? (off ? 'midnight' : undefined)) as DispatchSpan | undefined, { stateDir, home, now: context.now, by: 'app' });
  settingsChanged(home);
  io.out(result.off ? `AI 之间先不转活${result.until ? `，到 ${new Date(result.until).toLocaleString('zh-CN', { hour12: false })} 自己打开` : '，直到打开'}；点名的照样转` : '允许 AI 把活转给别的 AI');
  return 0;
}

async function ai(home: string, context: Context, args: string[], io: CliIo): Promise<number | string | 'usage'> {
  const { store, roster, now, config } = context, [sub, ...rest] = args;
  if (sub === 'list' && (!rest.length || (rest.length === 1 && rest[0] === '--json'))) {
    const snapshot = settingsSnapshot(home, context);
    if (rest[0]) { io.out(JSON.stringify({ sources: snapshot.sources, chat: snapshot.chat })); return 0; }
    for (const item of snapshot.sources) {
      io.out(`${item.id}「${item.label}」${item.paused ? '已暂停' : '在用'}，私人内容标记：${item.noPrivate ? '不给' : '允许'}（已取消，不再拦），旧信任标记：${item.trusted ? '是' : '否'}`);
      for (const model of item.models) io.out(`  ${model.seat}「${model.label}」${model.model ?? ''}${model.effort ? ` ${model.effort}` : ''}${model.paused ? ' 已暂停' : ''}${model.canWrite ? '' : ' 只读'}${model.seat === snapshot.chat ? ' · 聊天用' : ''}`);
    }
    return 0;
  }
  if ((sub === 'pause' || sub === 'resume') && rest.length === 1) {
    const found = source(roster, rest[0]!), target = found ? { source: found.id } : { seat: rest[0]! };
    const changed = changePause(store, roster, target, sub === 'pause', now);
    io.out(`${found ? `来源「${found.label}」` : rest[0]}${sub === 'pause' ? (changed ? '暂停了' : '本来就暂停着') : (changed ? '恢复了' : '本来就在用')}`); return 0;
  }
  if ((sub === 'private-off' || sub === 'private-on' || sub === 'trust') && rest.length >= 1) {
    io.out('账号隐私已取消，密钥仍会遮罩'); return 0;
  }
  if (sub === 'model' && (rest.length === 2 || rest.length === 3)) {
    const catalog = await modelCatalog();
    const set = await setSeatModel(rest[0]!, rest[1]!, rest[2] ?? '', { seats: config.seats ?? {}, store, catalog, now, by: 'app',
      ...(config.aiwConfig ? { aiwConfig: config.aiwConfig } : {}), logHome: home });
    io.out(`${rest[0]} 换成 ${set.model}${set.effort ? `（${set.effort}）` : ''}，新开的会话和任务起生效`); return 0;
  }
  if (sub === 'model' && rest.length === 1) {
    const seat = config.seats?.[rest[0]!];
    if (!seat) return `没有座位 ${rest[0]}`;
    for (const option of seatModelOptions(seat, await modelCatalog())) io.out(`${option.id}  ${option.label}${option.efforts.length ? `  强度：${option.efforts.join(' ')}` : ''}`);
    return 0;
  }
  if (sub === 'chat' && rest.length === 1) {
    io.out(chatSeatCommand(store, config.seats, config.agent?.seat, store.currentAgentSession('main'), rest[0]!, pausedSeats(store, roster), '正在换别的 AI，等这次换完再说'));
    return 0;
  }
  if (sub === 'small-model' && rest.length === 1) { const text = setSmallModel(home, rest[0]!); settingsChanged(home, { restart: true }); io.out(text); return 0; }
  return 'usage';
}

// The models each tool offers now, read the way the daemon's catalog does; a tool not installed offers none.
async function modelCatalog() {
  const [codex, claude] = await Promise.all([runCodexModels().then(codexModels, () => []), claudeAliasModels(runClaudeAlias).catch(() => [])]);
  return { codex, claude: newestClaude(CLAUDE_MODELS, CLAUDE_MODELS, claude) };
}
