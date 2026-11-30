import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

type Limit = { used: number; resetsAt: number | null } | null;

function rateObject(value: unknown): Record<string, unknown> {
  if (!value || (Array.isArray(value) && value.length === 0)) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid rate limits');
  return value as Record<string, unknown>;
}

function limit(value: unknown): Limit {
  const { used_percentage: used, resets_at: resetsAt } = rateObject(value);
  return typeof used === 'number' ? { used: used || 0, resetsAt: typeof resetsAt === 'number' ? resetsAt || 0 : null } : null;
}

export async function statusline(): Promise<void> {
  const home = process.env.HEYA_HOME;
  if (!home) return;
  const chunks: Buffer[] = [];
  // A complete JSON value can be used even when the caller keeps stdin open.
  const deadline = setTimeout(() => {
    saveLimits(home, Buffer.concat(chunks));
    process.exit(0);
  }, 2000);
  try {
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 1024 * 1024) { process.stdin.destroy(); return; }
      chunks.push(Buffer.from(chunk));
    }
    saveLimits(home, Buffer.concat(chunks));
  } catch { /* An interrupted stream may have a partial value. */ }
  finally { clearTimeout(deadline); }
}

function saveLimits(home: string, input: Buffer): void {
  try {
    const data = JSON.parse(input.toString('utf8'));
    const rates = rateObject(data?.rate_limits);
    const kept = { week: limit(rates?.seven_day), fiveHour: limit(rates?.five_hour) };
    if (kept.week || kept.fiveHour) {
      const path = join(home, 'claude-rate-limits.json');
      let unchanged = false;
      try {
        unchanged = isDeepStrictEqual(JSON.parse(readFileSync(path, 'utf8')), kept) && Date.now() - statSync(path).mtimeMs < 60_000;
      } catch { /* Missing or unreadable cache. */ }
      if (!unchanged) {
        const temp = `${path}.${randomBytes(12).toString('hex')}.tmp`;
        try {
          writeFileSync(temp, JSON.stringify(kept), { flag: 'wx' });
          renameSync(temp, path);
        } finally {
          try { unlinkSync(temp); } catch { /* Renamed or never created. */ }
        }
      }
    }
  } catch { /* Statusline output is always empty. */ }
}
