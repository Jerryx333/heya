import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HANDSOFF_WORK_LINE, TASK_RULE_DIVIDER, taskAllowLine, taskRulesAt, taskSpecLine } from '../agent/task-paragraphs.ts';
import { heyaBin, repoSpec, repoSyncBin, type TaskAllow } from '../agent/tasks.ts';
import { HOST, readRegistry } from '../seats/remote.ts';
import { IMAGE_BYTES, IMAGE_MAX, IMAGES_PER_REPORT } from './envelope.ts';
import type { Envelope } from './outbox.ts';

const MAX_REPO_SYNC_PEERS = 128;
const PEER_ARG = ' --peer ';
const isHost = (value: unknown): value is string => typeof value === 'string' && HOST.test(value);

export function validRepoSyncPeers(e: Envelope): boolean {
  if (e.repoSyncPeers === undefined && e.repoSyncBack === undefined) return true;
  return Array.isArray(e.repoSyncPeers) && e.repoSyncPeers.length <= MAX_REPO_SYNC_PEERS
    && e.repoSyncPeers.every(isHost) && (e.repoSyncBack === null || isHost(e.repoSyncBack));
}

function repoSyncCommand(text: string, bin: string) {
  // The repo-sync paragraph renders the command in backticks. Prefer the rules
  // over an example in the task body, and keep the command on one line.
  const offset = Math.max(0, taskRulesAt(text));
  const match = new RegExp('`' + escape(bin) + ' check [^`\\r\\n]+`').exec(text.slice(offset));
  if (!match) return;
  const args = /(?: --peer [^\s`]+)+(?=`$)/.exec(match[0])?.[0] ?? '';
  return { at: offset + match.index + match[0].length - 1 - args.length, args, peers: args ? args.slice(PEER_ARG.length).split(PEER_ARG) : [] };
}

export function repoSyncFields(prompt: string, home: string, device: string, name?: string) {
  const peers = repoSyncCommand(prompt, repoSyncBin)?.peers ?? [];
  const targets = [device.toLowerCase(), name?.toLowerCase()];
  const matches = readRegistry(home).computers.filter(c =>
    (c.peer ? [c.peer] : [c.name, c.host]).some(alias => targets.includes(alias.toLowerCase())));
  const back = matches.length === 1 ? matches[0]!.sessions?.back : undefined;
  return {
    repoSyncPeers: peers.length <= MAX_REPO_SYNC_PEERS && peers.every(isHost) ? peers : [],
    repoSyncBack: isHost(back) ? back : null,
  };
}

function rewriteRepoSyncPeers(text: string, e: Envelope, bin: string): string {
  if (!validRepoSyncPeers(e) || !Array.isArray(e.repoSyncPeers) || !e.repoSyncPeers.length) return text;
  const command = repoSyncCommand(text, bin);
  const args = e.repoSyncPeers.map(peer => PEER_ARG + peer).join('');
  if (command?.args !== args) return text;
  const replacement = e.repoSyncBack === null ? '' : PEER_ARG + e.repoSyncBack;
  return text.slice(0, command.at) + replacement + text.slice(command.at + args.length);
}

// The origin's first request as this computer runs it: its heya and repo-sync paths are this heya's.
// `allow` undefined: the origin sent no dispatch list (an older task), so this computer's defaults apply and no list line is written.
export function hostPrompt(e: Envelope, origin: string, inbox: string, now: number, allow: TaskAllow | undefined, dir: string, handsOff: boolean): string {
  // The owner's files its first words name come along (move.ts toPeer, forward's first): written here, named here.
  let text = withFiles(inbox, { ...e, text: e.prompt }, now);
  if (typeof e.repoSync === 'string' && e.repoSync) text = rewriteRepoSyncPeers(text, e, e.repoSync).replaceAll(e.repoSync, repoSyncBin);
  if (typeof e.heyaBin === 'string' && e.heyaBin) text = text.replaceAll(e.heyaBin, heyaBin);
  text = localPromptAdvice(text, allow, dir, handsOff, e.ownerDispatch === true);
  return `${text}\n\n这个任务是从 ${origin} 搬到这台电脑来跑的：目录、文件和命令都是这台的。要用 ${origin} 独有的东西（它的手机、浏览器登录、短信验证码、密码库、剪贴板、某个文件）时，用 \`${heyaBin} borrow <能力> -- <命令…>\`，在那台执行、只传回输出；不带参数跑 \`${heyaBin} borrow\` 看能力和命令名单。开子任务、给别的任务补话、排定时直接跑 heya task start/send、heya schedule add，会经账本转回发起那台办，不要写「交给 heya：」让老板点；只有关任务、重开、改名单这类才交给主会话，原有授权和审批规则照旧。`;
}

function localPromptAdvice(text: string, allow: TaskAllow | undefined, dir: string, handsOff: boolean, byOwner: boolean): string {
  const divider = taskRulesAt(text);
  const spec = repoSpec(dir);
  const localLines = [spec && taskSpecLine(spec), handsOff || !allow ? undefined : taskAllowLine(allow, byOwner)].filter(Boolean);
  if (divider >= 0) {
    const body = text.slice(0, divider)
      .replace(/\n\n(?:这一单可以派给|开任务时[^\n]+选的派单)：写代码 [^\n]*$/, '')
      .replace(/\n\n这个仓库的规格在 `[^`\n]+`：[^\n]*$/, '');
    const rules = text.slice(divider + TASK_RULE_DIVIDER.length).split('\n').filter(line => line !== HANDSOFF_WORK_LINE);
    if (handsOff) rules.unshift(HANDSOFF_WORK_LINE);
    text = [body, ...localLines].join('\n\n') + TASK_RULE_DIVIDER + rules.join('\n');
  } else if (/^\[heya 任务 #\d+\] 这是/.test(text)) {
    // Earlier peers put the allow list after the words and the rules before them.
    text = text.replace(/\n\n(?:这一单可以派给|开任务时[^\n]+选的派单)：写代码 [^\n]*(?:不用角色名。|按角色的写法。)[^\n]*/, '')
      // The origin's spec line names its own path: this computer's goes in below instead.
      .replace(/\n\n这个仓库的规格在 `[^`\n]+`：[^\n]*/, '');
    if (handsOff) text = text.replace(/^.*照常自己做。旧笔记.*$/m, HANDSOFF_WORK_LINE);
    text = [text, ...localLines].join('\n\n');
  }
  return text;
}

// The owner's images and files a message names by their place in this Mac's inbox
// ([老板发来的图片] / [老板发来的文件], as remote-session.ts remoteAttachments): they ride
// the message, a few and small enough for one request.
const INBOX_NAME = '([0-9a-f]{32}(?:\\.[A-Za-z0-9]{1,10})?)(?![0-9A-Za-z_-])';
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function inboxFiles(inbox: string, text: string): { name: string; data: string }[] {
  const files: { name: string; data: string }[] = [];
  let total = 0;
  for (const match of text.matchAll(new RegExp(`${escape(inbox)}/${INBOX_NAME}`, 'g'))) {
    const name = match[1]!, file = join(inbox, name);
    if (files.some(f => f.name === name) || files.length >= IMAGES_PER_REPORT) continue;
    try {
      const size = statSync(file).size;
      if (!statSync(file).isFile() || size > IMAGE_MAX || total + size > IMAGE_BYTES) continue;
      files.push({ name, data: readFileSync(file).toString('base64') });
      total += size;
    } catch { /* gone: the words stay */ }
  }
  return files;
}
// At the host: the files into a directory of their own (the inbox's sweep drops unregistered
// files after a day; these stay 30 days, as remote-session.ts keeps its copies), the words naming them there.
export function withFiles(inbox: string, e: Envelope, now: number): string {
  const text = String(e.text ?? '');
  const files = Array.isArray(e.files) ? e.files as { name?: unknown; data?: unknown }[] : [];
  if (typeof e.inbox !== 'string' || !files.length) return text;
  const ok = new RegExp(`^${INBOX_NAME}$`), written = new Set<string>();
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(inbox)) {
    try { const path = join(inbox, name); if (ok.test(name) && now - statSync(path).mtimeMs > 30 * 86_400_000) unlinkSync(path); } catch { /* best effort */ }
  }
  for (const f of files) if (typeof f?.name === 'string' && ok.test(f.name) && typeof f.data === 'string') {
    writeFileSync(join(inbox, f.name), Buffer.from(f.data, 'base64'), { mode: 0o600 });
    written.add(f.name);
  }
  return text.replace(new RegExp(`${escape(e.inbox)}/${INBOX_NAME}`, 'g'), (path, name: string) => written.has(name) ? join(inbox, name) : path);
}
