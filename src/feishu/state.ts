import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';
import { redact } from '../security/redact.ts';
import type { FeishuConfig } from './config.ts';
import type { DraftImage } from './images.ts';
import type { FeishuMessage } from './lark.ts';

// What the Feishu watcher keeps between runs, in $HEYA_HOME/feishu/: `pause.json`
// (the owner's switch; `heya feishu pause|resume` and the owner's direct message to
// the bot write it) and `state.json` (only the watcher writes it). Every message
// and every decision goes to logs/feishu.jsonl, redacted.
export type Draft = {
  id: string; chat: string; approvalId: string; callId: string; to: string;
  // Who asked and what, as the card shows it; the approval's digest binds it with the text.
  asked: string; covers: string[]; topic: string;
  // The message it answers was outside any reply thread.
  loose?: boolean;
  kind: 'fact' | 'owner'; project?: boolean; text: string; why: string; basis: string; createdAt: number; revision: number;
  // `heya feishu try`: the card shows a draft and nothing is sent, whatever the owner clicks.
  trial?: boolean;
  images?: DraftImage[];
  imageIssues?: { path: string; why: string }[];
};
export type ProjectChatState = {
  // The last message handled (Feishu's message_position) and when the group was last read.
  position: number; readAt: number;
  // Topics the owner took over: the root of a reply thread, kept a week.
  held: { topic: string; at: number }[];
  // Until then, a colleague's message outside any reply thread is the owner's too.
  looseUntil: number;
  drafts: Draft[];
  // The walkthrough task each topic went to: its next feedback goes there while it is open.
  loops?: { topic: string; task: number; at: number }[];
  history: FeishuMessage[];
}
export type FeishuState = {
  projects: Record<string, ProjectChatState>;
  // The other groups (askChats), by chat ID: where each was read to, its last messages.
  asks?: Record<string, AskChatState>;
  waits?: AskWait[];
};
export type AskChatState = Pick<ProjectChatState, 'position' | 'readAt' | 'history' | 'loops'>;
export type AskWait = { task: number; chat: string; sender: string; position: number; since: number; expires: number;
  pending: (FeishuMessage & { truncated?: true })[]; omitted?: number; quietUntil: number };
export type Pause = { paused: boolean; at: number; by: string };

const dir = (home: string) => join(home, 'feishu');
export const feishuLog = (home: string) => join(home, 'logs', 'feishu.jsonl');
const read = <T>(path: string): T | undefined => {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return undefined; }
};
const write = (home: string, name: string, value: unknown) => {
  mkdirSync(dir(home), { recursive: true, mode: 0o700 });
  atomicWritePrivate(join(dir(home), name), JSON.stringify(value, null, 1) + '\n');
};

export const readPause = (home: string): Pause => read<Pause>(join(dir(home), 'pause.json')) ?? { paused: false, at: 0, by: '' };
export function setPause(home: string, paused: boolean, by: string, now: number): void {
  write(home, 'pause.json', { paused, at: now, by } satisfies Pause);
  feishuEvent(home, now, { event: paused ? 'pause' : 'resume', by });
}
export const freshProject = (): ProjectChatState => ({ position: 0, readAt: 0, held: [], looseUntil: 0, drafts: [], history: [] });

export function readState(home: string, projects?: FeishuConfig['projects']): FeishuState | undefined {
  const raw = read<Partial<FeishuState & ProjectChatState>>(join(dir(home), 'state.json'));
  if (!raw) return;
  const { asks, waits, position, readAt, history, held, looseUntil, drafts, loops } = raw;
  const state = { projects: raw.projects ?? {}, asks, waits };
  if (!projects) return state;
  const first = projects[0]?.chatId;
  const legacyLoops = raw.projects ? undefined : loops;
  if (!raw.projects && first && (position !== undefined || legacyLoops)) {
    state.projects[first] = { ...freshProject(), position: position ?? 0, readAt: readAt ?? 0, history: history ?? [], held: held ?? [],
      looseUntil: looseUntil ?? 0, drafts: drafts ?? [], loops };
  }
  for (const { chatId } of projects) {
    const ask = asks?.[chatId];
    if (!state.projects[chatId] && ask) {
      const { position, readAt, history } = ask;
      state.projects[chatId] = { ...freshProject(), position, readAt, history, loops: ask.loops ?? legacyLoops?.slice() };
    }
    if (state.projects[chatId]) {
      state.projects[chatId].drafts = state.projects[chatId].drafts.map(draft => ({ ...draft, chat: draft.chat ?? first! }));
    }
    if (asks) delete asks[chatId];
  }
  if (asks && legacyLoops) {
    for (const ask of Object.values(asks)) ask.loops ??= legacyLoops.slice();
  }
  return state;
}
export const writeState = (home: string, state: FeishuState) => write(home, 'state.json', state);

// One line per event: what came in, how it was judged, what went out or why nothing did.
export function feishuEvent(home: string, now: number, entry: Record<string, unknown>): void {
  mkdirSync(join(home, 'logs'), { recursive: true, mode: 0o700 });
  appendFileSync(feishuLog(home), redact(JSON.stringify({ at: new Date(now).toISOString(), ...entry })) + '\n', { mode: 0o600 });
}
export function readLog(home: string, count: number): Record<string, unknown>[] {
  let text = '';
  try { text = readFileSync(feishuLog(home), 'utf8'); } catch { return []; }
  return text.trimEnd().split('\n').slice(-count).flatMap(line => {
    try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; }
  });
}
