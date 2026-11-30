import { attachmentText, MASK_TEXT_LIMIT } from '../security/attachment-text.ts';
import { callName } from './personal.ts';
import { createHash } from 'node:crypto';
import { say } from '../l10n/index.ts';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, writeSync, ftruncateSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { findingsText, scanText, type Finding, type ScanOptions } from '../security/scan.ts';
import { aiwCalls, flowCalls, remoteDispatchCalls, remoteDispatchSeat, simpleCommands } from './guard.ts';
import { repoSpec } from './tasks.ts';
import { AIW_VALUES, aiwSeat, classifyAiw } from './aiw-command.ts';
import { prepareOutbound } from '../security/outbound.ts';
export type DispatchPrivacy = ScanOptions & { maskSecrets?: boolean; allowBinary?: boolean; orderBound?: boolean };
// A dispatch to a seat that may not take private content (`private: false`) is
// read before it goes (docs/design.md「派单前检查」): its prompt file and its
// --attach files. A secret refuses it; personal data or the owner's words send
// it to the owner's approval. What cannot be read or checked is refused.
export type DispatchScan =
  | { action: 'none' }
  | { action: 'pass' | 'approve'; seats: string[]; files: number; findings: Finding[]; digest: string; unscanned?: string[] }
  | { action: 'deny'; result: 'dispatch-shape' | 'dispatch-unreadable' | 'dispatch-secret' | 'dispatch-error'; reason: string; seats: string[]; files: number; findings: Finding[]; unscanned?: string[] };

export const FILE_LIMIT = 1024 * 1024;
// aiw options that take the next word as their value.
const WITH_VALUE = new Set([...AIW_VALUES, '--prior', '--schema']);
// Words the shell would still expand, or that name no file of its own.
const notAFile = (path: string) => path === '-' || /^\/(?:dev|proc)\//.test(path) || /[$`*?[\]{}~<>|\0-\x1f]/.test(path);

export const shapeDenied = (seat: string) => `派给免费座位 ${seat} 的单要单独写成一条命令：aiw ${seat} <目录> <超时秒> <说明文件>。`
  + '说明先用 Write 写成文件再派，不要用 heredoc、管道、stdin 或变量传说明，前面也不要接 cd 等别的命令或 env、nice 等包装，整条命令里不要有 $(…)、<(…)、反引号和反斜杠（后面接 | tail 可以）；只读 --ro 或 --text 派单可在最前面加固定的 AIW_NO_FORWARD=1，其他变量不允许；这条没有执行。';
export const unreadable = (seat: string) => `heya 读不了派给 ${seat} 的说明文件或附件，没法先检查里面有没有私人内容，这一单没有派出。`
  + `检查说明和附件是否存在、可读且为 UTF-8 文本，heya 普通文本检查上限为 1 MiB；aiw 附件须在派单目录内且合计不超过 200,000 字节。上次输出附件请用 heya task pick --order <单号> --dir <派单工作目录> 重新导出，按新输出修正附件路径再派，仍会完整检查隐私和准入。`;
export const secretDenied = (seat: string, findings: readonly Finding[]) => `派给免费座位 ${seat} 的说明里有密钥，这一单没有派出：${findingsText(findings)}。`
  + `删掉这些值再派（任务真要用到时写明找${callName()}要），不要换写法或换座位去发同样的内容。`;
export const specMissing = (spec: string) => `派单的工作目录所在仓库有规格文件 \`${spec}\`，说明里写上这个路径（让座位动手前先读，改了架构或约定同步更新）再派；这条没有执行。`;
export const personalLabel = (seats: readonly string[], findings: readonly Finding[]) => say().approvalPersonalLabel(seats.join('、'), findingsText(findings));
export const remoteShapeDenied = (seat: string) => `派到另一台 Mac 的单（座位 ${seat}）要单独写成一条命令：heya computer dispatch <机器> ${seat} <项目> <说明文件>。`
  + '说明先用 Write 写成文件再派，不要用 heredoc、管道、stdin 或变量传说明，前面也不要接别的命令或 env、nice 等包装，整条命令里不要有 $(…)、<(…)、反引号和反斜杠（后面接 | tail 可以）；这条没有执行。';

