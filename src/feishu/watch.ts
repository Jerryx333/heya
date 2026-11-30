import { callName } from '../agent/personal.ts';
import { createHash, randomBytes } from 'node:crypto';
import { say } from '../l10n/index.ts';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../store/index.ts';
import type { ReviewModel } from '../core/review.ts';
import { redact } from '../security/redact.ts';
import { scanText } from '../security/scan.ts';
import { localTime } from '../schedule/index.ts';
import type { FeishuAskChat, FeishuConfig, FeishuProject } from './config.ts';
import { askPrompt, feishuWork, judgePrompt, loopPrompt, parseRevision, parseVerdict, revisePrompt, waitReplyPrompt, type Judge, type Reply } from './judge.ts';
import { MENTION, askSendIn, isAskAckText, feishuSendCheck, resolveFeishuSend, type FeishuSendContext } from './guard.ts';
import { cropImage, thumbnail } from './crop.ts';
import { changedImages, imageCardLines, imageSendLog, sendImages } from './delivery.ts';
import { imageRoots, logImages, prepareImages, recheckImage, safeImagePath } from './images.ts';
import type { FeishuEvent, FeishuMessage, Lark } from './lark.ts';
import { applyLabels, cleanInbox, fetchPictures, labelPrompt, picturesIn, recordPictures, toLabel } from './prototypes.ts';
import { feishuEvent, freshProject, readPause, readState, setPause, writeState, type AskChatState, type AskWait, type Draft, type FeishuState, type ProjectChatState } from './state.ts';
// The Feishu group watcher (docs/design/core.md「飞书群自动回复」). The
// event stream only wakes it; it reads the group by message position, so a
// restart or a dropped connection loses nothing. heya sends; the judging turn
// only reads and answers in JSON.
export type FeishuDeps = {
  home: string; config: FeishuConfig; store: Store; lark: Lark; judge: Judge;
  // Where the owner's cards go (the App when it is configured).
  outlet(): string;
  now(): number; log(line: string): void;
  timezone?: string;
  poke?(): void;
  crop?: typeof cropImage;
  // false for `heya feishu try`: the daemon's state.json stays as it was.
  persist?: boolean;
  // Walkthrough feedback (`fix`) to a task: sent to `existing` while it is open, else a new task in `cwd`.
  handoff?(task: { title: string; prompt: string; cwd: string; existing?: number }): { id: number } | { error: string } | Promise<{ id: number } | { error: string }>;
};

const HISTORY = 40, HELD_MS = 7 * 86_400_000, REREAD_MS = 5 * 60_000, REVISIONS = 3, RESTART_MS = [5_000, 30_000, 120_000, 600_000];
const MAX_WAITS = 200, MAX_WAIT_PEOPLE = 5, MAX_WAIT_MESSAGES = 20, MAX_WAIT_CONTENT = 2000, MAX_PENDING_CONTENT = 400_000;
const TASK_CHECK_MS = 60_000, WAIT_EXPIRY_GRACE_MS = 60 * 60_000;
const hasWaitReply = (wait: AskWait) => wait.pending.length > 0 || (wait.omitted ?? 0) > 0;
const messageTime = (at: string) => /^\d+$/.test(at) ? Number(at) : Date.parse(at);
// The owner's own messages starting so are a test question, judged like a colleague's
// and never sent (the acceptance run: 「在群里用老板的号发一句测试问题」).
export const TEST_TAG = /^\s*\[heya test\]\s*/i;
// Said and nothing more: no turn for it.
const SMALL_TALK = /^(?:ok(?:e|ay|k+)?|noted|got it|alright|sure|yes|yup|ya+|yes bro|done|good|nice|great|cool|mantap|siap|sip|oke+|thanks?(?: (?:bro|you|u|a lot))*|thank you(?: bro)?|thx|ty|haha+|wkwk+|lol|收到|好的?|谢谢|👍|🙏)[\s!.~😁😂🙏👍]*$/iu;
export function smallTalk(m: FeishuMessage): boolean {
  if (m.type === 'sticker') return true;
  const text = m.content.trim();
  // Feishu's own emoji come as [赞], [Sticker].
  return !text || SMALL_TALK.test(text) || /^[\p{Extended_Pictographic}\p{P}\s]+$/u.test(text) || /^(?:\[[^\]\s:]{1,12}\]\s*)+$/u.test(text);
}
const excerpt = (text: string, limit = 500) => text.replace(/\s+/g, ' ').slice(0, limit);
// What the owner approves: the approval's digest binds all of it, so the approval
// cannot be spent on another group, message, version or a trial turned real.
const cardArgs = (d: Pick<Draft, 'chat' | 'to' | 'asked' | 'text' | 'revision' | 'trial' | 'images' | 'imageIssues'>) =>
  ({ 群: d.chat, 回复哪条: d.to, 回复: d.asked, 草稿: d.text, 第几版: String(d.revision), ...(d.trial ? { 试跑: '是，批了也不发' } : {}),
    ...(d.images?.length ? { 附图摘要: d.images.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })) } : {}),
    ...(d.imageIssues?.length ? { 附图检查: d.imageIssues } : {}) });
type ProjectRead = {
  project: FeishuProject;
  state: ProjectChatState;
  wakeAt: number;
  retryAt: number;
  fetching: boolean;
  reading?: Promise<void>;
};

export class FeishuWatcher {
  private state: FeishuState;
  private projects: Map<string, ProjectRead>;
  // The other groups (askChats): woken by their own events, read one at a time.
  private askWake = new Set<string>();
  // After a failed read of one of them, not again before this.
  private askRetry = new Map<string, number>();
  private waitTaskCheckAt = -Infinity;
  private asking?: Promise<void>;
  private settling?: Promise<void>;
  private stream?: { stop(): void };
  private restarts = 0;
  private stopped = false;
  // The switch as last seen: a change wakes a read at once, so a resume is not followed by a backlog.
  private pauseAt: number;
  private readonly deps: FeishuDeps;
  constructor(deps: FeishuDeps) {
    this.deps = deps;
    this.state = (deps.persist === false ? undefined : readState(deps.home, deps.config.projects)) ?? { projects: {} };
    this.projects = new Map(deps.config.projects.map(project => [project.chatId, {
      project, state: this.state.projects[project.chatId] ?? freshProject(), wakeAt: 0, retryAt: 0, fetching: false,
    }]));
    this.pauseAt = readPause(deps.home).at;
    for (const wait of this.state.waits ?? []) this.wakeWait(wait.chat);
  }

  hookDeps(review?: { model: ReviewModel; timeoutMs: number }) {
    const { home, config, lark, now } = this.deps;
    return {
      feishuSend: feishuSendCheck({ home, config, lark, now, ...review }),
      feishuWait: this.prepareWait.bind(this),
    };
  }

