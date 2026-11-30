import type { ReviewSource } from '../config/index.ts';
import type { CollectDeps, ExecResult, Failure } from './collect.ts';
import { chatgptParse, toMillis, type ChatgptConversation, type ParsedDays } from './parse.ts';
function category(r: ExecResult): Failure {
  if (r.failure === 'timeout') return 'timeout';
  if (/rate-limited|HTTP 429|Too many requests/i.test(r.stderr)) return 'rate-limited';
  if (/Not signed in|HTTP 40[13]/i.test(r.stderr)) return 'not-signed-in';
  if (r.failure === 'enoent' || /not connected|no (connected )?profile|Chrome is not running|ECONNREFUSED/i.test(r.stderr)) return 'unreachable';
  return 'failed';
}
export async function collectChatgpt(source: Extract<ReviewSource, { kind: 'chatgpt' }>, days: Set<string>, timezone: string, earliest: number, deps: CollectDeps, absorb: (r: ParsedDays) => void): Promise<void> {
  let calls = 0;
  const call = async (args: string[]): Promise<unknown> => {
    if (calls++) await deps.sleep(2000);
    const r = await deps.exec(source.chromeUseBin, ['site', ...args], { timeoutMs: 60000 });
    if (r.code !== 0 || r.signal || r.failure) throw category(r);
    let json: unknown; try { json = JSON.parse(r.stdout); } catch { throw 'failed'; }
    if (json && typeof json === 'object' && 'error' in json) {
      const status = Number((json as { status?: unknown }).status); throw status === 429 ? 'rate-limited' : status === 401 || status === 403 ? 'not-signed-in' : 'failed';
    }
    return json;
  };
  const conversations = new Map<string, { id: string }>();
  for (let offset = 0; ; offset += 100) {
    const json = await call(['chatgpt/conversations', '--limit', '100', '--offset', String(offset)]);
    const page = (Array.isArray(json) ? json : (json as { items?: unknown; conversations?: unknown } | null)?.items ?? (json as { conversations?: unknown } | null)?.conversations);
    if (!Array.isArray(page)) throw 'failed';
    let oldest = Infinity;
    for (const raw of page) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') throw 'failed';
      const updated = toMillis(raw.updated); if (updated === undefined) throw 'failed'; oldest = Math.min(oldest, updated);
      if (updated >= earliest) conversations.set(raw.id, { id: raw.id });
      if (conversations.size > 300) throw 'failed';
    }
    if (page.length < 100 || oldest < earliest) break;
  }
  for (const { id } of conversations.values()) {
    const json = await call(['chatgpt/conversation', id]);
    if (!json || typeof json !== 'object' || !Array.isArray((json as ChatgptConversation).messages)) throw 'failed';
    absorb(chatgptParse({ ...(json as ChatgptConversation), id }, { days, timezone }));
  }
}