// The dispatch is the command's first simple command written as is: no wrapper
// (`env -C` would change the directory its files are read in, `VAR=` its environment),
// no command or process substitution, whose commands come first in simpleCommands,
// no backslash (simpleCommands drops one inside double quotes where bash keeps it),
// and a program path the shell does not expand.
function writtenAsIs(command: string, argv: readonly string[]): boolean {
  if (/[`\\]|[$<>]\(/.test(command)) return false;
  const first = simpleCommands(command)[0];
  return !!first && !/[$*?[\]{}]/.test(first[0]) && basename(first[0]) === argv[0] && JSON.stringify(first.slice(1)) === JSON.stringify(argv.slice(1));
}

// Only this literal routing switch is safe: it changes neither files nor cwd.
// Parse option values before recognizing read-only flags (an attachment named
// --ro is not a flag). Remote calls and flows keep the strict original rule.
export function localWrittenAsIs(command: string, argv: readonly string[]): boolean {
  if (writtenAsIs(command, argv)) return true;
  if (!/^[ \t]*AIW_NO_FORWARD=1[ \t]+/.test(command)) return false;
  let readOnly = false;
  for (let i = 1; i < argv.length; i++) {
    if (WITH_VALUE.has(argv[i])) { i++; continue; }
    if (argv[i] === '--ro' || argv[i] === '--text') readOnly = true;
  }
  return readOnly && writtenAsIs(command.replace(/^[ \t]*AIW_NO_FORWARD=1[ \t]+/, ''), argv);
}

// A file as aiw reads it: through its links, regular UTF-8 within the selected limit.
function readText(path: string, limit = FILE_LIMIT): string {
  const fd = openSync(realpathSync(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('not a small file');
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) { const count = readSync(fd, buffer, read, buffer.length - read, read); if (!count) break; read += count; }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, read));
  } finally { closeSync(fd); }
}

// The hook cannot replace shell argv. Rewrite only the exact checked files;
// a changed/unwritable file fails closed, never falls back to sending the raw text.
function maskFiles(paths: string[], seats: string[], options: DispatchPrivacy): string[] {
  const limit = options.maskSecrets ? MASK_TEXT_LIMIT : FILE_LIMIT;
  const numbers = new Map<string, number>(), texts = paths.map(path => readText(path, limit));
  // A later attachment may identify an opaque value already present in the brief.
  if (options.maskSecrets) prepareOutbound(texts.join('\n'), { source: seats.join(',') }, { ...options, enabled: true }, numbers);
  const masked = texts.map(text => prepareOutbound(text, { source: seats.join(',') }, { ...options, enabled: !!options.maskSecrets }, numbers).text);
  const rewritten = new Set<string>();
  for (let i = 0; i < paths.length; i++) if (masked[i] !== texts[i]) {
    const path = realpathSync(paths[i]!);
    if (rewritten.has(path)) { if (readText(path, limit) !== masked[i]) throw new Error('changed'); continue; }
    const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > limit) throw new Error('changed');
      const buffer = Buffer.alloc(stat.size);
      const count = readSync(fd, buffer, 0, buffer.length, 0);
      if (count !== buffer.length || buffer.toString('utf8') !== texts[i]) throw new Error('changed');
      const bytes = Buffer.from(masked[i]!); let written = 0;
      while (written < bytes.length) { const count = writeSync(fd, bytes, written, bytes.length - written, written); if (!count) throw new Error('write failed'); written += count; }
      ftruncateSync(fd, bytes.length);
      rewritten.add(path);
    } finally { closeSync(fd); }
  }
  return masked;
}

// An aiw call's working directory, prompt file and --attach files; undefined when an option lacks its value.
function dispatchFiles(argv: readonly string[]): { workdir?: string; prompt?: string; attach: string[] } | undefined {
  const parsed = classifyAiw(argv);
  if (parsed?.kind !== 'dispatch') return;
  const [, workdir, , prompt] = parsed.positional;
  return { workdir, prompt, attach: parsed.attach };
}

export function dispatchPrivacyPaths(command: string, cwd: string, flow?: FlowRead): string[] {
  const paths = [cwd, ...(flow && 'paths' in flow ? flow.paths ?? [] : [])];
  for (const call of aiwCalls(command)?.calls ?? []) {
    const files = dispatchFiles(call.argv); if (!files) continue;
    const root = resolve(cwd, files.workdir ?? '.'); paths.push(root);
    if (files.prompt) paths.push(resolve(cwd, files.prompt));
    paths.push(...files.attach.map(path => resolve(root, path)));
  }
  for (const call of remoteDispatchCalls(command)?.calls ?? []) {
    const { prompt } = remoteCall(call.argv); if (prompt) paths.push(resolve(cwd, prompt));
  }
  return paths;
}

// The spec of the repository a dispatch works in (docs/spec.md, as for tasks) when
// its prompt file names neither its absolute path nor its path from the working
// directory. Any seat. Only a prompt file read as scanDispatch reads it counts;
// a dispatch whose prompt cannot be read here is never held back by this.
export function dispatchSpec(command: string, cwd: unknown): string | undefined {
  const call = aiwCalls(command)?.calls.find(call => call.top === 0);
  const files = call && dispatchFiles(call.argv);
  const base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined;
  if (!files?.workdir || !files.prompt || notAFile(files.workdir) || notAFile(files.prompt)) return;
  if ((!isAbsolute(files.workdir) || !isAbsolute(files.prompt)) && !base) return;
  try {
    // As the dispatch writes it; its real path counts too.
    const workdir = resolve(base ?? '/', files.workdir), spec = repoSpec(workdir);
    if (!spec) return;
    const text = readText(resolve(base ?? '/', files.prompt)), near = relative(workdir, spec);
    return [spec, realpathSync(spec)].some(path => text.includes(path)) || !near.startsWith('..') && text.includes(near) ? undefined : spec;
  } catch { return; }
}

// Working directories (real paths) of the calls that may change files there: a
// seat that writes code, without --ro, --text or --worktree. Unresolvable ones are left out.
export function dispatchWorkdirs(command: string, cwd: unknown, writes: (seat: string) => boolean): string[] {
  const base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined;
  const dirs: string[] = [];
  for (const call of aiwCalls(command)?.calls ?? []) {
    const parsed = classifyAiw(call.argv);
    if (parsed?.kind !== 'dispatch' || !writes(parsed.seat) || ['--ro', '--text', '--worktree'].some(flag => parsed.flags.has(flag))) continue;
    const workdir = dispatchFiles(call.argv)?.workdir;
    if (!workdir || notAFile(workdir) || !isAbsolute(workdir) && !base) continue;
    try { dirs.push(realpathSync(resolve(base ?? '/', workdir))); } catch { /* aiw refuses it too. */ }
  }
  return dirs;
}

// Resolve literal cd prefixes without imposing the free-seat shell grammar on private seats.
function dispatchBase(command: string, cwd: unknown, top: number): string | undefined {
  let base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined;
  for (const before of simpleCommands(command).slice(0, top)) if (basename(before[0] ?? '') === 'cd') {
    const dir = before.length === 2 ? before[1] : undefined;
    base = dir && !notAFile(dir) && (isAbsolute(dir) || base) ? resolve(base ?? '/', dir) : undefined;
  }
  return base;
}

// A `heya computer dispatch <computer> <seat> <project> <promptfile>` call's seat and
// prompt file (its only local file); --dry-run and other options skipped.
function remoteCall(argv: readonly string[]): { seat?: string; prompt?: string } {
  const positional: string[] = [];
  for (const arg of argv.slice(3)) if (arg !== '--dry-run' && !arg.startsWith('--')) positional.push(arg);
  const [, seat, , prompt] = positional; // [computer, seat, project, promptfile]
  return { seat, prompt };
}

// A cross-machine dispatch's prompt file is read on this Mac before it goes out,
// exactly as aiw's is: a secret refuses it, personal data asks the owner. There is
// no local workdir or --attach, and it may not share a command with an aiw dispatch.
function scanRemote(remote: NonNullable<ReturnType<typeof remoteDispatchCalls>>, command: string, cwd: unknown, isPrivate: (seat: string) => boolean, options: DispatchPrivacy): DispatchScan {
  const open = remote.calls.filter(call => options.maskSecrets || !isPrivate(remoteDispatchSeat(call.argv) ?? '?'));
  if (!open.length) return { action: 'none' };
  const seats = [...new Set(open.map(call => remoteDispatchSeat(call.argv) ?? '?'))], seat = seats[0] ?? '?';
  const denied = (result: 'dispatch-shape' | 'dispatch-unreadable', reason: string): DispatchScan => ({ action: 'deny', result, reason, seats, files: 0, findings: [] });
  const strict = open.some(call => !isPrivate(remoteDispatchSeat(call.argv) ?? '?'));
  if (strict && (remote.calls.length !== 1 || open[0].top !== 0 || aiwCalls(command)?.calls.length || !writtenAsIs(command, open[0].argv))) return denied('dispatch-shape', remoteShapeDenied(seat));
  const paths: string[] = [], unscanned: string[] = [];
  for (const call of open) {
    const { prompt } = remoteCall(call.argv), base = dispatchBase(command, cwd, call.top);
    if (prompt === undefined || notAFile(prompt) || !isAbsolute(prompt) && !base) {
      if (strict) return denied('dispatch-shape', remoteShapeDenied(seat));
      unscanned.push('派单说明（路径未解析）'); continue;
    }
    const path = resolve(base ?? '/', prompt);
    if (options.maskSecrets && attachmentText(path) === null) unscanned.push(basename(path));
    else paths.push(path);
  }
  try {
    const result = verdict(maskFiles(paths, seats, options), seats, options, strict);
    return { ...result, unscanned, files: paths.length + unscanned.length };
  } catch { return denied('dispatch-unreadable', unreadable(seat)); }

}

export const flowShapeDenied = '流水线要单独写成一条命令：aiw flow run <流程文件> [--resume <流水目录>]。'
  + '流程文件先用 Write 写好，不要用 heredoc、管道、stdin 或变量；前面不要接 cd 等别的命令，也不要和别的派单写在一起（后面接 | tail 可以）；这条没有执行。';
export const flowUnreadable = 'heya 读不了这条流水线的流程文件或它引用的 schema 文件，判断不了它派给哪些座位，这一单没有派出。'
  + '流程文件和 schema 要是已经写好的 UTF-8 文本文件，每个不超过 1 MiB。';
export const flowInvalid = '流程文件不是合法的流水线 JSON（要是对象，steps 是非空列表，每一步是对象，seats 写成座位名列表、seat 写成座位名），'
  + 'heya 判断不了它派给哪些座位，这一单没有派出。';
// An `aiw flow run` call's seats (every steps[].seats and steps[].seat, roles included,
// whatever the kind) and the texts its seats get: the flow file and its schema files.
export type FlowRead = { seats: string[]; texts: string[]; paths?: string[]; fallbackSeats?: string[]; invocations?: { seat: string; text: boolean; fallback: boolean }[] } | { reason: string };

// The flow file of `aiw flow run <file> [--resume <dir>]`, parsed as flow.py's cmd_run does.
function flowFile(argv: readonly string[]): string | undefined {
  if (argv[2] !== 'run') return;
  let args = argv.slice(3);
  const at = args.indexOf('--resume');
  if (at >= 0) { if (at + 1 >= args.length) return; args = [...args.slice(0, at), ...args.slice(at + 2)]; }
  return args.length === 1 && !args[0].startsWith('-') ? args[0] : undefined;
}

// Undefined when the command runs no flow. The flow must be the call's only dispatch
// and its first simple command, as for a free seat: nothing before it can change the file.
// `--resume` reruns with the flow file named now, so that file is the one read.
export function readFlow(command: string, cwd: unknown): FlowRead | undefined {
  try {
    const flows = flowCalls(command);
    if (flows && !flows.calls.length) return;
    if (!flows || flows.calls.length !== 1 || flows.calls[0].top !== 0 || aiwCalls(command)?.calls.length || remoteDispatchCalls(command)?.calls.length) return { reason: flowShapeDenied };
    if (!writtenAsIs(command, flows.calls[0].argv)) return { reason: flowShapeDenied };
    const file = flowFile(flows.calls[0].argv), base = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : undefined;
    if (file === undefined || notAFile(file) || !isAbsolute(file) && !base) return { reason: flowShapeDenied };
    let path: string, text: string;
    try { path = realpathSync(resolve(base ?? '/', file)); text = readText(path); } catch { return { reason: flowUnreadable }; }
    let spec: unknown;
    try { spec = JSON.parse(text); } catch { return { reason: flowInvalid }; }
    const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!object(spec) || !Array.isArray(spec.steps) || !spec.steps.length) return { reason: flowInvalid };
    const seats: string[] = [], fallbackSeats: string[] = [], texts = [text], paths = [path];
    const invocations: { seat: string; text: boolean; fallback: boolean }[] = [];
    for (const step of spec.steps as unknown[]) {
      if (!object(step)) return { reason: flowInvalid };
      const listed = step.seats === undefined ? [] : step.seats, one = step.seat === undefined || step.seat === null ? [] : [step.seat];
      if (!Array.isArray(listed) || ![...listed, ...one].every(seat => typeof seat === 'string' && seat)) return { reason: flowInvalid };
      const named = [...listed, ...one] as string[];
      seats.push(...named);
      invocations.push(...named.map(seat => ({ seat, text: step.text === true, fallback: step.fallback === true })));
      if (step.fallback === true) fallbackSeats.push(...named);
      // As flow.py: a string schema is a file next to the flow file, sent with the seat's prompt.
      if (named.length && typeof step.schema === 'string') {
        try { const schema = resolve(dirname(path), step.schema); texts.push(readText(schema)); paths.push(schema); } catch { return { reason: flowUnreadable }; }
      }
    }
    return { seats: [...new Set(seats)], texts, paths, invocations, ...(fallbackSeats.length ? { fallbackSeats: [...new Set(fallbackSeats)] } : {}) };
  } catch { return { reason: flowUnreadable }; }
}

// `cwd` is the hook input's: where a relative prompt file is, as aiw reads it.
// `flow` is readFlow's for a flow call: its files are read for its free seats.
export function scanDispatch(command: string, cwd: unknown, isPrivate: (seat: string) => boolean, options: DispatchPrivacy, flow?: FlowRead): DispatchScan {
  if (flow) {
    if ('reason' in flow) return { action: 'deny', result: 'dispatch-unreadable', reason: flow.reason, seats: [], files: 0, findings: [] };
    const open = flow.seats.filter(seat => !isPrivate(seat));
    if (options.maskSecrets) {
      try { if (!flow.paths?.length) throw new Error('missing'); const texts = maskFiles(flow.paths, flow.seats, options); return verdict(texts, flow.seats, options, !!open.length); }
      catch { return { action: 'deny', result: 'dispatch-unreadable', reason: flowUnreadable, seats: flow.seats, files: 0, findings: [] }; }
    }
    return open.length ? verdict(flow.texts, open, options) : { action: 'none' };
  }
  const remote = remoteDispatchCalls(command);
  if (remote?.calls.length) return scanRemote(remote, command, cwd, isPrivate, options);
  const parsed = aiwCalls(command);
  const open = parsed?.calls.filter(call => options.orderBound || options.maskSecrets || !isPrivate(aiwSeat(call.argv))) ?? [];
  if (parsed && !open.length) return { action: 'none' };
  const seats = [...new Set(open.map(call => aiwSeat(call.argv)))], seat = seats[0] ?? '?';
  const denied = (result: 'dispatch-shape' | 'dispatch-unreadable', reason: string): DispatchScan => ({ action: 'deny', result, reason, seats, files: 0, findings: [] });
  const strict = options.orderBound || open.some(call => !isPrivate(aiwSeat(call.argv)));
  if (!parsed || strict && (parsed.calls.length !== 1 || open[0].top !== 0 || !localWrittenAsIs(command, open[0].argv))) return denied('dispatch-shape', shapeDenied(seat));
  let texts: string[] = []; const paths: string[] = [], unscanned: string[] = [], binaryDigests: string[] = [];
  const add = (path: string) => {
    if ((options.maskSecrets || options.allowBinary) && attachmentText(path, options.maskSecrets ? MASK_TEXT_LIMIT : FILE_LIMIT) === null) {
      unscanned.push(basename(path));
      // Unknown/large files are not read again merely to compute an approval hash.
      try {
        const stat = statSync(path);
        binaryDigests.push(stat.isFile() && stat.size <= FILE_LIMIT ? createHash('sha256').update(readFileSync(path)).digest('hex')
          : JSON.stringify([path, stat.size, stat.mtimeMs, stat.ctimeMs]));
      } catch { binaryDigests.push(`${path}:unreadable`); }
    } else paths.push(path);
  };
  for (const call of open) {
    const files = dispatchFiles(call.argv), base = dispatchBase(command, cwd, call.top);
    const { workdir, prompt, attach } = files ?? { attach: [] };
    if (!files || prompt === undefined || notAFile(prompt) || !isAbsolute(prompt) && !base
      || attach.length && (workdir === undefined || notAFile(workdir) || !isAbsolute(workdir) && !base || attach.some(notAFile))) {
      if (strict) return denied('dispatch-shape', shapeDenied(seat));
      unscanned.push('派单说明（路径未解析）'); continue;
    }
    try {
      add(resolve(base ?? '/', prompt));
      if (attach.length) {
        const root = resolve(base ?? '/', workdir!);
        for (const file of attach) {
          let path = resolve(root, file);
          try {
            const realRoot = realpathSync(root); path = realpathSync(path);
            if (strict && path !== realRoot && !path.startsWith(`${realRoot}/`)) return denied('dispatch-unreadable', unreadable(seat));
          } catch { if (!options.maskSecrets) throw new Error('unreadable'); }
          add(path);
        }
      }
    } catch { return denied('dispatch-unreadable', unreadable(seat)); }
  }
  try { texts = maskFiles(paths, seats, options); }
  catch { return denied('dispatch-unreadable', unreadable(seat)); }

  const result = verdict(texts, seats, options, seats.some(name => !isPrivate(name)));
  if (result.action === 'deny' && unscanned.length) return { ...result, unscanned, files: paths.length + unscanned.length };
  if ((result.action === 'pass' || result.action === 'approve') && unscanned.length) return { ...result,
    files: paths.length + unscanned.length, unscanned,
    digest: createHash('sha256').update(JSON.stringify([result.digest, unscanned, binaryDigests])).digest('hex') };
  return result;
}

// Texts read for these seats: a secret refuses them, personal data asks the owner.
function verdict(texts: readonly string[], seats: string[], options: ScanOptions, personal = true): Exclude<DispatchScan, { action: 'none' }> {
  const seat = seats[0] ?? '?';
  const digest = createHash('sha256');
  for (const text of texts) digest.update(text).update('\0');
  const findings = mergeFindings(texts.map(text => scanText(text, options))).filter(f => personal || f.category === 'secret');
  const secrets = findings.filter(f => f.category === 'secret');
  if (secrets.length) return { action: 'deny', result: 'dispatch-secret', reason: secretDenied(seat, secrets), seats, files: texts.length, findings };
  return { action: findings.length ? 'approve' : 'pass', seats, files: texts.length, findings, digest: digest.digest('hex') };
}

// The same value in two files is one finding, counted twice: values themselves are not
// kept, so findings merge by kind and hint.
function mergeFindings(lists: Finding[][]): Finding[] {
  const out = new Map<string, Finding>();
  for (const f of lists.flat()) {
    const key = `${f.kind}\0${f.head}\0${f.length}`, seen = out.get(key);
    if (seen) seen.count += f.count; else out.set(key, { ...f });
  }
  return [...out.values()];
}
