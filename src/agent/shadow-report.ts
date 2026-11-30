import { handsoffCounts } from '../store/task-handsoff.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { Store, type AgentRequest } from '../store/index.ts';
import { dropShadow, shadowCallsSince, shadowTableExists, type ShadowCall } from '../store/shadow.ts';
import { lockedTaskIds } from '../store/task-locks.ts';
import { checkHistoryAccess } from './history.ts';
import { reportAsksOwner } from './report-parts.ts';
import { ACTS, VERDICTS } from './shadow-act.ts';
import { changeItems, FROM_OWNER as fromOwner, isReport } from './shadow-changes.ts';
import { setShadow, shadowOn, shadowSince } from './shadow-flag.ts';

// 派单新流程第一步的只读汇总：影子判断记下的，加上两个从现有记录里算出来的基线
// （停下来问老板的次数和等待、一件改动从开口到做完的时长）。只读，不改任何表。
type Waits = { count: number; answered: number; medianMs: number | null; maxMs: number | null };
export type ShadowSummary = {
  days: number; since: number; on: boolean; onSince: number | null;
  handsoff: ReturnType<typeof handsoffCounts>;
  calls: number; tasks: number; denied: number; failed: number;
  verdicts: Record<string, { calls: number; tasks: number }>;
  said: Record<string, number>;
  acts: Record<string, number>; editsExempt: number; unknown: number;
  dispatch: Record<string, number>;
  who: Record<string, number>;
  asks: { approvals: Waits; questions: Waits; reports: Waits };
  changes: { count: number; done: number; medianMs: number | null; maxMs: number | null };
  topTasks: { id: number; delegate: number; review: number; owner: number }[];
};

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
};
const waits = (all: number, done: number[]): Waits => ({ count: all, answered: done.length, medianMs: median(done), maxMs: done.length ? Math.max(...done) : null });

export function shadowSummary(store: Store, home: string, options: { now: number; days: number }): ShadowSummary {
  const since = options.now - options.days * 86_400_000, db = store.db;
  const all = shadowCallsSince(db, since);
  // 被守卫拒掉的没执行，跑失败的不算。
  const rows = all.filter(row => row.ran && !row.failed);
  const count = <K extends string>(keys: readonly K[], of: (row: ShadowCall) => string): Record<K, number> =>
    Object.fromEntries(keys.map(key => [key, rows.filter(row => of(row) === key).length])) as Record<K, number>;
  const verdicts = Object.fromEntries(VERDICTS.map(verdict => {
    const hit = rows.filter(row => row.verdict === verdict);
    return [verdict, { calls: hit.length, tasks: new Set(hit.map(row => row.logical)).size }];
  }));
  // 一次调用里有几种动作的，每种都数。
  const acts = Object.fromEntries(ACTS.map(act => [act, rows.filter(row => row.acts.split(',').includes(act)).length]));
  const perTask = new Map<number, { delegate: number; review: number; owner: number }>();
  for (const row of rows) {
    if (row.taskId === null || row.verdict === 'ok') continue;
    const entry = perTask.get(row.taskId) ?? { delegate: 0, review: 0, owner: 0 };
    entry[row.verdict as 'delegate' | 'review' | 'owner']++;
    perTask.set(row.taskId, entry);
  }

  // 基线一：停下来问老板。审批卡和提问卡有自己的表；回报里写了「要你定／问你」的，等到老板在那一单里下一次发话。
  const approvals = db.prepare('SELECT createdAt,decidedAt,status FROM approvals WHERE createdAt>=?').all(since) as { createdAt: number; decidedAt: number | null; status: string }[];
  const questions = db.prepare('SELECT createdAt,answeredAt FROM agent_questions WHERE createdAt>=?').all(since) as { createdAt: number; answeredAt: number | null }[];
  const reports = (store.prepare("SELECT * FROM agent_requests WHERE logical='main' AND replyTo LIKE 'task:%' AND createdAt>=? ORDER BY createdAt").all(since) as AgentRequest[])
    .filter(isReport);
  const nextOwner = store.prepare(`SELECT MIN(createdAt) AS at FROM agent_requests WHERE logical=? AND ${fromOwner} AND createdAt>?`);
  let asked = 0;
  const reportWaits: number[] = [];
  for (const report of reports) {
    const id = Number(report.replyTo.slice(5));
    let asks = false;
    try { asks = reportAsksOwner(id, report.content); } catch { /* 读不了的回报不算问。 */ }
    if (!asks) continue;
    asked++;
    const next = (nextOwner.get(report.replyTo, report.createdAt) as { at: number | null } | undefined)?.at;
    if (typeof next === 'number') reportWaits.push(next - report.createdAt);
  }

  // 基线二：一件改动从开口到做完（切分见 shadow-changes.ts）。
  const items = changeItems(store, rows);
  const durations = items.flatMap(item => item.done ? [item.done.createdAt - item.opened] : []);

  const done = (list: { createdAt: number; end: number | null }[]) => list.filter(item => item.end !== null).map(item => item.end! - item.createdAt);
  return {
    handsoff: handsoffCounts(db, since), days: options.days, since, on: shadowOn(home), onSince: shadowSince(home) ?? null,
    calls: all.length, tasks: new Set(all.filter(row => row.taskId !== null).map(row => row.taskId)).size,
    denied: all.filter(row => !row.ran).length, failed: all.filter(row => row.ran && row.failed).length,
    verdicts, said: count(['named', 'agreed', 'approved'], row => row.said),
    acts, editsExempt: rows.filter(row => row.act === 'edit' && row.exempt).length, unknown: rows.filter(row => row.unknown).length,
    dispatch: count(['executor', 'reviewer', 'subagent'], row => row.acts.split(',').includes('dispatch') ? row.target ?? '' : ''),
    who: count(['lead', 'executor', 'reviewer'], row => row.who),
    asks: {
      approvals: waits(approvals.length, done(approvals.filter(a => ['approved', 'rejected', 'used'].includes(a.status)).map(a => ({ createdAt: a.createdAt, end: a.decidedAt })))),
      questions: waits(questions.length, done(questions.map(q => ({ createdAt: q.createdAt, end: q.answeredAt })))),
      reports: waits(asked, reportWaits),
    },
    changes: { count: items.length, done: durations.length, medianMs: median(durations), maxMs: durations.length ? Math.max(...durations) : null },
    topTasks: [...perTask].map(([id, n]) => ({ id, ...n })).sort((a, b) => (b.delegate + b.review + b.owner) - (a.delegate + a.review + a.owner)).slice(0, 10),
  };
}

