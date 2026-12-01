import { defaultTimezone } from '../config/index.ts';
import { watchTick } from '../store/schedule-watch.ts';
import { TASK_JOB_NOTE } from './owner-labels.ts';
export { TASK_JOB_NOTE } from './owner-labels.ts';
import { callName } from './personal.ts';
import { createHash } from 'node:crypto';
import { dayMatches, localTime, timeReached } from '../schedule/index.ts';
import { redact } from '../security/redact.ts';
import { requestProvenance, taskLogical, type AgentRequest, type AgentSchedule, type Store } from '../store/index.ts';
import { flagsProblem } from '../store/categories.ts';
import { backgroundItems } from './background.ts';
import { reportAsksOwner, reportParts } from './report-parts.ts';
import { reportEnd } from './report-end.ts';
import { provenanceLabel, stamp } from './provenance.ts';
// weekly: 'Sat 09:00', a weekday as Intl's en short name and a time ( the weekly reflection).
// after: runs once, when task #N is done (「只加『某单做完后』」): see afterDone.
export type ScheduleRule = { at: string } | { daily: string } | { weekdays: string } | { weekly: string } | { after: number };
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_TEXT: Record<string, string> = { Sun: '日', Mon: '一', Tue: '二', Wed: '三', Thu: '四', Fri: '五', Sat: '六' };
// When a repeating rule runs: on which local days, and at what time.
function repeat(rule: Exclude<ScheduleRule, { at: string } | { after: number }>): { on: (local: { date: string; time: string; weekday: string }) => boolean; time: string } {
  if ('weekly' in rule) { const [day, time] = rule.weekly.split(' '); return { on: local => local.weekday === day, time }; }
  const days = 'daily' in rule ? 'daily' : 'weekdays';
  return { on: local => dayMatches(days, local), time: 'daily' in rule ? rule.daily : rule.weekdays };
}
export type ScheduleAdd = { title: string; rule: ScheduleRule; prompt: string; until?: string; days?: number };
const DAY = 86_400_000;
const clip = (s: string, n: number) => Array.from(s).slice(0, n).join('');
export function scheduleArgs(args: readonly string[]): Record<string, unknown> | undefined {
  if (args[0] === 'list' && args.length === 1) return { action: 'list' };
  if (args[0] === 'cancel' && args.length === 2 && /^[1-9]\d{0,8}$/.test(args[1])) return { action: 'cancel', id: Number(args[1]) };
  if (args[0] === 'resume' && args.length === 2 && /^[1-9]\d{0,8}$/.test(args[1])) return { action: 'resume', id: Number(args[1]) };
  if (args[0] === 'result' && args.length === 4 && /^later:[1-9]\d*:\d{4}-\d{2}-\d{2}$/.test(args[1])) return { action: 'result', run: args[1], result: args[2], evidence: args[3] };
  if (args[0] !== 'add') return;
  const payload: Record<string, unknown> = { action: 'add' };
  let i = 1;
  for (; i < args.length - 1; i += 2) {
    const flag = /^--(title|at|daily|weekdays|weekly|after|until|days)$/.exec(args[i]);
    if (!flag || flag[1] in payload) return;
    payload[flag[1]] = args[i + 1];
  }
  if (i !== args.length - 1 || args[i] === '-' || args[i].startsWith('--')) return;
  payload.prompt = args[i];
  return payload;
}
const wall = (ms: number, timezone: string) => { const l = localTime(new Date(ms), timezone); return `${l.date} ${l.time.slice(0, 5)}`; };
const scheduleTimezone = (timezone: string) => `配置时区 ${timezone === 'Asia/Shanghai' ? '北京时间 ' : ''}${timezone}`;
export function scheduleClock(timezone: string, now: number): string {
  return `${scheduleTimezone(timezone)}，当前 ${wall(now, timezone)}`;
}
export function scheduleTimeInstruction(timezone: string, now?: number): string {
  const timing = now === undefined ? scheduleTimezone(timezone) : scheduleClock(timezone, now);
  return `定时按${timing}。本机 \`date\` 可能使用别的时区，排之前以 \`schedule list\` 的当前时刻为准。`;
}
// Resolve a local minute without depending on the process's timezone. Reject gaps;
// at a repeated DST minute choose the earlier instant.
export function scheduleInstant(at: string, timezone: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/.test(at)) return;
  const utc = Date.parse(at.replace(' ', 'T') + ':00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 16).replace('T', ' ') !== at) return;
  const candidates = new Set<number>();
  for (const offset of [-DAY, 0, DAY]) {
    const sample = utc + offset;
    const local = Date.parse(wall(sample, timezone).replace(' ', 'T') + ':00Z');
    const candidate = utc - (local - sample);
    if (wall(candidate, timezone) === at) candidates.add(candidate);
  }
  return candidates.size ? Math.min(...candidates) : undefined;
}
// `openTask`: whether a task is open, for 「--after <N>」; without it no such rule is taken.
export function parseScheduleAdd(payload: Record<string, unknown>, timezone: string, now: number, openTask?: (id: number) => boolean): ScheduleAdd | { error: string } {
  const { title, prompt } = payload;
  if (typeof title !== 'string' || !title.trim() || Array.from(title).length > 100 || /[\r\n\0]/.test(title)) return { error: 'title' };
  if (typeof prompt !== 'string' || !prompt.trim() || Array.from(prompt).length > 2000 || prompt.includes('\0')) return { error: 'prompt' };
  let watch: Pick<ScheduleAdd, 'until' | 'days'> = {};
  if (payload.until !== undefined) {
    if (typeof payload.until !== 'string' || !payload.until.trim() || Array.from(payload.until).length > 1000 || /[\0\r\n]/.test(payload.until)) return { error: 'until' };
    const days = payload.days === undefined ? 30 : typeof payload.days === 'string' && /^\d+$/.test(payload.days) ? Number(payload.days) : NaN;
    if (!Number.isInteger(days) || days < 1 || days > 90) return { error: 'days' };
    watch = { until: payload.until.trim(), days };
  } else if (payload.days !== undefined) return { error: 'days' };
  const keys = ['at', 'daily', 'weekdays', 'weekly', 'after'].filter(key => payload[key] !== undefined);
  if (keys.length !== 1 || typeof payload[keys[0]] !== 'string') return { error: 'time' };
  if (watch.until && ['at', 'after'].includes(keys[0])) return { error: 'watch-repeat' };
  const key = keys[0], value = payload[key] as string;
  if (key === 'after') {
    const id = /^#?([1-9]\d{0,8})$/.exec(value.trim());
    if (!id || !openTask?.(Number(id[1]))) return { error: 'after' };
    return { title: title.trim(), prompt: prompt.trim(), rule: { after: Number(id[1]) } };
  }
  if (key === 'at') {
    const instant = scheduleInstant(value, timezone);
    if (instant === undefined || instant <= now || instant > now + 365 * DAY) return { error: 'time' };
  } else if (!new RegExp(`^${key === 'weekly' ? `(?:${WEEKDAYS.join('|')}) ` : ''}(?:[01]\\d|2[0-3]):[0-5]\\d$`).test(value)) return { error: 'time' };
  return { title: title.trim(), prompt: prompt.trim(), rule: { [key]: value } as ScheduleRule, ...watch };
}
export const scheduleDigest = (add: ScheduleAdd): string => createHash('sha256')
  .update(JSON.stringify([add.title, add.rule, add.prompt, ...(add.until ? [add.until, add.days] : [])])).digest('hex');
