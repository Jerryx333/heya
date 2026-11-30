import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { redact } from '../security/redact.ts';
import { scanText } from '../security/scan.ts';
import { IMAGE_LIMIT, imageHeader } from '../store/images.ts';
import { cropImage } from './crop.ts';
import type { FeishuAskChat, FeishuProject } from './config.ts';

export const MAX_IMAGES = 4;
export type Box = [number, number, number, number];
export type ImageRequest = string | { path: string; box?: Box };
export type DraftImage = { path: string; bytes: number; sha256: string };
type CheckedImage = DraftImage & { type: ReturnType<typeof imageHeader> };
type Rejected = { path: string; why: string };
export type ImageCheck = { images: CheckedImage[]; rejected: Rejected[] };

const secretName = (path: string) => scanText(basename(path)).some(f => f.category === 'secret');
export const safeImagePath = (path: string) => secretName(path) ? join(redact(path.slice(0, -basename(path).length)), '[已隐藏的文件名]') : redact(path);

export function imageBox(value: unknown): Box | undefined {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(n => typeof n === 'number' && Number.isFinite(n))) return;
  const [x, y, width, height] = value as Box;
  // Fractions of the picture (what a model looking at a shrunk picture can tell), or pixels.
  if (value.some(n => !Number.isInteger(n))) return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1.001 && y + height <= 1.001 ? [x, y, width, height] : undefined;
  if (!value.every(Number.isSafeInteger)) return;
  if (width > 0 && height > 0 && Number.isSafeInteger(x + width) && Number.isSafeInteger(y + height)) return [x, y, width, height];
}
export function parseImages(value: unknown): ImageRequest[] | undefined {
  if (!Array.isArray(value)) return;
  const images: ImageRequest[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) images.push(item);
    else if (item && typeof item.path === 'string' && item.path.trim()) {
      const box = imageBox(item.box);
      if (item.box === undefined || box) images.push(box ? { path: item.path, box } : item.path);
    }
    if (images.length === MAX_IMAGES) break;
  }
  return images;
}

export function imageRoots(work: string, group?: FeishuAskChat | FeishuProject, task = false): string[] {
  const project = group && 'dirs' in group ? group : undefined;
  const roots = [work];
  if (project?.protoDir) roots.push(project.protoDir);
  if (task && group) roots.push(group.cwd, ...(project?.dirs ?? []));
  return roots;
}

function inside(path: string, root: string): boolean {
  const part = relative(root, path);
  return !!part && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

function inspect(path: string, roots: string[]): CheckedImage {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/u.test(path)) throw new Error('需要有效的绝对路径');
  if (path.split(sep).includes('..')) throw new Error('路径不能包含 ..');
  if (secretName(path)) throw new Error('文件名疑似含密钥');
  const actual = realpathSync(path);
  if (!roots.some(root => inside(actual, root))) throw new Error('图片在可信目录之外');
  if (secretName(actual)) throw new Error('文件名疑似含密钥');
  if (basename(actual).startsWith('-') || /^img_/u.test(basename(actual))) throw new Error('文件名可能被解释为参数或飞书图片 key');
  const fd = openSync(actual, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error('图片须为普通文件');
    if (!before.size) throw new Error('图片为空');
    if (before.size > IMAGE_LIMIT) throw new Error('图片超过 8 MiB');
    const data = Buffer.alloc(before.size);
    let read = 0;
    while (read < data.length) {
      const n = readSync(fd, data, read, data.length - read, null);
      if (!n) break;
      read += n;
    }
    const after = fstatSync(fd);
    if (read !== data.length || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error('检查时图片发生变化');
    return { path: actual, bytes: read, sha256: createHash('sha256').update(data).digest('hex'), type: imageHeader(data) };
  } finally { closeSync(fd); }
}

export function checkImages(paths: readonly string[], roots: readonly string[]): ImageCheck {
  const trusted = roots.flatMap(root => {
    try { return isAbsolute(root) ? [realpathSync(root)] : []; } catch { return []; }
  });
  const images: CheckedImage[] = [], rejected: Rejected[] = [];
  for (const [i, path] of paths.entries()) {
    try {
      if (i >= MAX_IMAGES) throw new Error('一次最多附四张图');
      images.push(inspect(path, trusted));
    } catch (error) {
      rejected.push({ path: safeImagePath(path), why: error instanceof Error && !('code' in error) ? error.message : '无法读取图片' });
    }
  }
  return { images, rejected };
}

const draftImage = ({ path, bytes, sha256 }: DraftImage): DraftImage => ({ path, bytes, sha256 });
export const logImages = (images: readonly DraftImage[]) => images.map(({ path, bytes, sha256 }) => ({ path: safeImagePath(path), bytes, sha256: sha256.slice(0, 12) }));

export function recheckImage(image: DraftImage, roots: readonly string[]): string | undefined {
  const checked = checkImages([image.path], roots);
  const current = checked.images[0];
  if (!current) return checked.rejected[0]?.why ?? '无法检查图片';
  if (current.path !== image.path || current.sha256 !== image.sha256 || current.bytes !== image.bytes) return '图片与出卡或首次检查时不一致';
}

export async function prepareImages(requests: ImageRequest[], roots: string[], cropDir: string,
  note: (entry: Record<string, unknown>) => void, crop = cropImage): Promise<{ images: DraftImage[]; rejected: Rejected[] }> {
  const images: DraftImage[] = [], rejected: Rejected[] = [];
  for (const [i, request] of requests.entries()) {
    const path = typeof request === 'string' ? request : request.path;
    const checked = i < MAX_IMAGES ? checkImages([path], roots) : { images: [], rejected: [{ path: safeImagePath(path), why: '一次最多附四张图' }] };
    rejected.push(...checked.rejected);
    const image = checked.images[0];
    if (!image) continue;
    if (typeof request !== 'string' && request.box) {
      try {
        const output = await crop(image.path, request.box, undefined, cropDir);
        if (recheckImage(image, roots)) throw new Error('Source changed during crop');
        const cropped = checkImages([output], roots).images[0];
        if (!cropped) throw new Error('Invalid crop');
        images.push(draftImage(cropped));
        continue;
      } catch { note({ event: 'image-crop-failed', path: safeImagePath(image.path), why: '标红框失败，使用原图' }); }
    }
    images.push(draftImage(image));
  }
  for (const item of rejected) note({ event: 'image-rejected', ...item });
  return { images, rejected };
}