const span = (ms: number | null): string => {
  if (ms === null) return '—';
  const minutes = Math.round(ms / 60_000);
  return ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} 秒` : minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
};
const waitLine = (name: string, w: Waits) => `  ${name}：${w.count} 次，回了 ${w.answered} 次，等待中位 ${span(w.medianMs)}、最长 ${span(w.maxMs)}`;
const stamp = (at: number) => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

export function shadowSummaryText(s: ShadowSummary): string {
  const v = s.verdicts, a = s.acts;
  return [
    `影子判断汇总：最近 ${s.days} 天。开关${s.on ? `开着（${s.onSince ? stamp(s.onSince) : '?'} 起）` : '关着'}。只记不拦，下面都是「按新规矩会怎样」。`,
    `记了 ${s.calls} 次工具调用，涉及 ${s.tasks} 个任务；其中被守卫拒掉 ${s.denied} 次、跑失败 ${s.failed} 次，下面不算这两种。`,
    '按新规矩会怎么判：',
    `  该派出去（主导自己在改）：${v.delegate!.calls} 次，涉及 ${v.delegate!.tasks} 个会话`,
    `  该有评审（合入、上线、推送前这一单没派过评审）：${v.review!.calls} 次，涉及 ${v.review!.tasks} 个会话`,
    `  该等老板（对外发、付款、删老板的文件，老板没说过）：${v.owner!.calls} 次，涉及 ${v.owner!.tasks} 个会话。这就是会多问老板的次数`,
    `  照常：${v.ok!.calls} 次`,
    `老板已说、新规矩下不拦的：原话点到 ${s.said.named} 次，这一轮回了同意 ${s.said.agreed} 次，审批卡上批了 ${s.said.approved} 次`,
    `动作类别：改文件写代码 ${a.edit}（其中只动笔记、说明、临时文件 ${s.editsExempt}）、删除 ${a.delete}、推送 ${a.push}、合入 ${a.merge}、上线重启 ${a.deploy}、对外发 ${a.send}、付款 ${a.pay}、`
      + `派单 ${a.dispatch}（给执行 ${s.dispatch.executor}、给评审 ${s.dispatch.reviewer}、子代理 ${s.dispatch.subagent}）、其他 ${a.other}；认不出会不会改东西的 ${s.unknown}`,
    `是谁在动：主导 ${s.who.lead}、派出去的执行（主导的子代理）${s.who.executor}、评审 ${s.who.reviewer}。座位自己的工具调用不经过这个入口，只记得到派给它的那一次派单。`,
    '基线一：停下来问老板（从现有记录算，含开关打开之前的）',
    waitLine('审批卡', s.asks.approvals), waitLine('提问卡', s.asks.questions), waitLine('回报里写「要你定／问你」', s.asks.reports),
    '基线二：一件改动从开口到做完（老板一句话之后动过文件、合入、上线或推送，到之后第一条回报）',
    `  ${s.changes.count} 件，做完 ${s.changes.done} 件，中位 ${span(s.changes.medianMs)}、最长 ${span(s.changes.maxMs)}`,
    ...(s.topTasks.length ? ['新规矩下动静最大的任务：' + s.topTasks.map(t => `#${t.id}（派 ${t.delegate}、评 ${t.review}、问 ${t.owner}）`).join('、')] : []),
    `主导不动手：拦下 ${s.handsoff.blocked} 次；老板已说 ${s.handsoff.owner}，没有别家 ${s.handsoff['no-other']}，派单失败无替代 ${s.handsoff['dispatch-failed']}，声明后放开 ${s.handsoff.self}；task self 声明 ${s.handsoff['self-declared']} 次；未知动作放行 ${s.handsoff.unknown}，判断出错放行 ${s.handsoff.error}，标记保护 ${s.handsoff.protected}；开关打开 ${s.handsoff['switch-on']}，关闭 ${s.handsoff['switch-off']}。`,
    '口径：「该有评审」不分风险等级，低风险的也算在内，是上限；推送不分私有、公开仓库；「老板已说」按关键词认，会有误判；只有订了事后钩子的任务会话知道命令失败。',
  ].join('\n');
}

