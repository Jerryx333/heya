import { privateFiles } from '../platform/index.ts';
import { callName } from '../agent/personal.ts';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync, lstatSync, unlinkSync, openSync, closeSync, fstatSync, renameSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { IMAGE_TAG, neutralize } from '../agent/provenance.ts';
import { isOwnerPrivate } from '../channels/outlet.ts';
import type { OutboundFile } from '../channels/types.ts';
import { IMAGE_LIMIT, imageHeader, imageType, mirroredImage, REPORT_IMAGE_PATH } from './images.ts';
import type { InboundData, Store } from './index.ts';
// Files the owner's App devices upload and the images heya sends (app_attachments, the inbox and
// attachments directories), as Store's methods of the same names.
export class AttachmentError extends Error {}
export class AttachmentQuotaError extends Error {}
export type AppAttachment = { name: string | null; kind: 'image' | 'file' | null; id: string; direction: 'in' | 'out'; deviceId: string | null; path: string; mime: string; size: number; sha256: string; createdAt: number; usedBy: string | null; usedAt: number | null };
export const attachmentLine = (a: AppAttachment): string => a.kind === 'file'
  ? `[${callName()}发来的文件] ${neutralize(a.name ?? '')} ${a.path}` : `${IMAGE_TAG} ${a.path}`;
