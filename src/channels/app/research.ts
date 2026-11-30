import { localProcesses } from '../../platform/index.ts';
// The Research page's reports (docs/design.md「Heya 的 Research 页」). They live
// in the research-use repository (config.app.researchHome), and its own CLI
// reads, edits, publishes, takes down and removes them, so the report format,
// the site deploy and its checks, and the git commits stay in one place. Only the slug and the fields the owner edits
// reach its argv; a new body goes in on stdin.
import { dirname, join } from 'node:path';
import { toolEnvironment } from '../../tools/index.ts';

export type ResearchSummary = { slug: string; title: string; question: string; status: string; created: string; published: string; tweet: string; url: string };
export type ResearchReport = ResearchSummary & { body: string };
export type ResearchRun = (args: string[], options: { input?: string; timeoutMs: number }) => Promise<{ code: number | null; stdout: string; timedOut?: boolean }>;
// What a deploy that took a report off the site left there, as the CLI checked
// it after: gone; still in the Cloudflare cache near this machine (until
// expires, when the CLI could tell); the cache not checked; or the site itself
// still serving the page at the end of the CLI's wait.
export type ResearchSite = 'gone' | 'cached' | 'unknown' | 'still-up';
export type ResearchTakedown = { deployed: boolean; site?: ResearchSite; expires?: string; warning?: string };

export const RESEARCH_SLUG = /^[a-z0-9-]{1,100}$/;
// Reading answers in a moment; a write to a published report builds and
// deploys the site, which can take a minute or two, and publishing or taking
// one off then checks the site for up to 90 seconds. Under the Mac App's 5
// minutes, so that it hears how a write ended.
const READ_TIMEOUT = 30_000;
export const WRITE_TIMEOUT = 280_000;
const OUTPUT_LIMIT = 8 * 1024 * 1024;

// `not-found`: no such report; `deploy`: the site deploy failed and the CLI
// put the report back as it was; `state`: published already (publish) or not
// (unpublish), nothing done; `timeout`: the CLI was stopped, maybe halfway;
// `failed`: anything else (a broken repository, output that is not the CLI's
// JSON).
export class ResearchError extends Error {
  readonly code: 'not-found' | 'deploy' | 'state' | 'timeout' | 'failed';
  constructor(code: ResearchError['code']) { super(`research: ${code}`); this.code = code; }
}

const FIELDS = ['slug', 'title', 'question', 'status', 'created', 'published', 'tweet', 'url'] as const;
function summary(value: unknown): ResearchSummary {
  const item = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
  if (FIELDS.some(key => item[key] !== undefined && typeof item[key] !== 'string') || typeof item.slug !== 'string' || !RESEARCH_SLUG.test(item.slug))
    throw new ResearchError('failed');
  return Object.fromEntries(FIELDS.map(key => [key, (item[key] as string | undefined) ?? ''])) as ResearchSummary;
}
function report(value: unknown): ResearchReport {
  const body = value !== null && typeof value === 'object' ? (value as Record<string, unknown>).body : undefined;
  if (typeof body !== 'string') throw new ResearchError('failed');
  return { ...summary(value), body };
}
const warned = (output: Record<string, unknown>) => typeof output.warning === 'string' ? { warning: output.warning } : {};
// unpublish and rm check the site after the deploy (`edge`), or end on stage
// "verify" when the site still served the page.
function takedown(output: Record<string, unknown>): ResearchTakedown {
  const deployed = output.deployed === true;
  if (!deployed) return { deployed, ...warned(output) };
  const site: ResearchSite = output.ok !== true ? 'still-up' : output.edge === 'gone' ? 'gone' : output.edge === 'cached' ? 'cached' : 'unknown';
  const expires = site === 'cached' && typeof output.expires === 'string' && !Number.isNaN(Date.parse(output.expires)) ? new Date(output.expires).toISOString() : undefined;
  return { deployed, site, ...(expires ? { expires } : {}), ...warned(output) };
}

