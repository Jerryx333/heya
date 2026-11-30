import { isWindows, localProgram } from '../../platform/index.ts';
import { windowsProcess } from '../../platform/processes.ts';
// Read-only owner hook summaries. Raw state, cwd, PIDs and diagnostics stay here.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import { redact } from '../../security/redact.ts';
import { SessionTitles } from './session-messages.ts';

export type OwnerSession = { id: string; host: string; agent: string; repo: string; state: 'waiting' | 'working' | 'done';
  since: number; tool: string; summary: string; title?: string };
export type OwnerSessionsJson = { sessions: OwnerSession[]; unreachable: string[] };
export type OwnerCompletion = Pick<OwnerSession, 'id' | 'host' | 'agent' | 'repo' | 'since'>;
export type OwnerExec = (file: string, args: string[], callback: (error: unknown, stdout: string) => void) => { kill(signal: NodeJS.Signals): unknown };
export type OwnerSessionsOptions = { home?: string; host?: string; remotes?: string[]; now?: () => number;
  alive?: (pid: number, started: string) => boolean | Promise<boolean>; exec?: OwnerExec; timeoutMs?: number };
const empty = (): OwnerSessionsJson => ({ sessions: [], unreachable: [] });
export const ownerSessionId = (host: string, session: string): string => createHash('sha256').update(`${host}\0${session}`).digest('hex').slice(0, 16);
const read = async (path: string) => { try { return await readFile(path, 'utf8'); } catch { return ''; } };
const repoName = (cwd: string) => redact(basename(redact(cwd)));
function state(text: string, host: string, sid: string): (OwnerSession & { pid: number; started: string }) | undefined {
  const lines = text.split('\n');
  const [status, time, agent, pid, started, cwd, tool] = lines;
  const since = Number(time);
  if (lines.length < 8 || !['waiting', 'working', 'done'].includes(status!) || !/^\d+$/.test(time!)
    || !Number.isSafeInteger(since) || !['claude', 'codex'].includes(agent!) || !/^\d+$/.test(pid!) || Number(pid) <= 0 || !started) return;
  return { id: ownerSessionId(host, sid), host, agent: agent!, repo: repoName(cwd!), state: status as OwnerSession['state'], since,
    tool: redact(tool!), summary: Array.from(redact(lines.slice(7).join('\n')).replace(/\s+/gu, ' ').trim()).slice(0, 120).join(''), pid: Number(pid), started };
}

