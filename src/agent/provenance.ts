import { TASK_TAG, OWNER_TO_TASK, IMAGE_TAG, QUOTE_TAG, DEVICE_TAG } from './owner-labels.ts';
export { OWNER_TO_TASK, IMAGE_TAG, QUOTE_TAG, DEVICE_TAG } from './owner-labels.ts';

import { callName, ownerPattern } from './personal.ts';
// Where a request entering an agent session came from (docs/design.md「消息来源」).
// Every system header the sessions see is written here, from the same value
// that is stored with the request (agent_requests.provenance) and that the App
// and approval cards show, so what the model is told and what the owner sees
// cannot drift apart. Requests carry their provenance only from heya's own code:
// no channel input has a field for it.
export type TaskEvent = 'report' | 'error' | 'stopped' | 'closed' | 'reopened' | 'blocked' | 'busy' | 'watch';
export type TaskScreen = 'login' | 'look';
export type Provenance =
  // The owner's own words: no header in the main session, `[老板直接发来]` in a task.
  // In a task they may answer one of its reports or heya's word on one (`reply`, the
  // timeline entry's `ref`), or only the part of it they selected (`quote`).
  | { kind: 'owner'; reply?: string; quote?: string }
  // A job of config.schedules.
  | { kind: 'schedule'; job: string }
  // A schedule heya made for the owner (`heya schedule add`).
  | { kind: 'later'; id: number }
  // A background task's report or a system notice about it, for the main session. A start
  // stopped on a screen  says which: Codex's sign-in (`login`) or any other (`look`),
  // and Heya offers its terminal under the notice. `startExit` marks the notice that heya
  // gave up an Agent that exits as soon as it starts: Heya offers the check-up and
  // feedback under it, read from this field, never from the words.
  | { kind: 'task'; task: number; event: TaskEvent; screen?: TaskScreen; delivery?: true; startExit?: true }
  // The fixed instruction before a session ends.
  | { kind: 'handoff' }
  // The main session's words for a task: its first prompt or a follow-up. A follow-up
  // may be the notice of a changed dispatch list (`note: 'allow'`), and names the
  // owner's request of the main session's turn that sent it (`cause`).
  | { kind: 'dispatch'; task: number; event: 'start' | 'relay'; note?: 'allow'; cause?: string };

export const SCHEDULE_TAG = '[定时任务 ';

export const SETTING_TAG = '[heya 设置]';

// Messages from 2026-11-07 to 11-08  ended with this line naming the Heya device; old
// transcripts still have it. Which device the owner used is now asked for (`heya where`, store/owner-presence.ts).

// A bracket that opens one of the system's tags, anywhere in a text: `[heya …`,
// `[定时任务 …`, and configured owner markers, with blanks allowed after the bracket. Text from outside
// (task reports, heya's own notes, the owner's pastes, popups) gets a full-width
// 「［」 instead, so a header only ever comes from here. Full-width tags are
// left alone: the persona says those are data.
// Names only match a whole protocol marker, so ordinary links such as「[用户手册](…)」stay intact.
const ZW = '[\\s\u200b-\u200d\u2060\ufeff]*';
const forged = () => new RegExp(`\\[(?=${ZW}(?:heya(?![A-Za-z0-9_])|定时任务|${ownerPattern()}${ZW}(?:直接发来|发来|引用|用的设备)))`, 'giu');
export const neutralize = (text: string): string => text.replace(forged(), '［');

