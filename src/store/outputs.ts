import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { OUTPUT_BYTES, outputZip } from '../computers/output-zip.ts';
import type { ReportOutput } from '../computers/report-outputs.ts';

type Reason = 'too-large' | 'unsupported';
type Metadata = { task: number; path: string; machine: string; size: number; computer: string; reason?: Reason; at: number };
type Index = Map<string, Metadata>;
type Resolved = { file: string; stat: Stats } | { elsewhere: string; reason: Reason; size: number } | undefined;
const keyOf = (task: number, path: string) => JSON.stringify([task, path]);
const validTask = (task: number) => Number.isSafeInteger(task) && task > 0;
export const OUTPUT_CACHE_BYTES = 1024 * 1024 * 1024, OUTPUT_CACHE_ENTRIES = 2000;

export function mirroredOutput(agentDir: string, machine: string, path: string, task: number): string | undefined {
  if (!validTask(task) || !machine || /[\\/\0-\x1f]/.test(machine) || machine === '.' || machine === '..' || !isAbsolute(path)
    || /[\\\0-\x1f]/.test(path) || path === '/' || path.split('/').some(p => p === '..' || p === '.')) return;
  // Tasks and overlapping outputs (a folder plus one of its children) own separate copies.
  const hash = createHash('sha256').update(path).digest('hex');
  return join(agentDir, 'remote', machine, 'outputs', String(task), hash, basename(path));
}

function safe(agentDir: string, path: string, create = false): boolean {
  const parts = relative(agentDir, path).split('/');
  if (parts.some(p => p === '..')) return false;
  let current = agentDir;
  for (let i = -1; i < parts.length; i++) {
    if (i >= 0) current = join(current, parts[i]!);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink() || (create || i < parts.length - 1) && !stat.isDirectory()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
      if (!create) return false;
      mkdirSync(current, { mode: 0o700 });
    }
  }
  return true;
}