// The CLI under the daemon's own Node; its deploy runs `npx wrangler`, so the
// PATH starts with that Node's directory.
export function researchRun(home: string): ResearchRun {
  return (args, options) => new Promise(resolve => {
    const env = toolEnvironment();
    env.PATH = [dirname(process.execPath), env.PATH].filter(Boolean).join(':');
    let stdout = '', done = false, timedOut = false;
    const finish = (code: number | null) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout, ...(timedOut ? { timedOut } : {}) }); } };
    let child: ReturnType<typeof localProcesses.spawnDetached>;
    // Its own process group, so a stop also reaches the deploy it started.
    try { child = localProcesses.spawnDetached(process.execPath, [join(home, 'bin', 'research'), ...args], { cwd: home, env, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { resolve({ code: null, stdout: '' }); return; }
    const stop = () => { try { localProcesses.killTree(child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); } finish(null); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
    child.stdout!.setEncoding('utf8').on('data', chunk => { stdout += chunk; if (stdout.length > OUTPUT_LIMIT) stop(); });
    child.on('error', () => finish(null));
    child.on('close', code => finish(code));
    child.stdin!.on('error', () => {});
    child.stdin!.end(options.input ?? '');
  });
}

export class Research {
  // Writes one at a time: each may build and deploy the whole site.
  private writes: Promise<unknown> = Promise.resolve();
  readonly home: string;
  private readonly run: ResearchRun;
  constructor(home: string, run: ResearchRun = researchRun(home)) { this.home = home; this.run = run; }

  // checked: the command deploys, then checks the site; a check that did not
  // pass (stage "verify") is an answer all the same, the deploy done.
  private async call(args: string[], options: { input?: string; timeoutMs: number; checked?: boolean }): Promise<Record<string, unknown>> {
    const { code, stdout, timedOut } = await this.run(args, options);
    if (timedOut) throw new ResearchError('timeout');
    let output: Record<string, unknown> | undefined;
    try { const parsed: unknown = JSON.parse(stdout); output = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined; }
    catch { output = undefined; }
    if (output?.ok === true && code === 0) return output;
    if (options.checked && output?.ok === false && output.stage === 'verify') return output;
    const error = typeof output?.error === 'string' ? output.error : '';
    // reportAt reads reports/<slug>/report.md; a missing one is the fs error.
    if (error.startsWith('ENOENT')) throw new ResearchError('not-found');
    if (error.startsWith('部署失败')) throw new ResearchError('deploy');
    // ship and unpublish look at the report's status before changing anything.
    if (/^报告(?:已经|不是) published/.test(error)) throw new ResearchError('state');
    throw new ResearchError('failed');
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writes.then(work, work);
    this.writes = next.catch(() => {});
    return next;
  }

  async list(): Promise<ResearchSummary[]> {
    const output = await this.call(['list'], { timeoutMs: READ_TIMEOUT });
    if (!Array.isArray(output.reports)) throw new ResearchError('failed');
    return output.reports.map(summary);
  }

  async show(slug: string): Promise<ResearchReport> {
    return report((await this.call(['show', slug], { timeoutMs: READ_TIMEOUT })).report);
  }

  // The whole report as the page shows it; the CLI leaves it alone when nothing changed.
  edit(slug: string, fields: { title: string; question: string; body: string }): Promise<{ report: ResearchReport; changed: boolean; deployed: boolean; warning?: string }> {
    return this.serial(async () => {
      const output = await this.call(['edit', slug, '--title', fields.title, '--question', fields.question, '--body-file', '-'], { input: fields.body, timeoutMs: WRITE_TIMEOUT });
      return { report: report(output.report), changed: output.changed === true, deployed: output.deployed === true, ...warned(output) };
    });
  }

  // A draft onto the public site, with no tweet (`ship --no-tweet`: publish,
  // check its page is up, commit). live is false when the page had not shown
  // up by the end of the CLI's wait; it is published all the same.
  publish(slug: string): Promise<{ live: boolean; warning?: string }> {
    return this.serial(async () => {
      const output = await this.call(['ship', slug, '--no-tweet'], { timeoutMs: WRITE_TIMEOUT, checked: true });
      return { live: output.ok === true, ...warned(output) };
    });
  }

  // Off the site, kept as a draft.
  unpublish(slug: string): Promise<ResearchTakedown> {
    return this.serial(async () => takedown(await this.call(['unpublish', slug], { timeoutMs: WRITE_TIMEOUT, checked: true })));
  }

  // The report and its notes; a published one comes off the site first.
  remove(slug: string): Promise<ResearchTakedown> {
    return this.serial(async () => takedown(await this.call(['rm', slug], { timeoutMs: WRITE_TIMEOUT, checked: true })));
  }
}