  async prepareWait(command: string, context: FeishuSendContext): Promise<((task: number) => string[]) | undefined> {
    if (this.stopped) return;
    // Only the registration reads a send inside a pipeline (`… 2>&1 | python3 …`, as tasks
    // write it): the owner approved the whole command; going without a card still needs literalAskSend.
    const parsed = askSendIn(command);
    if (!parsed) return;
    const send = await resolveFeishuSend(command, this.deps.lark, context, parsed);
    const chat = send?.chatId && this.group(send.chatId);
    if (!send || !chat) return;
    if (isAskAckText(send.text)) return () => [];
    const people = new Map([...send.text.matchAll(MENTION)].map(match => [match[1]!, match[2]!]));
    if (send.target?.senderType === 'app') people.delete(send.target.sender);
    else if (send.target && /^ou_[\w-]{1,100}$/.test(send.target.sender)) people.set(send.target.sender, send.target.name || people.get(send.target.sender) || '');
    people.delete(this.deps.config.ownerOpenId);
    people.delete(this.deps.config.botOpenId ?? '');
    return task => this.registerWait(task, chat, people);
  }

  private group(chat: string): FeishuAskChat | undefined {
    return this.projects.get(chat)?.project ?? this.deps.config.askChats.find(group => group.chatId === chat);
  }

  private cursor(chat: string): AskChatState | undefined {
    return this.projects.get(chat)?.state ?? this.state.asks?.[chat];
  }

  private wakeWait(chat: string): void {
    const run = this.projects.get(chat);
    if (run) run.wakeAt ||= this.deps.now();
    else this.askWake.add(chat);
  }

  private earliestWait(chat: string): number {
    return Math.min(...(this.state.waits ?? []).filter(wait => wait.chat === chat).map(wait => wait.since));
  }

  private waitBudget(): number {
    let budget = MAX_PENDING_CONTENT;
    for (const wait of this.state.waits ?? []) for (const message of wait.pending) budget -= message.content.length;
    return budget;
  }