// The first line of a system message: its tag and, in plain words, who sent it.
// `title` is the task's or schedule's title (data, so neutralized here).
export function headerLine(p: Exclude<Provenance, { kind: 'owner' } | { kind: 'handoff' } | { kind: 'dispatch' }>, title?: string): string {
  const named = title === undefined ? '' : `「${neutralize(title)}」`;
  if (p.kind === 'schedule') return `${SCHEDULE_TAG}${neutralize(p.job)}] 本条是${callName()}在配置里排好的定时任务${named}，到点由系统发来，不是${callName()}此刻的输入。`;
  if (p.kind === 'later') return `[heya 定时 #${p.id}] 本条是 heya 替${callName()}排的定时事项${named}，到点由系统发来，不是${callName()}此刻的输入。`;
  const tag = `[heya 任务 #${p.task} ${TASK_TAG[p.event]}]`;
  if (p.event === 'report') return `${tag} 本条由后台任务 #${p.task}${named}回报，系统转来，不是${callName()}输入。`;
  if (p.event === 'error') return `${tag} 本条是系统通知：后台任务 #${p.task}${named}这一轮出错或没有正常结束，不是${callName()}输入。`;
  if (p.event === 'blocked') return `${tag} 本条是系统通知：后台任务 #${p.task}${named}卡在界面弹窗上，不是${callName()}输入。`;
  if (p.event === 'busy') return `${tag} 本条是系统通知：后台任务 #${p.task}${named}的会话还在忙，排给它的消息还没送进去，不是${callName()}输入。`;
  if (p.event === 'watch') return `${tag} 本条是系统通知：后台任务 #${p.task}${named}这一轮做了很久还没回报，请你看看它有没有进展，不是${callName()}输入。`;
  if (p.event === 'reopened') return `${tag} 本条是系统通知：${callName()}重新打开了已关闭的后台任务 #${p.task}${named}，它又能收发消息了。`;
  return `${tag} 本条是系统通知：${callName()}${p.event === 'stopped' ? '停止' : '关闭'}了后台任务 #${p.task}${named}。`;
}
// A scheduled job's name from the message it sent, for the owner's screens: the
// title in its header, or the start of a configured job's prompt with its asides
// left out (「推特每日一轮（…）：…」 → 「推特每日一轮」). The prompt itself, some
// 700 characters of commands, is no message of the owner's (// 「主会话现在我都不想看了」).
export function scheduleName(text: string): string | undefined {
  const [header = '', ...body] = text.split('\n');
  const match = /^\[(定时任务 [^\]]+|heya 定时 #\d+)\] 本条是.*?定时(?:任务|事项)(?:「(.*)」)?，到点由系统发来/.exec(header);
  if (!match) return undefined;
  if (match[2]?.trim()) return match[2].trim();
  if (!match[1]!.startsWith('定时任务 ')) return undefined;
  const start = (body.find(line => line.trim()) ?? '').replace(/（[^）]*）|\([^)]*\)/g, '').split(/[。：；]|:\s/, 1)[0]!.trim();
  const chars = Array.from(start);
  return !chars.length ? undefined : chars.length > 24 ? `${chars.slice(0, 23).join('')}…` : start;
}

// A system message: its header line, then the body as data.
export const stamp = (p: Parameters<typeof headerLine>[0], body: string, title?: string): string =>
  body.trim() ? `${headerLine(p, title)}\n${neutralize(body.trim())}` : headerLine(p, title);

export const settingLine = (text: string): string => `${SETTING_TAG} ${neutralize(text)}`;

// What the owner's quoted reply on Discord quotes, after the owner's words: heya's
// own line, then the quoted message as data, each line after 「> 」. `forTask`: heya's
// whole reply to a task's report, handed to the task (Discord showed its first sentence).
export function quoteLines(quote: { by: 'heya' | 'owner'; text: string }, forTask = false): string {
  const limit = forTask ? 2000 : 600, chars = Array.from(quote.text.trim());
  const text = chars.length > limit ? `${chars.slice(0, limit).join('')}…` : chars.join('');
  const head = forTask ? `${callName()}在 Discord 上回复的是 heya 对你的回报的回复（Discord 上只显示第一句），全文：`
    : `${callName()}在 Discord 上引用回复的是${quote.by === 'heya' ? ' heya ' : '自己'}之前发的这条：`;
  return `${QUOTE_TAG} ${head}\n${neutralize(text).split('\n').map(line => line ? `> ${line}` : '>').join('\n')}`;
}

