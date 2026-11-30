import { redact } from '../security/redact.ts';
import { retryAfter } from './jev.ts';
import type { EventKind, RawEvent } from './types.ts';

export type GhRun = (args: string[], opts?: { timeoutMs?: number }) => Promise<{ status: number; stdout: string; headers: Record<string, string> }>;
export type Cursor = { since: number; etag?: string };
export type RepoMeta = { owner: string; ownerType: 'User' | 'Organization'; private: boolean; fork: boolean; archived: boolean };
export const REPO = /^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i;
const DAY = 86_400_000;
export class SourceError extends Error {
  kind: 'offline' | 'rate-limited' | 'auth' | 'other';
  retryAt?: number;
  constructor(kind: SourceError['kind'], retryAt?: number) {
    super(`GitHub: ${kind}`);
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

export class GitHubSource {
  readonly owner: string;
  private readonly deps: { gh: GhRun; owner: string; ciActiveDays: number; now(): number };
  private readonly cache = new Map<string, { meta: RepoMeta; expires: number }>();
  constructor(deps: GitHubSource['deps']) { this.deps = deps; this.owner = deps.owner; }

  async read(path: string, text = false): Promise<any> {
    let response;
    try { response = await this.deps.gh(['api', path]); } catch { throw new SourceError('offline'); }
    const { status, stdout, headers } = response;
    if (status === 429 || status === 503 || status === 403 && (headers['x-ratelimit-remaining'] === '0' ||
        headers['retry-after'] !== undefined || /secondary rate limit/i.test(stdout))) {
      const now = this.deps.now();
      throw new SourceError('rate-limited', now + (retryAfter(headers['retry-after'], now) ?? 60_000));
    }
    if (status === 401 || status === 403) throw new SourceError('auth');
    if (status < 200 || status >= 300) throw new SourceError('other');
    try { return text ? stdout : JSON.parse(stdout); } catch { throw new SourceError('other'); }
  }

  async pages(path: string, field?: string): Promise<any[]> {
    const rows = [];
    const sep = path.includes('?') ? '&' : '?';
    for (let page = 1; ; page++) {
      const result = await this.read(`${path}${sep}per_page=100&page=${page}`);
      const batch = field ? result?.[field] : result;
      if (!Array.isArray(batch) || result?.incomplete_results) throw new SourceError('other');
      rows.push(...batch);
      if (batch.length < 100 || (Number.isInteger(result?.total_count) && rows.length >= result.total_count)) return rows;
    }
  }

  async repoMeta(repo: string, fresh = false): Promise<RepoMeta> {
    if (!REPO.test(repo) || /\/\.{1,2}$/.test(repo)) throw new SourceError('other');
    const key = repo.toLowerCase(), cached = this.cache.get(key);
    if (!fresh && cached && cached.expires > this.deps.now()) return cached.meta;
    const r = await this.read(`repos/${repo}`);
    if (typeof r?.owner?.login !== 'string' || !['User', 'Organization'].includes(r.owner.type) ||
        typeof r.private !== 'boolean' || typeof r.fork !== 'boolean' || typeof r.archived !== 'boolean') throw new SourceError('other');
    const meta: RepoMeta = { owner: r.owner.login, ownerType: r.owner.type, private: r.private, fork: r.fork, archived: r.archived };
    this.cache.set(key, { meta, expires: this.deps.now() + 600_000 });
    return meta;
  }

  private async event(repo: string, kind: EventKind, item: any): Promise<RawEvent> {
    const meta = await this.repoMeta(repo);
    const author = item.user ?? item.actor;
    let body = String(item.body ?? '');
    let ci: RawEvent['ci'];
    if (kind === 'ci') {
      ci = { runId: item.id, workflowId: item.workflow_id, headSha: item.head_sha, attempt: item.run_attempt };
      const jobs = await this.pages(`repos/${repo}/actions/runs/${ci.runId}/attempts/${ci.attempt}/jobs`, 'jobs');
      const failed = jobs.filter(job => job.conclusion === 'failure');
      const names = failed.map(job => [job.name, ...((job.steps ?? []) as any[]).filter(s => s.conclusion === 'failure').map(s => s.name)].join(' / '));
      let tail = '';
      if (failed.length) {
        try { tail = (await this.read(`repos/${repo}/actions/jobs/${failed[0].id}/logs`, true)).slice(-4096); }
        catch { /* The job and step names still describe the failure. */ }
      }
      body = [...names, tail].join('\n');
    }
    const occurredAt = Date.parse(kind === 'ci' ? item.updated_at ?? item.created_at : item.created_at);
    if (!Number.isFinite(occurredAt) || (!ci && !Number.isSafeInteger(item.number))) throw new SourceError('other');
    return { source: 'github', kind, repo, key: ci ? `ci:${repo.toLowerCase()}:${ci.workflowId}:${ci.headSha}` : `${kind}:${repo.toLowerCase()}#${item.number}`,
      url: `https://github.com/${repo}/${ci ? `actions/runs/${ci.runId}` : `${kind === 'pr' ? 'pull' : 'issues'}/${item.number}`}`,
      title: redact(String(item.title ?? item.name ?? '')).slice(0, 400), body: redact(body).slice(0, 8192),
      author: redact(String(author?.login ?? '')), authorIsBot: author?.type === 'Bot', repoPrivate: meta.private,
      repoFork: meta.fork, repoOwner: meta.owner, occurredAt, ...(ci ? { ci } : {}) };
  }

  async backlog(since: number): Promise<number> {
    const q = encodeURIComponent(`user:${this.owner} created:>${new Date(since).toISOString()}`);
    const result = await this.read(`search/issues?q=${q}&per_page=1`);
    if (!Number.isSafeInteger(result?.total_count) || result.total_count < 0 || result.incomplete_results) throw new SourceError('other');
    return result.total_count;
  }

  private async searchIssues(from: number, through: number): Promise<any[]> {
    const q = encodeURIComponent(`user:${this.owner} created:${new Date(from).toISOString()}..${new Date(through).toISOString()}`);
    const path = `search/issues?q=${q}&sort=created&order=asc`;
    const first = await this.read(`${path}&per_page=100&page=1`);
    if (!Array.isArray(first?.items) || !Number.isSafeInteger(first.total_count) || first.incomplete_results)
      throw new SourceError('other');
    if (first.total_count <= 100) {
      if (first.items.length < first.total_count) throw new SourceError('other');
      return first.items;
    }
    if (first.total_count <= 1000) {
      const rows = await this.pages(path, 'items');
      if (rows.length < first.total_count) throw new SourceError('other');
      return rows;
    }
    // GitHub only exposes 1,000 search hits per query. Split the saved span,
    // retaining the cursor if one second still exceeds the search limit.
    const firstSecond = Math.floor(from / 1000), lastSecond = Math.floor(through / 1000);
    if (firstSecond >= lastSecond) throw new SourceError('other');
    const middle = Math.floor((firstSecond + lastSecond) / 2) * 1000;
    return [...await this.searchIssues(from, middle), ...await this.searchIssues(middle + 1000, through)];
  }

  async poll(cursors: { search: Cursor; ci: Cursor }, which: 'search' | 'ci'): Promise<{ events: RawEvent[]; cursor: Cursor }> {
    const now = this.deps.now();
    const from = Math.min(now, cursors[which].since - 600_000);
    const events: RawEvent[] = [];
    if (which === 'search') {
      for (const item of await this.searchIssues(from, now)) {
        const repo = String(item.repository_url).replace(/^https:\/\/api\.github\.com\/repos\//, '');
        events.push(await this.event(repo, item.pull_request ? 'pr' : 'issue', item));
      }
    } else {
      const activeAfter = Math.min(now - this.deps.ciActiveDays * DAY, from);
      for (const r of await this.pages('user/repos?affiliation=owner&sort=pushed')) {
        if (Date.parse(r.pushed_at) < activeAfter) break;
        if (String(r.owner?.login).toLowerCase() !== this.owner.toLowerCase() || !REPO.test(r.full_name)) continue;
        // Not `?status=failure`: GitHub's filtered list lagged a just-failed run by 20+ minutes ( live test).
        const data = await this.read(`repos/${r.full_name}/actions/runs?per_page=20`);
        if (!Array.isArray(data?.workflow_runs)) throw new SourceError('other');
        for (const run of data.workflow_runs) {
          if (run.conclusion !== 'failure') continue; // null while it runs
          if (run.updated_at && Date.parse(run.updated_at) < from) continue;
          events.push(await this.event(r.full_name, 'ci', run));
        }
      }
    }
    events.sort((a, b) => a.occurredAt - b.occurredAt);
    return { events, cursor: { since: now } };
  }

  async stillRelevant(e: RawEvent): Promise<boolean | 'wait'> {
    if (e.ci) {
      const query = new URLSearchParams({ head_sha: e.ci.headSha, per_page: '1' });
      const data = await this.read(`repos/${e.repo}/actions/workflows/${e.ci.workflowId}/runs?${query}`);
      const latest = data?.workflow_runs?.[0];
      if (!latest || latest.conclusion === null) return 'wait';
      return latest.conclusion !== 'success';
    }
    const target = await this.read(`repos/${e.repo}/${e.kind === 'pr' ? 'pulls' : 'issues'}/${eventNumber(e)}`);
    return target?.state === 'open';
  }

  async fetchOne(url: string): Promise<RawEvent> {
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(issues|pull|actions\/runs)\/([1-9]\d*)\/?$/.exec(url);
    if (!match || !REPO.test(match[1]) || /\/\.{1,2}$/.test(match[1])) throw new SourceError('other');
    const [, repo, path, number] = match;
    const apiPath = path === 'pull' ? 'pulls' : path;
    return this.event(repo, path === 'pull' ? 'pr' : path === 'issues' ? 'issue' : 'ci', await this.read(`repos/${repo}/${apiPath}/${number}`));
  }
}
export const eventNumber = (e: RawEvent): number => Number(e.url.split('/').at(-1));
