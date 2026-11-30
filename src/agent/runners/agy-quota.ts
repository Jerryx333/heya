import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Store } from '../../store/index.ts';
import { agyQuotas, saveAgyQuota } from '../../store/agy-quota.ts';

export type AgyBucket = { id: string; group: string; window: 'weekly' | '5h'; remaining: number; resetAt: number | null };
export type Exec = (bin: string, args: string[], options: { timeout: number; env: NodeJS.ProcessEnv }) => Promise<{ code: number | null; stdout: string; stderr?: string }>;
const run: Exec = (bin, args, options) => new Promise(resolve => {
  const child = execFile(bin, args, { ...options, killSignal: 'SIGKILL', windowsHide: true }, (error, stdout, stderr) =>
    resolve({ code: error ? typeof error.code === 'number' ? error.code : null : 0, stdout, stderr }));
  child.stdin?.end();
});

export async function readAgyQuota(exec: Exec = run): Promise<AgyBucket[] | 'signed-out' | 'error'> {
  const scratch = mkdtempSync(join(tmpdir(), 'heya-agy-usage-'));
  try {
    writeFileSync(join(scratch, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const result = await exec('agy', ['-p', '/usage', '--output-format', 'json'], {
      timeout: 15_000, env: { ...process.env, BROWSER: '/usr/bin/true', PATH: scratch + delimiter + (process.env.PATH ?? '') },
    });
    if (/Authentication required/i.test(result.stderr ?? '')) return 'signed-out';
    if (result.code !== 0) return 'error';
    const payload = JSON.parse(result.stdout);
    const groups = payload.command?.data?.groups;
    if (payload.status !== 'SUCCESS' || !Array.isArray(groups)) return 'error';
    const out: AgyBucket[] = [];
    for (const group of groups) {
      if (typeof group?.name !== 'string' || !Array.isArray(group.buckets)) continue;
      for (const bucket of group.buckets) {
        if (!bucket || typeof bucket.id !== 'string' || !['weekly', '5h'].includes(bucket.window)
          || !Number.isFinite(bucket.remaining_fraction) || bucket.remaining_fraction < 0 || bucket.remaining_fraction > 1) continue;
        const reset = Date.parse(bucket.reset_time);
        out.push({ id: bucket.id, group: group.name, window: bucket.window, remaining: bucket.remaining_fraction, resetAt: reset > 0 ? reset : null });
      }
    }
    return out.length ? out : 'error';
  } catch { return 'error'; }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}

const underway = new WeakMap<Store, Map<string, Promise<void>>>();
export function refreshAgyQuota(store: Store, account: string): Promise<void> {
  let accounts = underway.get(store);
  if (!accounts) underway.set(store, accounts = new Map());
  const existing = accounts.get(account);
  if (existing) return existing;
  const at = Date.now();
  const request = readAgyQuota().then(buckets => {
    if (Array.isArray(buckets)) saveAgyQuota(store.db, account, at, buckets);
  }).finally(() => accounts.delete(account));
  accounts.set(account, request);
  return request;
}

export const bucketsFor = (model: string): string[] => /^gemini-/i.test(model) ? ['gemini-weekly']
  : /^(claude|gpt-oss)-/i.test(model) ? ['3p-weekly', '3p-5h'] : [];

export function agyResetAt(store: Store, model: string, now: number): number | undefined {
  const applicable = bucketsFor(model);
  const times = agyQuotas(store.db, 'agy').filter(row => (!applicable.length || applicable.includes(row.bucket))
    && row.remaining === 0 && row.reset_at !== null && row.reset_at > now).map(row => row.reset_at!);
  return times.length ? Math.max(...times) : undefined;
}
export function agyQuotaRefreshing(store: Store): boolean {
  return underway.get(store)?.has('agy') ?? false;
}
