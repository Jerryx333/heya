import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';

// Image helpers of the store (moved out of index.ts): reading an image's type
// from its header, and the image paths in a report.

export const IMAGE_LIMIT = 8 * 1024 * 1024;
// A local image path in a report: absolute or under ~, in backticks (spaces allowed) or set off by space, quotes, brackets or the line's ends.
export const REPORT_IMAGE_PATH = /`((?:\/|~\/)[^`\n]+?\.(?:png|jpe?g|gif|webp))`|(?<=^|[\s'"(<（「：:])((?:\/|~\/)[^\s`'"()<>（）「」]+?\.(?:png|jpe?g|gif|webp))(?=$|[\s'"),.;:<>，。；：）」])/gimu;
// Where this Mac keeps the copy of an image a report from a task on another Mac names:
// under <agentDir>/remote/<machine>/images by its path there (`~/…` as written). The relay
// fetches it at the turn's end (remote-session.ts pullReportImages). undefined for a path that could leave that directory.
export function mirroredImage(agentDir: string, machine: string, path: string): string | undefined {
  if (/[\0\r\n]/.test(path) || path.split('/').some(part => part === '..' || part === '.')) return undefined;
  return join(agentDir, 'remote', machine, 'images', path);
}
// A report's words without the paths of the images it shows (// 「不用展示路径了」): `names` are those images' file names. A line that
// was only a short label and paths goes whole; elsewhere just the path goes.
export function withoutImagePaths(text: string, names: Set<string>): string {
  if (!names.size) return text;
  const lines = text.split('\n').flatMap(line => {
    let hit = false;
    const rest = line.replace(REPORT_IMAGE_PATH, (all, quoted?: string, bare?: string) =>
      names.has(basename(quoted ?? bare!)) ? (hit = true, '') : all);
    if (!hit) return [line];
    const left = rest.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').replace(/[\s、，,]+/g, ' ').trim().replace(/[\s：:。.！!？?]+$/, '');
    return [...left].length <= 8 ? [] : [rest.replace(/[ \t]{2,}/g, ' ').replace(/ +(?=[，。；：、）」,.;:)])/g, '').trimEnd()];
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
// The image type from the file header, never from the name.
export function imageType(path: string): 'png' | 'jpg' | 'gif' | 'webp' {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Image is not a regular file');
    if (stat.size > IMAGE_LIMIT) throw new Error('Image larger than 8 MiB');
    const head = Buffer.alloc(12);
    readSync(fd, head, 0, 12, 0);
    return imageHeader(head);
  } catch (error) {
    if (error instanceof Error && /^(Image|Not a)/.test(error.message)) throw error;
    throw new Error('Image unreadable');
  } finally { if (fd !== undefined) closeSync(fd); }
}
export function imageHeader(head: Buffer): 'png' | 'jpg' | 'gif' | 'webp' {
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head.subarray(0, 6).toString('latin1') === 'GIF87a' || head.subarray(0, 6).toString('latin1') === 'GIF89a') return 'gif';
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  throw new Error('Not a PNG, JPEG, GIF or WebP image');
}
