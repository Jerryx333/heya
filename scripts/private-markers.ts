import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function readPrivateMarkers(): string[] {
  const path = process.env.HEYA_PRIVATE_MARKERS_FILE || join(homedir(), '.config', 'heya', 'private-markers');
  let fileMarkers: string[] = [];
  try {
    fileMarkers = readFileSync(path, 'utf8').split('\n').map(line => line.trim()).filter(line => !line.startsWith('#'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const envMarkers = (process.env.HEYA_PRIVATE_MARKERS ?? '').split(',');
  return [...new Set([...envMarkers, ...fileMarkers].map(marker => marker.trim().toLowerCase()).filter(Boolean))];
}

function checkStaged(markers: string[]): boolean {
  if (!markers.length) {
    console.error('Private marker list is empty. Configure HEYA_PRIVATE_MARKERS or the private marker file to enable the staged check.');
    return true;
  }
  const diff = execFileSync('git', [
    'diff', '--cached', '--raw', '-z', '--patch', '--unified=0', '--text',
    '--no-ext-diff', '--no-textconv', '--no-color', '--output-indicator-new=+',
    '--find-renames', '--submodule=short', '--ignore-submodules=none', '--no-relative', '--diff-filter=AMRT', '--',
  ], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  if (!diff) return true;

  // The NUL-delimited raw records give the destination paths in patch order,
  // without having to decode quoted patch headers.
  const boundary = diff.indexOf('\0\0');
  if (boundary < 0) throw new Error('Missing raw diff records');
  const records = diff.slice(0, boundary).split('\0');
  const paths: { path: string; added: boolean }[] = [];
  for (let i = 0; i < records.length;) {
    const status = records[i++]!.split(' ').at(-1)!;
    if (status.startsWith('R')) i++; // Skip the source path of a rename.
    const path = records[i++]!;
    // A type change emits a deletion patch followed by an addition patch.
    if (status === 'T') paths.push({ path, added: false });
    paths.push({ path, added: status === 'A' || status.startsWith('R') });
  }

  let clean = true;
  const matches = (value: string) => markers.some(marker => value.toLowerCase().includes(marker));
  const hit = (path: string, line?: number) => {
    const display = /[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path;
    console.error(`Private marker in ${display}${line === undefined ? ' (filename)' : `:${line}`}`);
    clean = false;
  };
  let fileIndex = -1;
  let lineNumber: number | undefined;
  for (const line of diff.slice(boundary + 2).split('\n')) {
    if (line.startsWith('diff --git ')) {
      const file = paths[++fileIndex]!;
      if (!file) throw new Error('Unexpected number of file patches');
      if (file.added && matches(file.path)) hit(file.path);
      lineNumber = undefined;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      lineNumber = Number(hunk[1]);
    } else if (lineNumber !== undefined && line.startsWith('+')) {
      if (matches(line.slice(1))) hit(paths[fileIndex]!.path, lineNumber);
      lineNumber++;
    } else if (lineNumber !== undefined && line.startsWith(' ')) {
      lineNumber++;
    }
  }
  if (fileIndex + 1 !== paths.length) throw new Error('Unexpected number of file patches');
  return clean;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--staged')) {
  try {
    if (!checkStaged(readPrivateMarkers())) process.exitCode = 1;
  } catch {
    console.error('Could not check staged private markers. Check the marker file and Git index.');
    process.exitCode = 1;
  }
}
