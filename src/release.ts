import { execFile } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Release directories (docs/design/deploy-releases.md). The live checkout ~/code/ai/heya-live is a symlink to
// ~/code/ai/heya-releases/<sha>, a read-only (chmod a-w + chflags uchg) export written only by bin/deploy-host. Node
// resolves symlinks when loading modules, so import.meta.url names the release directory, never heya-live: every path
// that is persisted or shown (launchd plists, hook paths, hints) must go through stableRoot(), never the module path.
// Development checkouts have no manifest and keep working through git.

export const MANIFEST = '.heya-release.json';

export type ReleaseManifest = {
  version: 1;
  commit: string;      // 40-hex; equals the directory name
  createdAt: string;
  node: string;        // node that ran npm ci
  digest: string;      // 'sha256:' + sha256 over sorted "<mode> <size> <sha256> <path>\n" of every entry except the manifest
  files: number;
  liveLink: string;    // absolute stable path, $HOME/code/ai/heya-live
};

const sourceRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));

export function releaseManifest(root: string): ReleaseManifest | null {
  try {
    const m = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8')) as ReleaseManifest;
    if (m.version === 1 && /^[a-f0-9]{40}$/.test(m.commit) && basename(root) === m.commit
      && /^sha256:[a-f0-9]{64}$/.test(m.digest) && typeof m.liveLink === 'string' && isAbsolute(m.liveLink)
      && typeof m.createdAt === 'string' && typeof m.node === 'string' && Number.isSafeInteger(m.files) && m.files >= 0) return m;
  } catch { /* Missing or invalid manifest. */ }
  return null;
}

/** Manifest of the release this process's code was loaded from. */
export function ownRelease(): ReleaseManifest | null { return releaseManifest(sourceRoot); }

/** The stable path to persist and show. */
export function stableRoot(): string { return ownRelease()?.liveLink ?? sourceRoot; }

/** Commit this process runs, or null if unknown. */
export async function runningCommit(): Promise<string | null> {
  const manifest = ownRelease();
  if (manifest) return manifest.commit;
  return new Promise(resolve => {
    execFile('git', ['rev-parse', 'HEAD'], {
      cwd: sourceRoot, timeout: 5000, maxBuffer: 64 * 1024,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    }, (error, stdout) => resolve(error ? null : stdout.trim() || null));
  });
}

/** Commit the live link points at now, or null if unknown. */
export function linkedCommit(link = stableRoot()): string | null {
  try { return releaseManifest(resolve(dirname(link), readlinkSync(link)))?.commit ?? null; }
  catch { return null; }
}
