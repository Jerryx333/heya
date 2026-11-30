import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { validateFeishu, type FeishuConfig, type FeishuProject } from '../src/feishu/config.ts';
import type { ImageRequest } from '../src/feishu/images.ts';
import type { Judge } from '../src/feishu/judge.ts';
import type { FeishuEvent, FeishuMessage, Lark } from '../src/feishu/lark.ts';
import { readLog, readState } from '../src/feishu/state.ts';
import { FeishuWatcher } from '../src/feishu/watch.ts';

export const OWNER = 'ou_owner', GEMA = 'ou_gema', CHAT = 'oc_group', OUTLET = 'owner-dm';
export const config = validateFeishu({ chatId: CHAT, ownerOpenId: OWNER, lark: '/bin/lark-cli', cwd: '/tmp', quietMs: 1000 })!;

type Verdicts = Record<string, { kind: 'fact' | 'owner' | 'fix'; text: string; repo?: string; covers?: string[]; project?: boolean; images?: ImageRequest[] } | 'skip'>;
export function fixture(t: { after(fn: () => void): void }, overrides: Partial<FeishuConfig & FeishuProject> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-feishu-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  let clock = 1_800_000_000_000, position = 10;
  const messages: FeishuMessage[] = [], sent: { to: string; text: string; key: string }[] = [], prompts: string[] = [];
  const sentImages: { to: string; path: string; key: string; afterTexts: number }[] = [];
  let onEvent: ((event: FeishuEvent) => void) | undefined;
  const verdicts: Verdicts = {};
  let revision: string | undefined;
  const reads = { count: 0, fail: false, chats: [] as string[] };
  const downloads: string[] = [];
  const hooks: { revise?: () => Promise<void>; list?: (chat: string) => Promise<void>; judge?: (project: FeishuProject) => Promise<void>; label?: (prompt: string) => Promise<string | undefined> } = {};
  // Which group each message is in; the project group unless said.
  const chatOf = new Map<string, string>(), inChat = (chat: string) => messages.filter(m => (chatOf.get(m.id) ?? CHAT) === chat);
  const watched: string[][] = [];
  const lark: Lark = {
    list: async (chat, since) => { reads.count++; reads.chats.push(chat); await hooks.list?.(chat); if (reads.fail) throw new Error('lark-cli exited 1'); return inChat(chat).filter(m => Number(m.at) >= since - 60_000); },
    latest: async chat => inChat(chat).at(-1) ?? { id: 'om_0', position, at: String(clock), sender: GEMA, name: 'Gema', senderType: 'user', type: 'text', content: 'old' },
    reply: async (to, text, key) => { sent.push({ to, text, key }); return { ok: true, id: `om_sent${sent.length}` }; },
    replyImage: async (to, path, key) => { sentImages.push({ to, path, key, afterTexts: sent.length }); return { ok: true }; },
    chatOf: async id => { const m = messages.find(message => message.id === id); return m && { ...m, chatId: chatOf.get(id) ?? CHAT }; },
    download: async (id, key, dir, name) => { downloads.push(key); return key === 'img_bad' ? undefined : join(dir, name); },
    consume: (chats, handler) => { watched.push([...chats]); onEvent = handler; return { stop: () => {} }; },
  };
  const judged: FeishuProject[] = [];
  const judge: Judge = async (prompt, project) => {
    judged.push(project);
    prompts.push(prompt);
    await hooks.judge?.(project);
    if (prompt.includes('用户要你改')) { await hooks.revise?.(); return revision; }
    if (prompt.includes('{"labels":')) return hooks.label ? hooks.label(prompt) : '{"labels":[]}';
    const block = prompt.split('要判的新消息：')[1] ?? '';
    const ids = [...block.matchAll(/id=(om_\w+)/g)].map(m => m[1]!);
    const replies = ids.flatMap(id => { const v = verdicts[id]; return v && v !== 'skip' ? [{ to: id, covers: v.covers ?? [id], kind: v.kind, project: v.project ?? true, text: v.text, why: '理由', basis: 'docs/prd.md:3', ...(v.repo ? { repo: v.repo } : {}), images: v.images }] : []; });
    return JSON.stringify({ replies, skipped: ids.filter(id => !verdicts[id] || verdicts[id] === 'skip').map(id => ({ id, why: '闲聊' })) });
  };
  const logs: string[] = [];
  const tasks: { title: string; prompt: string; cwd: string; existing?: number }[] = [];
  const pokes: number[] = [];
  const { autoSend, dirs, loop, protoDir, ...shared } = overrides;
  const projects = shared.projects ?? [{ ...config.projects[0]!, ...(autoSend === undefined ? {} : { autoSend }), ...(dirs ? { dirs } : {}), ...(protoDir ? { protoDir } : {}), ...(loop ? { loop } : {}) }];
  const makeWatcher = (current = { ...config, ...shared, projects }) => new FeishuWatcher({ home, config: current, store, lark, judge, outlet: () => OUTLET, now: () => clock, log: line => logs.push(line),
    poke: () => pokes.push(clock), handoff: task => { tasks.push(task); return { id: task.existing ?? 300 + tasks.length }; } });
  let watcher = makeWatcher();
  const say = (sender: string, content: string, replyTo?: string, mentions?: FeishuMessage['mentions'], chat = CHAT) => {
    const m: FeishuMessage = { id: `om_${++position}`, position, at: String(clock), sender, name: sender === OWNER ? 'example-user' : 'Gema', senderType: 'user', type: 'text', content,
      ...(replyTo ? { replyTo } : {}), ...(mentions ? { mentions } : {}) };
    messages.push(m);
    if (chat !== CHAT) chatOf.set(m.id, chat);
    onEvent?.({ chatId: chat, chatType: 'group', sender, id: m.id, content });
    return m.id;
  };
  // Starts from now, as the first run does; then each round reads what was said.
  const round = async () => { clock += 2000; watcher.tick(clock); await watcher.settled(); await watcher.settle(); };
  const cards = (chat = CHAT) => (readState(home)?.projects[chat]?.drafts ?? []);
  const decide = (decision: 'approve' | 'reject', reason?: string) => {
    const draft = cards().at(-1)!;
    assert.ok(store.decideApproval(draft.approvalId, decision, OUTLET, OUTLET, clock, reason, 'app'));
  };
  const log = () => readLog(home, 1000);
  watcher.start();
  return { hooks, watched, judged, clock: () => clock, downloads, tasks, reads, home, store, messages, sent, sentImages, lark, prompts, verdicts, get watcher() { return watcher; }, pokes, say, round, cards, decide, log, logs,
    restart: (current?: FeishuConfig) => { watcher.stop(); watcher = makeWatcher(current); watcher.start(); },
    setRevision: (text: string, images?: ImageRequest[]) => { revision = JSON.stringify({ text, basis: 'b', images }); }, advance: (ms: number) => { clock += ms; } };
}
