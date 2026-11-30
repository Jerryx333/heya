// A skill as a value (Heya's skills page): the one shape the store, a folder on
// this Mac and a GitHub link all turn into before anything is written under
// <HEYA_HOME>/skills. A Bundle that exists is valid: makeBundle is the only way to one.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { BUILTIN_SKILLS, SKILL_NAME } from '../agent/skills.ts';

export { SKILL_NAME };
export type SkillName = string; // SKILL_NAME, not one of BUILTIN_SKILLS; compared in ASCII lower case (the Mac's file system folds case)

// path: relative, forward slashes, NFC, no empty segment and none starting with "." (so no
// "." or ".." either), no backslash or control character; unique after case folding.
export type BundleFile = { path: string; exec: boolean; data: Buffer };
// SKILL.md at the root, files sorted by path. description may be '': a folder an agent wrote
// by hand need not have one (the loader never asked for it).
export type Bundle = { name: SkillName; description: string; files: BundleFile[] };

export const LIMITS = { files: 200, fileBytes: 1 << 20, totalBytes: 5 << 20, pathBytes: 240, depth: 16 };

// What a skill would use, shown to the person before it is installed.
// - scripts: the files that are not plain documents (anything but.md/.txt without the
//   executable bit); a fact read off the files, for every source. Empty: text only.
// - network, secrets: 'no' only ever comes from a signed declaration of the store. For a
//   folder or a link it is 'yes' (a hint was found: hints) or 'unknown', never 'no'.
// - notes: the publisher's own lines; store only, under the signature.
export type Uses = {
  scripts: string[];
  network: 'yes' | 'no' | 'unknown';
  secrets: 'yes' | 'no' | 'unknown';
  declared: boolean;
  notes: string[];
  hints: string[];
};

export type SkillErrorCode =
  | 'invalid' | 'unsafe-path' | 'too-large' | 'signature' | 'integrity' | 'rollback' | 'network'
  | 'unknown-skill' | 'conflict' | 'needs-confirm' | 'plan-gone' | 'blocked' | 'unmanaged' | 'local-only' | 'busy' | 'incompatible'
  | 'builtin';
export class SkillError extends Error {
  code: SkillErrorCode;
  constructor(code: SkillErrorCode, message: string) { super(message); this.code = code; }
}

const DOCS = new Set(['.md', '.txt']);
const fold = (value: string): string => value.normalize('NFC').toLowerCase();
const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');
const fail = (code: SkillErrorCode, message: string): never => { throw new SkillError(code, message); };

function checkPath(path: unknown): string {
  if (typeof path !== 'string' || path === '' || Buffer.byteLength(path) > LIMITS.pathBytes) return fail('unsafe-path', 'a file path is empty or too long');
  // eslint-disable-next-line no-control-regex
  if (/[\\\x00-\x1f\x7f]/.test(path) || path.startsWith('/') || path !== path.normalize('NFC')) return fail('unsafe-path', 'a file path has a character that is not allowed');
  const segments = path.split('/');
  if (segments.length > LIMITS.depth) return fail('unsafe-path', 'a file path is too deep');
  for (const segment of segments) if (segment === '' || segment.startsWith('.')) return fail('unsafe-path', 'a file path has an empty, dot or hidden segment');
  return path;
}

// SKILL.md's name and description: the two lines between the leading --- lines, read as
// text (no YAML tags, no dependency). A value in quotes loses them; a folded value (> or |)
// is its indented lines joined.
export function frontMatter(text: string): { name: string | null; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const found: { name: string | null; description: string } = { name: null, description: '' };
  if (!match) return found;
  const lines = match[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = /^(name|description):\s*(.*)$/.exec(lines[i]!);
    if (!line) continue;
    let value = line[2]!.trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) parts.push(lines[++i]!.trim());
      value = parts.join(' ');
    } else if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
    else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
    if (line[1] === 'name') found.name = value || null;
    else found.description = value.slice(0, 2000);
  }
  return found;
}

export function validName(name: unknown): name is SkillName {
  return typeof name === 'string' && SKILL_NAME.test(name) && !BUILTIN_SKILLS.some(own => fold(own) === fold(name));
}

