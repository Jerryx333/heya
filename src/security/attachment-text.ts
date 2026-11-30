import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { extname } from 'node:path';

// null means unscanned (including IO errors and oversized text), never a passed scan.
export const MASK_TEXT_LIMIT = 20 * 1024 * 1024;
export function attachmentText(path: string, limit = MASK_TEXT_LIMIT): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) return null;
    if (/^\.(pdf|docx?|xlsx?|pptx?|rtf|png|jpe?g|gif|webp|heic|tiff?|zip)$/i.test(extname(path))) return null;
    const decoder = new TextDecoder('utf-8', { fatal: true }), buffer = Buffer.alloc(64 * 1024);
    let text = '', bytes = 0;
    for (;;) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      let part: string;
      try { part = decoder.decode(buffer.subarray(0, count), { stream: count > 0 }); } catch { return null; }
      if (part.includes('\0') || bytes === 0 && /^(%PDF-|\{\\rtf|PK\x03\x04|GIF8[79]a)/.test(part)) return null;
      bytes += count;
      if (bytes > limit) return null;
      text += part;
      if (!count) break;
    }
    return text;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
