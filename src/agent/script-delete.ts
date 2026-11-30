import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { basename, resolve } from 'node:path';
// guard.ts imports this file too; the cycle is safe because both only call each other inside functions.
import { normalize, simpleCommands } from './guard.ts';

// Bounded, nonblocking reads: a FIFO, device or growing file must not stall a hook.
export function readDeletionScript(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size >= 256 * 1024) return;
    const buffer = Buffer.alloc(256 * 1024);
    let n = 0, count: number;
    while (n < buffer.length && (count = readSync(fd, buffer, n, buffer.length - n, null))) n += count;
    if (n < buffer.length) return buffer.subarray(0, n).toString('utf8');
  } catch { /* Unreadable is suspicious, never an exemption. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Interpreters whose code can delete files without going through the rm shim.
export const INTERPRETER = /^(?:python(?:\d+(?:\.\d+)?)?|pypy\d*|node|nodejs|bun|bunx|deno|tsx|ts-node|perl|ruby|osascript|uv|uvx|npx|pnpx)$/;

// Deleting calls in any of the interpreters above. Matched over the whole command text
// and the script files it names, never by locating the "code argument": guessing
// argument positions is what let `python3 -I x.py`, `cat x.py | python3` and
// `require('fs').rmSync(...)` through.
const DELETE = new RegExp([
  String.raw`\b(?:rmtree|remove_tree|removedirs|rimraf)\b`,
  String.raw`\b(?:rm|rmdir|unlink)(?:Sync)?\s*\(`,
  String.raw`\bos\s*\.\s*remove\s*\(`,
  String.raw`\bfrom\s+os\s+import\b[^\n;]*\bremove\b`,
  String.raw`\bDeno\s*\.\s*remove\b`,
  String.raw`\bFileUtils\s*\.\s*(?:rm|remove)`,
  String.raw`\b(?:File|Dir)\s*\.\s*(?:delete|unlink)\b`,
  String.raw`\bunlink\s+(?:glob\b|["'$@])`,
  // Shelling out from a program reaches /bin/rm directly or with a minimal PATH.
  String.raw`/bin/rm\b`,
  String.raw`\[\s*["']rm["']`,
  String.raw`\b(?:system|popen|exec\w*|spawn\w*|run|call|check_call|check_output)\s*\(\s*f?["'\x60]rm\s`,
  String.raw`\bdo\s+shell\s+script\b[^\n]{0,400}?\brm\s`,
].join('|'));
// AppleScript's `delete` (Finder) only means a file there; in JS or SQL it does not.
const OSA_DELETE = /\bdelete\b/;

// `runs`: the scripts the interpreters actually run, each with the directories its
// relative path may resolve in (undefined: a cd we cannot follow). `osaCode`: the code
// words given to osascript, where `delete` means a file.
export type ScriptRun = { file: string; dirs: string[] | undefined; strict: boolean };
export type ScriptScan = { interpreters: string[]; runs: ScriptRun[]; osaCode: string[] };
export function deletionsIn(command: string, scan: ScriptScan, read: (path: string) => string | undefined): string[] {
  if (!scan.interpreters.length) return [];
  const found: string[] = [];
  // `import os as o` then `o.remove(...)`: follow the alias (letters only, no regex built from code).
  const aliased = (text: string) => [...text.matchAll(/\bimport\s+os\s+as\s+([A-Za-z_]\w{0,30})\b/g)]
    .some(([, name]) => new RegExp(`(?<![\\w.])${name}\\s*\\.\\s*remove\\s*\\(`).test(text));
  const hit = (text: string) => DELETE.test(text) || aliased(text);
  // The whole command text: inline code, heredocs and a script written then run in the same call.
  if (hit(command) || scan.osaCode.some(code => OSA_DELETE.test(code))) found.push(command);
  const home = process.env.HOME ?? '';
  const candidates = ({ file, dirs }: ScriptRun) => file.startsWith('/') ? [file] : file.startsWith('~/') ? [home + file.slice(1)] : (dirs ?? []).map(root => resolve(root, file));
  for (const run of scan.runs) {
    const texts = candidates(run).map(path => read(path)).filter((text): text is string => text !== undefined);
    // A script that runs but cannot be read (missing, behind a cd we cannot follow, too
    // large) is suspicious, never an exemption.
    if (!texts.length) { if (run.strict) found.push(`[脚本内容无法读取：${run.file}]`); continue; }
    for (const text of texts) if (hit(text)) found.push(text);
  }
  return [...new Set(found)];
}

// Which file an interpreter call runs: the first script-file word for the plain
// interpreters, after `run` for bun/deno/uv, through tsx/node for npx-style launchers.
// Test runners (`node --test`, pytest, `python -m`) and tool launchers (`npx prettier x.ts`)
// only name files as data: a test's teardown deletes are not this call's intent.
export function scriptRun(argv: string[]): string | undefined {
  const program = basename(argv[0] ?? '');
  const rest = argv.slice(1);
  if (['npx', 'pnpx', 'bunx', 'uvx'].includes(program)) {
    const tool = rest.find(word => !word.startsWith('-'));
    return tool && ['tsx', 'ts-node', 'node'].includes(tool) ? scriptRun(rest.slice(rest.indexOf(tool))) : undefined;
  }
  if (['uv', 'bun', 'deno'].includes(program)) {
    const sub = rest.find(word => !word.startsWith('-'));
    if (sub === 'run') { const after = rest.slice(rest.indexOf(sub) + 1).filter(word => !word.startsWith('-'));
      return after[0] && isScriptFile(after[0]) ? after[0] : after[0] && INTERPRETER.test(basename(after[0])) ? scriptRun(after) : undefined; }
    return sub && isScriptFile(sub) ? sub : undefined;
  }
  // Options before the script decide; words after it are the script's own arguments.
  for (const word of rest) {
    if (isScriptFile(word)) return word;
    if (['--test', '-m', '--check', '-c', '-e', '--eval', '-p', '--print'].includes(word) || /^-[A-Za-z]*[cep]$/.test(word)) return;
  }
}

// A script fed on standard input: `< x.py` (an interpreter is in the command), or `cat x.py | python3`.
const FILE = String.raw`((?:~|\.{1,2})?[\w@%+,./~-]*\.(?:py|pyw|js|mjs|cjs|ts|mts|cts|rb|pl|pm|applescript|scpt))`;
const REDIRECTED = new RegExp(String.raw`(?<![<\d])<\s*` + FILE + String.raw`(?![\w.])`, 'g');
const PIPED = new RegExp(String.raw`\bcat\s+` + FILE + String.raw`\s*\|\s*(?:\S*\/)?(?:python[\d.]*|pypy\d*|node|nodejs|bun|deno|tsx|ts-node|perl|ruby|osascript)\b`, 'g');
export const fedScripts = (text: string): string[] => [...text.matchAll(REDIRECTED), ...text.matchAll(PIPED)].map(match => match[1]!);
export const isScriptFile = (word: string): boolean => /^(?:~|\.{1,2})?[\w@%+,./~-]*\.(?:py|pyw|js|mjs|cjs|ts|mts|cts|rb|pl|pm|applescript|scpt)$/.test(word);

// Pure detection: filesystem access is supplied by the caller. Finds the interpreter
// runs and literal cds; the deletion scan itself reads the whole command text.
export function scriptDelete(command: string, cwd: string, readScript: (path: string) => string | undefined): string[] {
  const queue = [command], interpreters: string[] = [], runs: ScriptRun[] = [], osaCode: string[] = [];
  // Where relative paths resolve for the commands seen so far: a literal cd moves it,
  // anything else makes it unknown. Each run keeps the directory it had.
  let dirs: string[] | undefined = [cwd];
  const seenDirs = new Set([cwd]);
  try {
    for (let n = 0; queue.length && n < 64; n++) {
      for (const args of simpleCommands(queue.shift()!)) {
        const nested: string[] = [];
        // normalize also tries later words as possible program names; once this command
        // has an interpreter, those guesses are its arguments, not scripts run directly.
        let sawInterpreter = false;
        normalize(args, nested, 0, argv => {
          const program = basename(argv[0] ?? '');
          if (program === 'cd' || program === 'pushd') {
            const target = argv[1];
            if (dirs && target && !/[$`*?]/.test(target) && target !== '-') {
              const next = resolve(dirs.at(-1) ?? cwd, target.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
              dirs = [next]; seenDirs.add(next);
            } else dirs = undefined;
          }
          if (program === 'popd' || program === 'env' && argv.some(arg => arg.startsWith('-C') || arg.startsWith('--chdir'))) dirs = undefined;
          if (INTERPRETER.test(program)) {
            sawInterpreter = true;
            interpreters.push(program);
            const file = scriptRun(argv);
            if (file) runs.push({ file, dirs: dirs && [...dirs], strict: true });
            if (program === 'osascript') argv.forEach((word, i) => { if (argv[i - 1] === '-e') osaCode.push(word); });
          } else if (!sawInterpreter && isScriptFile(argv[0] ?? '') && argv[0]!.includes('/')) {
            interpreters.push('script'); runs.push({ file: argv[0]!, dirs: dirs && [...dirs], strict: true });
          }
        });
        queue.push(...nested);
      }
    }
  } catch { /* The existing unparseable guard takes priority. */ }
  // Fed scripts are found in the raw text; try every directory the command named.
  for (const file of fedScripts(command)) runs.push({ file, dirs: [...seenDirs], strict: false });
  return deletionsIn(command, { interpreters, runs, osaCode }, readScript);
}