// The only way to a Bundle: paths, sizes, counts, SKILL.md and its name are checked here.
// The name is SKILL.md's `name:` (fallbackName when it has none) and must be a SkillName.
export function makeBundle(files: BundleFile[], fallbackName?: string): Bundle {
  if (!Array.isArray(files) || files.length === 0) return fail('invalid', 'the skill has no files');
  if (files.length > LIMITS.files) return fail('too-large', `the skill has more than ${LIMITS.files} files`);
  const seen = new Set<string>(), checked: BundleFile[] = [];
  let total = 0;
  for (const file of files) {
    const path = checkPath(file?.path);
    if (!Buffer.isBuffer(file.data) || typeof file.exec !== 'boolean') return fail('invalid', 'a file of the skill is not readable');
    if (file.data.length > LIMITS.fileBytes) return fail('too-large', `${path} is larger than ${LIMITS.fileBytes} bytes`);
    total += file.data.length;
    if (total > LIMITS.totalBytes) return fail('too-large', `the skill is larger than ${LIMITS.totalBytes} bytes`);
    // A file and a directory of one name, or two names that are one on the Mac's file system.
    const segments = fold(path).split('/');
    for (let i = 1; i <= segments.length; i++) {
      const key = (i === segments.length ? 'f:' : 'd:') + segments.slice(0, i).join('/');
      const other = (i === segments.length ? 'd:' : 'f:') + segments.slice(0, i).join('/');
      if (seen.has(other) || (i === segments.length && seen.has(key))) return fail('unsafe-path', `two files of the skill share the name ${path}`);
      seen.add(key);
    }
    checked.push({ path, exec: file.exec, data: file.data });
  }
  const main = checked.find(file => file.path === 'SKILL.md');
  if (!main) return fail('invalid', 'the folder has no SKILL.md: it is not a skill');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(main.data); } catch { return fail('invalid', 'SKILL.md is not text'); }
  const meta = frontMatter(text), name = meta.name ?? fallbackName;
  if (!validName(name)) return fail('invalid', 'the skill\'s name must be letters, digits, ".", "_" or "-" (64 at most, starting with a letter or digit) and not one of Heya\'s own');
  checked.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { name, description: meta.description, files: checked };
}

// A directory of this Mac as a Bundle. Every entry is lstat-ed: a symbolic link, device,
// socket or FIFO anywhere under it is refused (unsafe-path); entries whose name starts
// with "." (.git,.DS_Store, Heya's own mark) are left out; nothing outside dir is read.
// Each file is opened without following links and is the file lstat saw.
export function bundleFromDir(dir: string, fallbackName?: string): Bundle {
  let root: string;
  try { root = realpathSync(dir); if (!statSync(root).isDirectory()) throw new Error('not a directory'); }
  catch { return fail('invalid', 'the folder cannot be read'); }
  const files: BundleFile[] = [];
  let total = 0;
  const walk = (at: string, prefix: string, depth: number): void => {
    if (depth > LIMITS.depth) fail('unsafe-path', 'the folder is too deep');
    for (const name of readdirSync(at).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(at, name), path = prefix + name.normalize('NFC'), seenAs = lstatSync(full);
      if (seenAs.isDirectory()) { walk(full, path + '/', depth + 1); continue; }
      if (!seenAs.isFile()) fail('unsafe-path', `${path} is a link or a special file: only plain files can be in a skill`);
      if (files.length >= LIMITS.files) fail('too-large', `the folder has more than ${LIMITS.files} files`);
      if (seenAs.size > LIMITS.fileBytes) fail('too-large', `${path} is larger than ${LIMITS.fileBytes} bytes`);
      total += seenAs.size;
      if (total > LIMITS.totalBytes) fail('too-large', `the folder is larger than ${LIMITS.totalBytes} bytes`);
      let fd: number;
      try { fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return fail('unsafe-path', `${path} cannot be opened as a plain file`); }
      try {
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.ino !== seenAs.ino || opened.dev !== seenAs.dev || opened.size > LIMITS.fileBytes) fail('unsafe-path', `${path} changed while it was read`);
        const data = Buffer.alloc(opened.size);
        let read = 0;
        while (read < data.length) { const n = readSync(fd, data, read, data.length - read, read); if (n === 0) break; read += n; }
        if (read !== data.length) fail('unsafe-path', `${path} changed while it was read`);
        files.push({ path, exec: (opened.mode & 0o111) !== 0, data });
      } finally { closeSync(fd); }
    }
  };
  try { walk(root, '', 1); }
  catch (error) { if (error instanceof SkillError) throw error; return fail('invalid', 'the folder cannot be read'); }
  return makeBundle(files, fallbackName ?? basename(root));
}