type Cached = { stamp: string; index: Index };
type Snapshot = { files: Map<string, Cached>; byOutput: Map<string, Metadata[]> };
const snapshots = new Map<string, Snapshot>();
function readIndex(agentDir: string, machine: string, previous?: Cached): Cached {
  const path = join(agentDir, 'remote', machine, 'outputs.json');
  let stamp = 'missing';
  try {
    if (!safe(agentDir, path)) return { stamp, index: new Map() };
    const stat = statSync(path);
    stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    if (previous?.stamp === stamp) return previous;
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const index: Index = new Map();
    if (data && typeof data === 'object' && !Array.isArray(data)) for (const raw of Object.values(data)) {
      if (!raw || typeof raw !== 'object') continue;
      const m = raw as Metadata;
      if (!validTask(m.task) || typeof m.path !== 'string' || m.machine !== machine || !mirroredOutput(agentDir, machine, m.path, m.task)
        || typeof m.computer !== 'string' || !Number.isSafeInteger(m.size) || m.size < 0 || !Number.isFinite(m.at)
        || m.reason !== undefined && m.reason !== 'too-large' && m.reason !== 'unsupported') continue;
      index.set(keyOf(m.task, m.path), m);
    }
    return { stamp, index };
  } catch { return { stamp, index: new Map() }; }
}
function snapshot(agentDir: string): Snapshot {
  const previous = snapshots.get(agentDir), files = new Map<string, Cached>();
  const root = join(agentDir, 'remote');
  let names: string[] = [];
  try { if (safe(agentDir, root)) names = readdirSync(root); } catch { /* unreadable mirror */ }
  for (const name of names) {
    if (!mirroredOutput(agentDir, name, '/check', 1)) continue;
    files.set(name, readIndex(agentDir, name, previous?.files.get(name)));
  }
  if (previous && files.size === previous.files.size && [...files].every(([name, value]) => previous.files.get(name) === value)) return previous;
  const byOutput = new Map<string, Metadata[]>();
  for (const { index } of files.values()) for (const [key, meta] of index) {
    const entries = byOutput.get(key) ?? [];
    entries.push(meta); byOutput.set(key, entries);
  }
  for (const entries of byOutput.values()) entries.sort((a, b) => b.at - a.at);
  const next = { files, byOutput };
  if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value!);
  snapshots.set(agentDir, next);
  return next;
}
function writeIndex(agentDir: string, machine: string, index: Index): void {
  const root = join(agentDir, 'remote', machine), path = join(root, 'outputs.json');
  try { if (!safe(agentDir, path) && lstatSync(path)) throw new Error('unsafe output index'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const stage = mkdtempSync(join(root, '.output-index-'));
  try {
    const next = join(stage, 'index.json');
    writeFileSync(next, JSON.stringify(Object.fromEntries(index)), { mode: 0o600 }); renameSync(next, path);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}
function prune(agentDir: string): void {
  const all = snapshot(agentDir);
  const entries = [...all.files.values()].flatMap(c => [...c.index.values()]).sort((a, b) => a.at - b.at);
  let bytes = entries.reduce((n, m) => n + (m.reason ? 0 : m.size), 0), count = entries.length;
  const changed = new Map<string, Index>();
  for (const m of entries) {
    if (bytes <= OUTPUT_CACHE_BYTES && count <= OUTPUT_CACHE_ENTRIES) break;
    const target = mirroredOutput(agentDir, m.machine, m.path, m.task)!;
    if (safe(agentDir, target)) rmSync(dirname(target), { recursive: true, force: true });
    const index = changed.get(m.machine) ?? new Map(all.files.get(m.machine)!.index);
    index.delete(keyOf(m.task, m.path)); changed.set(m.machine, index);
    bytes -= m.reason ? 0 : m.size; count--;
  }
  for (const [machine, index] of changed) writeIndex(agentDir, machine, index);
}

export function mirrorOutputs(agentDir: string, machine: string, computer: string, items: unknown, at: number, task: number,
  log: (line: string) => void = () => {}): void {
  if (!validTask(task) || !Array.isArray(items) || !Number.isFinite(at)) return;
  for (const raw of items.slice(0, 20)) {
    try { mirrorOne(agentDir, machine, computer, raw, at, task); }
    catch { log(`computers: output mirror failed for task ${task}`); }
  }
  try { prune(agentDir); } catch { log(`computers: output mirror cleanup failed for task ${task}`); }
}
function mirrorOne(agentDir: string, machine: string, computer: string, raw: unknown, at: number, task: number): void {
  if (!raw || typeof raw !== 'object') return;
  const item = raw as ReportOutput;
  const target = typeof item.path === 'string' ? mirroredOutput(agentDir, machine, item.path, task) : undefined;
  if (!target || !Number.isSafeInteger(item.size) || item.size < 0 || typeof item.folder !== 'boolean') return;
  const unavailable = item.reason === 'too-large' || item.reason === 'unsupported';
  if (!unavailable && (item.size > OUTPUT_BYTES || item.reason !== undefined || typeof item.data !== 'string' || item.data.length > Math.ceil(OUTPUT_BYTES / 3) * 4)) return;
  let bytes: Buffer | undefined, entries: ReturnType<typeof outputZip> | undefined;
  if (!unavailable) {
    bytes = Buffer.from(item.data!, 'base64');
    if (bytes.length > OUTPUT_BYTES || bytes.toString('base64') !== item.data) return;
    try {
      if (item.folder) {
        entries = outputZip(bytes, basename(target));
        if (entries.reduce((sum, entry) => sum + (entry.data?.length ?? 0), 0) !== item.size) return;
      } else if (bytes.length !== item.size) return;
    } catch { return; }
  }
  const root = join(agentDir, 'remote', machine);
  if (!safe(agentDir, root, true) || !safe(agentDir, dirname(target), true)) throw new Error('unsafe output root');
  try { if (!safe(agentDir, target) && lstatSync(target)) throw new Error('unsafe output target'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const index = new Map(snapshot(agentDir).files.get(machine)?.index);
  const key = keyOf(task, item.path);
  if ((index.get(key)?.at ?? -Infinity) > at) return;
  const stage = mkdtempSync(join(root, '.output-'));
  try {
    if (!unavailable) {
      if (entries) {
        for (const entry of entries) {
          const file = join(stage, entry.path);
          mkdirSync(entry.data === undefined ? file : dirname(file), { recursive: true, mode: 0o700 });
          if (entry.data !== undefined) writeFileSync(file, entry.data, { mode: 0o600, flag: 'wx' });
        }
      } else writeFileSync(join(stage, basename(target)), bytes!, { mode: 0o600 });
    }
    rmSync(target, { recursive: true, force: true });
    if (!unavailable) renameSync(join(stage, basename(target)), target);
    index.set(key, { task, path: item.path, machine, computer, size: item.size, at, ...(unavailable ? { reason: item.reason } : {}) });
    writeIndex(agentDir, machine, index);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

// Load once per list/download; metadata is cached by mtime/size and indexed by task + path.
export function outputResolver(agentDir: string): (task: number, machine: string | null | undefined, path: string) => Resolved {
  const { byOutput } = snapshot(agentDir);
  return (task, machine, path) => {
    const local = (): Resolved => { try { return { file: path, stat: statSync(path) }; } catch { return; } };
    const mirrored = (): Resolved => {
      const records = byOutput.get(keyOf(task, path));
      const meta = records?.find(m => m.machine === machine) ?? records?.[0];
      if (!meta) return;
      if (meta.reason) return { elsewhere: meta.computer, reason: meta.reason, size: meta.size };
      const file = mirroredOutput(agentDir, meta.machine, path, task)!;
      try {
        if (safe(agentDir, file)) {
          const stat = statSync(file);
          if (stat.isFile() || stat.isDirectory()) return { file, stat };
        }
      } catch { /* missing mirror */ }
    };
    if (machine?.startsWith('peer:') && byOutput.has(keyOf(task, path))) return mirrored();
    return local() ?? mirrored();
  };
}
export function resolveOutput(agentDir: string, machine: string | null | undefined, path: string, task: number): Resolved {
  return outputResolver(agentDir)(task, machine, path);
}
