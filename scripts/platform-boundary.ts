import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..', 'src');
const platformAccess = /\bprocess\s*(?:\??\.\s*platform\b|(?:\?\.\s*)?\[\s*['"]platform['"]\s*\])/;

function check(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (path === join(root, 'platform')) continue;
    if (entry.isDirectory()) check(path);
    else if (/\.[cm]?[jt]sx?$/.test(entry.name) && platformAccess.test(readFileSync(path, 'utf8'))) {
      console.error(`${relative(root, path)}: process.platform 只允许在 src/platform/ 中使用`);
      process.exitCode = 1;
    }
  }
}

check(root);
