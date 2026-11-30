import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const cache = new Map<string, { stamp: string; identity?: string }>();

export function codexSubscriptionIdentity(home: string): string | undefined {
  const path = join(home, 'auth.json');
  try {
    const stat = statSync(path, { bigint: true });
    const stamp = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
    const cached = cache.get(path);
    if (cached?.stamp === stamp) return cached.identity;
    if (stat.size > 1024n * 1024n) return undefined;
    const id: unknown = JSON.parse(readFileSync(path, 'utf8')).tokens?.account_id;
    const identity = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
      ? createHash('sha256').update('heya-chatgpt-account-v1\0').update(id).digest('hex') : undefined;
    if (cache.size >= 100) cache.clear();
    cache.set(path, { stamp, identity });
    return identity;
  } catch {
    cache.delete(path);
    return undefined;
  }
}
