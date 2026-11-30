import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { DEFAULT_LAUNCHD_PATH } from '../config/index.ts';

// heya's side of lark-cli, the Feishu bot. The bot's own credentials stay
// with lark-cli; heya passes no secret and reads none.
export type FeishuMessage = {
  id: string; position: number; at: string; sender: string; name: string;
  // 'user' for people, 'app' for bots (heya's among them).
  senderType: string; type: string; content: string; replyTo?: string;
  // Where heya downloaded the message's image for the judging turn to look at.
  image?: string;
  // Who the message @-mentions.
  mentions?: { id: string; name: string }[];
};
// What the event stream says: a group message only wakes heya, which then reads
// the group by position; a direct message to the bot is the owner's switch.
export type FeishuEvent = { chatId: string; chatType: string; sender: string; id: string; content: string };
export type MessageTarget = { chatId: string; sender: string; name: string; senderType: string };
export type Lark = {
  // The group's messages from `since` (ms) on, oldest first.
  list(chatId: string, since: number): Promise<FeishuMessage[]>;
  latest(chatId: string): Promise<FeishuMessage | undefined>;
  // Sent as the bot, as a reply to `messageId`; the key makes a retry a no-op.
  reply(messageId: string, text: string, key: string): Promise<{ ok: true; id?: string } | { ok: false; error: string }>;
  replyImage(messageId: string, absPath: string, key: string): ReturnType<Lark['reply']>;
  // The group and sender of the message an agent is replying to; none when unknown.
  chatOf(messageId: string): Promise<MessageTarget | undefined>;
  // The message's image into `dir` as `name`; its path, or none.
  download(messageId: string, fileKey: string, dir: string, name: string, type?: 'image' | 'file'): Promise<string | undefined>;
  consume(chatIds: readonly string[], onEvent: (event: FeishuEvent) => void, onExit: (code: number | null) => void): { stop(): void };
};

const env = (bin: string): NodeJS.ProcessEnv => ({ HOME: process.env.HOME, LANG: process.env.LANG ?? 'en_US.UTF-8',
  // lark-cli is a node script: the node heya runs on comes first.
  PATH: [dirname(process.execPath), dirname(bin), process.env.PATH ?? DEFAULT_LAUNCHD_PATH].join(':') });

export function parseMessage(raw: unknown): FeishuMessage | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>, sender = (m.sender ?? {}) as Record<string, unknown>;
  const position = Number(m.message_position);
  if (typeof m.message_id !== 'string' || !Number.isSafeInteger(position) || m.deleted === true) return undefined;
  return { id: m.message_id, position, at: String(m.create_time ?? ''), sender: String(sender.id ?? ''), name: String(sender.name ?? ''),
    senderType: String(sender.sender_type ?? ''), type: String(m.msg_type ?? ''), content: String(m.content ?? ''),
    ...(typeof m.reply_to === 'string' && m.reply_to ? { replyTo: m.reply_to } : {}),
    ...(Array.isArray(m.mentions) && m.mentions.length ? { mentions: (m.mentions as Record<string, unknown>[]).filter(x => typeof x?.id === 'string')
      .map(x => ({ id: x.id as string, name: String(x.name ?? '') })) } : {}) };
}

