import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { normalize, simpleCommands, type Normalized } from './guard.ts';
import { patchPaths } from './shadow-act.ts';
import { callName } from './personal.ts';

// Lessons agents kept relearning from memory notes, enforced instead of remembered
//. A hit is denied on the spot with the fix,
// before any guard rule or owner card. Unlike guard.json these live in code, so a
// change here never makes the live guard file unreadable. A Bash lesson can be
// waived by putting `HEYA_LESSON_OK=<id>` on the command; parse errors waive all.
export type Lesson = { id: string; hint: string; advisory?: true };
// `commands`: every simple command, nested ones too, normalized as the guard does.
// `steps`: the top-level ones in order, raw and as first parsed, with the directory
// each runs in after earlier `cd`s; unknown once the command has a subshell, whose
// `cd` may or may not carry over. `code`: the command with quoted text and comments
// removed, for the shape rules that need the separators; undefined with a heredoc,
// whose body cannot be told apart reliably. Unknown means the rule does not hit.
type Step = { raw: string[]; argv: string[]; dir?: string };
// `cwd`: where the command starts, the session's directory.
type Context = { raw: string; raws: string[][]; steps: Step[]; code?: string; env: NodeJS.ProcessEnv; cwd?: string };
type BashLesson = Lesson & { hit: (commands: Normalized[], context: Context) => boolean };

const firstWord = (argv: string[]) => argv.slice(1).find(arg => !arg.startsWith('-'));
const HEYA_REPO = /\/code\/ai\/heya(?:-wt-[^/]+)?$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SUDO_VALUE = new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']);
const SUDO_PROBE_LONG = new Set(['--non-interactive', '--validate', '--list', '--reset-timestamp', '--remove-timestamp', '--stdin']);

// `sudo` with only probing options (-n -v -l -k …, or -u/-g with a user) and no
// command, or running `true`. Any other option (-e -s -i …) may do real work.
function sudoProbe(raw: string[]): boolean {
  const words = raw.slice(raw.findIndex(word => !ASSIGNMENT.test(word)));
  if (basename(words[0] ?? '') !== 'sudo') return false;
  let k = 1;
  const options: string[] = [];
  for (; k < words.length && words[k].startsWith('-'); k++) {
    if (words[k] === '--') { k++; break; }
    if (SUDO_VALUE.has(words[k])) { if (words[k] !== '-u' && words[k] !== '-g') return false; k++; continue; }
    options.push(words[k]);
  }
  if (!options.every(option => SUDO_PROBE_LONG.has(option) || /^-[nvlkKS]+$/.test(option))) return false;
  const rest = words.slice(k);
  return rest.length ? rest.length === 1 && (rest[0] === 'true' || rest[0] === ':') : options.length > 0;
}

// The heya checkout a full test run would start in, or undefined when it names test files or asks for help.
function fullTestRoot({ raw, argv, dir }: Step): string | undefined {
  if (!dir || argv.some(arg => arg === '-h' || arg === '--help')) return;
  if (argv[0] === 'npm') {
    const words = argv.slice(1).filter((arg, k, all) => !arg.startsWith('-') && !/^(?:--prefix|-C|--directory)$/.test(all[k - 1] ?? ''));
    if (!(words[0] === 'test' || words[0] === 't' || (words[0] === 'run' && words[1] === 'test')) || argv.some(arg => arg.endsWith('.ts'))) return;
    const at = argv.findIndex(arg => /^(?:--prefix|-C|--directory)$/.test(arg));
    const inline = argv.find(arg => /^--(?:prefix|directory)=/.test(arg))?.replace(/^[^=]+=/, '');
    return resolve(dir, at >= 0 ? argv[at + 1] ?? '.' : inline ?? '.');
  }
  if (argv[0] !== 'test.mjs') return;
  const files = argv.slice(1).filter((arg, k, rest) => !arg.startsWith('-') && rest[k - 1] !== '-j');
  const script = raw.find(word => /(?:^|\/)test\.mjs$/.test(word));
  return files.length || !script ? undefined : resolve(dir, dirname(script), '..');
}

