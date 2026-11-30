import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isDarwin } from '../platform/os.ts';
import { IMAGE_LIMIT } from '../store/images.ts';
import type { Box } from './images.ts';

const run = promisify(execFile);

// Check dimensions before decoding. Keep the decoded frame bounded and
// only allocate the output bitmap for the clipped, possibly scaled region.
const SCRIPT = String.raw`
ObjC.import('AppKit');
ObjC.import('ImageIO');

function run(args) {
  const [input, output, region, limit, pixelWidth, pixelHeight, mode] = args;
  const url = $.NSURL.fileURLWithPath(input);
  const source = $.CGImageSourceCreateWithURL(url, null);
  if (!source) throw Error('invalid input');
  const width = Number(pixelWidth), height = Number(pixelHeight);
  if (!(width > 0 && height > 0 && width * height <= 180000000)) throw Error('image dimensions out of range');
  const thumbnail = mode === 'thumbnail', whole = mode === 'mark';
  const [x, y, w, h] = thumbnail ? [0, 0, width, height] : region.split(',').map(Number);
  const bx = Math.max(0, x), by = Math.max(0, y);
  const br = Math.min(width, x + w), bb = Math.min(height, y + h);
  if (br <= bx || bb <= by) throw Error('box outside image');
  // mark: the whole picture, nothing cut away; crop: the area with a margin.
  const mx = whole ? width : Math.max(40, Math.ceil(w * 0.15)), my = whole ? height : Math.max(40, Math.ceil(h * 0.15));
  const left = Math.max(0, bx - mx), top = Math.max(0, by - my);
  const cw = Math.min(width, br + mx) - left, ch = Math.min(height, bb + my) - top;
  const image = $.CGImageSourceCreateImageAtIndex(source, 0, null);
  if (!image) throw Error('decode failed');
  const cropped = $.CGImageCreateWithImageInRect(image, $.CGRectMake(left, top, cw, ch));
  if (!cropped) throw Error('crop failed');
  let scale = Math.min(1, (thumbnail ? 480 : whole ? 8000 : 3000) / Math.max(cw, ch));
  for (let i = 0; i < 8; i++, scale *= 0.75) {
    const outW = Math.max(1, Math.round(cw * scale)), outH = Math.max(1, Math.round(ch * scale));
    const bitmap = $.CGBitmapContextCreate(null, outW, outH, 8, 0, $.CGColorSpaceCreateDeviceRGB(), 1);
    if (!bitmap) throw Error('bitmap allocation failed');
    $.CGContextDrawImage(bitmap, $.CGRectMake(0, 0, outW, outH), cropped);
    if (!thumbnail) {
      $.CGContextSetRGBStrokeColor(bitmap, 1, 0, 0, 1);
      // Thick enough to see on a whole prototype shrunk to a phone screen.
      const line = Math.min(whole ? Math.max(5, Math.round(Math.max(outW, outH) / 300)) : 5, outW, outH, (br - bx) * scale, (bb - by) * scale);
      $.CGContextSetLineWidth(bitmap, line);
      $.CGContextStrokeRect(bitmap, $.CGRectMake((bx - left) * scale + line / 2, (top + ch - bb) * scale + line / 2,
        (br - bx) * scale - line, (bb - by) * scale - line));
    }
    if (writePNG($.CGBitmapContextCreateImage(bitmap), output, limit)) return;
  }
  throw Error('PNG output too large');
}

function writePNG(image, output, limit) {
  const dest = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(output), $('public.png'), 1, null);
  $.CGImageDestinationAddImage(dest, image, null);
  if (!$.CGImageDestinationFinalize(dest)) throw Error('PNG encoding failed');
  return Number($.NSData.dataWithContentsOfFile(output).length) <= Number(limit);
}
`;

// `mark` (the default): the whole picture with the box in red, shrunk evenly only to fit 8 MiB;
// `crop`: just the area with a margin. A box of fractions (0–1) is of the picture's width and height.
export async function cropImage(input: string, box: Box, out?: string, directory = dirname(resolve(input)), mode: 'mark' | 'crop' = 'mark'): Promise<string> {
  if (!isDarwin) throw new Error('裁剪需要 macOS');
  const name = basename(input, extname(input)).slice(0, 48);
  const output = out ? resolve(out) : join(directory, `${name}-${mode === 'mark' ? 'mark-' : ''}${box.map(n => String(n).replace('.', 'p')).join('_')}.png`);
  mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
  if (realpathSync(dirname(output)) !== dirname(output) && !out) {
    // macOS can spell the work directory through /var or /tmp.
    if (realpathSync(dirname(output)) !== join(realpathSync(dirname(directory)), basename(directory))) throw new Error('裁剪目录不能是符号链接');
  }
  const temp = mkdtempSync(join(dirname(output), '.heya-crop-'));
  try {
    const file = join(temp, 'crop.png');
    await render(input, file, box.join(','), mode);
    renameSync(file, output);
    return realpathSync(output);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

async function render(input: string, output: string, region: string, mode: 'mark' | 'crop' | 'thumbnail') {
  const source = resolve(input);
  const options = { timeout: 30_000, killSignal: 'SIGKILL' as const, maxBuffer: 4096 };
  const { stdout } = await run('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', source], options);
  const width = stdout.match(/^  pixelWidth: (\d+)$/m)?.[1], height = stdout.match(/^  pixelHeight: (\d+)$/m)?.[1];
  if (!width || !height) throw new Error('无法读取原图尺寸');
  const box = region.split(',').map(Number);
  const pixels = box.some(n => !Number.isInteger(n)) ? [box[0]! * Number(width), box[1]! * Number(height), box[2]! * Number(width), box[3]! * Number(height)].map(Math.round).join(',') : region;
  await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SCRIPT, source, output, mode === 'thumbnail' ? 'thumbnail' : pixels, String(IMAGE_LIMIT), width, height, mode], options);
}

export async function thumbnail(input: string, directory: string, use: (path: string) => void): Promise<void> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== join(realpathSync(dirname(directory)), basename(directory))) throw new Error('裁剪目录不能是符号链接');
  const temp = mkdtempSync(join(directory, '.heya-preview-'));
  try {
    const file = join(temp, 'preview.png');
    await render(input, file, '0,0,1,1', 'thumbnail');
    use(file);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