function run(bin: string, args: string[], timeoutMs = 60_000, cwd?: string): Promise<{ code: number; stdout: string }> {
  return new Promise(resolve => {
    const child = execFile(bin, args, { env: env(bin), ...(cwd ? { cwd } : {}), encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout ?? '' }));
    child.stdin?.end();
  });
}
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function larkCli(bin: string): Lark {
  const page = async (chatId: string, order: 'asc' | 'desc', extra: string[]) => {
    const { code, stdout } = await run(bin, ['im', '+chat-messages-list', '--as', 'bot', '--chat-id', chatId, '--order', order, '--no-reactions', ...extra]);
    if (code !== 0) throw new Error(`lark-cli chat-messages-list exited ${code}`);
    const data = (JSON.parse(stdout) as { data?: { messages?: unknown[]; has_more?: boolean; page_token?: string } }).data ?? {};
    return { messages: (data.messages ?? []).map(parseMessage).filter(m => m !== undefined), more: data.has_more === true ? data.page_token : undefined };
  };
  return {
    async list(chatId, since) {
      const all: FeishuMessage[] = [];
      let token: string | undefined;
      for (let i = 0; i < 20; i++) {
        const got = await page(chatId, 'asc', ['--start', iso(since), '--page-size', '50', ...(token ? ['--page-token', token] : [])]);
        all.push(...got.messages);
        token = got.more;
        if (!token) break;
      }
      return all.sort((a, b) => a.position - b.position);
    },
    async latest(chatId) { return (await page(chatId, 'desc', ['--page-size', '1'])).messages[0]; },
    async reply(messageId, text, key) {
      const { code, stdout } = await run(bin, ['im', '+messages-reply', '--as', 'bot', '--message-id', messageId, '--text', text, '--idempotency-key', key]);
      let out: { ok?: boolean; data?: { message_id?: string }; error?: { message?: string } } = {};
      try { out = JSON.parse(stdout) as typeof out; } catch { /* Not JSON: a failure below. */ }
      if (code === 0 && out.ok !== false) return { ok: true, ...(out.data?.message_id ? { id: out.data.message_id } : {}) };
      return { ok: false, error: `lark-cli exited ${code}${out.error?.message ? `: ${out.error.message.slice(0, 200)}` : ''}` };
    },
    async replyImage(messageId, absPath, key) {
      const { code, stdout } = await run(bin, ['im', '+messages-reply', '--as', 'bot', '--message-id', messageId,
        '--image', basename(absPath), '--idempotency-key', key], 60_000, dirname(absPath));
      if (code === 0) {
        try { if (JSON.parse(stdout).ok !== false) return { ok: true }; } catch { /* Unexpected output. */ }
      }
      return { ok: false, error: `lark-cli image reply failed (exit ${code})` };
    },
    async chatOf(messageId) {
      const { code, stdout } = await run(bin, ['im', '+messages-mget', '--as', 'bot', '--message-ids', messageId, '--no-reactions'], 30_000);
      if (code !== 0) return undefined;
      try {
        const [m] = (JSON.parse(stdout) as { data?: { messages?: { message_id?: unknown; chat_id?: unknown; sender?: { id?: unknown; name?: unknown; sender_type?: unknown } }[] } }).data?.messages ?? [];
        if (m?.message_id !== messageId || typeof m.chat_id !== 'string') return;
        return { chatId: m.chat_id, sender: String(m.sender?.id ?? ''), name: String(m.sender?.name ?? ''), senderType: String(m.sender?.sender_type ?? '') };
      } catch { return undefined; }
    },
    async download(messageId, fileKey, dir, name, type = 'image') {
      // lark-cli takes only a path relative to where it runs.
      const { code } = await run(bin, ['im', '+messages-resources-download', '--as', 'bot', '--message-id', messageId, '--file-key', fileKey, '--type', type, '--output', name], 60_000, dir);
      return code === 0 && existsSync(join(dir, name)) ? join(dir, name) : undefined;
    },
    consume(chatIds, onEvent, onExit) {
      const jq = `select(.chat_type=="p2p" or (.chat_id as $c | any(${JSON.stringify(chatIds)}[]; . == $c))) | {chatId: .chat_id, chatType: .chat_type, sender: .sender_id, id: .message_id, content: .content}`;
      // An unbounded run ends on stdin's EOF, so stdin stays open.
      const child = spawn(bin, ['event', 'consume', 'im.message.receive_v1', '--as', 'bot', '--quiet', '--jq', jq], { env: env(bin), stdio: ['pipe', 'pipe', 'ignore'] });
      createInterface({ input: child.stdout }).on('line', line => {
        try {
          const e = JSON.parse(line) as Record<string, unknown>;
          if (typeof e.id === 'string') onEvent({ chatId: String(e.chatId ?? ''), chatType: String(e.chatType ?? ''), sender: String(e.sender ?? ''), id: e.id, content: String(e.content ?? '') });
        } catch { /* Not an event line. */ }
      });
      child.on('error', () => onExit(null));
      child.on('exit', code => onExit(code));
      return { stop: () => { child.kill('SIGTERM'); } };
    },
  };
}
