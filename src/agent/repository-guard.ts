import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import { githubApiPath, githubMergeCommand } from './github-write-guard.ts';

type Read = (program: string, args: string[], cwd: string, body?: string) => Promise<string>;
const exec = promisify(execFile);
const read: Read = async (program, args, cwd, body) => {
  const pending = exec(program, args, {
    cwd, timeout: 950, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (body !== undefined) {
    pending.child.stdin?.on('error', () => { /* The child exit reports request failure. */ });
    pending.child.stdin?.end(body);
  }
  return (await pending).stdout.trim();
};

const slug = /^[\w.-]+\/[\w.-]+$/;
function githubRepo(url: string): string | undefined {
  const match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/i.exec(url);
  return match?.[1]?.replace(/\.git$/, '');
}

export function repositoryApproval(readCommand: Read = read, now = Date.now, options: { branchOnly?: boolean } = {}) {
  const cache = new Map<string, { until: number; allowed: Promise<boolean> }>();
  async function verify(repo: string, cwd: string, githubLogin?: string): Promise<boolean> {
    const key = repo.toLowerCase();
    const cacheKey = JSON.stringify([key, githubLogin?.toLowerCase()]);
    const existing = cache.get(cacheKey);
    if (existing && existing.until > now()) return existing.allowed;
    const allowed = Promise.all([
      readCommand('gh', ['api', '--hostname', 'github.com', 'user'], cwd),
      readCommand('gh', ['api', '--hostname', 'github.com', `repos/${repo}`], cwd),
    ]).then(([user, metadata]) => {
      const { login } = JSON.parse(user), result = JSON.parse(metadata);
      return typeof login === 'string' && login.length > 0 && (githubLogin === undefined || login.toLowerCase() === githubLogin.toLowerCase()) && result.private === true && result.fork === false &&
        result.owner?.type === 'User' && typeof result.owner.login === 'string' && result.owner.login.toLowerCase() === login.toLowerCase() &&
        typeof result.full_name === 'string' && result.full_name.toLowerCase() === key;
    }).catch(() => false);
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(cacheKey, { until: now() + 15_000, allowed });
    // A previous success cannot attest that the next command is online or that
    // the repository is still private. Only failures survive the current lookup.
    if (await allowed) {
      if (cache.get(cacheKey)?.allowed === allowed) cache.delete(cacheKey);
      return true;
    }
    return false;
  }

  return async (words: string[], cwd: string, githubLogin?: string): Promise<boolean> => {
    // Only resolve literal calls whose destination can be established by read-only queries.
    // Other spellings still match the guard and get an approval card.
    try {
      if (words.some(word => !/^[a-zA-Z0-9_./@:=+,-]+$/.test(word))) return false;
      if (options.branchOnly) {
        const repo = privateBranchTarget(words);
        return repo !== undefined && await verify(repo, cwd, githubLogin);
      }
      if (words[0] === 'git') {
        let i = 1;
        while (words[i] === '-C' && words[i + 1]) { cwd = resolve(cwd, words[i + 1]); i += 2; }
        if (words[i] !== 'push' || process.env.GIT_SSH || process.env.GIT_SSH_COMMAND) return false;
        const args = words.slice(i + 1);
        const flags = /^(?:-u|--set-upstream|--verbose|-v|--quiet|-q|--tags|--follow-tags|--all|--delete|-d|--dry-run|-n|--atomic|--porcelain)$/;
        const operands = args.filter(arg => !flags.test(arg));
        if (operands.some(arg => arg.startsWith('-'))) return false;
        const config = async (name: string) => {
          // Exit 1 means an absent key. Other errors leave the approval in place.
          try { return await readCommand('git', ['config', '--get', name], cwd); }
          catch (error) { if ((error as { code?: unknown }).code === 1) return ''; throw error; }
        };
        const recurse = await config('push.recurseSubmodules');
        if (recurse ? !/^(?:no|check)$/i.test(recurse) : /^(?:true|yes|on|1)$/i.test(await config('submodule.recurse'))) return false;
        let remote = operands[0];
        if (!remote) {
          const branch = await readCommand('git', ['symbolic-ref', '--short', 'HEAD'], cwd);
          remote = await config(`branch.${branch}.pushRemote`) || await config('remote.pushDefault') || await config(`branch.${branch}.remote`);
          if (!remote) {
            const remotes = (await readCommand('git', ['remote'], cwd)).split('\n');
            remote = remotes.length === 1 ? remotes[0] : 'origin';
          }
        }
        // Only named remotes can use get-url --push --all, including pushInsteadOf rewrites.
        if (!remote || remote.startsWith('-') || !/^[\w.-]+$/.test(remote)) return false;
        if (await config('core.sshCommand') || await config(`remote.${remote}.receivepack`) || await config(`remote.${remote}.vcs`)) return false;
        const urls = (await readCommand('git', ['remote', 'get-url', '--push', '--all', remote], cwd)).split('\n');
        return urls.length === 1 && await verifyUrl(urls[0], cwd, githubLogin);
      }
      if (words[0] !== 'gh' || process.env.GH_HOST && process.env.GH_HOST !== 'github.com') return false;
      const args = words.slice(1);
      if (args[0] === '-R' || args[0] === '--repo') args.push(...args.splice(0, 2));
      else if (args[0]?.startsWith('--repo=')) args.push(...args.splice(0, 1));
      if (args[0] === 'repo' && args[1] === 'sync' && args.length === 3)
        return slug.test(args[2]) && await verify(args[2], cwd, githubLogin);
      if (args[0] === 'pr' && ['merge', 'update-branch'].includes(args[1])) {
        // --delete-branch also changes the checkout's remote, which may differ.
        let hinted: string | undefined;
        const operands: string[] = [];
        for (let i = 2; i < args.length; i++) {
          const arg = args[i];
          if (args[1] === 'merge' && /^(?:--merge|--squash|--rebase|--auto|--disable-auto|--admin)$/.test(arg)
            || args[1] === 'update-branch' && arg === '--rebase') continue;
          if (arg === '-R' || arg === '--repo' || arg.startsWith('--repo=')) {
            if (hinted !== undefined) return false;
            hinted = arg.startsWith('--repo=') ? arg.slice(7) : args[++i];
            if (!hinted || !slug.test(hinted)) return false;
          } else {
            if (!/^\d+$/.test(arg) && !arg.startsWith('https:')) return false;
            operands.push(arg);
          }
        }
        if (operands.length > 1) return false;
        const urls = operands.filter(arg => arg.startsWith('https:'));
        if (urls.length) {
          const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(urls[0])?.[1];
          return urls.length === 1 && !!repo && (hinted === undefined || hinted.toLowerCase() === repo.toLowerCase()) && await verify(repo, cwd, githubLogin);
        }
        if (hinted !== undefined) return slug.test(hinted) && await verify(hinted, cwd, githubLogin);
        if (args[1] === 'update-branch') {
          const url = await readCommand('gh', ['pr', 'view', ...operands, '--json', 'url', '--jq', '.url'], cwd);
          const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(url)?.[1];
          return !!repo && await verify(repo, cwd, githubLogin);
        }
        return await verifyUrl(await readCommand('gh', ['repo', 'view', '--json', 'url', '--jq', '.url'], cwd), cwd, githubLogin);
      }
      if (args[0] === 'api' && githubMergeCommand(words) && !args.some(arg => arg.startsWith('--hostname') || arg.startsWith('-H') || arg.startsWith('--header'))) {
        const endpoint = githubApiPath(args[1] ?? '');
        if (/^\/?repos\/[\w.-]+\/[\w.-]+\/(?:pulls\/\d+\/merge|merges)$/.test(endpoint) && /^(?:-X|--method) (?:PUT|POST)$/.test(args.slice(2).join(' ')))
          return await verify(endpoint.replace(/^\/?repos\//, '').split('/').slice(0, 2).join('/'), cwd, githubLogin);
      }
    } catch { /* A failed lookup leaves the approval rule in effect. */ }
    return false;
  };

  async function verifyUrl(url: string, cwd: string, githubLogin?: string): Promise<boolean> {
    const repo = githubRepo(url);
    return repo !== undefined && await verify(repo, cwd, githubLogin);
  }
}

const verifyRepository = repositoryApproval();
export async function verifiedRepositoryCommand(command: unknown, cwd: string, githubLogin?: string, gitSshOverride = false): Promise<boolean> {
  if (!isAbsolute(cwd) || typeof command !== 'string' || /[\r\n]/.test(command)) return false;
  const words = command.trim().split(/[ \t]+/);
  return !(gitSshOverride && words[0] === 'git') && verifyRepository(words, cwd, githubLogin);
}

// A literal repository ref creation can only add a branch at the supplied object.
// Other ways of calling gh api keep their original approval behavior.
export function privateBranchTarget(argv: readonly string[]): string | undefined {
  const [gh, api, endpoint, method, post, field1, ref, field2, sha] = argv;
  const repo = /^repos\/([\w.-]+\/[\w.-]+)\/git\/refs$/.exec(endpoint ?? '')?.[1];
  if (argv.length !== 9 || gh !== 'gh' || api !== 'api' || !repo || !['--method', '-X'].includes(method)
    || post !== 'POST' || !['-f', '--raw-field'].includes(field1) || !['-f', '--raw-field'].includes(field2)
    || !/^ref=refs\/heads\/[\w.-]+(?:\/[\w.-]+)*$/.test(ref) || !/^sha=[a-f0-9]{40}$/.test(sha)) return;
  if (process.env.GH_HOST && process.env.GH_HOST !== 'github.com') return;
  return repo;
}

export const verifyPrivateBranch = repositoryApproval(read, Date.now, { branchOnly: true });

// An implicit refspec or a destination we cannot inspect keeps the approval card.
export async function gitPushDisposition(words: string[], cwd: string, literal: boolean, readCommand: Read = read): Promise<'approval' | 'existing' | 'new'> {
  let i = 1;
  while (words[i] === '-C' && words[i + 1]) { cwd = resolve(cwd, words[i + 1]); i += 2; }
  if (!literal || words[i] !== 'push' || process.env.GIT_SSH || process.env.GIT_SSH_COMMAND) return 'approval';
  const args = words.slice(i + 1).filter(word => !['-u', '--set-upstream'].includes(word));
  const [remote, ...specs] = args;
  if (!remote || !/^[\w.-]+$/.test(remote) || remote.startsWith('-') || specs.length !== 1) return 'approval';
  const spec = specs[0]!;
  if (!/^[\w./-]+(?::[\w./-]+)?$/.test(spec) || spec.startsWith('-')) return 'approval';
  const branch = spec.split(':').at(-1)!.replace(/^refs\/heads\//, '');
  if (branch === 'HEAD' || /^(?:main|master|trunk|prod|production|release)(?:\/|$)/i.test(branch) || branch.startsWith('refs/')) return 'approval';
  try {
    const repo = githubRepo(await readCommand('git', ['remote', 'get-url', '--push', '--all', remote], cwd));
    if (!repo) return 'approval';
    const [meta, target] = await Promise.all([
      readCommand('gh', ['api', '--hostname', 'github.com', `repos/${repo}`], cwd),
      readCommand('gh', ['api', '--hostname', 'github.com', `repos/${repo}/branches/${encodeURIComponent(branch)}`], cwd).catch(error => {
        if (typeof error?.stderr === 'string' && /^gh: .* \(HTTP 404\)$/m.test(error.stderr)) return undefined;
        throw error;
      }),
    ]);
    const { default_branch: defaultBranch } = JSON.parse(meta);
    if (typeof defaultBranch !== 'string' || !defaultBranch || defaultBranch === branch) return 'approval';
    if (target !== undefined) {
      const { name, protected: protectedBranch } = JSON.parse(target);
      return name === branch && protectedBranch === false ? 'existing' : 'approval';
    }
    const [source, destination = source] = spec.split(':');
    if (!destination.startsWith('refs/heads/')) {
      const symbolic = await readCommand('git', ['rev-parse', '--symbolic-full-name', '--verify', source], cwd);
      if (!symbolic.startsWith('refs/heads/')) return 'approval';
      if (spec.includes(':')) {
        const tags = JSON.parse(await readCommand('gh', ['api', '--hostname', 'github.com', `repos/${repo}/git/matching-refs/tags/${encodeURIComponent(branch)}`], cwd));
        if (!Array.isArray(tags) || tags.some(tag => typeof tag?.ref !== 'string' || tag.ref === `refs/tags/${branch}`)) return 'approval';
      }
    }
    return await unprotectedNewBranch(readCommand, repo, branch, cwd) ? 'new' : 'approval';
  } catch { return 'approval'; }
}

export async function gitPushNeedsApproval(words: string[], cwd: string, literal: boolean, readCommand: Read = read): Promise<boolean> {
  return await gitPushDisposition(words, cwd, literal, readCommand) === 'approval';
}

// A missing branch can still match a ruleset or a classic branch protection pattern.
async function unprotectedNewBranch(readCommand: Read, repo: string, branch: string, cwd: string): Promise<boolean> {
  const [owner, name] = repo.split('/');
  const query = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){branchProtectionRules(first:100){nodes{pattern} pageInfo{hasNextPage}}}}';
  const [active, classic] = await Promise.all([
    readCommand('gh', ['api', '--hostname', 'github.com', `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`], cwd),
    readCommand('gh', ['api', '--hostname', 'github.com', 'graphql', '--input', '-'], cwd, JSON.stringify({ query, variables: { owner, name } })),
  ]);
  const rules = JSON.parse(active), response = JSON.parse(classic);
  const protections = response.data?.repository?.branchProtectionRules;
  return Array.isArray(rules) && rules.length === 0 && !response.errors && protections?.pageInfo?.hasNextPage === false
    && Array.isArray(protections.nodes) && protections.nodes.every((rule: { pattern?: unknown }) =>
      typeof rule?.pattern === 'string' && /^[\w./*?-]+$/.test(rule.pattern)
      && !new RegExp('^' + rule.pattern.replace(/\./g, '\\.')
        .replace(/\*{2,}\//g, '\u0001').replace(/\*{2,}/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
        .replace(/\u0000/g, '.*').replace(/\u0001/g, '(?:.*/)?') + '$').test(branch));
}