// rm targets Claude's own check cannot resolve before running, so it stops on a
// "Dangerous rm operation" popup even with permissions skipped ( sat on
// one until heya gave up on it): a variable in the path, or a relative glob after a
// `cd`. Quotes are already gone here, so a quoted `*` counts too; the fix is the same.
// A `cd` inside parentheses may not carry over, so then only variables count.
const RM_PREFIX = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'command', 'builtin', 'exec', 'env', 'nice', 'nohup']);
function commandWords(raw: string[]): string[] {
  let k = 0;
  while (k < raw.length && (ASSIGNMENT.test(raw[k]) || RM_PREFIX.has(basename(raw[k])) || (k > 0 && raw[k].startsWith('-') && RM_PREFIX.has(basename(raw[k - 1]))))) k++;
  return raw.slice(k);
}
// The words from the program on, past assignments, prefixes like nice or env, their options
// and numeric values (`nice -n 10`), with the program's own options left out.
function programWords(raw: string[]): string[] {
  const words = commandWords(raw);
  let k = 0;
  while (k < words.length && (words[k].startsWith('-') || /^\d+$/.test(words[k]) || RM_PREFIX.has(basename(words[k])) || ASSIGNMENT.test(words[k]))) k++;
  return words.slice(k).filter((word, n) => n === 0 || !word.startsWith('-'));
}
function rmUnresolvable(raws: string[][], code: string | undefined): boolean {
  const scoped = code !== undefined && /[()]/.test(code);
  let moved = false;
  for (const raw of raws) {
    const words = commandWords(raw), name = basename(words[0] ?? '');
    if (name === 'cd' || name === 'pushd') { moved = !scoped; continue; }
    if (name !== 'rm') continue;
    const targets = words.slice(1).filter((word, k, all) => !word.startsWith('-') || all.slice(0, k).includes('--'));
    if (targets.some(word => /\$[A-Za-z_{]/.test(word) || (moved && /[*?[]/.test(word) && !/^[/~]/.test(word)))) return true;
  }
  return false;
}

// Checkouts whose working tree holds other sessions' unfinished work: heya's main
// checkout (memory heya-dirty-main-commit:「stash 或 commit -a 会动到别人的活」) and the
// skills repo (skills-sync:「绝对不要 git add -A」), the same rule written twice.
// Worktrees (heya-wt-*) have one owner each and are left alone.
const SHARED_TREES = [/\/code\/ai\/heya(?:\/|$)/, /\/code\/[^\/]+\/skills(?:\/|$)/];
const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
// Options of `git commit` / `git stash push` that take the next word as their value.
const COMMIT_VALUE = new Set(['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--trailer', '--cleanup', '--pathspec-from-file']);
const WHOLE_TREE = /^(?:\.\/?|:\/?|\*|:\/\*)$/;
const MOVES = new Set(['cd', 'pushd', 'popd']);
// A subcommand's words in one pass: the options (not the values they take:
// `commit -m -a` is a message) up to `--`, and the pathspecs.
function splitArgs(args: string[], takesValue: (arg: string) => boolean): { options: string[]; paths: string[] } {
  const options: string[] = [], paths: string[] = [];
  for (let k = 0; k < args.length; k++) {
    if (args[k] === '--') { paths.push(...args.slice(k + 1)); break; }
    if (args[k].startsWith('-') && args[k] !== '-') { options.push(args[k]); if (takesValue(args[k])) k++; continue; }
    paths.push(args[k]);
  }
  return { options, paths };
}
// A short option cluster of `git commit` read letter by letter: `a` stages everything; a
// letter that takes a value (-m -F -C -c -t) ends the cluster, its value attached (-am"x",
// -am123) or the next word; -u and -S take an optional attached value.
function commitShort(arg: string): { all: boolean; takesNext: boolean } {
  let all = false;
  for (let i = 1; i < arg.length; i++) {
    if (arg[i] === 'a') all = true;
    else if ('mFCct'.includes(arg[i])) return { all, takesNext: i === arg.length - 1 };
    else if ('uS'.includes(arg[i])) break;
  }
  return { all, takesNext: false };
}
const shortCluster = (arg: string) => /^-[^-]/.test(arg);
const commitAll = (arg: string) => arg === '--all' || (shortCluster(arg) && commitShort(arg).all);
const commitTakesValue = (arg: string) => COMMIT_VALUE.has(arg) || (shortCluster(arg) && commitShort(arg).takesNext);
// A git command run in a shared checkout that takes the whole tree along: add -A/-u/.,
// commit -a or., stash without pathspecs, checkout or restore of `.`. Named files are fine.
function sweepsSharedTree({ argv, dir }: Pick<Step, 'argv' | 'dir'>): boolean {
  if (argv[0] !== 'git') return false;
  // Normalized (: `-C /x/heya/../other` is not heya). Git has no attached `-C<dir>`.
  let k = 1, at = dir === undefined ? undefined : resolve(dir);
  for (; k < argv.length && argv[k].startsWith('-'); k++) {
    if (!GIT_VALUE.has(argv[k])) continue;
    const value = argv[++k] ?? '';
    if (argv[k - 1] === '-C') at = value.startsWith('/') ? resolve(value) : at === undefined ? undefined : resolve(at, value);
  }
  if (at === undefined || !SHARED_TREES.some(tree => tree.test(at!))) return false;
  const sub = argv[k], args = argv.slice(k + 1);
  switch (sub) {
    case 'add': {
      const { options, paths } = splitArgs(args, arg => arg === '--pathspec-from-file');
      // --dry-run only lists (11-06 `git add -A --dry-run` was a check, not a sweep).
      if (options.some(arg => arg === '--dry-run' || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg))) return false;
      return options.some(arg => /^(?:--all|--update|--no-ignore-removal)$/.test(arg) || /^-[a-zA-Z]*[Au][a-zA-Z]*$/.test(arg)) || paths.some(path => WHOLE_TREE.test(path));
    }
    case 'commit': {
      const { options, paths } = splitArgs(args, commitTakesValue);
      return options.some(commitAll) || paths.some(path => WHOLE_TREE.test(path));
    }
    case 'stash': {
      const [action, ...rest] = args;
      if (action === 'save') return true;
      if (action !== undefined && action !== 'push' && !action.startsWith('-')) return false;
      const { paths } = splitArgs(action === 'push' ? rest : args, commitTakesValue);
      return paths.length === 0 || paths.some(path => WHOLE_TREE.test(path));
    }
    case 'checkout': case 'restore':
      return splitArgs(args, arg => /^(?:-b|-B|--orphan|-s|--source|--conflict|--pathspec-from-file)$/.test(arg)).paths.some(path => WHOLE_TREE.test(path));
    default: return false;
  }
}

// Hard red lines deliberately cannot be waived with HEYA_LESSON_OK.
const DELETE_REDLINE: Lesson = { id: 'delete-redline', hint: '不要换写法绕过，确实要删请用文字问老板确认' };
function deletionRedline(command: string, cwd: string | undefined, env: NodeJS.ProcessEnv): Lesson | undefined {
  const home = env.HOME ?? process.env.HOME ?? '/Users/unknown';
  const pathOf = (word: string) => realPath(resolve(cwd ?? '/', word.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home)));
  const temporary = (p: string) => ['/tmp', '/private/tmp', '/private/var/folders', env.TMPDIR, join(env.HEYA_HOME ?? join(home, '.heya'), 'trash')]
    .filter((root): root is string => !!root).some(root => p.startsWith(realPath(root) + '/'));
  const protectedPath = (p: string) => p === '/' || dirname(p) === '/' || dirname(p) === '/Volumes'
    || p === home || [home, join(home, 'code'), join(home, 'Library')].includes(dirname(p))
    || ['Mobile Documents', 'CloudStorage'].some(name => p === join(home, 'Library', name) || dirname(p) === join(home, 'Library', name))
    || (() => { try { realpathSync(join(p, '.git')); return !temporary(p); } catch { return false; } })();
  const queue = [command];
  try {
    for (let n = 0; queue.length && n < 64; n++) {
      for (const raw of simpleCommands(queue.shift()!)) {
        let absoluteRm = false;
        const nested: string[] = [];
        const commands = normalize(raw, nested, 0, words => { if (words[0] === '/bin/rm') absoluteRm = true; });
        queue.push(...nested);
        for (const { argv } of commands) {
          const [program, ...args] = argv;
          // Remote shell syntax is parsed as commands, never executed here.
          if (program === 'ssh') {
            let k = 0;
            while (k < args.length && args[k].startsWith('-')) { const option = args[k++]; if (/^-(?:[BbcDEeFIiJLlmOopQRSWw])$/.test(option)) k++; }
            if (k < args.length) queue.push(args.slice(k + 1).join(' '));
          }
          if (program === 'diskutil' && (/^(?:erase|partitionDisk|reformat)/i.test(args[0] ?? '') || args[0] === 'apfs' && /^(?:deleteContainer|deleteVolume)$/i.test(args[1] ?? ''))
            || /^(?:mkfs|newfs)/.test(program ?? '') || program === 'dd' && args.some(arg => /^of=\/dev\/(?:r)?disk/.test(arg))) return DELETE_REDLINE;
          const recursive = args.some(arg => arg === '--recursive' || /^-[^-]*[rR]/.test(arg));
          const paths = args.filter(arg => !arg.startsWith('-')).map(pathOf);
          if (program === 'rm' && absoluteRm && (paths.some(protectedPath) || recursive && paths.some(p => !temporary(p))))
            return { ...DELETE_REDLINE, hint: '请用 rm 走删除暂存；' + DELETE_REDLINE.hint };
          if (program === 'find' && args.includes('-delete') && paths.some(protectedPath)) return DELETE_REDLINE;
          if (program === 'rsync' && args.some(arg => /^--delete(?:$|[-=])/.test(arg))) {
            const destination = args.at(-1)?.replace(/^[^/]+:/, '');
            if (destination && protectedPath(pathOf(destination))) return DELETE_REDLINE;
          }
        }
      }
    }
  } catch { /* The existing unparseable guard handles unsupported shell syntax. */ }
}