export function nextSchedule(rule: ScheduleRule, timezone: string, now: number, ranToday = false): string {
  if ('at' in rule) return rule.at;
  if ('after' in rule) return `任务 #${rule.after} 做完后`;
  const local = localTime(new Date(now), timezone), { on, time } = repeat(rule);
  for (let n = 0; n <= 7; n++) {
    const date = new Date(Date.parse(`${local.date}T00:00:00Z`) + n * DAY);
    const day = date.toISOString().slice(0, 10);
    if ((n > 0 || !ranToday) && on({ date: day, time, weekday: WEEKDAYS[date.getUTCDay()] })) return `${day} ${time}`;
  }
  throw new Error('schedule: invalid rule');
}
export const scheduleRuleText = (rule: ScheduleRule): string => 'after' in rule ? `任务 #${rule.after} 做完后` : 'at' in rule ? `一次性 ${rule.at}` : 'daily' in rule ? `每天 ${rule.daily}`
  : 'weekly' in rule ? `每周${WEEKDAY_TEXT[rule.weekly.slice(0, 3)]} ${rule.weekly.slice(4)}` : `工作日 ${rule.weekdays}`;
export function scheduleList(rows: readonly AgentSchedule[], timezone: string, now: number, runs: readonly { scheduleId: number; date: string }[] = []): string {
  const today = localTime(new Date(now), timezone).date;
  return ['**定时事项**', scheduleClock(timezone, now), ...(rows.length ? rows.map(row => `- #${row.id} ${row.title}${row.task == null ? '' : `（任务 #${row.task} 排的）`} — ${scheduleRuleText(row.rule)}；${row.missedAt !== null ? '错过' : row.doneAt !== null ? row.until ? '已停止（可恢复）' : '已投' : `下一次 ${nextSchedule(row.rule, timezone, now, runs.some(run => run.scheduleId === row.id && run.date === today))}`}；创建于 ${wall(row.createdAt, timezone)}${row.until ? `；盯到：${row.until}；剩余 ${Math.max(0, Math.ceil(((row.watchExpiresAt ?? now) - now) / DAY))} 天${row.doneAt === null && row.watchQuestion ? "；等待续盯" : ""}` : ""}`) : ['现在没有定时事项。'])].join('\n');
}
// The turn's source on the card is the provenance that wrote the request's header.
export function scheduleCause(store: Store, logical = 'main'): { ownerWords: string | null; source: string } {
  const batch = store.inFlightAgentRequests(logical);
  // A task's turn carries the owner's own words apart from the task header around them.
  const owner = logical === 'main' ? batch.filter(r => requestProvenance(r)?.kind === 'owner').at(-1)?.content
    : batch.filter(r => r.originalText != null).at(-1)?.originalText ?? undefined;
  const last = batch.at(-1), provenance = last && requestProvenance(last);
  return { ownerWords: owner ? clip(redact(owner), 300) : null,
    source: provenance && provenance.kind !== 'owner' ? provenanceLabel(provenance) : '系统消息' };
}
export function scheduleMessage(add: ScheduleAdd, cause: ReturnType<typeof scheduleCause>, timezone: string, now: number, minutes: number | undefined, why?: string, who = 'heya'): string {
  let when = `${scheduleRuleText(add.rule)}，只跑一次`;
  if (!('after' in add.rule)) {
    const next = nextSchedule(add.rule, timezone, now);
    when = `${scheduleRuleText(add.rule)}，下一次是 ${next}（${timezone}）`;
    const machine = defaultTimezone();
    const instant = machine === timezone ? undefined : scheduleInstant(next, timezone);
    if (instant !== undefined) {
      const local = wall(instant, machine);
      when += ` = 本机 ${local.slice(0, 10) === next.slice(0, 10) ? local.slice(11) : local} ${machine}`;
    }
  }
  return `${who} 想排一个定时事项 #?：${redact(add.title)}\n时间：${when}\n到点要做：${clip(redact(add.prompt), 1500)}${Array.from(redact(add.prompt)).length > 1500 ? '（后文省略）' : ''}${add.until ? `\n盯到：${redact(add.until)}；最多 ${add.days} 天` : ""}\n起因：${cause.ownerWords === null ? `这一轮不是${callName()}发起的（来自 ${cause.source}）` : `${callName()}原话「${cause.ownerWords}」`}\n${why ? `为什么要批：${why}\n` : ''}${minutes === undefined ? '审批不过期。' : `${minutes} 分钟内有效，过期算不同意。`}点按钮，或引用回复这条消息写「批准」/「拒绝，理由」。`;
}
export const scheduleRefused = (expired: boolean, reason?: string) => `${callName()}没同意排这个定时事项${expired ? `（审批过期，${callName()}没有回复）` : ''}，没有创建。${reason ? `${callName()}的理由（${callName()}的原话）：${redact(reason)}。` : ''}不要换写法或换工具去排；需要的话用文字问${callName()}。`;
// What each run of a schedule heya set is told about its result: a problem
// goes to 待处理 on Heya's 要事 page when the reply's (in a task: the report's) first line
// says so (src/store/categories.ts flagsProblem); else it is a digest, or a record line.
export function deliverAgentSchedules(store: Store, timezone: string, now: Date): number {
  const ms = now.getTime(), local = localTime(now, timezone);
  const rows = store.agentSchedules();
  watchTick(store, ms, rows);
  let delivered = 0;
  for (const row of rows.filter(row => row.doneAt === null)) {
    if (row.until && (row.watchQuestion || (row.watchExpiresAt ?? 0) <= ms)) continue;
    let late = '';
    if ('after' in row.rule) {
      const done = afterDone(store, row.rule.after, row.createdAt, ms);
      if (!done) continue;
      late = `任务 #${row.rule.after}「${store.agentTask(row.rule.after)?.title ?? ''}」${done === 'closed' ? '已关闭' : '已做完回报'}。`;
    } else if ('at' in row.rule) {
      const at = scheduleInstant(row.rule.at, timezone);
      if (at === undefined || at > ms) continue;
      if (ms - at > DAY) { store.missAgentSchedule(row.id, ms); continue; }
      // The 1-second tick is not late; a daemon that was down is.
      if (ms - at >= 60_000) late = `原定 ${row.rule.at}，晚了 ${Math.floor((ms - at) / 60_000)} 分钟。`;
    } else {
      const { on, time } = repeat(row.rule);
      if (!on(local) || !timeReached(local.time, time)) continue;
    }
    const job = stamp({ kind: 'later', id: row.id }, `排于 ${wall(row.createdAt, timezone)}。${callName()}当时的原话：${row.ownerWords === null ? `排的时候不是${callName()}发起的` : `「${row.ownerWords}」`}。${late}\n到点要做的事：${row.prompt}`, row.title);
    const content = `${job}\n${row.until ? `盯到什么为止：${row.until}。本轮结束前执行 heya schedule result later:${row.id}:${local.date} unchanged|changed|found <说明>（三选一：没变化/有新情况/盯到了）。found 的说明必须含链接或「原文摘录：…」。漏报按有新情况处理。` : TASK_JOB_NOTE}`;
    // Used only when the task that set it is no longer open (store.deliverAgentSchedule).
    const task = row.task == null ? undefined : `#${row.task} ${store.agentTask(row.task)?.title ?? ''}`.trim();
    const main = task && `${content}\n（这条原是任务 ${task} 排的，任务已关，转来主会话。）`;
    if (store.deliverAgentSchedule(row.id, local.date, redact(content), ms, main && redact(main))) delivered++;
  }
  return delivered;
}

// Whether a task is open, for 「--after <N>」 (hook-server.ts): only a task still running or standing by can be waited on.
export const openTasks = (store: Store) => (id: number): boolean => ['running', 'idle'].includes(store.agentTask(id)?.status ?? '');

// Whether task #id is done for a schedule set at `since` to run after it: closed or stopped, or standing by
// after a report since then that is not an error nor opens with 有问题, asks nothing of the owner (要你定 / 问你) and left nothing running.
// A task that is gone counts as closed, so what waited on it still runs.
export function afterDone(store: Store, id: number, since: number, now: number): 'closed' | 'reported' | undefined {
  const task = store.agentTask(id);
  if (!task || task.status === 'closed' || task.status === 'stopped') return 'closed';
  if (task.status !== 'idle') return;
  const latest = store.latestAppTaskReport(id), report = latest ? store.agentRequest(latest) : undefined;
  const source = report && requestProvenance(report);
  if (!report || report.createdAt < since || source?.kind !== 'task' || source.event !== 'report' || reportAsksOwner(id, report.content)
    || flagsProblem(reportEnd(reportParts(id, report.content)[0]).text)) return;
  // An earlier report since then that asked the owner and got no word back still holds it.
  const reports = store.db.prepare("SELECT * FROM agent_requests WHERE logical='main' AND replyTo=? AND createdAt>=? AND createdAt<? ORDER BY createdAt")
    .all(taskLogical(id), since, report.createdAt) as AgentRequest[];
  const asked = reports.filter(row => { const p = requestProvenance(row); return p?.kind === 'task' && p.event === 'report' && reportAsksOwner(id, row.content); }).at(-1);
  if (asked && !store.taskWordsAfter(id, asked.createdAt)) return;
  const running = backgroundItems(store.currentAgentSession(taskLogical(id))?.background, now)?.some(item => item.service !== true);
  return running ? undefined : 'reported';
}

// 「至 23:59」today, 「至 2026-10-31 00:00」otherwise (the dispatch switch's end, router's [heya 设置] line).
export function untilText(until: number | null, timezone: string | undefined, now: number): string {
  if (until === null) return `直到${callName()}打开`;
  const zone = timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = localTime(new Date(until), zone), today = localTime(new Date(now), zone).date;
  return `至 ${at.date === today ? '' : `${at.date} `}${at.time.slice(0, 5)}`;
}