  private registerWait(task: number, chat: FeishuAskChat, people: Map<string, string>): string[] {
    if (this.stopped || !this.taskOpen(task)) return [];
    const { now, config, timezone } = this.deps, at = now();
    this.pruneWaits(at, false);
    const history = this.cursor(chat.chatId)?.history ?? [];
    for (const message of history) if (message.senderType === 'app') people.delete(message.sender);
    if (!people.size) { this.note({ event: 'wait-skipped', task, chat: chat.chatId, why: '没有可等的群成员' }); return []; }
    const waits = this.state.waits ??= [], expires = at + config.waitMs, summary: string[] = [];
    const { date, time } = localTime(new Date(expires), timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (people.size > MAX_WAIT_PEOPLE) this.note({ event: 'wait-skipped', task, chat: chat.chatId, omitted: people.size - MAX_WAIT_PEOPLE, why: '一条命令最多登记 5 人' });
    for (const [sender, name] of [...people].slice(0, MAX_WAIT_PEOPLE)) {
      const existing = waits.findIndex(wait => wait.task === task && wait.chat === chat.chatId && wait.sender === sender);
      const previous = existing < 0 ? undefined : waits.splice(existing, 1)[0];
      const position = this.cursor(chat.chatId)?.position ?? 0;
      const wait = { task, chat: chat.chatId, sender, position, since: at, expires, pending: previous?.pending ?? [], omitted: previous?.omitted, quietUntil: previous?.quietUntil ?? 0 };
      waits.push(wait);
      while (waits.length > MAX_WAITS) this.waitEvent('wait-dropped', waits.shift()!, { why: '登记达到上限' });
      this.waitEvent(previous ? 'wait-extended' : 'wait', wait, { expires, position });
      const display = redact((name || history.findLast(m => m.sender === sender)?.name || sender).replace(/[\s\p{C}]+/gu, ' ').trim()).slice(0, 70) || sender;
      summary.push(`在等 ${display} 在飞书群「${chat.name ?? chat.chatId}」回复，到 ${date.slice(5)} ${time.slice(0, 5)}`);
    }
    this.wakeWait(chat.chatId);
    this.save();
    return summary;
  }

  private taskOpen(task: number): boolean {
    const status = this.deps.store.agentTask(task)?.status;
    return status === 'running' || status === 'idle';
  }

  private waitEvent(event: string, { task, chat, sender }: AskWait, detail: Record<string, unknown>) {
    this.note({ event, task, chat, sender, ...detail });
  }

  private pruneWaits(at: number, checkTasks = true): void {
    const waits = this.state.waits;
    if (!waits?.length) return;
    const check = checkTasks && at >= this.waitTaskCheckAt;
    const open = new Map<number, boolean>();
    if (check) this.waitTaskCheckAt = at + TASK_CHECK_MS;
    const kept = waits.filter(wait => {
      let why: string | undefined;
      if (!this.group(wait.chat)) why = '群已移除';
      else if (wait.expires + WAIT_EXPIRY_GRACE_MS <= at) {
        if (hasWaitReply(wait)) {
          try { this.sendWait(wait, wait.pending, at); return false; }
          catch { this.deps.log('feishu: delivering waits failed'); }
        }
        why = '期满已超过 1 小时';
      } else if (wait.expires <= at && !hasWaitReply(wait)) {
        if ((this.cursor(wait.chat)?.readAt ?? -Infinity) >= wait.expires) why = '期满';
        else this.wakeWait(wait.chat);
      }
      if (!why && check) {
        if (!open.has(wait.task)) open.set(wait.task, this.taskOpen(wait.task));
        if (!open.get(wait.task)) why = '任务已不在运行或空闲';
      }
      if (why) this.waitEvent('wait-dropped', wait, { why });
      return !why;
    });
    if (kept.length !== waits.length) { this.state.waits = kept; this.save(); }
  }

  private collectWaits(chat: string, message: FeishuMessage, at: number, budget: number): { budget: number; matched: boolean } {
    const { config } = this.deps;
    if (message.senderType === 'app' || message.sender === config.botOpenId || message.sender === config.ownerOpenId || !/^om_[\w-]{1,100}$/.test(message.id)) return { budget, matched: false };
    const sentAt = messageTime(message.at);
    const chars = Array.from(message.content.slice(0, (MAX_WAIT_CONTENT + 1) * 2));
    const pending = chars.length > MAX_WAIT_CONTENT ? { ...message, content: chars.slice(0, MAX_WAIT_CONTENT).join(''), truncated: true as const } : message;
    let matched = false;
    for (const wait of this.state.waits ?? []) {
      if (wait.chat !== chat || wait.sender !== message.sender || !(sentAt > wait.since && sentAt < wait.expires) || message.position <= wait.position) continue;
      matched = true;
      if (wait.pending.some(pending => pending.id === message.id)) continue;
      if (wait.pending.length >= MAX_WAIT_MESSAGES || pending.content.length > budget) wait.omitted = (wait.omitted ?? 0) + 1;
      else {
        wait.pending.push(pending);
        budget -= pending.content.length;
      }
      wait.quietUntil = at + config.quietMs;
    }
    return { budget, matched };
  }

  private waitReady(wait: AskWait, at: number): boolean {
    const run = this.projects.get(wait.chat);
    const retry = run ? run.retryAt !== 0 : this.askRetry.has(wait.chat);
    const wake = run ? run.wakeAt !== 0 || run.fetching : this.askWake.has(wait.chat);
    return hasWaitReply(wait) && at >= wait.quietUntil && !retry
      && (!wake || at >= wait.quietUntil + Math.max(this.deps.config.quietMs, TASK_CHECK_MS));
  }

  private async deliverWaits(): Promise<void> {
    for (const wait of this.state.waits ?? []) {
      if (this.stopped || !this.waitReady(wait, this.deps.now())) continue;
      const size = wait.pending.length, omitted = wait.omitted;
      const batch = await this.images(wait.chat, wait.pending);
      const at = this.deps.now();
      if (this.stopped) return;
      this.pruneWaits(at);
      if (!this.state.waits?.includes(wait) || !this.waitReady(wait, at) || size !== wait.pending.length || omitted !== wait.omitted) continue;
      this.sendWait(wait, batch, at);
      this.state.waits = this.state.waits.filter(current => current !== wait);
      this.save();
    }
  }

  private sendWait(wait: AskWait, batch: AskWait['pending'], at: number): void {
    const chat = this.group(wait.chat);
    if (!chat) return;
    const ids = batch.map(message => message.id);
    const requestId = 'feishu:wait:' + createHash('sha256').update(JSON.stringify([wait.task, wait.chat, wait.sender, ids, wait.omitted ?? 0, ...(ids.length ? [] : [wait.since])])).digest('hex');
    const sent = this.deps.store.sendAgentTask(wait.task, waitReplyPrompt(chat, wait.sender, batch, wait.omitted), at, undefined, { requestId });
    this.waitEvent(sent ? 'wait-woke' : 'wait-dropped', wait, sent ? { messages: ids } : { why: '任务没有接收' });
    if (sent) this.deps.poke?.();
  }

  start(): void {
    if (this.stopped) return;
    this.stream = this.deps.lark.consume([...this.projects.keys(), ...this.deps.config.askChats.map(a => a.chatId)], event => this.event(event), code => {
      this.stream = undefined;
      if (this.stopped) return;
      const wait = RESTART_MS[Math.min(this.restarts++, RESTART_MS.length - 1)]!;
      this.deps.log(`feishu: event stream exited ${code}; again in ${wait / 1000}s`);
      setTimeout(() => this.start(), wait).unref();
    });
  }
  stop(): void { this.stopped = true; this.stream?.stop(); }
  // What is still going on, for shutdown.
  settled(): Promise<void> { return Promise.allSettled([...this.projects.values()].map(run => run.reading).concat(this.asking)).then(() => undefined); }

  event(event: FeishuEvent): void {
    this.restarts = 0;
    const { config, now } = this.deps;
    if (event.chatType === 'p2p') { if (event.sender === config.ownerOpenId) void this.ownerCommand(event); return; }
    const run = this.projects.get(event.chatId);
    if (run) run.wakeAt = Math.max(run.wakeAt, now() + config.quietMs);
    else if (config.askChats.some(a => a.chatId === event.chatId)) this.askWake.add(event.chatId);
  }

  // The daemon's tick: read the group once it has gone quiet (and every few minutes
  // anyway), settle the cards the owner answered.
  tick(at: number): void {
    if (this.stopped) return;
    this.pruneWaits(at);
    const pauseAt = readPause(this.deps.home).at;
    const switched = pauseAt !== this.pauseAt;
    this.pauseAt = pauseAt;
    for (const run of this.projects.values()) {
      if (switched) run.wakeAt = at;
      const due = (run.wakeAt !== 0 && at >= run.wakeAt) || at - run.state.readAt >= REREAD_MS;
      if (due && !run.reading && at >= run.retryAt) {
        run.wakeAt = 0;
        void this.read(run.project.chatId).catch(error => {
          this.deps.log(`feishu: read failed (${run.project.chatId}): ${error instanceof Error ? error.message.slice(0, 200) : 'error'}`);
        });
      }
    }
    if (!this.asking) {
      const due = this.deps.config.askChats.filter(a => at >= (this.askRetry.get(a.chatId) ?? 0)
        && (this.askWake.has(a.chatId) || at - (this.state.asks?.[a.chatId]?.readAt ?? 0) >= REREAD_MS));
      if (due.length || this.state.waits?.some(wait => this.waitReady(wait, at))) {
        for (const a of due) this.askWake.delete(a.chatId);
        this.asking = (async () => {
          for (const a of due) await this.readAsk(a).then(() => this.askRetry.delete(a.chatId)).catch(error => {
            this.askRetry.set(a.chatId, this.deps.now() + 60_000);
            if (this.state.waits?.some(wait => wait.chat === a.chatId)) this.askWake.add(a.chatId);
            this.deps.log(`feishu: reading ${a.chatId} failed: ${error instanceof Error ? error.message.slice(0, 200) : 'error'}`);
          });
          this.pruneWaits(this.deps.now(), false);
          await this.deliverWaits().catch(() => this.deps.log('feishu: delivering waits failed'));
        })().finally(() => { this.asking = undefined; });
      }
    }
    if (!this.settling && Object.values(this.state.projects).some(state => state.drafts.length)) void this.settle().catch(() => this.deps.log('feishu: settling drafts failed'));
  }

  private save() { if (this.deps.persist !== false) writeState(this.deps.home, this.state); }
  private note(entry: Record<string, unknown>, chat = entry.chat) {
    const project = typeof chat === 'string' ? this.projects.get(chat)?.project : undefined;
    feishuEvent(this.deps.home, this.deps.now(), { ...entry, ...(project ? { chat, ...(project.name ? { group: project.name } : {}) } : {}) });
  }
  // The root of m's reply chain, through history and any messages just read (`more`).
  private topic(m: FeishuMessage, history: FeishuMessage[], more: FeishuMessage[] = []): string {
    const byId = new Map([...history, ...more].map(h => [h.id, h]));
    let id = m.id, parent = m.replyTo;
    for (let i = 0; parent && i < 20; i++) { id = parent; parent = byId.get(parent)?.replyTo; }
    return id;
  }
  private held(state: ProjectChatState, m: FeishuMessage): boolean {
    return state.held.some(h => h.topic === this.topic(m, state.history)) || (!m.replyTo && this.deps.now() < state.looseUntil);
  }

  read(chat = this.deps.config.projects[0]!.chatId): Promise<void> {
    const run = this.projects.get(chat)!;
    if (run.reading) return run.reading;
    run.fetching = true;
    run.reading = this.readProject(run).catch(error => {
      run.retryAt = this.deps.now() + 60_000;
      run.wakeAt ||= run.retryAt;
      throw error;
    }).finally(() => { run.reading = undefined; run.fetching = false; });
    return run.reading;
  }

  private async readProject(run: ProjectRead): Promise<void> {
    const { project, state } = run;
    const { config, lark, now } = this.deps;
    const started = now();
    let firstWait = this.earliestWait(project.chatId);
    if (!state.readAt && !Number.isFinite(firstWait)) {
      const latest = await lark.latest(project.chatId);
      firstWait = this.earliestWait(project.chatId);
      if (!Number.isFinite(firstWait)) {
        state.position = latest?.position ?? 0;
        state.readAt = started;
        run.retryAt = 0;
        run.fetching = false;
        this.state.projects[project.chatId] = state;
        this.note({ event: 'start', position: state.position }, project.chatId);
        this.save();
        return;
      }
    }
    const existing = state.readAt !== 0;
    const since = Math.min(existing ? state.readAt : firstWait, started) - REREAD_MS;
    const messages = (await lark.list(project.chatId, since)).filter(m => m.position > state.position && (existing || messageTime(m.at) > firstWait));
    run.retryAt = 0;
    run.fetching = false;
    this.state.projects[project.chatId] = state;
    let budget = this.waitBudget();
    const pending: FeishuMessage[] = [], asks: FeishuMessage[] = [];
    // Switched since the last read: what came in meanwhile may have come while paused, so
    // none of it is answered (暂停期间的消息恢复后不补回).
    const pause = readPause(this.deps.home), switched = pause.at > state.readAt;
    const paused = pause.paused || switched;
    state.readAt = started;
    for (const m of messages) {
      state.history = [...state.history, m].slice(-HISTORY);
      state.position = Math.max(state.position, m.position);
      const collected = this.collectWaits(project.chatId, m, now(), budget);
      budget = collected.budget;
      const message = { id: m.id, from: m.name || m.sender, position: m.position, content: excerpt(m.content) };
      if (m.senderType === 'app') continue;
      const test = m.sender === config.ownerOpenId && TEST_TAG.test(m.content);
      if (m.sender === config.ownerOpenId && !test && config.botOpenId && m.mentions?.some(x => x.id === config.botOpenId)) {
        asks.push(m);
        this.note({ event: 'owner-ask', message, why: `${callName()}在群里 @ 助手，按${callName()}的话交给任务（暂停也照做）` }, project.chatId);
        continue;
      }
      if (m.sender === config.ownerOpenId && !test) {
        this.ownerSpoke(run, m, pending);
        this.note({ event: 'owner', message, why: `${callName()}在群里说话，这个话题之后不接` }, project.chatId);
        continue;
      }
      const skip = collected.matched ? '有任务在等这个人回复，交给那个任务'
        : paused ? (pause.paused ? '暂停中，只记不回' : '暂停开关刚改过，这一批不补回') : this.held(state, m) && !test ? `${callName()}已经接了这个话题` : smallTalk(m) ? '闲聊客套，不回' : undefined;
      this.note({ event: 'received', message, ...(test ? { test: true } : {}), ...(skip ? { decision: 'skip', why: skip } : {}) }, project.chatId);
      if (!skip) pending.push(test ? { ...m, content: m.content.replace(TEST_TAG, '') } : m);
    }
    state.held = state.held.filter(h => now() - h.at < HELD_MS);
    // Every picture recorded before the read position is saved, and fetched before judging,
    // so the turn can already look a new prototype up.
    if (project.protoDir && messages.length) {
      try { recordPictures(project.protoDir, picturesIn(messages, state.history), now()); } catch (error) {
        this.note({ event: 'picture-failed', why: `图没登记上：${error instanceof Error ? error.message.slice(0, 200) : ''}` }, project.chatId);
      }
    }
    this.save();
    if (project.protoDir) {
      try {
        const { saved, failed } = await fetchPictures(project.protoDir, lark, now());
        for (const file of saved) this.note({ event: 'picture', file }, project.chatId);
        for (const id of failed) this.note({ event: 'picture-failed', message: { id }, why: '图下载失败，下一次读群再试' }, project.chatId);
      } catch (error) { this.note({ event: 'picture-failed', why: error instanceof Error ? error.message.slice(0, 200) : '存图失败' }, project.chatId); }
    }
    for (const ask of asks) await this.ownerAsk(ask, state.history, project, state);
    if (pending.length) await this.judge(run, pending, new Set(pending.filter(m => m.sender === config.ownerOpenId).map(m => m.id)));
    if (project.protoDir && !this.stopped && !readPause(this.deps.home).paused) await this.labelPictures(project, state.history);
  }

  // The kept pictures the judging model has not labelled yet: prototypes go into the prototype
  // index, the rest are deleted after a while; a failed turn leaves them for the next read.
  private async labelPictures(project: FeishuProject, history: FeishuMessage[]): Promise<void> {
    const dir = project.protoDir!, { now } = this.deps;
    try {
      const items = toLabel(dir, now());
      if (items.length) {
        const result = await this.deps.judge(labelPrompt(dir, items, history), project).catch(() => undefined);
        if (this.stopped) return;
        const { prototypes, others, missed } = applyLabels(dir, items, result, now());
        for (const p of prototypes) this.note({ event: 'prototype', message: { id: p.id }, file: p.file, why: `${p.requirement}：${p.why}` }, project.chatId);
        for (const p of others) this.note({ event: 'picture-other', message: { id: p.id }, why: p.why }, project.chatId);
        if (missed.length) this.note({ event: 'picture-label-failed', why: `${missed.length} 张图这次没标出来，稍后再标` }, project.chatId);
      }
      for (const file of cleanInbox(dir, now())) this.note({ event: 'picture-cleaned', file }, project.chatId);
    } catch (error) { this.note({ event: 'picture-label-failed', why: error instanceof Error ? error.message.slice(0, 200) : '标图失败' }, project.chatId); }
  }

  private async readAsk(chat: FeishuAskChat): Promise<void> {
    const { config, lark, now } = this.deps;
    const started = now(), asks = this.state.asks ?? {};
    const existing: AskChatState | undefined = asks[chat.chatId];
    let since = this.earliestWait(chat.chatId);
    if (!existing && !Number.isFinite(since)) {
      // The first read starts from now, as the project group does.
      const latest = await lark.latest(chat.chatId);
      since = this.earliestWait(chat.chatId);
      if (!Number.isFinite(since)) {
        this.state.asks = { ...(this.state.asks ?? {}), [chat.chatId]: { position: latest?.position ?? 0, readAt: started, history: [] } };
        this.note({ event: 'start', chat: chat.chatId, position: latest?.position ?? 0 });
        this.save();
        return;
      }
    }
    const was: AskChatState = existing ?? { position: 0, readAt: since, history: [] };
    const messages = (await lark.list(chat.chatId, Math.min(was.readAt, started) - REREAD_MS)).filter(m => m.position > was.position && (existing || messageTime(m.at) > since));
    const next: AskChatState = { position: was.position, readAt: started, history: was.history, loops: was.loops }, found: FeishuMessage[] = [];
    let budget = this.waitBudget();
    for (const m of messages) {
      next.history = [...next.history, m].slice(-HISTORY);
      next.position = Math.max(next.position, m.position);
      budget = this.collectWaits(chat.chatId, m, now(), budget).budget;
      if (m.senderType !== 'app' && m.sender === config.ownerOpenId && config.botOpenId && m.mentions?.some(x => x.id === config.botOpenId)) found.push(m);
    }
    this.state.asks = { ...(this.state.asks ?? {}), [chat.chatId]: next };
    this.save();
    for (const m of found) {
      this.note({ event: 'owner-ask', chat: chat.chatId, message: { id: m.id, from: m.name || m.sender, position: m.position, content: excerpt(m.content) }, why: `${callName()}在别的群 @ 助手，交给任务` });
      await this.ownerAsk(m, next.history, chat, next);
    }
  }

  // `heya feishu try`: this message, with the same sender's run of messages just before
  // it (one quiet spell's batch, as the daemon would read it), judged and carded as a trial.
  async trial(history: FeishuMessage[], target: FeishuMessage, chat?: string): Promise<void> {
    const run = this.projects.get(chat ?? this.deps.config.projects[0]!.chatId)!;
    const { project, state } = run;
    let start = history.length;
    while (start > 0 && history.length - start < 5 && history[start - 1]!.sender === target.sender) start--;
    const batch = [...history.slice(start), target];
    state.history = [...history, target];
    for (const m of batch) this.note({ event: 'received', message: { id: m.id, from: m.name || m.sender, position: m.position, content: excerpt(m.content) }, test: true }, project.chatId);
    await this.judge(run, batch, new Set(batch.map(m => m.id)));
  }

  // The owner took the topic: what waits on it, judged or not, is the owner's.
  private ownerSpoke(run: ProjectRead, m: FeishuMessage, pending: FeishuMessage[]) {
    const { project, state } = run;
    const { config, now, store } = this.deps;
    const topic = this.topic(m, state.history);
    if (m.replyTo) state.held = [...state.held.filter(h => h.topic !== topic), { topic, at: now() }];
    else state.looseUntil = now() + config.holdMs;
    const theirs = (x: { topic: string; loose: boolean }) => m.replyTo ? x.topic === topic : x.loose;
    for (let i = pending.length - 1; i >= 0; i--) {
      const p = pending[i]!;
      if (!theirs({ topic: this.topic(p, state.history), loose: !p.replyTo })) continue;
      pending.splice(i, 1);
      this.note({ event: 'skip', message: { id: p.id }, why: `判断前${callName()}已经接了这个话题` }, project.chatId);
    }
    for (const draft of [...state.drafts]) {
      if (!theirs({ topic: draft.topic, loose: draft.loose === true })) continue;
      store.voidApproval(draft.approvalId, now());
      this.drop(run, draft, { event: 'voided', why: `${callName()}在群里接了这个话题，草稿作废` });
    }
  }

  private async judge(run: ProjectRead, pending: FeishuMessage[], tests: Set<string>): Promise<void> {
    const { project, state } = run;
    const { config } = this.deps;
    pending = await this.images(project.chatId, pending);
    const history = state.history.filter(h => !pending.some(p => p.id === h.id));
    const result = await this.deps.judge(judgePrompt(config, project, history, pending), project);
    const verdict = result === undefined ? undefined : parseVerdict(result, pending, project.loop !== undefined);
    if (!verdict) {
      this.note({ event: 'judge-failed', messages: pending.map(m => m.id), why: result === undefined ? '判断没跑完（超时或出错），这几条不回' : '判断的输出不是约定的 JSON，这几条不回' }, project.chatId);
      return;
    }
    for (const skip of verdict.skipped) this.note({ event: 'skip', message: { id: skip.id }, why: skip.why }, project.chatId);
    // From the batch itself: history keeps only the last HISTORY messages.
    const batch = new Map(pending.map(m => [m.id, m]));
    for (const reply of verdict.replies) {
      if (this.stopped) return;
      await this.answer(run, reply, batch.get(reply.to)!, tests.has(reply.to) || reply.covers.some(id => tests.has(id)), batch);
    }
  }

  // The images among them, downloaded for the turn to look at; one that fails stays a key.
  private async images<Message extends FeishuMessage>(chat: string, messages: Message[]): Promise<Message[]> {
    const dir = feishuWork(this.deps.config, join(this.deps.home, 'feishu', 'work'), chat);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return Promise.all(messages.map(async m => {
      const key = /^\[Image: (img_[\w-]{1,200})\]$/.exec(m.content.trim())?.[1]
        ?? /!\[Image\]\((img_[\w-]{1,200})\)/.exec(m.content)?.[1];
      if (!key || !/^om_[\w-]{1,100}$/.test(m.id)) return m;
      const image = await this.deps.lark.download(m.id, key, dir, `${m.id}.png`);
      return image ? { ...m, image } : m;
    }));
  }

  // Checked again after the turn: the owner may have spoken or paused meanwhile.
  private evidence(project: FeishuProject) {
    const work = feishuWork(this.deps.config, join(this.deps.home, 'feishu', 'work'), project.chatId);
    return { roots: imageRoots(work, project), cropDir: join(work, 'crops'),
      note: (entry: Record<string, unknown>) => this.note(entry, project.chatId) };
  }

  private async answer(run: ProjectRead, reply: Reply, target: FeishuMessage, trial: boolean, batch: Map<string, FeishuMessage>): Promise<void> {
    const { project, state } = run;
    if (this.stopped) return;
    const why = { kind: reply.kind, why: reply.why, basis: reply.basis, text: reply.text };
    if (!trial && readPause(this.deps.home).paused) { this.note({ event: 'skip', message: { id: reply.to }, ...why, decision: 'skip', why: '判断完时已暂停，不回' }, project.chatId); return; }
    if (!trial && this.held(state, target)) { this.note({ event: 'skip', message: { id: reply.to }, ...why, decision: 'skip', why: `判断完时${callName()}已经接了这个话题` }, project.chatId); return; }
    if (scanText(reply.text).some(f => f.category === 'secret')) { this.note({ event: 'skip', message: { id: reply.to }, kind: reply.kind, decision: 'skip', why: '草稿里有像密钥的内容，不发' }, project.chatId); return; }
    if (reply.kind === 'fix') { await this.loop(run, reply, target, trial, batch); return; }
    const { roots, cropDir, note } = this.evidence(project);
    const { images, rejected } = reply.images?.length
      ? await prepareImages(reply.images, roots, cropDir, note, this.deps.crop) : { images: [], rejected: [] };
    if (this.stopped) return;
    if (reply.images?.length && !trial && (readPause(this.deps.home).paused || this.held(state, target))) { this.note({ event: 'skip', message: { id: reply.to }, ...why, decision: 'skip', why: `准备附图时已暂停或${callName()}已接了这个话题，不回` }, project.chatId); return; }
    //: project work goes out directly, whatever kind; the rest waits for the owner.
    if (reply.project && project.autoSend && !trial && !rejected.length) {
      if (await this.ownerSince(run, this.topic(target, state.history), !target.replyTo) || this.held(state, target) || readPause(this.deps.home).paused) { this.note({ event: 'skip', message: { id: reply.to }, ...why, decision: 'skip', why: `发之前看到${callName()}刚在群里说了话，不回` }, project.chatId); return; }
      if (this.stopped) return;
      for (const image of images) {
        const reason = recheckImage(image, roots);
        if (reason) { rejected.push({ path: safeImagePath(image.path), why: reason }); note({ event: 'image-rejected', ...logImages([image])[0], why: reason }); }
      }
      if (!rejected.length) {
        const key = `heya-${randomBytes(8).toString('hex')}`;
        const sent = await this.deps.lark.reply(reply.to, reply.text, key);
        const results = sent.ok && images.length ? await sendImages(this.deps.lark, reply.to, key, images, roots, note, () => this.stopped) : [];
        this.note({ event: sent.ok ? 'sent' : 'send-failed', message: { id: reply.to }, ...why, ...imageSendLog(images, results), decision: 'auto', ...(sent.ok ? {} : { why: sent.error }) }, project.chatId);
        // What needs the owner's word went out without a card: the owner hears of it.
        if (sent.ok && reply.kind === 'owner' && !this.stopped) this.tell(run, reply, target);
        return;
      }
    }
    const approvedImages = images.filter(image => !rejected.some(issue => issue.path === safeImagePath(image.path)));
    this.card({ chat: project.chatId, id: randomBytes(8).toString('hex'), to: reply.to, covers: reply.covers, topic: this.topic(target, state.history), kind: reply.kind, ...(reply.project ? { project: true } : {}),
      text: reply.text, why: reply.why, basis: reply.basis, createdAt: this.deps.now(), revision: 0, ...(target.replyTo ? {} : { loose: true }), ...(trial ? { trial: true } : {}),
      ...(approvedImages.length ? { images: approvedImages } : {}), ...(rejected.length ? { imageIssues: rejected } : {}),
      asked: `${target.name || '同事'}：${excerpt(target.content, 300)}` });
  }

  // The owner's @: the words go to a task with what they reply to (that sender's run of
  // messages, screenshots downloaded); the topic stays open, its next feedback goes to the same task.
  // The task works in the sending group's folder, by its brief.
  private async ownerAsk(m: FeishuMessage, history: FeishuMessage[], chat: FeishuAskChat, state: AskChatState): Promise<void> {
    const { config, now } = this.deps;
    let words = m.content;
    for (const x of m.mentions ?? []) if (x.name) words = words.split(`@${x.name}`).join('');
    words = words.trim();
    const at = m.replyTo ? history.findIndex(h => h.id === m.replyTo) : -1;
    let start = at;
    while (start > 0 && at - start < 5 && history[start - 1]!.sender === history[at]!.sender) start--;
    const context = at < 0 ? [] : await this.images(chat.chatId, history.slice(start, at + 1));
    const topic = this.topic(m, history);
    if (this.stopped) return;
    if (!this.deps.handoff) { this.note({ event: 'task', message: { id: m.id }, decision: 'trial', why: '没有开任务的入口（试跑），这次不开' }, chat.chatId); return; }
    const existing = state.loops?.find(l => l.topic === topic)?.task;
    const result = await this.deps.handoff({ title: `飞书 @助手：${excerpt(words || m.content, 30)}`, prompt: askPrompt(config, m, words, context, chat), cwd: chat.cwd, ...(existing === undefined ? {} : { existing }) });
    if ('error' in result) { this.note({ event: 'task-failed', message: { id: m.id }, decision: 'skip', why: `开任务失败（${result.error}）` }, chat.chatId); return; }
    state.loops = [...(state.loops ?? []).filter(l => l.topic !== topic), { topic, task: result.id, at: now() }].slice(-50);
    this.note({ event: 'task', message: { id: m.id }, kind: 'ask', text: words, decision: result.id === existing ? 'sent-to-task' : 'task-started', task: result.id }, chat.chatId);
    this.save();
  }

  // Walkthrough feedback: a task changes the page and answers, after the owner approves.
  private async loop(run: ProjectRead, reply: Reply, target: FeishuMessage, trial: boolean, batch: Map<string, FeishuMessage>): Promise<void> {
    const { project, state } = run;
    const { config, now } = this.deps;
    const topic = this.topic(target, state.history), repo = reply.repo && [project.cwd, ...project.dirs].includes(reply.repo) ? reply.repo : project.cwd;
    const why = { kind: 'fix', why: reply.why, basis: reply.basis, text: reply.text, repo };
    if (this.stopped) return;
    if (trial || !this.deps.handoff) { this.note({ event: 'task', message: { id: reply.to }, ...why, decision: 'trial', why: '试跑：会交给走查任务，这次不开' }, project.chatId); return; }
    const existing = state.loops?.find(l => l.topic === topic)?.task;
    // From the batch: it has the downloaded screenshots, and history may have dropped them.
    const messages = reply.covers.map(id => batch.get(id)).filter(m => m !== undefined);
    const result = await this.deps.handoff({ title: `飞书走查：${excerpt(target.content, 30)}`, prompt: loopPrompt(config, project, messages, reply), cwd: repo, ...(existing === undefined ? {} : { existing }) });
    if ('error' in result) { this.note({ event: 'task-failed', message: { id: reply.to }, ...why, decision: 'skip', why: `开走查任务失败（${result.error}），不回` }, project.chatId); return; }
    state.loops = [...(state.loops ?? []).filter(l => l.topic !== topic), { topic, task: result.id, at: now() }].slice(-50);
    this.note({ event: 'task', message: { id: reply.to }, ...why, decision: result.id === existing ? 'sent-to-task' : 'task-started', task: result.id }, project.chatId);
    this.save();
  }

  // The owner may be typing in the group right now; one more read just before sending.
  // Only the owner's taking over counts: an @ to the bot or a test question does not.
  // The position is taken before the read: a concurrent read that moves it on must not hide the owner's message.
  private async ownerSince(run: ProjectRead, topic: string, loose: boolean): Promise<boolean> {
    const { project, state } = run;
    const { config, lark } = this.deps;
    const from = state.position, since = state.readAt - REREAD_MS;
    const newer = (await lark.list(project.chatId, since)).filter(m => m.position > from);
    return newer.some(m => m.sender === config.ownerOpenId && !TEST_TAG.test(m.content) && !(config.botOpenId && m.mentions?.some(x => x.id === config.botOpenId))
      && (m.replyTo ? this.topic(m, state.history, newer) === topic : loose));
  }
  private holds(state: ProjectChatState, draft: { topic: string; loose?: boolean }): boolean {
    return state.held.some(h => h.topic === draft.topic) || (draft.loose === true && this.deps.now() < state.looseUntil);
  }

  private tell(run: ProjectRead, reply: Reply, target: FeishuMessage): void {
    const { project } = run;
    const { store, now } = this.deps, source = `feishu-owner:${reply.to}`;
    store.enqueueNotice(source, { to: this.deps.outlet(), replyTo: source, chunk: 0, chunks: 1, content: redact(say().noticeFeishuDecision(
      target.name, excerpt(target.content, 300), reply.why || '—', reply.text)) }, now());
    this.note({ event: 'told-owner', message: { id: reply.to } }, project.chatId);
  }

  card(input: Omit<Draft, 'approvalId' | 'callId' | 'chat'> & { chat?: string }): void {
    if (this.stopped) return;
    const { config, store, now } = this.deps;
    const draft = { ...input, chat: input.chat ?? this.deps.config.projects[0]!.chatId };
    const { project, state } = this.projects.get(draft.chat)!;
    const asked = draft.asked;
    const callId = `feishu:${draft.id}:${draft.revision}`;
    const minutes = Math.round(config.approvalTtlMs / 60_000), hours = minutes % 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`;
    const kind = draft.kind === 'fact' ? '事实类（查得到出处）' : '要你拍板（改需求、文案、排期、上线或多做）';
    const args = cardArgs(draft);
    const lines = imageCardLines(draft.images ?? [], draft.imageIssues ?? []);
    const attachments = lines.length ? '\n' + lines.join('\n') : '';
    const outlet = this.deps.outlet();
    const approval = store.createApproval(callId, 'feishu-reply', args, outlet, config.approvalTtlMs, now(), () => [
      `${draft.trial ? '【试跑，批了也不会发】' : ''}${project.name ? `「${project.name}」` : ''}飞书群回复等你批：${kind}${project.autoSend && !draft.project ? '；判断为和项目无关或拿不准，所以没直接发' : ''}`,
      `对方 ${asked}`, `判断：${draft.why || '—'}`, `出处：${draft.basis || '—'}`, `草稿${draft.revision ? `（第 ${draft.revision} 次改）` : ''}：`, draft.text, ...lines,
      `批准 = 发到群里；拒绝并写理由 = 照理由改完再给你看；直接拒绝 = 不回。${hours}内有效，过期就不回。`].join('\n'),
    { summary: say().approvalFeishuSummary(excerpt(draft.text, 80)), label: (project.name ? `「${project.name}」` : '') + say().approvalFeishuLabel, why: say().approvalFeishuWhy(project.autoSend, draft.project),
      preview: attachments ? lines.join('\n') + '\n' + draft.text : draft.text,
      ...(attachments ? { completeDetail: true, splitMessage: true } : {}), detail: (project.name ? `「${project.name}」\n` : '') + say().approvalFeishuDetail(asked, draft.kind === 'fact', draft.why || '—', draft.basis || '—', draft.text) + attachments });
    this.state.projects[project.chatId] = state;
    state.drafts.push({ ...draft, approvalId: approval.id, callId });
    this.note({ event: 'draft', message: { id: draft.to }, kind: draft.kind, why: draft.why, basis: draft.basis, text: draft.text, revision: draft.revision, ...(draft.trial ? { test: true } : {}), approval: approval.id, ...(lines.length ? { images: [...logImages(draft.images ?? []).map(image => ({ ...image, result: 'checked' })), ...(draft.imageIssues ?? []).map(issue => ({ ...issue, result: 'rejected' }))] } : {}) }, project.chatId);
    this.save();
    if (draft.images?.length) void this.previewImages(outlet, approval.id, project, draft.images);
  }

  private async previewImages(outlet: string, approval: string, project: FeishuProject, images: NonNullable<Draft['images']>) {
    const { roots, cropDir, note } = this.evidence(project);
    for (const [i, image] of images.entries()) {
      try {
        if (this.stopped || this.deps.store.approval(approval)?.status !== 'pending') return;
        if (recheckImage(image, roots)) throw new Error('Image changed');
        await thumbnail(image.path, cropDir, file => {
          if (this.stopped || this.deps.store.approval(approval)?.status !== 'pending' || recheckImage(image, roots)) return;
          this.deps.store.enqueueImage(`feishu-preview:${approval}:${i}`, outlet, file,
            `飞书审批附图 ${i + 1}（${image.sha256.slice(0, 12)}）`, this.deps.now());
        });
      } catch { note({ event: 'image-preview-failed', approval, ...logImages([image])[0] }); }
    }
  }

  private drop({ state, project }: ProjectRead, draft: Draft, entry: Record<string, unknown>) {
    state.drafts = state.drafts.filter(d => d.id !== draft.id || d.revision !== draft.revision);
    this.note({ message: { id: draft.to }, approval: draft.approvalId, ...entry }, project.chatId);
    this.save();
  }

  // 发 / 改 / 不回: approved, rejected with the owner's words, rejected bare. One run at a
  // time: a second caller waits for the one going on.
  settle(): Promise<void> {
    this.settling ??= this.settleAll().finally(() => { this.settling = undefined; });
    return this.settling;
  }
  private async settleAll(): Promise<void> {
    const { store, now } = this.deps;
    for (const [chat, state] of Object.entries(this.state.projects)) {
      if (this.stopped) return;
      if (this.projects.has(chat) || !state.drafts.length) continue;
      for (const draft of state.drafts) {
        store.voidApproval(draft.approvalId, now());
        this.note({ event: 'voided', chat, message: { id: draft.to }, approval: draft.approvalId, why: '群已从配置移除，草稿作废' });
      }
      state.drafts = [];
      this.save();
    }
    for (const run of this.projects.values()) await this.settleProject(run);
  }

  private async settleProject(run: ProjectRead): Promise<void> {
    const { project, state } = run;
    const { store, now, lark } = this.deps;
    const { roots, cropDir, note } = this.evidence(project);
    for (const draft of [...state.drafts]) {
      if (this.stopped) return;
      const row = store.approval(draft.approvalId);
      if (!row) { this.drop(run, draft, { event: 'expired', why: '审批记录不见了，不回' }); continue; }
      if (row.status === 'pending' && row.expiresAt <= now()) { store.expireApproval(draft.approvalId, now()); continue; }
      if (row.status === 'pending') continue;
      if (row.status === 'approved') {
        const use = () => draft.chat === project.chatId && store.useApproval(draft.callId, 'feishu-reply', cardArgs(draft), now());
        const images = draft.images ?? [];
        if ((!images.length || draft.trial) && !use()) { this.drop(run, draft, { event: 'expired', why: '批准已过期或已用过，不回' }); continue; }
        if (draft.trial) { this.drop(run, draft, { event: 'trial-approved', decision: 'approved', text: draft.text, why: `试跑：${callName()}批了，按约定不发` }); continue; }
        // The owner may have taken the topic in the group before heya read it.
        // Checked again after the read: a read meanwhile may have seen the owner and dropped the draft.
        const taken = this.holds(state, draft) || await this.ownerSince(run, draft.topic, draft.loose === true);
        if (taken || this.holds(state, draft) || !state.drafts.includes(draft)) { this.drop(run, draft, { event: 'voided', decision: 'approved', why: `批准时${callName()}已在群里接了这个话题，不发` }); continue; }
        if (scanText(draft.text).some(f => f.category === 'secret')) { this.drop(run, draft, { event: 'skip', decision: 'approved', why: '草稿里有像密钥的内容，不发' }); continue; }
        if (this.stopped) return;
        if (changedImages(images, roots, note)) {
          store.voidApproval(draft.approvalId, now());
          this.drop(run, draft, { event: 'voided', decision: 'approved', why: '审批后附图已变化，整条不发，请重新核对', images: logImages(images) });
          continue;
        }
        if (images.length && !use()) { this.drop(run, draft, { event: 'expired', why: '批准已过期或已用过，不回' }); continue; }
        const key = `heya-${draft.id}-${draft.revision}`;
        const sent = await lark.reply(draft.to, draft.text, key);
        const results = sent.ok && images.length ? await sendImages(lark, draft.to, key, images, roots, note, () => this.stopped) : [];
        this.drop(run, draft, { event: sent.ok ? 'sent' : 'send-failed', decision: 'approved', kind: draft.kind, ...imageSendLog(images, results), text: draft.text, ...(sent.ok ? {} : { why: sent.error }) });
        continue;
      }
      if (row.status === 'rejected') {
        const words = store.approvalReason(draft.approvalId);
        if (!words) { this.drop(run, draft, { event: 'declined', decision: 'rejected', why: `${callName()}选了不回` }); continue; }
        if (draft.revision >= REVISIONS) { this.drop(run, draft, { event: 'declined', decision: 'rejected', words, why: `改了 ${REVISIONS} 次还没批，不再改，不回` }); continue; }
        this.drop(run, draft, { event: 'revise', decision: 'rejected', words, why: `${callName()}要改` });
        const result = await this.deps.judge(revisePrompt(this.deps.config, project, state.history, draft, words), project);
        const revised = result === undefined ? undefined : parseRevision(result);
        if (this.stopped) return;
        if (this.holds(state, draft) || await this.ownerSince(run, draft.topic, draft.loose === true) || this.holds(state, draft)) {
          this.note({ event: 'skip', message: { id: draft.to }, why: `改稿时${callName()}在群里接了这个话题，不再出卡` }, project.chatId); continue;
        }
        if (this.stopped) return;
        if (!revised) { this.note({ event: 'revise-failed', message: { id: draft.to }, why: '改稿没跑完或输出不对，不回' }, project.chatId); continue; }
        if (scanText(revised.text).some(f => f.category === 'secret')) { this.note({ event: 'skip', message: { id: draft.to }, why: '改好的草稿里有像密钥的内容，不发' }, project.chatId); continue; }
        const { images: requests, ...wordsRevised } = revised;
        const evidence = requests && await prepareImages(requests, roots, cropDir, note, this.deps.crop);
        if (evidence && (this.stopped || this.holds(state, draft) || await this.ownerSince(run, draft.topic, draft.loose === true)
          || this.stopped || this.holds(state, draft))) { this.note({ event: 'skip', message: { id: draft.to }, why: `改稿准备附图时${callName()}在群里接了这个话题，不再出卡` }, project.chatId); continue; }
        this.card({ ...draft, ...wordsRevised, ...(evidence ? { images: evidence.images, imageIssues: evidence.rejected } : {}),
          id: draft.id, revision: draft.revision + 1, createdAt: now() });
        continue;
      }
      this.drop(run, draft, { event: row.status === 'expired' ? 'expired' : 'voided', decision: row.status, why: '过期没批或被作废，不回' });
    }
  }

  // The owner's direct message to the bot: 暂停 / 恢复 / 状态.
  private async ownerCommand(event: FeishuEvent): Promise<void> {
    const { home, now, lark } = this.deps;
    const text = event.content.trim();
    const pause = /^(?:暂停|pause\b|stop\b)/iu.test(text), resume = /^(?:恢复|继续|resume\b|start\b)/iu.test(text), status = /^(?:状态|status\b)/iu.test(text);
    if (!pause && !resume && !status) return;
    if (pause || resume) setPause(home, pause, 'feishu-dm', now());
    const paused = readPause(home).paused;
    const answer = status ? `群里的自动回复现在${paused ? '暂停着' : '开着'}，${[...this.projects.values()].map(({ project, state }) => `\n${project.name ?? project.chatId}：${project.autoSend ? '直接发' : '先审批'}，${state.drafts.length} 条草稿等你批`).join('')}`
      : pause ? '好，群里的自动回复暂停了：新消息只记日志，不判断也不回。等你批的草稿照旧有效。发「恢复」接着回。'
        : '好，群里的自动回复恢复了。暂停期间的消息不补回。';
    const sent = await lark.reply(event.id, answer, `heya-cmd-${event.id.slice(-30)}`);
    if (!sent.ok) this.deps.log(`feishu: answering the owner's ${status ? 'status' : pause ? 'pause' : 'resume'} failed`);
  }
}
