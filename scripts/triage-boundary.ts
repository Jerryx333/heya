import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// proposals owns publication. These two guard files may name commands to intercept them.
// Tests under test/ are outside this scan.
const allowed = new Set(['triage/proposals.ts', 'agent/guard.ts', 'agent/github-write-guard.ts']);
const issue = '(?:comment|close|edit)';
const pr = '(?:merge|review|comment|close)';
const separator = "[\\s'\`\",=]";
const command = new RegExp(`\\bgh\\s+(?:issue\\s+${issue}|pr\\s+${pr})\\b`, 'i');
const argv = new RegExp(`['\"\`](?:issue['\"\`]\\s*,\\s*['\"\`]${issue}|pr['\"\`]\\s*,\\s*['\"\`]${pr})\\b`, 'i');
const api = new RegExp(`(?:\\bgh\\s+api\\b|\\[\\s*['\"\`]api['\"\`])[^;]{0,200}?(?:(?:--method|-X)${separator}*(?:POST|PATCH|PUT|DELETE)\\b|(?:^|[\\s'\"\`])-([fF]|-raw-field|-field)(?=[\\s='\"\`]))`, 'im');

export function githubWriteLiteral(source: string): boolean {
  return command.test(source) || argv.test(source) || api.test(source);
}
export function triageBoundary(root = join(import.meta.dirname, '..', 'src')): string[] {
  function scan(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const path = join(dir, entry.name), name = relative(root, path);
      if (entry.isDirectory()) return scan(path);
      if (!/\.[cm]?[jt]sx?$/.test(entry.name) || allowed.has(name)) return [];
      return githubWriteLiteral(readFileSync(path, 'utf8')) ? [`${name}: GitHub write literal outside triage/proposals.ts`] : [];
    });
  }
  return scan(root);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const errors = triageBoundary();
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
