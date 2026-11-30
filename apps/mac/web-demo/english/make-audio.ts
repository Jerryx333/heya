// Makes the English demo's audio with the plugin's own Audio (say, the same
// voice as on a Mac): every text the page may read out, at each pace.
//   node make-audio.ts <english-learn dir> <out dir>
// Files are named as entry.ts asks for them: sha256("<rate>\n<text>")[:32].m4a.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const [learn, out] = process.argv.slice(2);
if (!learn || !out) { console.error('usage: node make-audio.ts <english-learn dir> <out dir>'); process.exit(2); }
const node = resolve(learn, 'node');
const { Audio, validAudio } = await import(join(node, 'audio.ts'));
const { packItem } = await import(join(node, 'practice.ts'));
const course = JSON.parse(readFileSync(join(node, 'starter', 'starter-everyday.json'), 'utf8'));

const texts = new Set<string>();
function walk(v: any, key = '') {
  if (typeof v === 'string') { if (['text', 'en'].includes(key) && validAudio(v, '1')) texts.add(v); return; }
  if (Array.isArray(v)) { v.forEach(x => walk(x, key)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
}
for (const item of course.items) { walk(packItem(item)); walk(item); }

mkdirSync(out, { recursive: true });
const audio = new Audio(mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'heya-demo-audio-')));
let made = 0;
for (const rate of ['1', '0.75', '0.5']) {
  for (const text of texts) {
    const name = createHash('sha256').update(`${rate}\n${text}`).digest('hex').slice(0, 32) + '.m4a';
    if (existsSync(join(out, name))) continue;
    await audio.get(text, rate);
    copyFileSync(await audio.path(text, rate), join(out, name));
    made++;
  }
}
console.log(`texts ${texts.size}, files made ${made}, voice ${await audio.voice()}`);
