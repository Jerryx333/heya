// Free sources (docs/proposals/free-sources.md): a desktop app the friend signs in
// to with their own account, whose free model Claude Code then uses through the bridge
// (bridge.ts). This file is the one place that knows a source's paths, address and models.
// WorkBuddy is not here: its sign-in lives only in its app's memory (: no such ways).
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants } from 'node:fs';
import { join } from 'node:path';

export type FreeSourceId = 'xhz';
export type FreeSource = {
  id: FreeSourceId;
  label: string;
  upstream: string;            // the OpenAI-compatible base, https; tests swap fetch, not this
  models: readonly string[];   // the free models let through; any other is refused, never replaced
  authFile(home: string): string;
  app: string;                 // where the desktop app is installed
  download: string;            // its official page
};

export const FREE_SOURCES: Readonly<Record<FreeSourceId, FreeSource>> = {
  xhz: {
    id: 'xhz', label: '小浣熊',
    upstream: 'https://xiaohuanxiong.com/api/web/llm/v2',
    // 默认 SenseNova Flash；菜单和当前倍率从官方目录同步。
    models: ['sn-sensenova-6-8-flash', 'sn-sensenova-6-8-flash-lite', 'sn-deepseek-v4-1-flash-1017', 'sn-glm-5-3-flash', 'sn-glm-5-3', 'sn-kimi-k3'],
    authFile: home => join(home, 'Library', 'Application Support', 'office-raccoon', 'agent', 'config', 'auth.json'),
    app: '/Applications/商汤小浣熊.app',
    download: 'https://xiaohuanxiong.com',
  },
};

export const isFreeSource = (value: unknown): value is FreeSourceId => typeof value === 'string' && Object.hasOwn(FREE_SOURCES, value);

export type TokenRead = { ok: true; token: string } | { ok: false; why: 'missing' | 'unreadable' };
const MAX_AUTH = 64 * 1024;

// The source's sign-in, read afresh each time (the app writes a new one when the friend
// signs in again; one not yet expired can be revoked, so its expiry says nothing). A
// plain file of this user's only, no link; read through the one descriptor it was
// checked on. The app may be writing it: a half file is read once more.
export function readToken(source: FreeSource, home: string): TokenRead {
  for (let attempt = 0; ; attempt++) {
    const read = readOnce(source.authFile(home));
    if (read.ok || read.why === 'missing' || attempt >= 1) return read;
  }
}

function readOnce(path: string): TokenRead {
  let fd: number;
  try {
    if (lstatSync(path).isSymbolicLink()) return { ok: false, why: 'unreadable' };
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    return { ok: false, why: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_AUTH || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) return { ok: false, why: 'unreadable' };
    const buffer = Buffer.alloc(stat.size);
    let at = 0;
    while (at < buffer.length) {
      const n = readSync(fd, buffer, at, buffer.length - at, at);
      if (n === 0) break;
      at += n;
    }
    const token = (JSON.parse(buffer.subarray(0, at).toString('utf8')) as { access_token?: unknown }).access_token;
    // Signed out: the app keeps the file and empties the token (or drops it).
    if (typeof token !== 'string' || !token.trim()) return { ok: false, why: 'missing' };
    if (/[\s\p{Cc}]/u.test(token.trim()) || token.length > 16384) return { ok: false, why: 'unreadable' };
    return { ok: true, token: token.trim() };
  } catch {
    return { ok: false, why: 'unreadable' };
  } finally {
    closeSync(fd);
  }
}
