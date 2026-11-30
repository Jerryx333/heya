import { privateFiles } from '../platform/index.ts';
import { closeSync, existsSync, constants, createReadStream, createWriteStream, fstatSync, lstatSync, mkdirSync, openSync,
  readdirSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip, gunzipSync } from 'node:zlib';
import { fsyncDirectory } from '../store/atomic.ts';
import type { Store } from '../store/index.ts';
import { isTranscriptPath } from './transcript.ts';

// heya's own copy of each ended main session's transcript (docs/design.md「旧会话原文」):
// Claude Code's retention cleanup also removes heya's transcripts, so `heya history`
// falls back to these gzip copies once the original is gone.
export type TranscriptRetention = { keepDays: number; maxMiB: number };
// The same tail `heya history` reads from an original transcript.
export const TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024;
const NAME = /^[1-9]\d{0,15}\.jsonl\.gz$/;
const DAY = 86_400_000;

export const transcriptArchiveDir = (home: string): string => join(resolve(home), 'agent', 'transcripts');
export const archivePath = (dir: string, name: string | null): string | undefined => name !== null && NAME.test(name) ? join(dir, name) : undefined;

function prepareDir(home: string): string {
  const agent = join(resolve(home), 'agent'), dir = transcriptArchiveDir(home);
  for (const directory of [agent, dir]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw new Error('transcript archive: not a directory');
  }
  privateFiles.protect(dir, 0o700);
  return dir;
}

// The archive's text, at most TRANSCRIPT_MAX_BYTES; undefined when it cannot be read.
export function readArchive(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > TRANSCRIPT_MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    readSync(fd, buffer, 0, stat.size, 0);
    return gunzipSync(buffer, { maxOutputLength: TRANSCRIPT_MAX_BYTES }).toString('utf8');
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Copy (the last TRANSCRIPT_MAX_BYTES of) one transcript, gzipped, through an
// exclusive 0600 temporary file and a rename. False when the source is not a
// regular file, or did not grow since a copy that is still there.
async function copyOne(dir: string, store: Store, candidate: ReturnType<Store['transcriptArchiveCandidates']>[number], now: number): Promise<boolean> {
  const source = candidate.transcriptPath;
  if (!isTranscriptPath(source)) return false;
  let fd: number;
  try { fd = openSync(source, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW); } catch { return false; }
  const name = `${candidate.sessionRow}.jsonl.gz`, temporary = join(dir, `.tmp-${candidate.sessionRow}-${process.pid}-${now}`);
  let owned = true;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size === 0) return false;
    if (candidate.sourcePath === source && candidate.sourceSize !== null && stat.size <= candidate.sourceSize && existsSync(join(dir, name))) return false;
    // The stream owns fd from here and closes it.
    owned = false;
    const input = createReadStream('', { fd, start: Math.max(0, stat.size - TRANSCRIPT_MAX_BYTES), end: stat.size - 1 });
    // Windows requires write access when flushing. Flush on the original write handle.
    await pipeline(input, createGzip({ level: 9 }), createWriteStream(temporary, { flags: 'wx', mode: 0o600, flush: true }));
    const bytes = statSync(temporary).size;
    renameSync(temporary, join(dir, name));
    fsyncDirectory(dir);
    store.recordTranscriptArchive({ sessionRow: candidate.sessionRow, name, sourcePath: source, sourceSize: stat.size, bytes, archivedAt: now });
    return true;
  } finally {
    if (owned) closeSync(fd);
    try { unlinkSync(temporary); } catch { /* Renamed, or never created. */ }
  }
}

// Copy ended main sessions' transcripts that are new or grew, then keep only
// sessions ended within keepDays and at most maxMiB in all, dropping the oldest.
// A pruned session is never copied again. Errors are logged with fixed text.
export async function archiveTranscripts(store: Store, home: string, retention: TranscriptRetention, now: number,
  log: (line: string) => void): Promise<{ copied: number; pruned: number }> {
  const dir = prepareDir(home), cutoff = now - retention.keepDays * DAY;
  let copied = 0, pruned = 0;
  for (const entry of readdirSync(dir)) if (entry.startsWith('.tmp-')) try { unlinkSync(join(dir, entry)); } catch { /* Gone already. */ }
  for (const candidate of store.transcriptArchiveCandidates()) {
    if (candidate.prunedAt !== null || (candidate.endedAt ?? now) < cutoff) continue;
    try { if (await copyOne(dir, store, candidate, now)) copied++; }
    catch { log(`transcript archive: copy of session ${candidate.sessionRow} failed`); }
  }
  const kept = store.transcriptArchives();
  let total = kept.reduce((sum, archive) => sum + archive.bytes, 0);
  for (const archive of kept) {
    if (archive.endedAt >= cutoff && total <= retention.maxMiB * 1024 * 1024) break;
    try { unlinkSync(join(dir, archive.name)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { log('transcript archive: prune failed'); continue; } }
    store.pruneTranscriptArchive(archive.sessionRow, now);
    total -= archive.bytes; pruned++;
  }
  // Files no row keeps (a restored heya.db, say) would otherwise escape the size limit.
  const live = new Set(store.transcriptArchives().map(archive => archive.name));
  for (const entry of readdirSync(dir)) if (NAME.test(entry) && !live.has(entry)) try { unlinkSync(join(dir, entry)); } catch { /* Gone already. */ }
  return { copied, pruned };
}

// One run at a time; a request during a run starts one more after it.
// `settled` waits for the run in progress, if any (shutdown).
export function transcriptArchiver(run: () => Promise<unknown>, log: (line: string) => void): { request(): Promise<void>; settled(): Promise<void> } {
  let current: Promise<void> | undefined, again = false;
  return {
    request() {
      if (current) { again = true; return current; }
      current = (async () => {
        do { again = false; try { await run(); } catch { log('transcript archive failed'); } } while (again);
      })().finally(() => { current = undefined; });
      return current;
    },
    settled: () => current ?? Promise.resolve(),
  };
}
