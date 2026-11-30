import { logImages, recheckImage, type DraftImage } from './images.ts';
import type { Lark } from './lark.ts';

type Note = (entry: Record<string, unknown>) => void;

export function changedImages(images: readonly DraftImage[], roots: string[], note: Note): boolean {
  let changed = false;
  for (const image of images) {
    const why = recheckImage(image, roots);
    if (why) {
      changed = true;
      note({ event: 'image-rejected', ...logImages([image])[0], why });
    }
  }
  return changed;
}

export async function sendImages(lark: Lark, to: string, key: string, images: readonly DraftImage[], roots: string[],
  note: Note, stopped: () => boolean) {
  const results: { path: string; bytes: number; sha256: string; result: string; why?: string }[] = [];
  for (const [i, image] of images.entries()) {
    const meta = logImages([image])[0]!;
    if (stopped()) { results.push({ ...meta, result: 'skipped', why: '监听已停止' }); continue; }
    const why = recheckImage(image, roots);
    if (why) {
      note({ event: 'image-rejected', ...meta, why });
      results.push({ ...meta, result: 'rejected', why });
      continue;
    }
    const suffix = `-i${i + 1}`;
    const sent = await lark.replyImage(to, image.path, key.slice(0, 50 - suffix.length) + suffix)
      .catch(() => ({ ok: false as const, error: '图片发送失败' }));
    if (sent.ok) results.push({ ...meta, result: 'sent' });
    else {
      note({ event: 'image-send-failed', ...meta, why: sent.error });
      results.push({ ...meta, result: 'failed', why: sent.error });
    }
  }
  return results;
}

export function imageCardLines(images: readonly DraftImage[], rejected: readonly { path: string; why: string }[]) {
  return [
    ...logImages(images).map(image => `附图：${image.path}（SHA-256 ${image.sha256}）`),
    ...rejected.map(({ path, why }) => `附图未通过检查：${path}（${why}）`),
  ];
}

export function imageSendLog(images: readonly DraftImage[], results: Awaited<ReturnType<typeof sendImages>> = []) {
  return images.length ? { images: results.length ? results : logImages(images).map(image => ({ ...image, result: 'skipped', why: '文字发送失败' })) } : {};
}