export class OwnerSessions {
  private options: OwnerSessionsOptions;
  private root: string;
  private host: string;
  // Transcripts found by session id, and when a search last found none.
  private found = new Map<string, string>();
  private missed = new Map<string, number>();
  private cache?: { at: number; value: OwnerSessionsJson };
  private titles = new SessionTitles();
  private pending?: Promise<OwnerSessionsJson>;
  constructor(options: OwnerSessionsOptions = {}) {
    this.options = options;
    this.root = join(options.home ?? homedir(), '.heya', 'owner-sessions');
    this.host = options.host ?? hostname().replace(/\.local$/, '');
  }
  private now() { return this.options.now?.() ?? Date.now(); }
  private run(file: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        try { child.kill('SIGKILL'); } catch { /* Still settle on timeout. */ } finally { reject(new Error('owner sessions timeout')); }
      }, this.options.timeoutMs ?? 3000);
      let child: ReturnType<OwnerExec>;
      try {
        const execute: OwnerExec = this.options.exec ?? ((file, args, callback) =>
          execFile(file, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, callback));
        child = execute(file, args, (error, stdout) => {
          if (settled) return;
          settled = true; clearTimeout(timer);
          if (error) reject(new Error('owner sessions read failed')); else resolve(stdout);
        });
      } catch { settled = true; clearTimeout(timer); reject(new Error('owner sessions read failed')); }
    });
  }
  private async alive(pid: number, started: string): Promise<boolean | undefined> {
    if (this.options.alive) return this.options.alive(pid, started);
    if (isWindows) {
      if (!/^\d{4}-\d{2}-\d{2}T/.test(started)) return undefined;
      const actual = Date.parse(windowsProcess(pid)?.created ?? '');
      const expected = Date.parse(started);
      return Number.isFinite(actual) && Number.isFinite(expected) ? actual === expected : undefined;
    }
    try { return (await this.run('/bin/ps', ['-o', 'lstart=', '-p', String(pid)])).trim() === started.trim(); } catch { return false; }
  }
  private remote(host: string, since?: number) {
    return this.run(localProgram('/usr/bin/ssh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', host,
      '/bin/sh', '~/.heya/owner-sessions/hook.sh', 'dump', ...(since === undefined ? [] : [String(since)])]);
  }
  // A local session's title, from the transcript the hook recorded or one
  // found before; never searched for here, the list stays cheap.
  private async title(sid: string): Promise<{ title?: string }> {
    const home = this.options.home ?? homedir();
    const path = /^(\/[^\n]{1,1023})\n?$/.exec(await read(join(this.root, sid, 'transcript')))?.[1] ?? this.found.get(sid);
    const title = this.titles.read(path, home);
    return title ? { title } : {};
  }
  // Fresh local lookup, independent of the list cache and App stream count.
  async readOne(id: string): Promise<OwnerSession | undefined> {
    return (await this.findOne(id))?.session;
  }
  // The transcript the hook recorded for a listed local session; `found` is
  // false when the session itself is gone.
  async transcriptOf(id: string): Promise<{ found: boolean; path?: string; home: string }> {
    const home = this.options.home ?? homedir(), one = await this.findOne(id);
    if (!one) return { found: false, home };
    const text = await read(join(this.root, one.sid, 'transcript'));
    const path = /^(\/[^\n]{1,1023})\n?$/.exec(text)?.[1] ?? await this.searchTranscript(home, one.sid, one.session);
    return { found: true, home, ...(path ? { path } : {}) };
  }
  // Sessions that ended before the hook recorded a transcript: the session id
  // is the transcript's name, ~/.claude/projects/<dir>/<id>.jsonl or
  // ~/.codex/sessions/<y>/<m>/<d>/rollout-<time>-<id>.jsonl from the week
  // before the session's last event.
  private async searchTranscript(home: string, sid: string, session: OwnerSession): Promise<string | undefined> {
    if (!/^[A-Za-z0-9-]{8,64}$/.test(sid)) return;
    const known = this.found.get(sid);
    if (known) return known;
    if (this.now() - (this.missed.get(sid) ?? -Infinity) < 60_000) return;
    let path: string | undefined;
    if (session.agent === 'claude') {
      const projects = join(home, '.claude', 'projects');
      const dirs = (await readdir(projects, { withFileTypes: true }).catch(() => [])).filter(dir => dir.isDirectory());
      const hits = await Promise.all(dirs.map(dir => stat(join(projects, dir.name, `${sid}.jsonl`)).then(s => s.isFile(), () => false)));
      const index = hits.indexOf(true);
      if (index >= 0) path = join(projects, dirs[index]!.name, `${sid}.jsonl`);
    } else if (session.agent === 'codex') {
      for (let day = 0; day < 7 && !path; day++) {
        const date = new Date(session.since - day * 86_400_000), pad = (n: number) => String(n).padStart(2, '0');
        const dir = join(home, '.codex', 'sessions', String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate()));
        const name = (await readdir(dir).catch(() => [])).find(name => name.startsWith('rollout-') && name.endsWith(`-${sid}.jsonl`));
        if (name) path = join(dir, name);
      }
    }
    if (path) { this.found.set(sid, path); this.missed.delete(sid); } else this.missed.set(sid, this.now());
    if (this.found.size > 256) this.found.delete(this.found.keys().next().value!);
    if (this.missed.size > 256) this.missed.delete(this.missed.keys().next().value!);
    return path;
  }
  private async findOne(id: string): Promise<{ sid: string; session: OwnerSession } | undefined> {
    const dirs = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    const dir = dirs.find(dir => dir.isDirectory() && ownerSessionId(this.host, dir.name) === id);
    if (!dir) return;
    const row = state(await read(join(this.root, dir.name, 'state')), this.host, dir.name);
    if (!row || (row.state === 'done' && this.now() - row.since > 86_400_000) || (await this.alive(row.pid, row.started)) === false) return;
    const { pid, started, ...safe } = row;
    return { sid: dir.name, session: { ...safe, ...await this.title(dir.name) } };
  }
  private async collect(since?: number): Promise<OwnerSessionsJson & { completed: OwnerCompletion[] }> {
    const result = { ...empty(), completed: [] as OwnerCompletion[] }, now = this.now();
    const add = async (text: string, host: string, sid: string, local: boolean) => {
      const row = state(text, host, sid);
      // A local session whose process is gone was closed, done or not: listing
      // it brought a closed session back.
      if (!row || (row.state === 'done' && now - row.since > 86_400_000) || (local && (await this.alive(row.pid, row.started)) === false)) return;
      const { pid, started, ...safe } = row;
      result.sessions.push({ ...safe, ...(local ? { ...await this.title(sid) } : {}) });
    };
    const done = (text: string, host: string) => {
      const unique = new Map<string, OwnerCompletion>();
      for (const line of text.split('\n')) {
        const [time, sid, agent, repo] = line.split('\t'), at = Number(time);
        if (!/^\d+$/.test(time!) || !Number.isSafeInteger(at) || at <= since! || !sid || !['claude', 'codex'].includes(agent!) || repo === undefined) continue;
        const id = ownerSessionId(host, sid), previous = unique.get(id);
        if (!previous || previous.since < at) unique.set(id, { id, host, agent: agent!, repo: redact(repo), since: at });
      }
      result.completed.push(...unique.values());
    };
    await Promise.all([
      (async () => {
        const dirs = await readdir(this.root, { withFileTypes: true }).catch(() => []);
        await Promise.all(dirs.filter(dir => dir.isDirectory()).map(async dir => add(await read(join(this.root, dir.name, 'state')), this.host, dir.name, true)));
        if (since !== undefined) done(await read(join(this.root, 'done.log')), this.host);
      })(),
      ...[...new Set(this.options.remotes ?? [])].map(async host => {
        try {
          const parts = (await this.remote(host, since)).split('\0');
          if (parts.pop() !== '' || parts.length % 3 !== 0) throw new Error('invalid dump');
          for (let i = 0; i < parts.length; i += 3) {
            if (!(parts[i] === 'state' && parts[i + 1]) && !(parts[i] === 'done' && parts[i + 1] === '' && since !== undefined)) throw new Error('invalid dump');
          }
          for (let i = 0; i < parts.length; i += 3) {
            if (parts[i] === 'state' && parts[i + 1]) await add(parts[i + 2]!, host, parts[i + 1]!, false);
            else if (parts[i] === 'done' && since !== undefined) done(parts[i + 2]!, host);
            else throw new Error('invalid dump');
          }
        } catch { result.unreachable.push(host); }
      }),
    ]);
    result.unreachable.sort();
    return result;
  }
  // No timer here: only a request or the App channel's own read while an App
  // stream is open refreshes this cache. maxAge 0 reads again however fresh
  // the cache is (the channel's 15-second read for the sessions frame).
  read(active: boolean, maxAge = 15_000): Promise<OwnerSessionsJson> {
    const now = this.now();
    if (!active || (this.cache && now >= this.cache.at && now - this.cache.at < maxAge)) return Promise.resolve(this.cache?.value ?? empty());
    return this.pending ??= this.collect().then(({ sessions, unreachable }) => {
      const value = { sessions, unreachable }; this.cache = { at: this.now(), value }; return value;
    }).finally(() => { this.pending = undefined; });
  }
  // Fresh snapshot for the digest, sharing one local/remote collection with completions.
  async digestSince(since: number): Promise<OwnerSessionsJson & { completed: OwnerCompletion[] }> {
    if (!Number.isSafeInteger(since) || since < 0) throw new Error('Invalid completion time');
    return this.collect(since);
  }
  async completedSince(since: number): Promise<{ completed: OwnerCompletion[]; unreachable: string[] }> {
    if (!Number.isSafeInteger(since) || since < 0) throw new Error('Invalid completion time');
    const { completed, unreachable } = await this.collect(since);
    return { completed, unreachable };
  }
}

export function ownerSessionsSeen(value: OwnerSessionsJson, seen: (id: string) => number | undefined) {
  const sessions = value.sessions.map(row => ({ ...row, seen: row.state === 'done' && seen(row.id) === row.since }));
  const rank = (row: typeof sessions[number]) => row.state === 'waiting' ? 0 : row.state === 'done' && !row.seen ? 1 : row.state === 'working' ? 2 : 3;
  sessions.sort((a, b) => rank(a) - rank(b) || (a.state === 'waiting' ? a.since - b.since : b.since - a.since) || a.id.localeCompare(b.id));
  return { sessions, unreachable: value.unreachable };
}