// sha256 over the sorted (path, exec, sha256(data)): what was installed, to tell later
// whether the folder was changed by hand.
export function treeDigest(bundle: Bundle): string {
  const hash = createHash('sha256');
  for (const file of bundle.files) hash.update(`${file.path}\0${file.exec ? 1 : 0}\0${sha256(file.data)}\n`);
  return hash.digest('hex');
}

const extension = (path: string): string => { const name = path.slice(path.lastIndexOf('/') + 1), dot = name.lastIndexOf('.'); return dot <= 0 ? '' : name.slice(dot).toLowerCase(); };
// Only what is written to be read is a document. A picture is not: no check of its first or
// last bytes tells a picture from a program dressed as one, so it is listed with the programs
// and the person sees it before it goes in.
export const isDocument = (file: { path: string; exec: boolean }): boolean => !file.exec && DOCS.has(extension(file.path));
// In a program file anything that reaches the network counts; in a document only a command does
// (a link to the author's page is no hint).
const NETWORK_CODE = /\b(?:curl|wget|fetch\s*\(|https?:\/\/|urllib|requests\.|axios|XMLHttpRequest|WebSocket|nc\s+-)/;
const NETWORK_DOC = /(?:^|[\s`$(])(?:curl|wget)\s/m;
const SECRET_CODE = /\bsecurity\s+(?:find|add)-(?:generic|internet)-password\b|op:\/\/|\bop\s+(?:read|run|item)\b|\bbw\s+get\b|\b[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD)[A-Z0-9_]*\b/;
const SECRET_DOC = /security\s+find-(?:generic|internet)-password|op:\/\/|\bop\s+read\b|API[_-]?KEY/;

// The facts of a bundle nobody declared: its program files, and hints of network and secrets.
export function inspect(bundle: Bundle): Uses {
  const scripts: string[] = [], hints: string[] = [];
  let network = false, secrets = false;
  for (const file of bundle.files) {
    const document = isDocument(file), prose = document, text = file.data.toString(prose ? 'utf8' : 'latin1');
    if (!document) scripts.push(file.path);
    const net = (prose ? NETWORK_DOC : NETWORK_CODE).exec(text), key = (prose ? SECRET_DOC : SECRET_CODE).exec(text);
    if (net) { network = true; if (hints.length < 10) hints.push(`${file.path}: ${net[0].trim().slice(0, 40)}`); }
    if (key) { secrets = true; if (hints.length < 10) hints.push(`${file.path}: ${key[0].trim().slice(0, 40)}`); }
  }
  return { scripts, network: network ? 'yes' : 'unknown', secrets: secrets ? 'yes' : 'unknown', declared: false, notes: [], hints };
}

// The store's package: gzip(JSON {v:1, name, files:[{path, exec, b64}]}). A format of our
// own that cannot say "symbolic link" or "absolute path", read without tar and without a
// dependency. decodePackage bounds the inflated size before it parses, then makeBundle.
export function encodePackage(bundle: Bundle): Buffer {
  return gzipSync(JSON.stringify({ v: 1, name: bundle.name, files: bundle.files.map(file => ({ path: file.path, exec: file.exec, b64: file.data.toString('base64') })) }), { level: 9 });
}
export function decodePackage(bytes: Buffer): Bundle {
  let text: string;
  try { text = gunzipSync(bytes, { maxOutputLength: Math.ceil(LIMITS.totalBytes * 1.4) + (1 << 20) }).toString('utf8'); }
  catch (error) { return fail((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'too-large' : 'invalid', 'the package cannot be unpacked'); }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return fail('invalid', 'the package is not readable'); }
  const pack = value as { v?: unknown; name?: unknown; files?: unknown };
  if (pack === null || typeof pack !== 'object' || pack.v !== 1 || typeof pack.name !== 'string' || !Array.isArray(pack.files)) return fail('invalid', 'the package is not readable');
  if (pack.files.length > LIMITS.files) return fail('too-large', `the package has more than ${LIMITS.files} files`);
  const files = pack.files.map((file: { path?: unknown; exec?: unknown; b64?: unknown }): BundleFile => {
    if (file === null || typeof file !== 'object' || typeof file.path !== 'string' || typeof file.exec !== 'boolean' || typeof file.b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.b64)) return fail('invalid', 'the package is not readable');
    return { path: file.path, exec: file.exec, data: Buffer.from(file.b64, 'base64') };
  });
  const bundle = makeBundle(files);
  if (bundle.name !== pack.name) return fail('invalid', 'the package\'s name is not its SKILL.md\'s');
  return bundle;
}
