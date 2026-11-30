import { macProgram } from '../platform/index.ts';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { outputLines } from '../agent/outputs.ts';
import { reportParts } from '../agent/report-parts.ts';
import { PRIVATE, SENSITIVE } from './borrow.ts';
import { BATCH_BYTES, fits } from './outbox.ts';
import { OUTPUT_BYTES, OUTPUT_ENTRIES, outputZip } from './output-zip.ts';
import { IMAGE_BYTES, IMAGE_MAX, IMAGES_PER_REPORT } from './envelope.ts';
import { REPORT_IMAGE_PATH } from '../store/images.ts';

export type ReportOutput = { path: string; size: number; folder: boolean; data?: string; reason?: 'too-large' | 'unsupported' };

// Private and credential-like places (borrow.ts) never ride along. Check both the spelling and the real path. A link to a private place, and a
// directory containing such a place, must not turn into an attachment either.
function allowed(path: string, home: string, heyaHome?: string): boolean {
  const relative = path.slice(home.length + 1);
  if (!path.startsWith(home + sep) || [...PRIVATE, ...SENSITIVE].some(p => relative === p || relative.startsWith(p + '/'))) return false;
  if (!heyaHome || path !== heyaHome && !path.startsWith(heyaHome + sep)) return true;
  // Only a task's working directory is public, never the surrounding heya state.
  const tasks = join(heyaHome, 'agent', 'tasks') + sep;
  return path.startsWith(tasks) && path.slice(tasks.length).split('/').filter(Boolean).length >= 1;
}
function inspect(path: string, home: string, heyaHome?: string): { size: number; folder: boolean; reason?: 'unsupported' } | undefined {
  if (!isAbsolute(path) || /[\\\0-\x1f]/.test(path) || path.split('/').some(p => p === '..' || p === '.')) return;
  const root = realpathSync(home);
  const heyaRoot = heyaHome ? realpathSync(heyaHome) : undefined;
  let size = 0, entries = 0, unsupported = false;
  const folder = lstatSync(path).isDirectory();
  const visit = (file: string) => {
    if (!allowed(file, home, heyaHome)) throw new Error('private output');
    const stat = lstatSync(file);
    if (++entries > OUTPUT_ENTRIES) { unsupported = true; return; }
    let real: string;
    try { real = realpathSync(file); } catch (error) {
      if (stat.isSymbolicLink() && (error as NodeJS.ErrnoException).code === 'ENOENT') { unsupported = true; return; }
      throw error;
    }
    if (!allowed(real, root, heyaRoot)) throw new Error('private output');
    if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) { unsupported = true; return; }
    if (stat.isDirectory()) {
      for (const name of readdirSync(file)) {
        visit(join(file, name));
        if (entries > OUTPUT_ENTRIES) break;
      }
    } else size += stat.size;
  };
  visit(path);
  return { size, folder, ...(unsupported ? { reason: 'unsupported' as const } : {}) };
}

function readOutput(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('output changed');
    // Bound the read as well as the stat: a growing file cannot exhaust memory.
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw new Error('output changed');
      offset += count;
    }
    if (fstatSync(fd).size !== stat.size) throw new Error('output changed');
    return bytes;
  } finally { closeSync(fd); }
}

// The envelope's actual serialized size includes words, images, base64 and
// metadata. Reserve all metadata before adding contents; images keep priority.
export function reportOutputs(task: number, content: string, message: object, home = homedir(), heyaHome?: string): ReportOutput[] {
  const outputs: ReportOutput[] = [];
  for (const path of outputLines(reportParts(task, content)[0]).paths) {
    try {
      const info = inspect(path, home, heyaHome);
      if (info) outputs.push({ path, reason: 'too-large', ...info });
    } catch { /* Missing, private or unreadable: do not publish metadata. */ }
  }
  if (!fits({ ...message, outputs: outputs.map(o => ({ ...o, reason: 'unsupported' })) })) return [];
  // Reserve the extra two bytes if a later pack failure changes too-large to unsupported.
  let used = Buffer.byteLength(JSON.stringify({ ...message, outputs })) + outputs.length * 2;
  for (const item of [...outputs]) {
    if (item.reason === 'unsupported' || item.size > OUTPUT_BYTES) continue;
    const { reason: _reason, ...plain } = item;
    const delta = (size: number) => Buffer.byteLength(JSON.stringify({ ...plain, data: '' }))
      - Buffer.byteLength(JSON.stringify(item)) + Math.ceil(size / 3) * 4;
    // Files need no read/base64 allocation when their stat already exceeds the budget.
    if (!item.folder && used + delta(item.size) > BATCH_BYTES - 1024 - 32) continue;
    try {
      const bytes = item.folder
        ? execFileSync(macProgram('/usr/bin/ditto'), ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', '--noacl', '--', item.path, '-'],
          { maxBuffer: OUTPUT_BYTES, timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] })
        : readOutput(item.path, OUTPUT_BYTES);
      if (bytes.length > OUTPUT_BYTES) continue;
      if (item.folder) outputZip(bytes, basename(item.path));
      // Recheck after reading/packing as well: never accept a newly inserted link.
      const after = inspect(item.path, home, heyaHome);
      if (!after || after.reason || after.size !== item.size || after.folder !== item.folder) throw new Error('output changed');
      const added = delta(bytes.length);
      if (used + added <= BATCH_BYTES - 1024 - 32) {
        const candidate = { ...item, data: bytes.toString('base64') };
        delete candidate.reason;
        used += added;
        Object.assign(item, candidate); delete item.reason;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOBUFS') continue;
      const before = Buffer.byteLength(JSON.stringify(item));
      if (['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '') || (error as Error).message === 'private output') outputs.splice(outputs.indexOf(item), 1);
      else item.reason = 'unsupported';
      used += (outputs.includes(item) ? Buffer.byteLength(JSON.stringify(item)) : -1) - before;
    }
  }
  return outputs;
}

// Existing image collection, kept here so handoff stays below its line limit.
// A private output named as an image must not slip through the image budget.
export function reportImages(task: number, content: string, home = homedir(), heyaHome?: string): { path: string; data: string }[] {
  const paths = new Set(outputLines(reportParts(task, content)[0]).paths);
  const images: { path: string; data: string }[] = [];
  let total = 0;
  for (const match of content.matchAll(new RegExp(REPORT_IMAGE_PATH.source, REPORT_IMAGE_PATH.flags))) {
    const path = match[1] ?? match[2] ?? '';
    if (images.length >= IMAGES_PER_REPORT || !isAbsolute(path)) continue;
    try {
      if (paths.has(path)) { const info = inspect(path, home, heyaHome); if (!info || info.reason) continue; }
      const stat = statSync(path);
      if (!stat.isFile() || stat.size > IMAGE_MAX || total + stat.size > IMAGE_BYTES) continue;
      const bytes = paths.has(path) ? readOutput(path, IMAGE_MAX) : readFileSync(path);
      if (bytes.length > IMAGE_MAX || total + bytes.length > IMAGE_BYTES) continue;
      images.push({ path, data: bytes.toString('base64') }); total += bytes.length;
    } catch { /* gone or private */ }
  }
  return images;
}