const imageMime = (type: string) => `image/${type === 'jpg' ? 'jpeg' : type}`;
const expiredAttachment = (a: AppAttachment, now: number): boolean => {
  const since = a.direction === 'in' ? a.usedAt ?? a.createdAt : a.createdAt;
  const days = a.direction === 'in' && !a.usedBy ? 1 : a.kind === 'file' ? 14 : 90;
  return since < now - days * 86_400_000;
};
export function appAttachment(store: Store, id: string): AppAttachment | undefined {
  return store.prepare('SELECT * FROM app_attachments WHERE id=?').get(id) as AppAttachment | undefined;
}
// Images a task's report names by local path:
// each regular PNG / JPEG / GIF / WebP up to 8 MiB is copied into the inbox
// as the report's outbound attachment, so the App shows it as it shows the
// owner's pictures. `machine`: the task runs on that Mac, so the paths are read from its fetched copies. Anything else stays words; the sweep takes copies whose row is gone.
export function attachReportImages(store: Store, requestId: string, text: string, now = Date.now(), machine?: string | null): void {
  // name → the file here. A task on another Mac names paths there: only the copy fetched from it counts.
  const paths = new Map<string, string>();
  for (const match of text.matchAll(REPORT_IMAGE_PATH)) {
    const path = match[1] ?? match[2]!;
    const file = machine ? mirroredImage(dirname(store.inboxDir), machine, path) : path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
    if (file !== undefined) paths.set(file, basename(path));
    if (paths.size >= 20) break;
  }
  if (!paths.size) return;
  mkdirSync(store.inboxDir, { recursive: true, mode: 0o700 });
  for (const [file, name] of paths) {
    const id = randomBytes(16).toString('hex'), path = join(store.inboxDir, id);
    try {
      const type = imageType(file);
      copyFileSync(file, path, constants.COPYFILE_EXCL);
      privateFiles.protect(path, 0o600);
      if (imageType(path) !== type) throw new Error('Image changed while copying');
      const bytes = readFileSync(path);
      store.prepare("INSERT INTO app_attachments (id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES (?,'out',NULL,?,?,?,?,?,?,?,?,'image')")
        .run(id, path, imageMime(type), bytes.length, createHash('sha256').update(bytes).digest('hex'), now, requestId, now, name);
    } catch { try { unlinkSync(path); } catch {} }
  }
}
// The images a task's report showed (attachReportImages), in the order it named them.
export function reportImages(store: Store, requestId: string): AppAttachment[] {
  return store.prepare("SELECT * FROM app_attachments WHERE direction='out' AND usedBy=? ORDER BY rowid").all(requestId) as AppAttachment[];
}
// The inbound images one request used, in upload order; empty for none.
export function appAttachmentsUsedBy(store: Store, requestId: string): AppAttachment[] {
  return store.prepare("SELECT * FROM app_attachments WHERE direction='in' AND usedBy=? ORDER BY rowid").all(requestId) as AppAttachment[];
}
export function uploadAppAttachment(store: Store, deviceId: string, body: Buffer, mime: string, now = Date.now()): AppAttachment {
  if (body.length > IMAGE_LIMIT || imageMime(imageHeader(body)) !== mime) throw new Error('Invalid image');
  const id = randomBytes(16).toString('hex'), path = join(store.inboxDir, id);
  mkdirSync(store.inboxDir, { recursive: true, mode: 0o700 });
  const inbox = lstatSync(store.inboxDir);
  if (!inbox.isDirectory() || inbox.isSymbolicLink()) throw new Error('Invalid inbox directory');
  privateFiles.protect(store.inboxDir, 0o700);
  try {
    store.transaction(() => {
      const quota = store.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size),0) AS size FROM app_attachments WHERE direction='in' AND deviceId=? AND usedBy IS NULL").get(deviceId)!;
      if (Number(quota.n) >= 20) throw new AttachmentQuotaError();
      writeFileSync(path, body, { mode: 0o600, flag: 'wx' });
      store.prepare("INSERT INTO app_attachments (id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt) VALUES (?,'in',?,?,?,?,?,?,NULL,NULL)").run(id, deviceId, path, mime, body.length, createHash('sha256').update(body).digest('hex'), now);
    });
  } catch (error) { try { unlinkSync(path); } catch {} throw error; }
  return store.appAttachment(id)!;
}
export function saveAppUpload(store: Store, deviceId: string, upload: { path: string; head: Buffer; size: number; sha256: string }, originalName: string, now = Date.now()): AppAttachment {
  const name = Array.from(originalName.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')).slice(0, 200).join('');
  let kind = 'file', mime = 'application/octet-stream';
  if (upload.size <= IMAGE_LIMIT) try { mime = imageMime(imageHeader(upload.head)); kind = 'image'; } catch {}
  const id = randomBytes(16).toString('hex'), extension = /\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1];
  const path = join(store.inboxDir, id + (kind === 'file' && extension ? `.${extension}` : ''));
  try {
    store.transaction(() => {
      const quota = store.prepare("SELECT COUNT(*) AS n FROM app_attachments WHERE direction='in' AND deviceId=? AND usedBy IS NULL").get(deviceId)!;
      if (Number(quota.n) >= 20) throw new AttachmentQuotaError();
      renameSync(upload.path, path);
      store.prepare("INSERT INTO app_attachments (id,direction,deviceId,path,mime,size,sha256,createdAt,name,kind) VALUES (?,'in',?,?,?,?,?,?,?,?)")
        .run(id, deviceId, path, mime, upload.size, upload.sha256, now, name, kind);
    });
  } catch (error) { try { unlinkSync(path); } catch {} throw error; }
  return store.appAttachment(id)!;
}
export function attachmentFields(store: Store, ids: string[], imageIds = false): { attachments: unknown[]; files?: { id: string; name: string; size: number }[] } {
  const rows = ids.map(id => store.appAttachment(id)).filter((a): a is AppAttachment => !!a);
  const images = rows.filter(a => a.kind !== 'file'), files = rows.filter(a => a.kind === 'file').map(a => ({ id: a.id, name: a.name ?? '', size: a.size }));
  return { attachments: images.map(a => imageIds ? a.id : ({ id: a.id, mime: a.mime, size: a.size })), ...(files.length ? { files } : {}) };
}
export function openAppAttachment(store: Store, id: string, now = Date.now()): { attachment: AppAttachment; fd: number } | undefined {
  const attachment = store.appAttachment(id);
  if (!attachment || expiredAttachment(attachment, now)) return;
  let fd: number | undefined;
  try {
    fd = openSync(attachment.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== attachment.size) throw Error('Invalid attachment');
    if (attachment.kind !== 'file') {
      const bytes = readFileSync(fd);
      if (createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) throw Error('Invalid image');
    }
    return { attachment, fd };
  } catch { if (fd !== undefined) closeSync(fd); return; }
}
export function checkAppAttachments(store: Store, ids: string[], deviceId: string, requestId: string, now = Date.now()): AppAttachment[] {
  return ids.map(id => {
    const a = store.appAttachment(id);
    if (!a || a.direction !== 'in' || a.deviceId !== deviceId || (a.usedBy !== null && a.usedBy !== requestId)
      || expiredAttachment(a, now)) throw new AttachmentError();
    try { if (!lstatSync(a.path).isFile()) throw new AttachmentError(); } catch { throw new AttachmentError(); }
    return a;
  });
}
export function useAppAttachments(store: Store, requestId: string, inbound: InboundData | undefined, now: number): AppAttachment[] {
  const files = store.checkAppAttachments(inbound?.attachments ?? [], inbound?.deviceId ?? '', requestId, now);
  for (const a of files) store.prepare('UPDATE app_attachments SET usedBy=?,usedAt=COALESCE(usedAt,?) WHERE id=?').run(requestId, now, a.id);
  return files;
}
export function downloadAppAttachment(store: Store, id: string, now = Date.now()): { attachment: AppAttachment; bytes: Buffer } | undefined {
  const attachment = store.appAttachment(id);
  if (!attachment || expiredAttachment(attachment, now)) return;
  let fd: number | undefined;
  try {
    fd = openSync(attachment.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== attachment.size) return;
    const bytes = readFileSync(fd);
    if (bytes.length !== attachment.size || createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) return;
    return { attachment, bytes };
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}
// Only generated inbox names, unreferenced for at least a day; never follow links.
export function sweepInbox(store: Store, now: number): void {
  let names: string[];
  try { names = readdirSync(store.inboxDir); } catch { return; }
  const referenced = new Set(store.prepare('SELECT path FROM app_attachments').all().map(row => String(row.path)));
  for (const name of names) {
    if (!/^(?:[a-f0-9]{32}(?:\.[A-Za-z0-9]{1,10})?|\.upload-[a-f0-9]{32})$/.test(name)) continue;
    const path = join(store.inboxDir, name);
    try {
      const stat = lstatSync(path);
      if (!referenced.has(path) && (stat.isFile() || stat.isSymbolicLink()) && now - stat.mtimeMs > 86_400_000) unlinkSync(path);
    } catch { /* Best effort. */ }
  }
}
export function unlinkAttachment(store: Store, path: string): void {
  if (dirname(path) !== store.attachmentsDir) return;
  try { unlinkSync(path); } catch { /* Already gone, or retried by the sweep. */ }
}
// Orphans: files no outbox row references, older than a day (a newer one may be mid-enqueue).
export function sweepAttachments(store: Store, now: number): void {
  let names: string[];
  try { names = readdirSync(store.attachmentsDir); } catch { return; }
  const referenced = new Set<string>();
  for (const row of store.prepare('SELECT attachments FROM outbox WHERE attachments IS NOT NULL').all())
    for (const file of JSON.parse(String(row.attachments)) as OutboundFile[]) referenced.add(file.path);
  for (const name of names) {
    const path = join(store.attachmentsDir, name);
    try {
      const stat = lstatSync(path);
      if (!referenced.has(path) && now - stat.mtimeMs > 86_400_000) unlinkSync(path);
    } catch { /* Best effort. */ }
  }
}
// Copy an image into the attachments directory and queue it in one outbox row.
// Only regular PNG / JPEG / GIF / WebP files up to 8 MiB; errors carry fixed text.
export function enqueueImage(store: Store, source: string, to: string, file: string, caption: string, now = Date.now()): number {
  const type = imageType(file);
  mkdirSync(store.attachmentsDir, { recursive: true, mode: 0o700 });
  privateFiles.protect(store.attachmentsDir, 0o700);
  const path = join(store.attachmentsDir, `${randomBytes(16).toString('hex')}.${type}`);
  copyFileSync(file, path, constants.COPYFILE_EXCL);
  privateFiles.protect(path, 0o600);
  if (imageType(path) !== type) { store.unlinkAttachment(path); throw new Error('Image changed while copying'); }
  try {
    store.db.exec('BEGIN IMMEDIATE');
    try {
      let card: Record<string, unknown> | undefined;
      if (!store.hasReply(source) && store.eventOutlets && isOwnerPrivate(to, store.eventOutlets)) {
        const bytes = readFileSync(path), id = randomBytes(16).toString('hex'), mime = imageMime(type);
        store.prepare("INSERT INTO app_attachments (id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt) VALUES (?,'out',NULL,?,?,?,?,?,NULL,NULL)").run(id, path, mime, bytes.length, createHash('sha256').update(bytes).digest('hex'), now);
        card = { attachments: [{ id, mime, size: bytes.length, name: `image.${type}` }] };
      }
      store.writeOutbox(source, { to, content: caption, replyTo: source, chunk: 0, chunks: 1, files: [{ path, name: `image.${type}` }] }, now, 'image', card);
      const row = store.prepare('SELECT id FROM outbox WHERE sourceReplyId=? ORDER BY id DESC LIMIT 1').get(source);
      store.db.exec('COMMIT');
      return Number(row!.id);
    } catch (error) { store.db.exec('ROLLBACK'); throw error; }
  } catch (error) { store.unlinkAttachment(path); throw error; }
}