// What the owner's words in a task's page answer:
// one of its reports, or heya's word on one, as data after the owner's words; with
// quote, only the part of it the owner selected.
export function taskReplyLines(kind: 'report' | 'review', text: string, quote?: string): string {
  const chars = Array.from((quote ?? text).trim()), body = chars.length > 2000 ? `${chars.slice(0, 2000).join('')}…` : chars.join('');
  const head = (kind === 'report' ? `${callName()}回复的是你之前的这条回报` : `${callName()}回复的是 heya 对你的回报的这条回复`) + (quote === undefined ? '：' : '里的这一段：');
  return `${QUOTE_TAG} ${head}\n${neutralize(body).split('\n').map(line => line ? `> ${line}` : '>').join('\n')}`;
}

// Whether a prompt is one of the system's own messages (the daily review leaves them out).
export const isSystemMessage = (text: string): boolean => /^(\[定时任务 |\[heya 交接\]|\[heya 任务 #|\[heya 定时 #)/.test(text);

// A short name of the source for the owner's screens.
export function provenanceLabel(p: Provenance): string {
  if (p.kind === 'owner') return `${callName()}`;
  if (p.kind === 'schedule' || p.kind === 'later') return '定时任务';
  if (p.kind === 'task') return p.event === 'report' ? '任务回报' : '任务通知';
  if (p.kind === 'handoff') return '交接';
  return 'heya';
}

export function parseProvenance(text: unknown): Provenance | undefined {
  if (typeof text !== 'string') return;
  try {
    const p = JSON.parse(text) as Record<string, unknown>;
    if (p.kind === 'owner') return typeof p.reply === 'string' && p.reply
      ? { kind: 'owner', reply: p.reply, ...(typeof p.quote === 'string' && p.quote ? { quote: p.quote } : {}) } : { kind: 'owner' };
    if (p.kind === 'handoff') return { kind: p.kind };
    if (p.kind === 'schedule' && typeof p.job === 'string') return { kind: 'schedule', job: p.job };
    if (p.kind === 'later' && Number.isSafeInteger(p.id)) return { kind: 'later', id: p.id as number };
    if (p.kind === 'task' && Number.isSafeInteger(p.task) && typeof p.event === 'string' && Object.hasOwn(TASK_TAG, p.event))
      return { kind: 'task', task: p.task as number, event: p.event as TaskEvent,
        ...(p.event === 'blocked' && (p.screen === 'login' || p.screen === 'look') ? { screen: p.screen } : {}),
        ...(p.delivery === true ? { delivery: true as const } : {}),
        ...(p.startExit === true ? { startExit: true as const } : {}) };
    if (p.kind === 'dispatch' && Number.isSafeInteger(p.task) && (p.event === 'start' || p.event === 'relay'))
      return { kind: 'dispatch', task: p.task as number, event: p.event,
        ...(p.event === 'relay' && p.note === 'allow' ? { note: 'allow' as const } : {}),
        ...(p.event === 'relay' && typeof p.cause === 'string' && p.cause ? { cause: p.cause } : {}) };
  } catch { /* Not ours: treated as unknown. */ }
}

// Requests stored before provenance was recorded: what their IDs say. Every
// ID is heya's own (`discord:`/`app:` only for the owner's messages).
export function legacyProvenance(request: { requestId: string; logical: string; replyTo: string; origin?: string }): Provenance | undefined {
  const { requestId: id } = request;
  const task = /^task:([1-9]\d*)$/.exec(request.replyTo);
  if (/^(?:discord|app):/.test(id) || request.origin === 'owner') return { kind: 'owner' };
  if (id.startsWith('cron:')) return { kind: 'schedule', job: id.slice(5, id.lastIndexOf(':')) };
  if (/^later:\d+:/.test(id)) return { kind: 'later', id: Number(id.split(':')[1]) };
  if (id.startsWith('handoff:')) return { kind: 'handoff' };
  if (request.logical === 'main' && (task || /^task-(?:report|closed-by-owner):/.test(id)))
    return { kind: 'task', task: task ? Number(task[1]) : 0, event: id.startsWith('task-closed-by-owner:') ? 'closed' : 'report' };
  if (task) return { kind: 'dispatch', task: Number(task[1]), event: id.endsWith(':1') ? 'start' : 'relay' };
}
