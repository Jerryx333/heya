// The 所有用户 page (, decisions /): every
// Heya cloud account with its sign-in methods and devices, read only, on the
// owner's own Mac. heya runs heya-relay's deploy/accounts.sh (config
// app.cloudUsers: that repository), which copies each node's op log over ssh
// and folds it; the nodes open nothing new. GET /api/cloud/users[?fresh=1|?last=1].
// A run takes 10–30 s, so ?last=1 answers at once with the last list
// (kept in a file across restarts) and Heya shows the tab before the run ends.
import { execFile } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type CloudUsersRun = () => Promise<{ stdout: string; stderr: string }>;
export type CloudUsersView = { at: number; ops: number; accounts: unknown[]; sync: string };

const CACHE_MS = 60_000;

export function cloudUsersRun(repo: string): CloudUsersRun {
  return () => new Promise((resolve, reject) => {
    // The script builds heya-relay with Go; a stale GOROOT in the daemon's environment breaks Homebrew's go.
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `/opt/homebrew/bin:${process.env.PATH ?? '/usr/bin:/bin'}` };
    delete env.GOROOT;
    execFile(join(repo, 'deploy', 'accounts.sh'), ['both', '-json'], { cwd: repo, env, timeout: 90_000, maxBuffer: 8 << 20 },
      (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
  });
}

export class CloudUsers {
  private cached?: CloudUsersView;
  private running?: Promise<CloudUsersView>;
  private readonly run: CloudUsersRun;
  private readonly now: () => number;
  private readonly file?: string;
  constructor(run: CloudUsersRun, now: () => number = Date.now, file?: string) {
    this.run = run; this.now = now; this.file = file;
    this.cached = file ? readLast(file) : undefined;
  }

  // The last list read, however old, without running anything; at 0 when none yet.
  last(): CloudUsersView { return this.cached ?? { at: 0, ops: 0, accounts: [], sync: '' }; }

  // Read again when asked (the page's 刷新) or after a minute; one run at a time.
  get(fresh: boolean): Promise<CloudUsersView> {
    if (!fresh && this.cached && this.now() - this.cached.at < CACHE_MS) return Promise.resolve(this.cached);
    this.running ??= this.read().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async read(): Promise<CloudUsersView> {
    const { stdout, stderr } = await this.run();
    const report = JSON.parse(stdout) as { ops?: unknown; accounts?: unknown };
    if (typeof report.ops !== 'number' || !Array.isArray(report.accounts)) throw new Error('cloud users: unexpected output');
    // The script's last stderr line says whether the two nodes hold the same ops; nothing else of
    // stderr (ssh warnings, paths) reaches Heya.
    const last = stderr.trim().split('\n').pop()?.replace(/^（|）$/g, '') ?? '';
    const sync = /^(两个节点记录一致，各 \d+ 条|注意：海外节点 \d* 条、国内节点 \d* 条，还没同步齐)$/.test(last) ? last : '';
    this.cached = { at: this.now(), ops: report.ops, accounts: report.accounts, sync };
    if (this.file) {
      // A fresh.tmp each time (wx), so a leftover one or a link there cannot widen the 0600.
      const tmp = `${this.file}.tmp`;
      try { rmSync(tmp, { force: true }); writeFileSync(tmp, JSON.stringify(this.cached), { mode: 0o600, flag: 'wx' }); renameSync(tmp, this.file); } catch { /* the list still goes out */ }
    }
    return this.cached;
  }
}

function readLast(file: string): CloudUsersView | undefined {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as Partial<CloudUsersView>;
    if (typeof value.at === 'number' && typeof value.ops === 'number' && Array.isArray(value.accounts) && typeof value.sync === 'string')
      return { at: value.at, ops: value.ops, accounts: value.accounts, sync: value.sync };
  } catch { /* none yet, or unreadable: read the nodes */ }
  return undefined;
}