//: bin/launchd-safe is the one place heya's LaunchAgents are booted out and loaded again.
const LAUNCHD_HINT = '不要直接 launchctl bootout/bootstrap/load/unload heya 的服务（ai.heya.*）：卸下后马上装会报「5: Input/output error」，服务就没了，KeepAlive 也拉不回来。用 heya 源码里的 bin/launchd-safe：换 plist 用 reload <标签> <plist> <新plist>（装不上自动换回原配置），装上用 ensure <标签> <plist>，有意停用 stop / start。写脚本时也调它';
//: a bootout naming only a domain (gui/<uid>, user/<uid>, login/<asid>, pid/<pid>, system) unloads every job in it, heya's too.
// Quotes are read off first, so `gui/"$(id -u)"` and `"gui/$UID"` are the same word.
const WHOLE_DOMAIN = /^(?:(?:gui|user|login|pid)\/[^/\s]+\/?|system\/?)$/;
// Words of launchctl's arguments: `$(…)` and backquotes as one word, spaces inside quotes kept in the word,
// and nothing from a word that starts a comment on (: `… gui/501 # note` in a script).
const launchWords = (args: string) => {
  const words = args.replace(/\$\([^()]*\)|`[^`]*`/g, '$S').replace(/"[^"]*"|'[^']*'/g, m => m.replace(/\s/g, '_'))
    .trim().split(/\s+/).filter(Boolean);
  const comment = words.findIndex(word => word.startsWith('#'));
  return comment < 0 ? words : words.slice(0, comment);
};
// bootout takes no options; any written anyway are skipped. `value` gives what a `$name` holds, when known.
export const wholeDomainBootout = (words: string[], value: (name: string) => string | undefined = () => undefined) => {
  const rest = words.filter(word => !/^["']?-/.test(word)).map(word => word.replace(/["']/g, ''));
  if (rest.length !== 1) return false;
  const name = rest[0].match(/^\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))$/);
  return WHOLE_DOMAIN.test(name ? (value(name[1] ?? name[2]) ?? '').replace(/["']/g, '') : rest[0]);
};
export function heyaLaunchdText(text: string | undefined): boolean {
  if (!text) return false;
  const script = text.replace(/\\\r?\n/g, '');
  //: only a call whose first argument is shaped like launchctl's target (a domain, a path, a plist, a variable or substitution);
  // prose that just names the verbs next to heya's paths (a heredoc of notes, a task brief) is not one.
  const target = /^["']?(?:(?:gui|user|system|login|pid)(?:\/|["']?$)|~?\/|\.\.?\/|[^\s"']*\.plist\b|\$|`)/;
  // Options, quoted or not; -S and -D take a value (man launchctl).
  const firstTarget = (args: string): string => {
    const words = launchWords(args);
    for (let k = 0; k < words.length; k++) {
      if (/^["']?-(?:S|D)["']?$/.test(words[k])) { k++; continue; }
      if (!/^["']?-\w+["']?$/.test(words[k])) return words[k];
    }
    return '';
  };
  // A redirect's file descriptor (`2>/dev/null`) is not an argument.
  const launches = Array.from(script.matchAll(/\blaunchctl\s+(?:bootout|bootstrap|load|unload)\b([^\n;&|<>]*)/g),
    match => { if (/[<>]/.test(script[match.index + match[0].length] ?? '')) match[1] = match[1].replace(/\s\d+$/, ''); return match; })
    .filter(([, args]) => target.test(firstTarget(args)));
  if (!launches.length) return false;
  //: on the side of stopping. Comments are not told apart here (quotes across lines and escapes make a guess leak,
  // review), and a `$name` counts as a domain when any assignment in the text gives it one, quoted, sent over ssh
  // or not. A note that writes such a call out in full is stopped too, as  does; HEYA_LESSON_OK waives it.
  const domainNames = new Set(Array.from(script.matchAll(/(?:^|[\s;&|("'])([A-Za-z_]\w*)=((?:"[^"\n]*"|'[^'\n]*'|[^\s;&|"'])+)/g))
    .filter(([, , value]) => WHOLE_DOMAIN.test(value.replace(/["']/g, ''))).map(([, name]) => name));
  if (launches.some(match => /^launchctl\s+bootout\b/.test(match[0])
    && wholeDomainBootout(launchWords(match[1]), name => domainNames.has(name) ? 'gui/0' : undefined))) return true;
  //: a call through bin/launchd-safe names heya's labels as it should, so its words are left out here; the word in
  // a comment or in prose is not a call and passes nothing. A direct call next to a text that names ai.heya.* still counts.
  const direct = script.split('\n').map(line => {
    if (/^[ \t]*#/.test(line)) return line;
    const hash = line.search(/(?:^|\s)#/);
    const [code, comment] = hash < 0 ? [line, ''] : [line.slice(0, hash), line.slice(hash)];
    // Where a command starts: the line, after a separator, or after do/then/else, nohup and the like. The call ends at
    // a separator or a command substitution, whose command is judged on its own.
    return code.replace(/(^\s*|[;&|(]\s*|\b(?:then|do|else|nohup|exec|time|sudo|command|env)\s+)((?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s;&|"'])*\s+)*)(?:(?:sh|bash|zsh)\s+)?["']?[^\s;&|()"']*\blaunchd-safe["']?(?=\s)(?:[^;&|#\n$`]|\$(?!\())*/g, '$1$2') + comment;
  }).join('\n');
  if (direct.includes('ai.heya.')) return true;
  if (!/heya-live|\.heya-peer|HEYA_HOME|code\/ai\/heya\b/.test(text)) return false;
  // Only treat reverse-domain names in label assignments or launchctl arguments as service labels.
  const otherLabel = /(?:^|[\s/"'])(?:com|org|net|io|dev|homebrew)\.[\w-]+(?:\.[\w-]+)+(?=$|[\s"';&|<>])/;
  const code = script.replace(/^[ \t]*#[^\n]*/gm, '');
  const assignments = new Map(Array.from(code.matchAll(/(?:^|[\s;])([A-Za-z_]\w*)=([^\s;]+)/g), ([, name, value]) => [name, value]));
  const references = (value: string) => Array.from(value.matchAll(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g), ([, braced, bare]) => braced ?? bare);
  const literalLabel = (name: string) => /^(?:["'])?(?:com|org|net|io|dev|homebrew)\.[\w-]+(?:\.[\w-]+)+(?:["'])?$/.test(assignments.get(name) ?? '');
  return launches.some(([call, args]) => !otherLabel.test(args) && !references(args).some(name => {
    if (literalLabel(name)) return true;
    // repo-sync passes an assigned plist path whose basename is built from its label.
    const plist = assignments.get(name)?.match(/^(?:["'])?[^\s;]*\/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))\.plist(?:["'])?$/);
    return /^launchctl\s+bootstrap\b/.test(call) && !!plist && literalLabel(plist[1] ?? plist[2]);
  }));
}
// The text of a script this step runs (`sh x.sh`, `zsh -x./x`, `./x.sh`, `nohup bash x &`): read, up to 64 KB.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
function scriptRun(step: Step, cwd: string | undefined): string | undefined {
  // Raw words: normalize() drops the shell and the path, which are what name the file here.
  let argv = step.raw;
  while (argv[0] === 'nohup' || argv[0] === 'env' || /^[A-Za-z_]\w*=/.test(argv[0] ?? '')) argv = argv.slice(1);
  const program = argv[0] ?? '';
  const name = SHELLS.has(basename(program)) ? argv.slice(1).find(arg => !arg.startsWith('-')) : /\//.test(program) ? program : undefined;
  // bin/launchd-safe itself is the sanctioned caller (: its text names the verbs, and the word no longer passes a text).
  if (!name) return;
  try {
    const file = resolve(step.dir ?? cwd ?? '/', name.replace(/^~(?=\/)/, process.env.HOME ?? '~'));
    // bin/launchd-safe of a heya checkout is the sanctioned caller (: its text names the verbs, and the word no longer
    // passes a text); one of the same name elsewhere is read like any script.
    const real = realPath(file);
    if (basename(real) === 'launchd-safe' && basename(dirname(real)) === 'bin' && (() => { try { return statSync(join(dirname(dirname(real)), 'src', 'agent', 'lessons.ts')).isFile(); } catch { return false; } })()) return;
    return statSync(file).size <= 65_536 ? readFileSync(file, 'utf8') : undefined;
  } catch { return; }
}

function liveCheckout(_commands: Normalized[], context: Context): boolean {
  return context.steps.some(({ argv, dir, raw }) => {
    if (raw.includes('HEYA_DEPLOY=1')) return false;
    const at = argv.indexOf('-C'), prefix = argv.indexOf('--prefix');
    const root = at >= 0 ? argv[at + 1] : prefix >= 0 ? argv[prefix + 1] : argv.find(word => word.startsWith('--prefix='))?.slice(9);
    const path = root?.replace(/^~(?=\/)/, context.env.HOME ?? '~');
    const where = path ? resolve(dir ?? context.cwd ?? '/', path) : dir;
    if (!where || !/(?:^|\/)heya-(?:live|ios-main)(?:\/|$)/.test(where)) return false;
    const words = argv.slice(1).filter((word, index) => !word.startsWith('-') && index !== at && index !== prefix);
    return (argv[0] === 'git' && ['checkout', 'reset', 'pull'].includes(words[0] ?? '')) || (argv[0] === 'npm' && words[0] === 'ci');
  });
}

const BASH: BashLesson[] = [
  { id: 'live-checkout', hint: '线上目录只读，由 heya deploy 更新', advisory: true, hit: liveCheckout },
  { id: 'sudo-probe', hint: '不要跑 sudo 探测有没有权限：命中守卫要老板批准。要 root 的事写进报告交给老板',
    hit: (_, { raws }) => raws.some(sudoProbe) },
  // rtk's Bash hook rewrites `npx tsc` and a bare `tsc` to `rtk tsc`, which runs the global
  // TypeScript 4.x: 3210 false errors on heya (rtk 0.42.3). `npm run typecheck` goes through
  // `rtk npm` and reports right (checked  with a planted error); it also runs the line limit.
  { id: 'typecheck-wrapped', hint: 'npx tsc 和不带路径的 tsc 会被 rtk 改写成 rtk tsc，用的是全局旧版 TypeScript，报几千个假错误。用 npm run typecheck（含行数上限检查），或仓库自带的 node node_modules/typescript/bin/tsc --noEmit -p .; echo exit=$?',
    // A bare `tsc` is the global one too; `node node_modules/typescript/bin/tsc` normalizes
    // to `tsc` as well, so it must be the word itself, not a path to it.
    // Read per simple command from the word that runs (: `env printf %s tsc`,
    // `echo tsc; node …/tsc` and `--outDir tsc` named tsc without running the global one).
    hit: (_, { raws }) => raws.some(raw => {
      const [program, ...rest] = programWords(raw);
      return program === 'tsc' || (/^(?:npx|pnpm)$/.test(program ?? '') && rest.slice(0, 2).includes('tsc'));
    }) },
  { id: 'full-test', hint: 'heya 仓库不带文件跑测试就是全量（约 1600 个、近 3 分钟），日常只跑核心和相关测试：node scripts/test.mjs test/<相关>.test.ts；上线前范围看 docs/agent-notes.md。明确要求全量时加 HEYA_LESSON_OK=full-test',
    hit: (_, { steps }) => steps.some(step => HEYA_REPO.test(fullTestRoot(step) ?? '')) },
  // Previously, the restart was `launchctl kickstart -k gui/$(id -u)/ai.heya.daemon` by hand,
  // some 190 times, sometimes with a pending approval (it is refused on restart).
  { id: 'daemon-restart', hint: '重启 heya daemon 用 heya daemon restart --if-idle：它只记下请求，daemon 离上次启动满 15 分钟、又没有在发的消息和挂着的审批、提问时统一重启一次，回报写「已合入，下次统一重启时生效」，要等重启做完加 --wait；不要直接 launchctl kickstart ai.heya.daemon（会把挂着的审批和提问一起拒掉）。它报「没在运行」时才直接 kickstart',
    hit: commands => commands.some(({ argv }) => (argv[0] === 'heya' && argv[1] === 'daemon' && argv[2] === 'restart' && !argv.includes('--if-idle') && !argv.includes('--now'))
      || (argv[0] === 'launchctl' && argv[1] === 'kickstart' && argv.some(arg => /\/ai\.heya\.daemon$/.test(arg)))) },
  //: parallel tasks each restarting made the Mac App lose the daemon every few minutes.
  { id: 'daemon-restart-now', hint: 'heya daemon restart --now 是出事故时用的马上重启，会打断电脑版 Heya；平常用 heya daemon restart --if-idle 等统一重启（要等它做完加 --wait）。事故需要马上生效时加 HEYA_LESSON_OK=daemon-restart-now',
    hit: commands => commands.some(({ argv }) => argv[0] === 'heya' && argv[1] === 'daemon' && argv[2] === 'restart' && argv.includes('--now')) },
  //: a hand-written bootout then bootstrap of ai.heya.peer-daemon got "5: Input/output error" and left that Mac's heya off.
  // That one was a script the task wrote and ran: its text counts too, as written, as a heredoc, sent over ssh or run.
  { id: 'launchd-reload', hint: LAUNCHD_HINT,
    hit: (commands, { raw, steps, cwd }) => commands.some(({ argv }) => argv[0] === 'launchctl' && ['bootout', 'bootstrap', 'load', 'unload'].includes(argv[1] ?? '')
      && (argv.slice(2).some(arg => /(?:^|\/)ai\.heya\.[\w.-]+(?:\.plist)?$/.test(arg)) || argv[1] === 'bootout' && wholeDomainBootout(argv.slice(2))))
      || heyaLaunchdText(raw) || steps.some(step => heyaLaunchdText(scriptRun(step, cwd))) },
  { id: 'iphone-use-upgrade', hint: '本机 iphone-use 是老板的 fork，upgrade 会拉上游覆盖掉。换新版按 fork 流程：heavy-cargo build --release → make-app.sh → install.sh',
    hit: commands => commands.some(({ argv }) => argv[0] === 'iphone-use' && firstWord(argv) === 'upgrade') },
  { id: 'cft-mock-keychain', hint: 'Chrome for Testing 启动必须带 --use-mock-keychain，否则会在老板屏幕上弹钥匙串框；current 先解析成真实路径',
    //  launched it as "${CFT:A}" with CFT set earlier in the command: a program
    // named by a variable counts when the command names Chrome for Testing anywhere.
    // The variable must be the one set to Chrome for Testing (: not any variable
    // in a command that names it elsewhere).
    hit: (commands, { raw }) => commands.some(({ argv }) => {
      const name = /^\$\{?([A-Za-z_]\w*)/.exec(argv[0] ?? '')?.[1];
      const cft = argv[0] === 'Google Chrome for Testing' || (argv[0] === 'open' && argv.some(arg => arg.includes('Chrome for Testing')))
        || (!!name && new RegExp(`(?:^|[\\s;&|(])${name}=(?:"[^"]*|'[^']*|\\S*)Chrome for Testing`).test(raw));
      return cft && argv.some(arg => /^--(?:remote-debugging-port|user-data-dir)\b/.test(arg)) && !argv.includes('--use-mock-keychain');
    }) },
  { id: 'heya-open-hc', hint: '在任务终端里 open 的 Heya 会带着终端的 HC_SCOPE，关任务时被一起结束。用 env -u HC_SCOPE -u HC_TERMINAL_ID -u HC_TERMINAL_SOCKET -u HC_SESSION open …，或跑 apps/desktop/scripts/update-local.sh',
    hit: (commands, { raw, env }) => !!env.HC_SCOPE && !/(?:-u\s+|unset\s+)["']?HC_SCOPE\b/.test(raw)
      && commands.some(({ argv }) => argv[0] === 'open' && argv.some(arg => /(?:^|\/)Heya(?:\.app)?\/?$/.test(arg))) },
  { id: 'ff-then-semicolon', hint: '快进合并后删分支或工作树要用 && 串，不能用 ;：10-31 快进失败后分支照样被删了。写成 git merge --ff-only x && git worktree remove … && git branch -D x',
    hit: (_, { code }) => code !== undefined && /merge\s+--ff-only\b[^\n]*?;\s*(?:git\s+(?:-C\s+\S+\s+)?(?:worktree\s+remove|branch\s+-[dD])\b)/.test(code) },
  { id: 'rm-unresolvable', hint: 'rm 的目标里有变量（$S/*、${D}/x），或先 cd 再删相对路径的通配，Claude 自己的安全检查算不出要删哪里，会弹「Dangerous rm operation」确认框，免确认模式也挡不住，任务就卡住等老板点。把要删的路径写成完整的绝对路径（如 rm -f /private/tmp/.../shots/*.png），不经变量、不靠 cd',
    hit: (_, { raws, code }) => rmUnresolvable(raws, code) },
  { id: 'shared-tree-sweep', hint: 'heya 主工作区和 skills 仓库里常有别的会话没提交的半成品，git add -A、add .、commit -a、stash、checkout . 会把别人的活一起提交、藏走或冲掉。只点名自己改的文件：git add <文件> 再 git commit；heya 的改动在独立工作树里做（git worktree add -b <分支> ~/code/ai/heya-wt-<名> main），落 main 用 git merge --ff-only',
    // Nested (`sh -c …`) and parenthesized commands have no step of their own; with no cd
    // anywhere they still run where the command starts. A cd in one keeps it unknown.
    hit: (commands, { steps, raws, cwd }) => steps.some(sweepsSharedTree)
      || (cwd !== undefined && !raws.some(moves)
        && commands.some(({ argv }) => sweepsSharedTree({ argv, dir: cwd }))) },
];

// Every lesson's id: the weekly reflection lists the ones never hit (reflect.ts).
export const LESSON_IDS: readonly string[] = ['heya-main-edit', 'delete-redline', ...BASH.map(lesson => lesson.id)];

// A cd, pushd or popd that runs, not `command -v pushd` asking whether one exists.
const moves = (raw: string[]): boolean => MOVES.has(basename(commandWords(raw)[0] ?? ''))
  && !raw.some((word, k) => basename(word) === 'command' && /^-[a-zA-Z]*[vV]/.test(raw[k + 1] ?? ''));
// Where the next top-level command runs once `raw` ran in `dir`: `cd` (also behind
// builtin or command) and `pushd <dir>` move it; `cd -`, `popd`, a bare `pushd`, a stack
// index or option it does not model (`pushd +1`, `pushd -n`) and a target with $ or `
// make it unknown (: builtin cd and pushd kept the old one).
function movedTo(raw: string[], dir: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  if (!moves(raw)) return dir;
  const words = commandWords(raw), name = basename(words[0] ?? '');
  const args = words.slice(1).filter(word => !/^-[LPe@]+$/.test(word));
  const target = args[0] === '--' ? args[1] : args[0];
  if (dir === undefined || name === 'popd' || (name === 'pushd' && target === undefined)
    || /^[-+]/.test(target ?? '') || /[$`]/.test(target ?? '')) return undefined;
  return resolve(dir, (target ?? env.HOME ?? '/').replace(/^~(?=\/|$)/, env.HOME ?? '~'));
}

function contextOf(command: string, cwd: string | undefined, env: NodeJS.ProcessEnv): { commands: Normalized[]; context: Context } | undefined {
  const commands: Normalized[] = [], raws: string[][] = [], steps: Step[] = [];
  const code = command.includes('<<') ? undefined : shellCode(command);
  let dir = code === undefined || /[()]/.test(code) ? undefined : cwd;
  try {
    const queue = [command];
    for (let n = 0; queue.length; n++) {
      if (n > 64) return;
      for (const raw of simpleCommands(queue.shift()!)) {
        const nested: string[] = [], normalized = normalize(raw, nested);
        commands.push(...normalized);
        raws.push(raw);
        queue.push(...nested);
        if (n) continue;
        const argv = normalized[0]?.argv ?? [];
        steps.push({ raw, argv, dir });
        dir = movedTo(raw, dir, env);
      }
    }
  } catch { return; }
  return { commands, context: { raw: command, raws, steps, code, env, cwd } };
}

// Quoted text and comments are data, not commands.
function shellCode(text: string): string {
  let out = '', quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"') i++; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) { while (i + 1 < text.length && text[i + 1] !== '\n') i++; continue; }
    if (c === "'" || c === '"') { quote = c; out += "''"; continue; }
    out += c;
  }
  return out;
}

// The real path, or for a file not yet written, its nearest existing parent's.
function realPath(path: string): string {
  for (let at = path, rest = ''; ; rest = join(basename(at), rest), at = dirname(at)) {
    try { return join(realpathSync(at), rest); } catch { if (dirname(at) === at) return path; }
  }
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

// The lessons a command waives, as the hook reads it: anywhere in the text, quoted or not.
// The weekly reflection counts waivers with this same function.
export const waivers = (command: string): string[] => [...command.matchAll(/\bHEYA_LESSON_OK=([\w-]+)/g)].map(m => m[1]);

// `liveRoot` is the checkout this hook runs from: the daemon and every session's
// hook load its src/ and bin/ directly, so a half-done edit there is live at once.
export function lessonFor(toolName: string, toolInput: unknown, liveRoot: string, cwd?: string, env: NodeJS.ProcessEnv = process.env): Lesson | undefined {
  const input = toolInput as Record<string, unknown> | undefined;
  if (EDIT_TOOLS.has(toolName) || toolName === 'apply_patch') {
    const path = input?.file_path ?? input?.notebook_path;
    const paths = toolName === 'apply_patch' ? patchPaths(toolInput) : typeof path === 'string' && path ? [path] : [];
    const root = realPath(resolve(liveRoot));
    // A script that boots out or loads heya's jobs by hand, caught as it is written; heya's own code and notes name them too.
    const text = [input?.content, input?.new_string].filter((v): v is string => typeof v === 'string').join('\n');
    if (paths.some(path => !/\.(?:ts|mjs|js|md|json)$/.test(path) && !/\/(?:test|docs)\//.test(resolve(cwd ?? '/', path))) && heyaLaunchdText(text)
      && !new Set(waivers(text)).has('launchd-reload')) return { id: 'launchd-reload', hint: LAUNCHD_HINT };
    const file = paths.map(path => realPath(resolve(cwd ?? '/', path))).find(file => ['src', 'bin'].some(dir => file.startsWith(join(root, dir) + sep)));
    if (file)
      return { id: 'heya-main-edit', hint: `${file} 在 heya 主工作区，daemon 和所有会话的守卫钩子直接跑这里的源码，存盘就上线（10-30 改 guard.ts 一保存，所有会话的工具全被拒）。用 git worktree add -b <分支> ~/code/ai/heya-wt-<名> main 开独立工作树改和测，再落 main` };
    return;
  }
  if (toolName !== 'Bash' || typeof input?.command !== 'string') return;
  const redline = deletionRedline(input.command, cwd, env);
  if (redline) return redline;
  const raw = input.command, parsed = contextOf(raw, cwd, env);
  if (!parsed) return;
  const waived = new Set(waivers(raw));
  const lesson = BASH.filter(lesson => !waived.has(lesson.id) && lesson.hit(parsed.commands, parsed.context))
    .sort((a, b) => Number(!!a.advisory) - Number(!!b.advisory))[0];
  return lesson && { id: lesson.id, hint: lesson.hint, ...(lesson.advisory ? { advisory: true } : {}) };
}

export const lessonReason = (lesson: Lesson) => lesson.id === 'delete-redline' ? `没有执行：${lesson.hint}。` : lesson.id === 'heya-main-edit'
  ? `没有执行：${lesson.hint}。`
  : `没有执行，这条命令踩了以前踩过的坑（${lesson.id}）：${lesson.hint.replaceAll('老板', callName())}。确实要这样做（比如${callName()}点名要求），在命令前加 HEYA_LESSON_OK=${lesson.id} 再跑。`;
