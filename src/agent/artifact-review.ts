import { isMergeSubmit, parseMerge } from '../merge/identity.ts';
import { resolveMergeSource } from '../merge/local.ts';
import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { redact } from '../security/redact.ts';
import type { AgentSession, Store } from '../store/index.ts';
import { passingArtifactRun } from '../store/task-order-runs.ts';
import { artifactGitArgs, artifactGitEnv, commitId } from '../team/artifact-version.ts';
import { classifyCall, type ClassifyEnv } from './shadow-act.ts';
import type { HookResponse } from './hook-socket.ts';

export const ARTIFACT_REVIEW_MS = 1500;
export const withArtifactReview = (response: HookResponse, artifactContext?: string): HookResponse =>
  artifactContext ? { ...response, artifactContext } : response;
const literal = (value: string) => !!value && !/[$`~*?[\p{Cc}]/u.test(value);
const mergeValues = new Set(['-m', '--message', '-F', '--file', '-s', '--strategy', '-X', '--strategy-option', '--cleanup', '--into-name', '--empty']);
const mergeFlags = /^(?:--(?:no-)?(?:ff|ff-only|squash|commit|edit|log|stat|summary|progress|rerere-autoupdate|verify|verify-signatures|gpg-sign|signoff|allow-unrelated-histories|autostash|overwrite-ignore|quiet|verbose|keep-redundant-commits|allow-empty|allow-empty-message)|-[qvnehxS])$/;

function positional(args: readonly string[], flags: RegExp, valued: Set<string>): string[] | undefined {
  const refs: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--') { refs.push(...args.slice(index + 1)); break; }
    if (flags.test(arg)) continue;
    if (valued.has(arg)) { if (args[++index] === undefined) return; continue; }
    if (arg.startsWith('-')) {
      if (arg.startsWith('--') && arg.includes('=') && (valued.has(arg.split('=')[0]!) || flags.test(arg.split('=')[0]!))) continue;
      if (/^-(?:m|F|s|X|S).+/.test(arg)) continue;
      return;
    }
    refs.push(arg);
  }
  return refs.every(literal) ? refs : undefined;
}

function gitDirectory(cwd: string, prefix: string[]): string | undefined {
  let dir = cwd;
  for (let index = 0; index < prefix.length; index++) {
    if (prefix[index] !== '-C') return;
    const path = prefix[++index];
    if (path === undefined) return;
    if (path === '') continue;
    if (!literal(path)) return;
    dir = resolve(dir, path);
  }
  return dir;
}

type Target = { cwd: string; ref: string } | { cwd: string; pr: string[] } | { cwd: string; merge: string | undefined };
function targets(call: Record<string, unknown>, fallback: string): Target[] {
  const input = call.tool_input as Record<string, unknown> | undefined;
  const baseCwd = typeof call.cwd === 'string' ? call.cwd : fallback;
  const cwd = typeof input?.workdir === 'string' && literal(input.workdir) ? resolve(baseCwd, input.workdir) : baseCwd;
  if (!isAbsolute(cwd) || typeof call.tool_name !== 'string' || call.agent_id !== undefined) return [];
  const found: Target[] = [];
  const versionAction: NonNullable<ClassifyEnv['versionAction']> = (act, argv, actionCwd, git) => {
    const base = git ? gitDirectory(actionCwd ?? cwd, git.prefix) : actionCwd ?? cwd;
    if (!base || !isAbsolute(base)) return;
    if (act !== 'merge') { found.push({ cwd: base, ref: 'HEAD' }); return; }
    if (git) {
      const refs = positional(git.args, mergeFlags, mergeValues);
      if (!refs) return;
      const sources = !refs.length && git.sub === 'merge' ? ['@{upstream}'] : refs;
      for (const ref of sources.slice(0, 5)) found.push({ cwd: base, ref });
      return;
    }
    if (isMergeSubmit(argv)) {
      try { found.push({ cwd: base, merge: parseMerge(argv.slice(2)).input }); } catch { /* Invalid CLI arguments. */ }
      return;
    }
    const words = argv.slice(1), group = words.findIndex((word, index) => word === 'pr' && words[index + 1] === 'merge');
    if (group < 0) return;
    const prArgs = [...words.slice(0, group), ...words.slice(group + 2)];
    const values = new Set(['-R', '--repo', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit']);
    const refs = positional(prArgs, /^(?:-[dmsr]|--(?:admin|auto|disable-auto|delete-branch|merge|rebase|squash))$/, values);
    if (!refs || refs.length > 1) return;
    let repo: string | undefined;
    for (let index = 0; index < prArgs.length; index++) {
      const word = prArgs[index]!;
      if (word === '--') break;
      if (word === '-R' || word === '--repo') repo = prArgs[++index];
      else if (word.startsWith('--repo=')) repo = word.slice(7);
      else if (values.has(word)) index++;
    }
    if (repo !== undefined && (!literal(repo) || !/^[\w.-]+(?:\/[\w.-]+){1,2}$/.test(repo))) return;
    found.push({ cwd: base, pr: [...(repo ? ['--repo', repo] : []), ...(refs[0] ? ['--', refs[0]] : [])] });
  };
  classifyCall(call.tool_name, input, { cwd, versionAction });
  return found.slice(0, 5);
}

function runner(deadline: number, signal: AbortSignal) {
  return (cwd: string, program: 'git' | 'gh', args: string[], input?: Buffer) => new Promise<Buffer | undefined>(done => {
    const timeout = deadline - Date.now();
    if (timeout <= 0 || signal.aborted) return done(undefined);
    let inputFailed = false;
    const child = execFile(program, program === 'git' ? [...artifactGitArgs, ...args] : args, {
      cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, signal, encoding: 'buffer',
      env: { ...artifactGitEnv(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' },
    }, (error, stdout) => done(error || inputFailed ? undefined : stdout));
    if (input) {
      child.stdin!.on('error', () => { inputFailed = true; });
      child.stdin!.end(input);
    }
  });
}

export async function artifactReviewContext(store: Store, session: AgentSession, call: Record<string, unknown>, signal: AbortSignal, pinned?: { cwd: string; ref: string }): Promise<string | undefined> {
  try {
    if (!/^task:[1-9]\d*$/.test(session.logical) || call.agent_id !== undefined || signal.aborted) return;
    const candidates = pinned ? [pinned] : targets(call, session.cwd);
    if (!candidates.length) return;
    const task = store.agentTask(Number(session.logical.slice(5)));
    if (!task || task.machine) return;
    const reviewed = passingArtifactRun(store.db, task.id)?.artifactVersion;
    if (!reviewed || !commitId.test(reviewed)) return;
    const run = runner(Date.now() + ARTIFACT_REVIEW_MS, signal);
    const notes = await Promise.all(candidates.map(async target => {
      if ('merge' in target) {
        const source = await resolveMergeSource(target.cwd, target.merge, AbortSignal.any([signal, AbortSignal.timeout(ARTIFACT_REVIEW_MS)]));
        target = { cwd: source.source, ref: source.head };
      }
      const git = (args: string[], input?: Buffer) => run(target.cwd, 'git', args, input);
      const commit = async (ref: string) => {
        const value = (await git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]))?.toString().trim();
        return value && commitId.test(value) ? value : undefined;
      };
      const current = 'ref' in target ? await commit(target.ref) :
        (await run(target.cwd, 'gh', ['pr', 'view', '--json', 'headRefOid', '--jq', '.headRefOid', ...target.pr]))?.toString().trim();
      if (!current || !commitId.test(current) || current === reviewed || ('ref' in target && await commit(reviewed) !== reviewed)) return;
      const range = `${reviewed}..${current}`;
      const [count, log, same] = await Promise.all([
        git(['rev-list', '--count', range]), git(['log', '--oneline', '--no-decorate', '--no-notes', '--abbrev=12', '-n', '5', range]),
        sameMainPatch(git, reviewed, current),
      ]);
      if (same) return;
      const number = count?.toString().trim();
      const titles = log?.toString().trimEnd().split('\n').filter(Boolean).map(line => redact(line).replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 240));
      return `评审过的不是这一版：评审 ${reviewed.slice(0, 12)}，现在 ${current.slice(0, 12)}。${number && /^\d+$/.test(number) ? `多出 ${number} 个提交` : '多出的提交数未核实'}。${titles?.length ? `\n提交标题（供核对）：\n${titles.map(line => `- ${line}`).join('\n')}` : ''}`;
    }));
    return [...new Set(notes.filter(Boolean))].join('\n\n') || undefined;
  } catch { return; }
}

async function sameMainPatch(git: (args: string[], input?: Buffer) => Promise<Buffer | undefined>, before: string, after: string): Promise<boolean> {
  const main = (await git(['rev-parse', '--verify', 'refs/heads/main^{commit}']) ?? await git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']))?.toString().trim();
  if (!main || !commitId.test(main)) return false;
  const base = async (ref: string) => (await git(['merge-base', main, ref]))?.toString().trim();
  const [left, right] = await Promise.all([base(before), base(after)]);
  if (!left || !right || !commitId.test(left) || !commitId.test(right)) return false;
  const patchId = async (from: string, to: string) => {
    const diff = await git(['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--full-index', from, to, '--']);
    if (!diff?.length) return;
    return (await git(['patch-id', '--stable'], diff))?.toString().split(/\s+/, 1)[0];
  };
  const [first, second] = await Promise.all([patchId(left, before), patchId(right, after)]);
  return first !== undefined && commitId.test(first) && first === second;
}
