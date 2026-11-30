// A public GitHub link as a Bundle. No git, no token, nothing of the repository is
// run and nothing of it is written to disk: the ref is resolved to a commit first, that
// commit's archive is downloaded, and the plain files under the skill's directory are read
// out of the archive in memory. A link (symbolic or hard) or a special file there is
// refused, as in a folder of this Mac; what lies elsewhere in the repository is skipped.
import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { LIMITS, SkillError, makeBundle, type Bundle, type BundleFile } from './bundle.ts';
import type { Fetch } from './catalog.ts';

// https://github.com/<owner>/<repo>
// https://github.com/<owner>/<repo>/tree/<ref>/<path>
// https://github.com/<owner>/<repo>/blob/<ref>/<path>/SKILL.md   (the directory it is in)
// ref: a tag, a full commit or a branch without "/". Refused: other hosts, credentials,
// ports, queries, fragments.
export type GithubLink = { owner: string; repo: string; ref: string | null; path: string };
export type GithubSource = { url: string; owner: string; repo: string; commit: string; path: string };
export const GITHUB_LIMITS = { archiveBytes: 50 << 20, inflatedBytes: 512 << 20, timeoutMs: 120_000 };

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, REPO = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/, REF = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/, SEGMENT = /^[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]{0,99}$/;
const bad = (): never => { throw new SkillError('invalid', 'not a link Heya can import: use https://github.com/<owner>/<repo> or a /tree/<branch>/<folder> link of a public repository'); };