const ACT_NAMES: Record<string, string> = { edit: '改文件', delete: '删除', push: '推送', merge: '合入', deploy: '上线重启', send: '对外发', pay: '付款', dispatch: '派单', other: '其他' };
const VERDICT_NAMES: Record<string, string> = { ok: '照常', delegate: '该派出去', review: '该有评审', owner: '该等老板' };
const WHO_NAMES: Record<string, string> = { lead: '主导', executor: '执行', reviewer: '评审' };
const SAID_NAMES: Record<string, string> = { named: '老板已说', agreed: '老板回了同意', approved: '老板批了' };

// `heya shadow on|off|status|summary [--days N] [--json]|list [--days N] [--verdict <判断>] [--limit N]|drop`
export function shadowCli(args: readonly string[], home: string, token: string | undefined, now = Date.now()): string {
  const usage = () => new Error('shadow: 用法 heya shadow on|off|status|summary [--days N] [--json]|list [--days N] [--verdict delegate|review|owner|ok] [--limit N]|drop');
  const [command, ...rest] = args;
  if (command === 'on' || command === 'off') {
    if (rest.length) throw usage();
    setShadow(home, command === 'on');
    return command === 'on' ? '影子判断已打开：只记不拦，下一次工具调用起生效。' : '影子判断已关闭：不再记录，已有记录留着。';
  }
  const options = new Map<string, string>();
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--json' && command === 'summary') json = true;
    else if (['--days', '--verdict', '--limit'].includes(arg) && rest[i + 1] !== undefined && (command === 'summary' ? arg === '--days' : command === 'list')) options.set(arg, rest[++i]!);
    else throw usage();
  }
  const days = Number(options.get('--days') ?? '7'), limit = Number(options.get('--limit') ?? '50');
  if (!Number.isSafeInteger(days) || days < 1 || days > 90 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw usage();
  const verdict = options.get('--verdict');
  if (verdict !== undefined && !(VERDICTS as readonly string[]).includes(verdict)) throw usage();
  const store = new Store(join(home, 'heya.db'));
  try {
    if (command === 'status') {
      if (rest.length) throw usage();
      const since = shadowSince(home);
      const count = shadowTableExists(store.db) ? Number((store.db.prepare('SELECT COUNT(*) AS n FROM shadow_calls').get() as { n: number }).n) : 0;
      return `影子判断${since === undefined ? '关着' : `开着（${stamp(since)} 起）`}，已有 ${count} 条记录。`;
    }
    if (command === 'summary') {
      const summary = shadowSummary(store, home, { now, days });
      return json ? JSON.stringify(summary) : shadowSummaryText(summary);
    }
    if (command === 'list') {
      // 逐条记录带每一步的摘要，和 `heya history` 一样只给老板和私密座位上的主聊天看；锁定任务的不列。
      const config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
      try { checkHistoryAccess(store, token, config?.seats, config?.agent?.seat); } catch { throw new Error('shadow: 逐条记录只有老板和主聊天能看'); }
      const locked = lockedTaskIds(store.db);
      const rows = shadowCallsSince(store.db, now - days * 86_400_000).filter(row => (verdict === undefined || row.verdict === verdict) && (row.taskId === null || !locked.has(row.taskId))).slice(-limit);
      if (!rows.length) return '没有记录';
      return rows.map(row => [stamp(row.at), row.taskId === null ? row.logical : `#${row.taskId}`, WHO_NAMES[row.who] ?? row.who,
        row.acts.split(',').map(act => ACT_NAMES[act] ?? act).join('+') + (row.exempt ? '（笔记）' : '') + (row.target ? `→${row.target}` : ''),
        VERDICT_NAMES[row.verdict] ?? row.verdict, ...(row.said ? [SAID_NAMES[row.said] ?? row.said] : []), ...(row.ran ? [] : ['被拒']), ...(row.failed ? ['失败'] : []), row.summary].join(' · ')).join('\n');
    }
    if (command === 'drop') {
      if (rest.length) throw usage();
      if (token) throw new Error('shadow: 删记录只有老板自己能做');
      if (shadowOn(home)) throw new Error('shadow: 先 heya shadow off 再删');
      return `删掉了影子判断的表，共 ${dropShadow(store.db)} 条记录。`;
    }
    throw usage();
  } finally { store.close(); }
}
