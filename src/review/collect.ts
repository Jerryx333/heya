import { localProgram, macProgram, privateFiles } from '../platform/index.ts';
import { lockedTranscripts } from '../store/task-locks.ts';
import { closeSync, fsyncSync, openSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, createReadStream } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { fsyncDirectory } from '../store/atomic.ts';
import { Store, type NewReviewDay } from '../store/index.ts';
import type { Config } from '../config/index.ts';
import { defaultTimezone } from '../config/index.ts';
import { acquireLock, AlreadyRunningError } from '../daemon/lock.ts';
import { claudeParser, codexParser, localDate, type ReviewSession, type ParsedDays } from './parse.ts';
import { compressFile } from './archive.ts';
import { renderDigest } from './digest.ts';
import { collectChatgpt } from './chatgpt.ts';
export type ExecResult = { code: number | null; signal: string | null; stdout: string; stderr: string; failure?: 'enoent' | 'timeout' };
export type CollectDeps = { exec(file: string, args: string[], options: { timeoutMs: number; stdoutFile?: string }): Promise<ExecResult>; now(): number; sleep(ms: number): Promise<void>; homeDir: string };
export type Failure = 'unreachable' | 'timeout' | 'failed' | 'not-signed-in' | 'rate-limited';
export type CollectSummary = { sources: { name: string; days: string[]; failure: Failure | null; skipped?: true }[]; mirror: 'ok' | 'skipped' | Failure | null };
export function shiftDay(day: string, n: number): string { return new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
export function validDate(day: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day; }
export function midnight(day: string, timezone: string): number {
  const target = Date.parse(day + 'T00:00:00Z'); let ms = target;
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  for (let i = 0; i < 4; i++) {
    const parts = fmt.formatToParts(ms), get = (k: string) => parts.find(p => p.type === k)!.value;
    const displayed = Date.parse(`${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`);
    ms += target - displayed;
  }
  return ms;
}
export function execFailure(r: ExecResult): Failure | null { return r.failure === 'timeout' ? 'timeout' : r.failure === 'enoent' || r.code === 255 ? 'unreachable' : r.code !== 0 || r.signal ? 'failed' : null; }
function syncFile(path: string): void {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function directory(path: string) { mkdirSync(path, { recursive: true, mode: 0o700 }); privateFiles.protect(path, 0o700); }
function walk(path: string, visit: (file: string) => void) {
  if (!existsSync(path)) return;
  for (const item of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, item.name); if (item.isDirectory()) walk(file, visit); else if (item.isFile()) visit(file);
  }
}
export async function collect(home: string, config: Pick<Config, 'review' | 'timezone'>, deps: CollectDeps, options: { from?: string } = {}): Promise<CollectSummary> {
  const previousUmask = process.umask(0o077);
  let release: ReturnType<typeof acquireLock> | undefined;
  let store: Store | undefined;
  try {
    if (!config.review) throw new Error('review: not configured');
    if (options.from !== undefined && !validDate(options.from)) throw new Error('review: invalid date');
    const root = join(home, 'review'); directory(root);
    try { release = acquireLock(join(root, 'collect.lock')); } catch (e) { if (e instanceof AlreadyRunningError) throw new Error('review collect already running'); throw e; }
    for (const dir of ['archive', 'digests', 'staging']) directory(join(root, dir));
    for (const name of readdirSync(join(root, 'staging'))) rmSync(join(root, 'staging', name), { recursive: true, force: true });
    for (const dir of ['archive', 'digests']) walk(join(root, dir), f => { if (f.endsWith('.tmp')) rmSync(f); });
    store = new Store(join(home, 'heya.db'));
    // Locked tasks' sessions  stay out of the digests: their records, their subagents' (<id>/subagents/), by path or session ID.
    const locked = lockedTranscripts(store.db), lockedFile = (file: string) => locked.paths.has(file)
      || [...locked.sessionIds].some(id => basename(file) === `${id}.jsonl` || file.includes(`/${id}/`) || basename(file).endsWith(`-${id}.jsonl`));
    const now = deps.now(), timezone = config.timezone ?? defaultTimezone(), today = localDate(now, timezone);
    const summary: CollectSummary = { sources: [], mirror: null };
    let wroteFiles = false;
    for (const source of config.review.sources) {
      const item: CollectSummary['sources'][number] = { name: source.name, days: [], failure: null }; summary.sources.push(item);
      const prior = store.reviewDays(source.name), have = new Set(prior.map(r => r.date));
      let start = prior[0]?.date ?? shiftDay(today, -(source.kind === 'chatgpt' ? 7 : config.review.backfillDays));
      if (source.kind !== 'chatgpt' && options.from && options.from < start) start = options.from;
      const days = new Set<string>(); for (let d = start; d < today; d = shiftDay(d, 1)) if (!have.has(d)) days.add(d);
      if (!days.size) { item.skipped = true; continue; }
      const failure = store.readMetadata(`reviewFailure:${source.name}`) as { at: number; category: Failure } | null;
      if (source.kind === 'chatgpt' && failure && now - failure.at < 21600000) { item.skipped = true; item.failure = failure.category; continue; }
      const temps = new Set<string>(), sessions = new Map<string, ReviewSession[]>(), archives = new Map<string, string>();
      const archiveLine = (day: string, line: string) => {
        let path = archives.get(day);
        if (!path) {
          const parent = join(root, 'archive', source.name); directory(parent); directory(join(parent, day.slice(0, 4))); directory(join(parent, day.slice(0, 4), day.slice(5, 7)));
          path = join(parent, day.slice(0, 4), day.slice(5, 7), `${day}.jsonl.tmp`); temps.add(path); archives.set(day, path);
        }
        appendFileSync(path, line + '\n', { mode: 0o600 });
      };
      const absorb = (r: ParsedDays) => { for (const [day, lines] of r.archive) for (const line of lines) archiveLine(day, line); for (const [day, s] of r.sessions) sessions.set(day, [...sessions.get(day) ?? [], s]); };
      try {
        const earliest = midnight([...days][0], timezone), threshold = earliest - 3600000;
        if (source.kind === 'chatgpt') await collectChatgpt(source, days, timezone, earliest, deps, absorb);
        else {
          let base = deps.homeDir;
          if (source.kind === 'ssh') {
            base = join(root, 'staging', source.name); directory(base);
            const tar = join(root, 'staging', `${source.name}.tar`);
            const minutes = Math.max(1, Math.ceil((now - threshold) / 60000));
            const remote = `cd && set -o pipefail && set -- && for x in .claude/projects .codex/sessions; do if [ -d "$x" ]; then set -- "$@" "$x"; fi; done && if [ $# -eq 0 ]; then tar -cf - -T /dev/null; else find "$@" -type f -name "*.jsonl" -mmin -${minutes} -print0 | tar --null -T - -cf -; fi`;
            const result = await deps.exec(localProgram('/usr/bin/ssh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-C', source.host, remote], { timeoutMs: 3600000, stdoutFile: tar });
            if (existsSync(tar)) privateFiles.protect(tar, 0o600);
            const category = execFailure(result); if (category) throw category;
            if (execFailure(await deps.exec('/usr/bin/tar', ['-xf', tar, '-C', base], { timeoutMs: 60000 }))) throw 'failed';
          }
          for (const [agent, dir] of [['.claude', 'projects'], ['.codex', 'sessions']]) {
            const files: string[] = []; walk(join(base, agent, dir), file => { if (file.endsWith('.jsonl') && statSync(file).mtimeMs >= threshold && !(source.kind === 'local' && lockedFile(file))) files.push(file); });
            for (const file of files) {
              const ctx = { file: relative(join(base, agent), file), timezone, days, archiveLine, ...(source.kind === 'local' ? { agentHome: join(home, 'agent', 'home') } : {}) };
              const parser = agent === '.claude' ? claudeParser(ctx) : codexParser(ctx);
              const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
              for await (const line of lines) parser.push(line);
              absorb(parser.end());
            }
          }
        }
        const rows: NewReviewDay[] = [];
        for (const date of days) {
          const digest = renderDigest({ source: source.name, date, timezone, sessions: sessions.get(date) ?? [] });
          let archiveBytes = 0, digestBytes = 0;
          const raw = archives.get(date);
          if (raw) {
            const dst = raw.replace(/\.jsonl\.tmp$/, '.jsonl.zst'), tmp = dst + '.tmp'; temps.add(tmp);
            archiveBytes = await compressFile(raw, tmp); syncFile(tmp); renameSync(tmp, dst); fsyncDirectory(dirname(dst)); rmSync(raw); wroteFiles = true; store.metadata('reviewChangedAt', now);
          }
          if (digest.turns) {
            directory(join(root, 'digests', source.name)); const dst = join(root, 'digests', source.name, date + '.md'), tmp = dst + '.tmp'; temps.add(tmp);
            writeFileSync(tmp, digest.text, { mode: 0o600 }); digestBytes = statSync(tmp).size; syncFile(tmp); renameSync(tmp, dst); fsyncDirectory(dirname(dst)); wroteFiles = true; store.metadata('reviewChangedAt', now);
          }
          rows.push({ source: source.name, date, sessions: digest.sessions, turns: digest.turns, archiveBytes, digestBytes });
        }
        store.recordReviewDays(rows, now); store.metadata(`reviewFailure:${source.name}`, null); item.days = [...days];
      } catch (e) {
        item.failure = typeof e === 'string' && ['unreachable', 'timeout', 'failed', 'not-signed-in', 'rate-limited'].includes(e) ? e as Failure : 'failed';
        store.metadata(`reviewFailure:${source.name}`, { at: now, category: item.failure });
      } finally {
        for (const path of temps) rmSync(path, { force: true });
        rmSync(join(root, 'staging', source.name), { recursive: true, force: true }); rmSync(join(root, 'staging', source.name + '.tar'), { force: true });
      }
    }
    if (config.review.mirror) {
      const changed = store.readMetadata('reviewChangedAt') as number | undefined, mirrored = store.readMetadata('reviewMirroredAt') as number | undefined;
      let files = false; for (const dir of ['archive', 'digests']) walk(join(root, dir), () => { files = true; });
      summary.mirror = 'skipped';
      if (wroteFiles || (changed !== undefined && (mirrored === undefined || changed > mirrored)) || (mirrored === undefined && files)) {
        const { host, path } = config.review.mirror;
        try {
          let category = execFailure(await deps.exec(localProgram('/usr/bin/ssh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', host, 'mkdir', '-p', '-m', '700', path], { timeoutMs: 60000 }));
          if (!category) category = execFailure(await deps.exec(macProgram('/usr/bin/rsync'), ['-a', '-e', '/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=15', join(root, 'digests'), join(root, 'archive'), `${host}:${path}/`], { timeoutMs: 3600000 }));
          if (category) throw category;
          summary.mirror = 'ok'; store.metadata('reviewMirroredAt', deps.now()); store.metadata('reviewMirrorFailure', null);
        } catch (e) { const category = typeof e === 'string' && ['unreachable', 'timeout', 'failed'].includes(e) ? e as Failure : 'failed'; summary.mirror = category; store.metadata('reviewMirrorFailure', { at: deps.now(), category }); }
      }
    }
    return summary;
  } finally {
    try { store?.close(); } finally {
      try { release?.(); } finally { process.umask(previousUmask); }
    }
  }
}