export function parseGithubLink(url: string): GithubLink {
  let parsed: URL;
  try { parsed = new URL(url.trim()); } catch { return bad(); }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || parsed.port !== '' || parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return bad();
  let segments: string[];
  try { segments = parsed.pathname.split('/').filter(part => part !== '').map(part => decodeURIComponent(part)); } catch { return bad(); }
  const [owner, named, kind, ref, ...rest] = segments;
  const repo = named?.replace(/\.git$/, '');
  if (!owner || !repo || !OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') return bad();
  if (kind === undefined) return { owner, repo, ref: null, path: '' };
  if ((kind !== 'tree' && kind !== 'blob') || !ref || !REF.test(ref)) return bad();
  if (kind === 'blob') { if (rest.pop() !== 'SKILL.md') return bad(); }
  if (rest.length > LIMITS.depth || rest.some(part => !SEGMENT.test(part))) return bad();
  return { owner, repo, ref, path: rest.join('/') };
}

type Entry = { path: string; type: string; mode: number; size: number };
const field = (header: Buffer, at: number, length: number): string => { const end = header.indexOf(0, at); return header.toString('utf8', at, end < 0 || end > at + length ? at + length : end); };
const octal = (header: Buffer, at: number, length: number): number => {
  const value = parseInt(field(header, at, length).trim() || '0', 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new SkillError('invalid', 'the archive from GitHub is not readable');
  return value;
};
// The `path=` record of a pax header, if it has one.
function paxPath(body: Buffer): string | null {
  let at = 0, found: string | null = null;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(body.toString('utf8', at, space));
    if (!Number.isSafeInteger(length) || length <= space - at + 1 || at + length > body.length) break;
    const record = body.toString('utf8', space + 1, at + length - 1), equals = record.indexOf('=');
    if (equals > 0 && record.slice(0, equals) === 'path') found = record.slice(equals + 1);
    at += length;
  }
  return found;
}

// The plain files under <top directory>/<path>/ of a tar.gz, read as it inflates: nothing
// is kept of the rest, and the whole stops beyond GITHUB_LIMITS.inflatedBytes.
export async function filesOfArchive(archive: Buffer, path: string): Promise<BundleFile[]> {
  const files: BundleFile[] = [], under = path === '' ? '' : `${path}/`;
  let carry: Buffer = Buffer.alloc(0), inflated = 0, total = 0, done = false, tail = 0;
  let entry: Entry | null = null, left = 0, pad = 0, keep: Buffer[] | null = null, longName: string | null = null, meta: 'pax' | 'gnu' | null = null;
  const finish = (): void => {
    if (!entry) return;
    const body = keep ? Buffer.concat(keep) : null;
    if (meta === 'pax' && body) longName = paxPath(body) ?? longName;
    else if (meta === 'gnu' && body) longName = body.toString('utf8').replace(/\0+$/, '');
    else if (body) files.push({ path: entry.path, exec: (entry.mode & 0o111) !== 0, data: body });
    entry = null; keep = null; meta = null;
  };
  const header = (block: Buffer): void => {
    if (block.every(byte => byte === 0)) { done = true; return; }
    let sum = 8 * 0x20;
    for (let at = 0; at < 512; at++) if (at < 148 || at >= 156) sum += block[at]!;
    if (sum !== octal(block, 148, 8)) throw new SkillError('invalid', 'the archive from GitHub is not readable');
    const type = String.fromCharCode(block[156] || 0x30), size = octal(block, 124, 12);
    const prefix = field(block, 345, 155), short = field(block, 0, 100);
    left = size; pad = (512 - (size % 512)) % 512;
    if (type === 'x' || type === 'L') {
      if (size > 64 << 10) throw new SkillError('invalid', 'the archive from GitHub is not readable');
      entry = { path: '', type, mode: 0, size }; keep = []; meta = type === 'x' ? 'pax' : 'gnu';
      return;
    }
    const full = longName ?? (prefix ? `${prefix}/${short}` : short);
    if (type !== 'g') longName = null;
    const slash = full.indexOf('/'), inside = slash < 0 ? '' : full.slice(slash + 1).replace(/\/+$/, '');
    entry = { path: '', type, mode: octal(block, 100, 8), size }; keep = null;
    if (type === 'g' || inside === '' || (under !== '' && !inside.startsWith(under))) return;
    const relative = inside.slice(under.length);
    if (relative === '' || relative.split('/').some(part => part.startsWith('.'))) return; // .github, .gitignore: left out, as in a folder
    if (type === '5') return;
    if (type !== '0') throw new SkillError('unsafe-path', `${relative} is a link or a special file: only plain files can be in a skill`);
    if (files.length >= LIMITS.files) throw new SkillError('too-large', `the folder has more than ${LIMITS.files} files`);
    total += size;
    if (size > LIMITS.fileBytes || total > LIMITS.totalBytes) throw new SkillError('too-large', `${relative} makes the skill larger than Heya takes`);
    entry.path = relative; keep = [];
  };
  const gunzip = Readable.from([archive]).pipe(createGunzip());
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      inflated += chunk.length;
      if (inflated > GITHUB_LIMITS.inflatedBytes) throw new SkillError('too-large', 'the repository is too large to import from');
      let data: Buffer = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk, at = 0;
      if (done) { if (!chunk.every(byte => byte === 0)) throw new SkillError('invalid', 'the archive from GitHub is not readable'); tail += chunk.length; continue; }
      while (!done && at < data.length) {
        if (left > 0) { const take = Math.min(left, data.length - at); (keep as Buffer[] | null)?.push(Buffer.from(data.subarray(at, at + take))); at += take; left -= take; if (left === 0) finish(); continue; }
        if (pad > 0) { const skip = Math.min(pad, data.length - at); at += skip; pad -= skip; continue; }
        if (data.length - at < 512) break;
        header(data.subarray(at, at + 512)); at += 512;
        if (left === 0) finish();
      }
      if (done) { const rest = data.subarray(at); if (!rest.every(byte => byte === 0)) throw new SkillError('invalid', 'the archive from GitHub is not readable'); tail += rest.length; carry = Buffer.alloc(0); }
      else carry = Buffer.from(data.subarray(at));
    }
    // Cut short (a file half there, no end mark of two empty blocks) or with anything after
    // the end: not a skill with files missing.
    if (!done || tail < 512 || entry !== null || left > 0) throw new SkillError('invalid', 'the archive from GitHub is not readable');
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError('invalid', 'the archive from GitHub is not readable');
  } finally { gunzip.destroy(); }
  return files;
}

// The plan shows source.commit: what was looked at is that commit, whatever the branch
// does next.
export async function bundleFromGithub(link: GithubLink, fetch: Fetch): Promise<{ bundle: Bundle; source: GithubSource }> {
  const { owner, repo, path } = link;
  let commit = link.ref ?? 'HEAD';
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    const answer = await fetch({ url: new URL(`https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(commit)}`), maxBytes: 4096, timeoutMs: 20_000, accept: 'application/vnd.github.sha' });
    commit = answer.toString('utf8').trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new SkillError('network', 'GitHub did not say which commit that is');
  }
  const archive = await fetch({ url: new URL(`https://codeload.github.com/${owner}/${repo}/tar.gz/${commit}`), maxBytes: GITHUB_LIMITS.archiveBytes, timeoutMs: GITHUB_LIMITS.timeoutMs });
  const files = await filesOfArchive(archive, path);
  if (files.length === 0) throw new SkillError('invalid', 'there is no skill at that link: the folder needs a SKILL.md');
  const bundle = makeBundle(files, path === '' ? repo : path.slice(path.lastIndexOf('/') + 1));
  return { bundle, source: { url: `https://github.com/${owner}/${repo}/tree/${commit}${path === '' ? '' : `/${path}`}`, owner, repo, commit, path } };
}
