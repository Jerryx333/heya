import { isAbsolute, join, sep } from 'node:path';
import { checkImages, imageRoots, logImages, safeImagePath } from './images.ts';
import { feishuWork } from './judge.ts';
import { PROJECT_POLICY } from '../agent/owner-labels.ts';
export { PROJECT_POLICY } from '../agent/owner-labels.ts';

import { callName } from '../agent/personal.ts';
import type { ReviewModel } from '../core/review.ts';
import { commandInvocations, singleCommand } from '../agent/guard.ts';
import { scanText } from '../security/scan.ts';
import type { FeishuConfig, FeishuProject } from './config.ts';
import type { Lark, MessageTarget } from './lark.ts';
import { feishuEvent, readPause, readState } from './state.ts';

//: the agent's own lark-cli send to the project group, judged project work,
// goes out without a card (docs/design/core.md「飞书群自动回复」). Only what the
// `feishu-send` rule caught is looked at; anything this cannot vouch for still asks the owner.
export const FEISHU_SEND_RULE = 'feishu-send';
export type FeishuSend = { to: { chat: string } | { message: string }; text: string; image?: string };
export type FeishuSendContext = { cwd?: string; lookup?: Promise<ResolvedFeishuSend | undefined> };
export type FeishuSendCheck = (command: string, logical: string, signal: AbortSignal, context?: FeishuSendContext) => Promise<{ ok: true; summary?: string } | { ok: false; why: string } | undefined>;
export type FeishuWaitPrepare = (command: string, context: FeishuSendContext) => Promise<((task: number) => string[]) | undefined>;
export type ResolvedFeishuSend = FeishuSend & { chatId?: string; target?: MessageTarget };
export const FEISHU_ACKS = ['收到', '好的', '好', '好嘞', '谢谢', '感谢', '多谢', '收到谢谢', '好的谢谢', '收到了', 'ok', 'okay', 'noted', 'got it', 'thanks', 'thank you', 'thx', 'received'] as const;
export const MENTION = /<at\s+user_id="(ou_[\w-]{1,100})">([^<>]*)<\/at>/gu;
const ACK_EDGE = /(?:[0-9#*]\uFE0F?\u20E3|[\s\p{P}\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D])*/u;
const ACK_TEXT = new RegExp(`^${ACK_EDGE.source}(?:${FEISHU_ACKS.join('|')})${ACK_EDGE.source}$`, 'u');

export async function feishuWaitHook(prepare: FeishuWaitPrepare, command: string, context: FeishuSendContext, task: number, step: (summary: string) => void, log: (line: string) => void, signal: AbortSignal) {
  if (signal.aborted) return;
  let abort!: () => void;
  const disconnected = new Promise<undefined>(resolve => {
    abort = () => resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const register = await Promise.race([disconnected, prepare(command, context)]);
    if (!signal.aborted && register) return () => { try { for (const summary of register(task)) step(summary); } catch { log('feishu: register wait failed'); } };
  } catch { log('feishu: wait lookup failed'); }
  finally { signal.removeEventListener('abort', abort); }
}

export function isAskAckText(text: string): boolean {
  return ACK_TEXT.test(text.replace(/<at(?:\s[^<>]*)?>[^<>]*<\/at>/giu, '').toLowerCase());
}

export function askAckWhy(send: ResolvedFeishuSend, history: () => readonly Pick<MessageTarget, 'sender' | 'senderType' | 'name'>[]): string | undefined {
  if (Array.from(send.text).length > 200) return '不是确认短句';
  const mentions = [...send.text.matchAll(MENTION)];
  if (mentions.length > 1) return '确认短句最多只能 @ 一人';
  const mention = mentions[0];
  if (/<\/?at\b/iu.test(send.text.replace(MENTION, ''))) return '确认短句含无效的 @ 标签';
  if (!isAskAckText(send.text)) return '不是确认短句';
  if (mention) {
    const sender = mention[1]!, label = mention[2]!;
    if (/[\p{C}\u2028\u2029]/u.test(mention[0]) || Array.from(label.replace(/\s/gu, '')).length > 32) return '确认短句的 @ 名称超长或含换行、控制字符';
    const name = label.trim();
    const isPerson = (message: Pick<MessageTarget, 'sender' | 'senderType'>) => message.sender === sender && message.senderType !== 'app';
    const target = send.target && isPerson(send.target) ? send.target : undefined;
    if (target && (!name || name === target.name)) return;
    const known = history().filter(isPerson);
    if (!target && !known.length) return '确认短句只能 @ 被回复的人或群里最近发过言的人';
    if (name && !known.some(message => message.name === name)) return '确认短句的 @ 标签只能留空或填写对方已知的名字';
  }
}

export function literalAskSend(command: string, send: FeishuSend): boolean {
  return /^[ \t]*(?:[\w./-]+\/)?lark-cli(?:[ \t]+(?:[^\s'"\\$`;&|()<>{}~!?*[\]#]|'[^']*'|"[^"\\$`!]*")+)+[ \t]*$/u.test(command)
    && ('chat' in send.to ? /^oc_[\w-]{1,100}$/.test(send.to.chat) : /^om_[\w-]{1,100}$/.test(send.to.message));
}

// The one bot text send in a command (a pipeline or `&&` chain too), for registering a wait only;
// two sends, a send that is not plain bot text, or an unparseable line register nothing.
export function askSendIn(command: string): FeishuSend | undefined {
  let found: FeishuSend | undefined;
  try {
    for (const argv of commandInvocations(command)) {
      // The words come before paths are stripped: `/…/lark-cli` is lark-cli too.
      if (argv[0]?.split('/').pop() !== 'lark-cli' || argv[1] !== 'im' || (argv[2] !== '+messages-send' && argv[2] !== '+messages-reply')) continue;
      const send = waitSend(['lark-cli', ...argv.slice(1)]);
      // `$(…)`, `$VAR` or backticks: the text read is not what goes out.
      if (found || !send || /[$`]/u.test(send.raw) || !('chat' in send.to ? /^oc_[\w-]{1,100}$/.test(send.to.chat) : /^om_[\w-]{1,100}$/.test(send.to.message))) return;
      found = { to: send.to, text: send.text };
    }
  } catch { return; }
  return found;
}

// Registration only: a bot send written as `--content` (msg-type text or post, the
// post's `at` tags read as `<at user_id>` marks) or `--markdown` waits too; going without a
// card still takes `feishuSend`'s plain `--text` alone. Media, cards and --dry-run register nothing.
const WAIT_VALUE = new Set([...['--as', '--chat-id', '--message-id', '--text', '--idempotency-key', '--format'], '--content', '--msg-type', '--markdown', '--jq', '-q']);
function waitSend(argv: readonly string[]): (FeishuSend & { raw: string }) | undefined {
  const flags = new Map<string, string>();
  for (let k = 3; k < argv.length; k++) {
    const word = argv[k]!, equals = word.indexOf('='), name = equals < 0 ? word : word.slice(0, equals);
    if (flags.has(name) || (name === '-q' && flags.has('--jq')) || (name === '--jq' && flags.has('-q'))) return;
    if (FLAG.has(name) && equals < 0) flags.set(name, '');
    else if (WAIT_VALUE.has(name)) {
      const value = equals < 0 ? argv[++k] : word.slice(equals + 1);
      if (value === undefined) return;
      flags.set(name, value);
    } else return;
  }
  const bodies = ['--text', '--content', '--markdown'].filter(flag => flags.has(flag));
  if (bodies.length !== 1 || (flags.has('--msg-type') && bodies[0] !== '--content')) return;
  const raw = flags.get(bodies[0]!)!;
  const text = bodies[0] === '--content' ? contentText(flags.get('--msg-type') ?? 'text', raw) : raw;
  const chat = flags.get('--chat-id'), message = flags.get('--message-id');
  if (flags.get('--as') !== 'bot' || !text?.trim()) return;
  if (argv[2] === '+messages-send') return chat && !message && !flags.has('--reply-in-thread') ? { to: { chat }, text, raw } : undefined;
  return message && !chat ? { to: { message }, text, raw } : undefined;
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPost = (value: unknown): value is { title?: unknown; content: unknown[] } => record(value) && Array.isArray(value.content);
// The text of a `--content` JSON as `--text` would carry it: a post's `at` tags become
// `<at user_id="ou_…">name</at>` (MENTION), its text, link, markdown and code runs are kept.
export function contentText(type: string, raw: string): string | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return; }
  if (!record(value)) return;
  if (type === 'text') return typeof value.text === 'string' ? value.text : undefined;
  if (type !== 'post') return;
  const posts = isPost(value) ? [value] : Object.values(value).filter(isPost);
  if (!posts.length) return;
  const lines: string[] = [];
  for (const post of posts) {
    if (typeof post.title === 'string' && post.title.trim()) lines.push(post.title);
    for (const line of post.content) {
      if (!Array.isArray(line)) return;
      lines.push(line.map(run => {
        if (!record(run)) return '';
        if (run.tag === 'at') return typeof run.user_id === 'string' && /^ou_[\w-]{1,100}$/.test(run.user_id)
          ? `<at user_id="${run.user_id}">${typeof run.user_name === 'string' ? run.user_name.replace(/[<>\p{C}]/gu, '').slice(0, 64) : ''}</at>` : '@';
        return typeof run.text === 'string' ? run.text : '';
      }).join(''));
    }
  }
  return lines.join('\n');
}

const VALUE = new Set(['--as', '--chat-id', '--message-id', '--text', '--idempotency-key', '--format', '--image']);
const FLAG = new Set(['--reply-in-thread', '--json']);
// `lark-cli im +messages-send --chat-id … | +messages-reply --message-id …`, as the bot,
// plain text only; any other flag (a user target, markdown, a file, --as user) is not read.
export function feishuSend(argv: readonly string[]): FeishuSend | undefined {
  if (argv[0] !== 'lark-cli' || argv[1] !== 'im' || (argv[2] !== '+messages-send' && argv[2] !== '+messages-reply')) return;
  const flags = new Map<string, string>();
  for (let k = 3; k < argv.length; k++) {
    const word = argv[k]!, equals = word.indexOf('='), name = equals < 0 ? word : word.slice(0, equals);
    if (flags.has(name)) return;
    if (FLAG.has(name) && equals < 0) flags.set(name, '');
    else if (VALUE.has(name)) {
      const value = equals < 0 ? argv[++k] : word.slice(equals + 1);
      if (value === undefined) return;
      flags.set(name, value);
    } else return;
  }
  const text = flags.get('--text'), chat = flags.get('--chat-id'), message = flags.get('--message-id');
  if (flags.get('--as') !== 'bot') return;
  const image = flags.get('--image');
  if (image !== undefined) return argv[2] === '+messages-reply' && message && !flags.has('--chat-id') && !flags.has('--text') && image
    ? { to: { message }, text: '', image } : undefined;
  if (!text?.trim()) return;
  if (argv[2] === '+messages-send') return chat && !message && !flags.has('--reply-in-thread') ? { to: { chat }, text } : undefined;
  return message && !chat ? { to: { message }, text } : undefined;
}

export function resolveFeishuSend(command: string, lark: Pick<Lark, 'chatOf'>, context: FeishuSendContext, parsed?: FeishuSend): Promise<ResolvedFeishuSend | undefined> {
  return context.lookup ??= (async () => {
    const argv = parsed ? undefined : singleCommand(command), send = parsed ?? (argv && feishuSend(argv));
    if (!send) return;
    if ('chat' in send.to) return { ...send, chatId: send.to.chat };
    const target = await lark.chatOf(send.to.message);
    return { ...send, chatId: target?.chatId, target };
  })();
}

export function projectPrompt(project: FeishuProject, text: string): string {
  return JSON.stringify({ 群的说明: project.instructions ?? '（没写）', 要发的消息: text.slice(0, 4000) });
}
export function parseProject(text: string): { project: true } | { project: false; reason: string } | undefined {
  let value: unknown;
  try { value = JSON.parse(text.trim()); } catch { return; }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  const v = value as Record<string, unknown>;
  if (v.project === true && Object.keys(v).length === 1) return { project: true };
  if (v.project === false) return { project: false, reason: typeof v.reason === 'string' ? v.reason.replace(/\s+/g, ' ').slice(0, 100) : '' };
}

// Every look is logged (feishu.jsonl, redacted); a failure at any step means a card.
export function feishuSendCheck(deps: { home: string; config: FeishuConfig; lark: Pick<Lark, 'chatOf'>; model?: ReviewModel; timeoutMs?: number; now(): number }): FeishuSendCheck {
  const { home, config, lark, model, timeoutMs, now } = deps;
  const judge = async (project: FeishuProject, text: string, signal: AbortSignal): Promise<string | undefined> => {
    if (!model) return '复核未配置';
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    try {
      const verdict = parseProject(await model(PROJECT_POLICY, () => projectPrompt(project, text), controller.signal));
      return !verdict ? '复核的输出不对' : verdict.project ? undefined : `复核认为和项目无关${verdict.reason ? `：${verdict.reason}` : ''}`;
    } catch { return '复核没跑完'; }
    finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
  };
  return async (command, logical, signal, context = {}) => {
    const reviewEnabled = model !== undefined && config.projects.some(project => project.autoSend);
    const argv = singleCommand(command), send = argv && feishuSend(argv);
    const media = (argv?.some(word => /^--(?:image|file|video|markdown)(?:=|$)/u.test(word)) && !send)
      || (!argv && /(?:^|\s)--(?:image|file|video|markdown)(?=[=\s]|$)/u.test(command));
    if (!send?.image && !media && !reviewEnabled && !config.askChats.length && config.projects.every(project => project.autoSend)) return;
    let chat: string | undefined, project: FeishuProject | undefined;
    let summary: string | undefined;
    let images: { path: string; bytes?: number; sha256?: string; why?: string }[] = [];
    const why = await (async () => {
      if (media) return '不是单独一条以机器人身份发文字的 lark-cli 命令；附图须单独回复，并用 --image 指定本地文件';
      if (!send) return reviewEnabled ? '不是单独一条以机器人身份发文字的 lark-cli 命令' : undefined;
      if (send.image && !literalAskSend(command, send)) return '附图须使用单独一条字面量回复命令';
      const paused = readPause(home).paused;
      const resolved = await resolveFeishuSend(command, lark, context, send);
      chat = resolved?.chatId;
      project = config.projects.find(group => group.chatId === chat);
      if (send.image) {
        if (!chat) return '查不到要回复的消息在哪个群';
        const group = project ?? config.askChats.find(item => item.chatId === chat);
        if (!group) return '不是发到已配置的群';
        const path = send.image;
        if (isAbsolute(path) || path.startsWith('-') || path.split(sep).includes('..') || /^(?:img_|[a-z][a-z0-9+.-]*:)/iu.test(path)) return '附图必须是当前目录下的本地相对路径';
        if (!context.cwd || !isAbsolute(context.cwd)) return '缺少命令工作目录，无法检查附图';
        const work = feishuWork(config, join(home, 'feishu', 'work'), chat);
        const checked = checkImages([join(context.cwd, path)], [...imageRoots(work, group, true), join(home, 'feishu', 'work', 'crops')]);
        images = [...logImages(checked.images), ...checked.rejected];
        const issue = checked.rejected[0];
        if (issue) {
          feishuEvent(home, now(), { event: 'image-rejected', chat, logical, ...issue });
          return `附图 ${safeImagePath(path)}：${issue.why}`;
        }
        if (paused || readPause(home).paused) return '群里的自动回复暂停着';
        if (!project?.autoSend) return `这个群的附图需要批准（${images.map(image => `${image.path}，SHA-256 ${image.sha256}`).join('；')}）`;
        summary = '项目群附图，直接发';
        return;
      }
      if (resolved && chat && (project?.autoSend === false || config.askChats.some(group => group.chatId === chat))) {
        if (!literalAskSend(command, send)) return '不是单独一条以机器人身份发文字的 lark-cli 命令';
        if (paused || readPause(home).paused) return '群里的自动回复暂停着';
        if (scanText(send.text).some(f => f.category === 'secret')) return '消息里有像密钥的内容';
        const chatId = chat;
        const reason = askAckWhy(resolved, () => {
          const state = readState(home, config.projects);
          return (project ? state?.projects[chatId] : state?.asks?.[chatId])?.history ?? [];
        });
        if (reason) return reason;
        summary = '确认短句，直接发';
        return;
      }
      if (!reviewEnabled) return;
      if (paused || readPause(home).paused) return '群里的自动回复暂停着';
      if (!project) return 'chat' in send.to || chat ? '不是发到项目群' : '查不到要回复的消息在哪个群';
      if (scanText(send.text).some(f => f.category === 'secret')) return '消息里有像密钥的内容';
      return await judge(project, send.text, signal);
    })();
    if (!why && !summary && !reviewEnabled) return;
    feishuEvent(home, now(), { event: 'guard', logical, ...(chat ? { chat } : {}), ...(project?.name ? { group: project.name } : {}), ...(send ? { to: send.to, text: send.text } : {}), decision: why ? 'card' : 'direct', ...(send?.image || media ? { images: images.map(image => ({ ...image, result: image.why ? 'rejected' : why ? 'card' : 'direct' })) } : {}), ...(why ? { why } : {}) });
    return why ? { ok: false, why } : { ok: true, ...(summary ? { summary } : {}) };
  };
}
