import { gitPushArgs } from './repository-guard.ts';
import { isMergeSubmit } from '../merge/identity.ts';
import { statSync } from 'node:fs';
import { basename, isAbsolute, normalize, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { redact } from '../security/redact.ts';
import { classifyAiw, SEAT_NAME } from './aiw-command.ts';
import { remoteDispatchSeat, simpleCommands, singleCommand } from './guard.ts';
import { expandSwitchPath, protectedSwitchPath as protectedPath } from './switch-paths.ts';

// 派单新流程第一步（docs/design/tasks.md「派单新流程：先只记不拦」）：每次工具调用按新规矩判一次，
// 只记不拦。这里认动作（钩子进程里跑，原始输入不出进程）、判结论（后台跑）；checkout 有目录上下文时只读核验引用。
// 排在前面的更重：一次调用里有几种动作时，记最重的那种，其余记在 acts 里。
export const ACTS = ['pay', 'send', 'delete', 'deploy', 'merge', 'push', 'dispatch', 'edit', 'other'] as const;
export type Act = typeof ACTS[number];
// 主导（主聊天、任务的主线程）、派出去的执行、评审。
export type Who = 'lead' | 'executor' | 'reviewer';
// 照常 / 该派出去（主导自己在改）/ 该有评审 / 该等老板。
export const VERDICTS = ['ok', 'delegate', 'review', 'owner'] as const;
export type Verdict = typeof VERDICTS[number];
// 老板已说：named 原话点到了这类动作，agreed 这一轮回的是「按建议做」这类同意，approved 在审批卡上点了同意。
export type Said = '' | 'named' | 'agreed' | 'approved';
export type DispatchTarget = 'executor' | 'reviewer' | 'subagent';
export type CallShadow = {
  acts: Act[];
  // 改的只是笔记、说明、临时文件：工作单、笔记、回报不算主导动手。
  exempt: boolean;
  // edit 全部来自版本管理：影子仍统计 edit，handsoff 不算主导改文件。
  versionOnly?: true;
  // 认不出会不会改东西：读不懂的命令、内嵌脚本和脚本文件、看不出按的是什么的浏览器点击、路径是变量的删除。
  // 未知程序也记 unknown；调用方决定只记录还是拒绝已知写入。
  unknown: boolean;
  protected?: true;
  target?: DispatchTarget;
  seats?: string[];
};

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch']);
const SHELL_TOOLS = new Set(['Bash', 'shell', 'exec_command', 'local_shell']);

// 临时目录、缓存、日志：删它、写它都不算动老板的东西（口径同  的 cmdutil.py）。
const TEMP = /^(?:\/tmp\/|\/private\/tmp\/|\/private\/var\/|\/var\/folders\/|\$TMP|\$\{?TMPDIR)|^\/dev\/|scratchpad|node_modules|DerivedData|__pycache__|\.build\b|\.cache\b|\.pyc$|\.log$|\.tmp$|\.bak$/;
// 笔记和说明：会话自己的记忆、计划，派单说明文件。
const MEMORY = /(?:^|\/)\.(?:claude|codex)\/(?:memory|plans|todos|projects\/[^/]+\/memory)\//;
const NAMED_NOTE = /(?:notes|笔记|记录|todo)[^/]*\.md$/i;
const NOTE = /(?:^|\/)\.heya-order-[^/]+$|(?:brief|prompt|说明|工作单|派单)[^/]*\.(?:md|txt)$|(?:notes|笔记|记录|todo)[^/]*\.md$/i;
export function notePath(path: string): boolean {
  const clean = normalize(path);
  if (/(?:^|\/)\.(?:claude|codex)\//.test(clean)) return MEMORY.test(clean) || !/(?:^|\/)(?:hooks|config)(?:\/|$)/.test(clean) && NAMED_NOTE.test(clean);
  return TEMP.test(clean) || NOTE.test(clean);
}
const DEPLOY_SCRIPTS = new Set(['update-local.sh', 'install.sh', 'deploy.sh']);
const BROWSER_ACTS = new Set(['click', 'dblclick', 'press', 'form', 'batch']);
const PAY_TEXT = /支付|付款|立即购买|确认购买|提交订单|下单|结算|\bPay\b|Place (?:your )?order|Buy now|Checkout|Purchase/i;
const SEND_TEXT = /发送|发布|发帖|发推|\bSend\b|\bPost\b|\bTweet\b|\bReply\b|Publish/i;

function gitCall(argv: readonly string[]): { sub: string; args: string[]; prefix: string[] } | undefined {
  let i = 1;
  while (i < argv.length) {
    const word = argv[i]!;
    if (word === '-C' || word === '-c' || word === '--git-dir' || word === '--work-tree' || word === '--config-env' || word === '--namespace') { i += 2; continue; }
    if (word.startsWith('-')) { i++; continue; }
    return { sub: word, args: argv.slice(i + 1), prefix: argv.slice(1, i) };
  }
}
const has = (args: readonly string[], ...flags: string[]) => args.some(arg => flags.includes(arg));
const plain = (args: readonly string[]) => args.filter(arg => !arg.startsWith('-'));

function branchCheckout(args: readonly string[], cwd?: string, prefix: readonly string[] = []): boolean {
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (['-b', '-B', '--orphan'].includes(arg)) { if (!args[++i]) return false; continue; }
    if (['--detach', '-q', '--quiet', '--progress', '--no-progress', '--guess', '--no-guess', '--track', '--no-track', '-t', '-l'].includes(arg)
      || arg.startsWith('--track=')) continue;
    if (arg.startsWith('-') && arg !== '-') return false;
    targets.push(arg);
  }
  if (targets.length > 1 || targets.some(target => target === '.' || target === '..' || target.startsWith('/') || target.startsWith('./') || target.startsWith('../'))) return false;
  const target = targets[0];
  // With a real working directory, distinguish a single path from a ref too.
  // rev-parse only reads refs; -C/--git-dir keep the original command's repository.
  if (target && (cwd || prefix.length)) {
    try {
      execFileSync('git', [...prefix, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${target === '-' ? '@{-1}' : target}^{commit}`],
        { cwd, timeout: 1000, stdio: 'ignore' });
    } catch { return false; }
  }
  return true;
}

// `>`、`>>` 写到哪些文件：引号里的、here-doc 正文里的不算，`2>&1`、`>&2` 不算。
export function redirectTargets(command: string): string[] {
  const text = command.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1[^\n]*\n[\s\S]*?(?:\n\s*\2(?=\s|$)|$)/g, ' ');
  const targets: string[] = [];
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = ''; continue; }
    if (c === '\\') { i++; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c !== '>') continue;
    if (text[i + 1] === '(') continue; // >(…) 是进程替换。
    let k = i + 1;
    if (text[k] === '>' || text[k] === '|') k++;
    if (text[k] === '&') continue;
    while (text[k] === ' ' || text[k] === '\t') k++;
    const word = /^(?:"[^"]*"|'[^']*'|[^\s;&|()<>])+/.exec(text.slice(k))?.[0];
    if (word) targets.push(word.replace(/["']/g, ''));
    i = k + (word?.length ?? 0) - 1;
  }
  return targets;
}

export type ClassifyEnv = {
  cwd?: string;
  // daemon 的会话目录只补路径保护，不改变原有 git 引用与动作分类上下文。
  switchCwd?: string;
  handsoffHome?: string;
  fileEdit?(paths: readonly string[], cwd?: string): void;
  versionAction?(act: 'merge' | 'push' | 'deploy', argv: readonly string[], cwd?: string, git?: ReturnType<typeof gitCall>): void;
  // 这个路径在不在某个 git 工作树里：在的话删它算改仓库（能从 git 找回），不算删老板的文件。
  inRepo?(path: string): boolean;
};

// 一条 shell 命令里有哪些动作。只认程序位置上的词：cat scripts/update-local.sh、rg install.sh 是查看，不算执行。
// 读不懂的整条记 other、unknown。
export function classifyShell(command: string, env: ClassifyEnv = {}): CallShadow {
  let found: Invocations;
  try { found = invocations(command); } catch { return { acts: ['other'], exempt: false, unknown: true }; }
  const result = classifyArgvs(found.texts, found.redirects, env);
  return { ...result, ...(found.unknown ? { unknown: true } : {}) };
}
// 一条命令里真正执行的程序（程序名在最前，去掉路径）。守卫的拆法是往严里猜（包装命令后面每个词都当成可能的程序），
// 拿来记动作会把 sudo cat scripts/install.sh 认成执行脚本，所以这里自己剥包装：认得的包装剥掉，
// sh -c、eval 里的命令接着拆，别的原样留着。拆不动的抛错，由上面记成认不出。
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const assignment = (word: string | undefined) => word !== undefined && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
// 认得的包装命令：valued 是后面跟着一个值的选项，plain 是不带值的，skip 是选项之后还要跳过几个词（timeout 的时长）。
// 表里没有的选项当成不带值的接着拆，同时标认不出：猜错了也不会悄悄记成照常（ 复审）。
const WRAPPERS: Record<string, { valued: readonly string[]; plain: readonly string[]; skip?: number }> = {
  sudo: { valued: ['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '--user', '--group', '--host', '--prompt', '--chdir'], plain: ['-n', '-E', '-H', '-S', '-b', '-i', '-k', '-A', '-P'] },
  env: { valued: ['-u', '-C', '-P', '--unset', '--chdir'], plain: ['-i', '-', '-0', '-v', '--ignore-environment'] },
  nice: { valued: ['-n', '--adjustment'], plain: [] },
  timeout: { valued: ['-s', '-k', '--signal', '--kill-after'], plain: ['-v', '--foreground', '--preserve-status', '--verbose'], skip: 1 },
  xargs: { valued: ['-I', '-n', '-P', '-L', '-d', '-s', '-a', '-E', '-J', '-R', '--arg-file', '--max-args', '--max-procs', '--delimiter', '--replace'], plain: ['-0', '-t', '-r', '-p', '-o', '-x', '--null', '--no-run-if-empty', '--verbose'] },
  command: { valued: [], plain: ['-p'] },
  exec: { valued: ['-a'], plain: ['-c', '-l'] },
  time: { valued: [], plain: ['-p', '-l'] },
  caffeinate: { valued: ['-t', '-w'], plain: ['-d', '-i', '-m', '-s', '-u'] },
  nohup: { valued: [], plain: [] },
  script: { valued: ['-t', '-F'], plain: ['-a', '-e', '-k', '-q', '-r'], skip: 1 },
  unbuffer: { valued: [], plain: ['-p'] },
  builtin: { valued: [], plain: [] },
};
// 剥掉赋值、保留字和包装命令，剩下真正执行的那条；argv 为空 = 什么都不执行（command -v 只是查程序在哪）。
function unwrap(raw: readonly string[]): { argv: string[]; unknown: boolean } {
  const argv = raw.slice();
  let unknown = false;
  for (let n = 0; n < 16 && argv.length; n++) {
    const word = argv[0]!, program = basename(word), wrapper = Object.hasOwn(WRAPPERS, program) ? WRAPPERS[program]! : undefined;
    if (assignment(word) || RESERVED.has(word)) { argv.shift(); continue; }
    if (!wrapper) break;
    argv.shift();
    while (argv.length) {
      const option = argv[0]!;
      if (program === 'env' && assignment(option)) { argv.shift(); continue; }
      if (!option.startsWith('-')) break;
      argv.shift();
      if (option === '--') break;
      if (program === 'command' && /^-[A-Za-z]*[vV]/.test(option)) return { argv: [], unknown };
      // env -S still wraps a command; inspect a single split invocation so it
      // cannot hide a protected handsoff switch behind a quoted argument.
      if (program === 'env' && (option.startsWith('-S') || option.startsWith('--split-string'))) {
        unknown = true; // env's escape/expansion rules are not shell syntax.
        const text = option === '-S' || option === '--split-string' ? argv.shift()
          : option.startsWith('--split-string=') ? option.slice('--split-string='.length) : option.slice(2);
        if (!text) return { argv: [], unknown: true };
        const split = simpleCommands(text);
        if (split.length !== 1) return { argv: [], unknown: true };
        argv.unshift(...split[0]!);
        break;
      }
      if (program === 'nice' && /^-\d+$/.test(option)) continue;
      const long = option.startsWith('--'), name = long ? option.split('=')[0]! : option;
      if (wrapper.valued.includes(name)) { if (!(long && option.includes('='))) argv.shift(); }
      else if (!wrapper.plain.includes(name)) unknown = true;
    }
    for (let k = 0; k < (wrapper.skip ?? 0); k++) argv.shift();
  }
  return { argv, unknown };
}
// sh、bash、zsh 这次调用实际执行什么：-c 后面的命令串、一个脚本文件、什么都不执行（-n 只查语法）、或者看不出（从标准输入读）。
function shellCall(argv: readonly string[]): { text: string } | { script: string[] } | 'none' | 'unknown' {
  let i = 1, command = false, check = false, stdin = false;
  for (; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === '--') { i++; break; }
    if (!/^[-+]./.test(word)) break;
    if (word.startsWith('--')) continue;
    if (/^[-+][oO]$/.test(word)) { i++; continue; }
    command ||= word.includes('c'); check ||= word.includes('n'); stdin ||= word.includes('s');
  }
  if (check) return 'none';
  if (command) return argv[i] === undefined ? 'unknown' : { text: argv[i]! };
  if (stdin || argv[i] === undefined) return 'unknown';
  return { script: [basename(argv[i]!), ...argv.slice(i + 1)] };
}
type Invocations = { texts: string[][]; redirects: string[]; unknown: boolean };
function expand(raw: readonly string[], depth: number, out: Invocations): void {
  const { argv, unknown } = unwrap(raw);
  out.unknown ||= unknown;
  if (!argv.length) return;
  const program = basename(argv[0]!);
  const nested = (text: string) => { const inner = invocations(text, depth + 1); out.texts.push(...inner.texts); out.redirects.push(...inner.redirects); out.unknown ||= inner.unknown; };
  if (SHELLS.has(program)) {
    const call = shellCall(argv);
    if (call === 'unknown') out.unknown = true;
    else if (call !== 'none') { if ('text' in call) nested(call.text); else out.texts.push(call.script); }
  } else if (program === 'eval') nested(argv.slice(1).join(' '));
  else if (program === 'aiw' && classifyAiw(argv)?.kind === 'wrapper') {
    const call = classifyAiw(argv);
    if (call?.kind === 'wrapper') expand(call.inner, depth + 1, out);
  }
  else out.texts.push([program, ...argv.slice(1)]);
}
export function invocations(command: string, depth = 0): Invocations {
  if (depth > 4) throw new Error('too deep');
  const out: Invocations = { texts: [], redirects: redirectTargets(command), unknown: false };
  for (const raw of simpleCommands(command)) expand(raw, depth, out);
  return out;
}
// 一条已经是 argv 的命令（轻量模式的工具）：和上面走同一条路，bash scripts/install.sh 照样认得出。
export function classifyArgv(argv: readonly string[], env: ClassifyEnv = {}): CallShadow {
  const found: Invocations = { texts: [], redirects: [], unknown: false };
  try { expand(argv, 0, found); } catch { return { acts: ['other'], exempt: false, unknown: true }; }
  const result = classifyArgvs(found.texts, found.redirects, env);
  return { ...result, ...(found.unknown ? { unknown: true } : {}) };
}
// 已经拆好、剥过包装的几条命令（程序名在最前）里有哪些动作。
function classifyArgvs(texts: readonly (readonly string[])[], redirects: readonly string[] = [], env: ClassifyEnv = {}): CallShadow {
  const acts = new Set<Act>(), seats: string[] = [];
  let unknown = false, protectedWrite = false, fileEdit = false, target: DispatchTarget | undefined, cwd = env.cwd;
  const versionAction = (act: 'merge' | 'push' | 'deploy', argv: readonly string[], git?: ReturnType<typeof gitCall>) => {
    acts.add(act); env.versionAction?.(act, argv, cwd, git);
  };
  const edits: boolean[] = []; // 每处改动是不是只动了笔记、临时文件。
  const editAt = (paths: readonly string[], versionOnly = false) => { if (!versionOnly) env.fileEdit?.(paths, cwd); fileEdit ||= !versionOnly; protectedWrite ||= paths.some(path => protectedPath(path, { ...env, cwd })); edits.push(paths.length > 0 && paths.every(notePath)); };
  const visit = (argv: readonly string[]): void => {
    const program = argv[0];
    if (!program) return;
    if (program === 'cd' && argv[1]) { const path = expandSwitchPath(argv[1], env); if (!path.startsWith('$')) cwd = resolve(cwd ?? env.switchCwd ?? '.', path); return; }
    if (program === 'npx' || program === 'bunx') { visit(plain(argv.slice(1))); return; }
    if (program === 'git') {
      const call = gitCall(argv);
      if (!call) return;
      const { sub, args } = call;
      if (sub === 'push' && !gitPushArgs(args).dry) versionAction('push', argv, call);
      else if ((sub === 'merge' || sub === 'cherry-pick') && !has(args, '--abort', '--quit', '--skip')) {
        versionAction('merge', argv, call);
        if (sub === 'cherry-pick') editAt([], true);
      }
      else if (sub === 'checkout') editAt([], branchCheckout(args, cwd, call.prefix));
      else if (sub === 'switch') editAt([], !has(args, '-f', '--force', '--discard-changes'));
      else if (['pull', 'commit', 'add', 'revert', 'reset'].includes(sub)) editAt([], true);
      else if (['apply', 'am', 'restore', 'rm', 'mv'].includes(sub)) editAt([]);
      else if (sub === 'rebase' && !has(args, '--abort', '--quit')) editAt([], true);
      else if (sub === 'stash' && !['list', 'show'].includes(args[0] ?? '')) editAt([], true);
      else if (sub === 'clean' && !has(args, '--dry-run', '-n')) editAt([]);
      return;
    }
    if (program === 'gh') {
      const first = argv[1] === '-R' || argv[1] === '--repo' ? 3 : argv[1]?.startsWith('--repo=') ? 2 : 1;
      const [group, verb] = plain(argv.slice(first));
      if (group === 'pr' && verb === 'merge') versionAction('merge', argv);
      else if ((group === 'pr' || group === 'issue') && (verb === 'create' || verb === 'comment')) acts.add('send');
      else if (group === 'release' && verb === 'create') acts.add('send');
      return;
    }
    if (DEPLOY_SCRIPTS.has(program)) { versionAction('deploy', argv); return; }
    // 别的脚本文件（./run.sh、bash x.sh 拆开后也是它）：里面干什么看不到。
    if (/\.(?:sh|py|mjs|js|ts|rb)$/.test(program)) { unknown = true; return; }
    if (program === 'heya') {
      if (['handsoff', 'privacy-mask'].includes(argv[1] ?? '') && ['on', 'off'].includes(argv[2] ?? '')) protectedWrite = true;
      if (isMergeSubmit(argv)) versionAction('merge', argv);
      if (argv[1] === 'daemon' && argv[2] === 'restart') versionAction('deploy', argv);
      else if (argv[1] === 'send' || argv[1] === 'send-image') acts.add('send');
      const seat = remoteDispatchSeat(argv);
      if (seat) { acts.add('dispatch'); seats.push(seat); target ??= has(argv, '--ro', '--text') ? 'reviewer' : 'executor'; }
      return;
    }
    if (program === 'aiw' || program === 'heya-aiw') {
      const call = classifyAiw(argv);
      if (call?.kind === 'dispatch') {
        acts.add('dispatch'); seats.push(call.seat);
        const reads = call.flags.has('--ro') || call.flags.has('--text');
        if (!reads) target = 'executor'; else target ??= 'reviewer';
      } else if (call?.kind === 'flow') { acts.add('dispatch'); target ??= 'executor'; }
      return;
    }
    if (program === 'wrangler') { if (has(argv, 'deploy')) versionAction('deploy', argv); return; }
    if (program === 'launchctl') { if (['kickstart', 'bootstrap', 'load', 'unload', 'bootout'].includes(argv[1] ?? '')) versionAction('deploy', argv); return; }
    if (program === 'vercel') { if (has(argv, '--prod', 'deploy')) versionAction('deploy', argv); return; }
    if (program === 'npm') { if (argv[1] === 'publish' || (argv[1] === 'run' && argv[2] === 'deploy')) versionAction('deploy', argv); else if (['install', 'i', 'ci', 'update', 'uninstall'].includes(argv[1] ?? '')) editAt([]); else if (argv[1] === 'run') unknown = true; return; }
    if (program === 'xcrun') { if (argv[1] === 'devicectl' && argv[2] === 'device' && argv[3] === 'install') versionAction('deploy', argv); return; }
    if (program === 'tc-p') { versionAction('deploy', argv); return; }
    if (program === 'x-use') { if (has(argv, 'post', 'tweet', 'reply')) acts.add('send'); return; }
    if (['mail-use', 'message-use', 'wechat-use'].includes(program)) { if (has(argv, 'send')) acts.add('send'); return; }
    if (program === 'lark-cli') { if (has(argv, '+messages-send', '+messages-reply', 'forward')) acts.add('send'); return; }
    if (program === 'chrome-use') {
      const [sub, ...rest] = plain(argv.slice(1));
      if (!sub || !BROWSER_ACTS.has(sub)) return;
      const words = rest.join(' ');
      if (PAY_TEXT.test(words)) acts.add('pay'); else if (SEND_TEXT.test(words)) acts.add('send'); else unknown = true;
      return;
    }
    if (program === 'rm' || program === 'trash' || program === 'rmdir' || program === 'unlink') {
      for (const path of plain(argv.slice(1))) {
        if (protectedPath(path, { ...env, cwd }, true)) { protectedWrite = true; editAt([path]); continue; }
        env.fileEdit?.([path], cwd);
        if (TEMP.test(path)) continue;
        if (path.startsWith('$') || path.startsWith('~')) { if (path.startsWith('~')) acts.add('delete'); else unknown = true; continue; }
        const full = isAbsolute(path) ? path : cwd ? resolve(cwd, path) : undefined;
        if (full === undefined) { unknown = true; continue; }
        if (TEMP.test(full)) continue;
        if (env.inRepo?.(full)) editAt([full]); else acts.add('delete');
      }
      return;
    }
    if ((program === 'sed' || program === 'perl') && argv.slice(1).some(arg => /^-[A-Za-z]*i/.test(arg) || arg === '--in-place')) { editAt(plain(argv.slice(1)).slice(-1)); return; }
    if (program === 'tee') { editAt(plain(argv.slice(1))); return; }
    if (['mv', 'cp', 'ln', 'install'].includes(program)) {
      const paths: string[] = [];
      let directory: string | undefined;
      for (let i = 1; i < argv.length; i++) {
        const arg = argv[i]!;
        if (arg === '-t' || arg === '--target-directory') directory = argv[++i];
        else if (arg.startsWith('--target-directory=')) directory = arg.slice('--target-directory='.length);
        else if (arg.startsWith('-t') && arg.length > 2) directory = arg.slice(2);
        else if (program === 'install' && ['-m', '-o', '-g', '-S'].includes(arg)) i++;
        else if (!arg.startsWith('-')) paths.push(arg);
      }
      const destination = directory ?? (paths.length > 1 ? paths.pop()! : '.');
      if (program === 'mv') protectedWrite ||= paths.some(path => protectedPath(path, { ...env, cwd }, true));
      // cp/mv/ln 允许目标是目录；同时检查目录内沿用源文件名的实际落点。
      protectedWrite ||= paths.some(path => protectedPath(`${destination}/${basename(path)}`, { ...env, cwd }));
      if (env.fileEdit) {
        let toDirectory = directory !== undefined;
        try { toDirectory ||= statSync(resolve(cwd ?? '.', destination)).isDirectory(); } catch { /* Destination may be missing. */ }
        env.fileEdit([...(toDirectory ? paths.map(path => `${destination}/${basename(path)}`) : []), ...(program === 'mv' ? paths : [])], cwd);
      }
      editAt([destination]);
      return;
    }
    if (program === 'truncate' || program === 'touch' || program === 'mkdir') { editAt(plain(argv.slice(1))); return; }
    if (program === 'dd') { editAt(argv.filter(arg => arg.startsWith('of=')).map(arg => arg.slice(3))); return; }
    if (program === 'curl' || program === 'wget') {
      const flags = program === 'curl' ? ['-o', '--output'] : ['-O', '--output-document'];
      for (let i = 1; i < argv.length; i++) {
        const arg = argv[i]!;
        if (flags.includes(arg)) editAt([argv[++i] ?? '']);
        else if (arg.startsWith(flags[0]!) && arg.length > 2) editAt([arg.slice(2)]);
        else if (arg.startsWith(flags[1]! + '=')) editAt([arg.slice(arg.indexOf('=') + 1)]);
      }
      return;
    }
    if (program === 'patch') { editAt([]); return; }
    if (['python', 'python3', 'node', 'ruby', 'perl', 'osascript', 'source', '.'].includes(program)) { unknown = true; return; }
    if (!['cat', 'head', 'tail', 'rg', 'grep', 'ls', 'pwd', 'echo', 'printf', 'true', 'false', 'test', '[', 'wc', 'find', 'stat', 'file', 'which', 'date', 'sleep', 'sort', 'uniq', 'diff', 'readlink', 'du', 'df'].includes(program)) unknown = true;
  };
  for (const argv of texts) visit(argv);
  for (const path of redirects) if (!/^\/dev\//.test(path)) editAt([path]);
  if (edits.length) acts.add('edit');
  const list = ACTS.filter(act => acts.has(act));
  return { acts: list.length ? list : ['other'], exempt: edits.length > 0 && edits.every(Boolean), unknown, ...(protectedWrite ? { protected: true } : {}),
    ...(edits.length > 0 && !fileEdit ? { versionOnly: true } : {}),
    ...(target ? { target } : {}), ...(seats.length ? { seats: [...new Set(seats)].slice(0, 8) } : {}) };
}

export function patchPaths(input: unknown): string[] {
  const patch = typeof input === 'string' ? input : object(input) ? String(input.patch ?? input.input ?? input.command ?? '') : '';
  return [...patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\r?$/gm)].map(match => match[1]!);
}

// 一次工具调用里有哪些动作。
export function classifyCall(tool: string, input: unknown, env: ClassifyEnv = {}): CallShadow {
  return classifyTool(tool, input, env);
}
const mergeMatch = { id: 'merge-submit', label: '合入主线' };
export function mergeGuardMatch(tool: string, input: unknown) {
  if (!SHELL_TOOLS.has(tool) || !object(input) || typeof input.command !== 'string') return;
  try {
    const argv = singleCommand(input.command);
    if (argv && isMergeSubmit(argv) && basename(simpleCommands(input.command)[0]?.[0] ?? '') === 'heya') return mergeMatch;
  } catch { /* The CLI asks the daemon when the guard cannot identify a direct call. */ }
}

function classifyTool(tool: string, input: unknown, env: ClassifyEnv): CallShadow {
  const i = object(input) ? input : {};
  if (tool === 'apply_patch') {
    const paths = patchPaths(input);
    return { acts: ['edit'], exempt: paths.length > 0 && paths.every(notePath), unknown: false,
      ...(paths.some(path => protectedPath(path, env)) ? { protected: true } : {}) };
  }
  if (EDIT_TOOLS.has(tool)) {
    const path = typeof i.file_path === 'string' ? i.file_path : typeof i.notebook_path === 'string' ? i.notebook_path : '';
    return { acts: ['edit'], exempt: path !== '' && notePath(path), unknown: false, ...(protectedPath(path, env) ? { protected: true } : {}) };
  }
  if (tool === 'Task' || tool === 'Agent') return { acts: ['dispatch'], exempt: false, unknown: false, target: 'subagent' };
  if (SHELL_TOOLS.has(tool)) {
    const command = typeof i.command === 'string' ? i.command : typeof i.cmd === 'string' ? i.cmd : undefined;
    return command === undefined ? { acts: ['other'], exempt: false, unknown: true } : classifyShell(command, env);
  }
  // 手机上点带字的按钮：字像付款、发送的记下来，别的点按认不出。
  if (tool === 'mcp__iphone-use__phone_tap_label') {
    const label = typeof i.label === 'string' ? i.label : '';
    if (PAY_TEXT.test(label)) return { acts: ['pay'], exempt: false, unknown: false };
    if (SEND_TEXT.test(label)) return { acts: ['send'], exempt: false, unknown: false };
    return { acts: ['other'], exempt: false, unknown: true };
  }
  return { acts: ['other'], exempt: false, unknown: false };
}

// 老板的原话里有没有点到这类动作。
const SAID: Partial<Record<Act, RegExp>> = {
  edit: /你(?:自己|直接|亲自)(?:来|去)?(?:改|做|写|弄|动手|修)|(?:自己|直接)(?:改|做|写|修)(?:吧|就行|就好|掉)?|不用派|别派|不要派/,
  delete: /删|清掉|清理|清空|移除|去掉|delete|remove/i,
  push: /推送|推上去|推一下|推到|\bpush/i,
  merge: /合入|合并|合进|合到|\bmerge/i,
  deploy: /上线|部署|发版|发布|重启|换新版|装上|安装|deploy|restart|release/i,
  send: /发给|发到|发出去|发帖|发推|发一条|发消息|发邮件|发个|回复他|回复她|回一下|\bsend\b|\bpost\b|\btweet\b/i,
  pay: /付款|支付|付钱|买|下单|充值|订阅|\bpay\b|\bbuy\b|purchase/i,
};
const AGREED = /^(?:按(?:你的?)?建议做|按建议|同意了?|可以|好的?|行|做吧|继续|去做吧?|嗯|ok|okay|yes|go)[。.!！，, ]*$/i;
// ownerTexts：这个会话里用户说过的话（新的在后）；latest：这一轮老板发的那几句。
export function ownerSaid(acts: readonly Act[], ownerTexts: readonly string[], latest: readonly string[]): Said {
  // 这一轮回的是同意，管整次调用；以前点到过别的动作不能把它盖掉（ 复审）。
  if (latest.some(text => AGREED.test(text.trim()))) return 'agreed';
  return ownerNamed(acts, ownerTexts).length ? 'named' : '';
}
// 老板点到了其中哪几类：说了「你自己改」只管改，不管同一次调用里的对外发。
export function ownerNamed(acts: readonly Act[], ownerTexts: readonly string[]): Act[] {
  return acts.filter(act => { const pattern = SAID[act]; return pattern !== undefined && ownerTexts.some(text => pattern.test(text)); });
}

export type VerdictInput = {
  who: Who; acts: readonly Act[]; exempt: boolean; said: Said;
  // 老板原话点到的那几类动作；回了同意、在卡上批了的管整次调用。
  named: readonly Act[];
  // 这一单之前派过评审（只读派单或派给评审座位）。
  reviewed: boolean;
};
// 按新规矩这一步会怎么判。老板已说的不拦；合入、上线、推送跟着评审走，用户说了也要有评审。
export function shadowVerdict(input: VerdictInput): Verdict {
  let worst: Verdict = 'ok';
  const raise = (verdict: Verdict) => { if (VERDICTS.indexOf(verdict) > VERDICTS.indexOf(worst)) worst = verdict; };
  const whole = input.said === 'agreed' || input.said === 'approved';
  for (const act of input.acts) {
    const said = whole || input.named.includes(act);
    if (act === 'edit') { if (input.who === 'lead' && !input.exempt && !said) raise('delegate'); }
    else if (act === 'merge' || act === 'deploy' || act === 'push') { if (!input.reviewed) raise('review'); }
    else if (act === 'send' || act === 'pay' || act === 'delete') { if (!said) raise('owner'); }
  }
  return worst;
}

// 钩子进程发给后台的那一小段：只有类别，没有命令和内容。读回来时不认识的都丢掉。
// note：给人看的一行。只取 AI 自己写的用途说明（Bash 的 description）或文件名，不取命令正文。
export type ShadowWire = { id: string; tool: string; acts: Act[]; note?: string; exempt?: true; versionOnly?: true; unknown?: true; protected?: true; sub?: true; target?: DispatchTarget; seats?: string[] };
export function shadowWire(call: Record<string, unknown>, env: ClassifyEnv = {}): ShadowWire {
  const tool = String(call.tool_name), found = classifyCall(tool, call.tool_input, { ...(typeof call.cwd === 'string' ? { cwd: call.cwd } : {}), ...env });
  const i = object(call.tool_input) ? call.tool_input : {};
  const words = SHELL_TOOLS.has(tool) ? i.description : EDIT_TOOLS.has(tool) && typeof (i.file_path ?? i.notebook_path) === 'string' ? basename(String(i.file_path ?? i.notebook_path)) : '';
  const note = noteLine(words);
  return { id: typeof call.tool_use_id === 'string' ? call.tool_use_id.slice(0, 120) : '', tool: tool.slice(0, 80), acts: found.acts, ...(note ? { note } : {}),
    ...(found.exempt ? { exempt: true } : {}), ...(found.unknown ? { unknown: true } : {}), ...(found.protected ? { protected: true } : {}), ...(call.agent_id !== undefined ? { sub: true } : {}),
    ...(found.versionOnly ? { versionOnly: true } : {}),
    ...(found.target ? { target: found.target } : {}), ...(found.seats ? { seats: found.seats } : {}) };
}
export const noteLine = (words: unknown): string => typeof words === 'string' ? Array.from(redact(words).replace(/\s+/g, ' ').trim()).slice(0, 120).join('') : '';
export function parseShadowWire(value: unknown): ShadowWire | undefined {
  if (!object(value) || typeof value.id !== 'string' || typeof value.tool !== 'string' || !Array.isArray(value.acts)) return;
  const acts = ACTS.filter(act => (value.acts as unknown[]).includes(act));
  if (!acts.length) return;
  const target = value.target === 'executor' || value.target === 'reviewer' || value.target === 'subagent' ? value.target : undefined;
  const seats = Array.isArray(value.seats) ? value.seats.filter((seat): seat is string => typeof seat === 'string' && SEAT_NAME.test(seat)).slice(0, 8) : [];
  const note = noteLine(value.note);
  return { id: value.id.slice(0, 120), tool: value.tool.slice(0, 80), acts, ...(note ? { note } : {}), ...(value.exempt === true ? { exempt: true } : {}), ...(value.unknown === true ? { unknown: true } : {}),
    ...(value.versionOnly === true ? { versionOnly: true } : {}),
    ...(value.sub === true ? { sub: true } : {}), ...(target ? { target } : {}), ...(seats.length ? { seats } : {}) };
}
