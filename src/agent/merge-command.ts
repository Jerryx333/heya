import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { liveRoot } from '../deploy/hosts.ts';
import { isMergeSubmit } from '../merge/identity.ts';

export type MergeCommand = { program: string; args: string[]; directory?: string; path?: string };

// Keep this grammar local to merge approval. The general guard parser deliberately
// looks through wrappers and drops shell syntax, which would lose execution context.
export function parseMergeCommand(command: string): MergeCommand | undefined {
  const token = /[ \t]+|&&|(?:'[^'\0]*'|"[^"\\$`\0]*"|\\[^\0\n]|[^\s;&|()<>`$'"\\*?\[\]{}!\0])+/y;
  const first: string[] = [], second: string[] = [];
  let words = first;
  while (token.lastIndex < command.length) {
    const raw = token.exec(command)?.[0];
    if (!raw) return;
    if (raw === '&&') {
      if (words === second) return;
      words = second;
    } else if (!/^[ \t]/.test(raw)) words.push(raw);
  }
  // A word-leading # starts a comment; only a leading unquoted ~/ is expanded, and only where a path is expected.
  if ([...first, ...second].some(word => word.startsWith('#'))) return;
  const home = (raw: string) => raw.startsWith('~/') ? homedir() + raw.slice(1) : raw;
  const unquote = (raw: string) => raw.replace(/'([^']*)'|"([^"]*)"|\\(.)/gs,
    (_match, single, double, escaped) => single ?? double ?? escaped);
  let directory: string | undefined;
  if (words === second) {
    if (first.length !== 2 || unquote(first[0]!) !== 'cd') return;
    if (/~/.test(first[1]!.replace(/^~\//, ''))) return;
    directory = unquote(home(first[1]!));
    if (!directory || /^[-=]/.test(directory) || /^\+\d+$/.test(directory)) return;
  }

  let index = 0, path: string | undefined;
  for (; index < words.length; index++) {
    const assignment = /^([A-Za-z_][A-Za-z_0-9]*)=/.exec(words[index]!);
    if (!assignment) break;
    if (words[index]!.includes('~')) return;
    const value = unquote(words[index]!.slice(assignment[0].length));
    if (assignment[1] === 'PATH') path = value;
    else if (assignment[1] !== 'HEYA_HOME') return;
  }
  const rest = words.slice(index);
  if (!rest.length || /~/.test(rest[0]!.replace(/^~\//, '')) || rest.slice(1).some(word => word.startsWith('~'))) return;
  const argv = [unquote(home(rest[0]!)), ...rest.slice(1).map(unquote)];
  if (!isMergeSubmit(argv)) return;
  return { program: argv[0]!, args: argv.slice(2), directory, path };
}

async function executable(file: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    await access(file, constants.X_OK);
    return true;
  } catch { return false; }
}

export async function mergeExecution(command: MergeCommand, cwd: string, shellPath: string | undefined) {
  const directory = await realpath(command.directory === undefined ? cwd : resolve(cwd, command.directory));
  const path = command.path ?? shellPath;
  const atDirectory = (file: string) => isAbsolute(file) ? file : directory + '/' + file;
  const candidates = command.program === 'heya'
    ? path?.split(delimiter).map(entry => atDirectory((entry ? entry + '/' : '') + 'heya')) ?? []
    : [atDirectory(command.program)];
  for (const file of candidates) if (await executable(file)) return directory;
  const live = join(liveRoot(), 'bin', 'heya');
  const example = await executable(live) ? live : resolve(import.meta.dirname, '../../bin/heya');
  throw new Error(`找不到可执行的 heya，请用完整路径，例如 "${example}"`);
}
