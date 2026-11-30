// The guard receives normalized argv, so shell quoting, paths and wrappers
// have already been handled by the existing command parser.
export function githubWriteRule(argv: string[]): boolean {
  if (argv[0] !== 'gh') return false;
  const [group, ...rest] = githubArgs(argv);
  if (group === 'issue') return ['comment', 'close', 'edit', 'reopen', 'delete', 'lock', 'unlock', 'transfer', 'create', 'pin', 'unpin'].includes(rest[0]);
  if (group === 'pr') return ['merge', 'review', 'comment', 'close', 'edit', 'reopen', 'ready', 'create', 'update-branch'].includes(rest[0]);
  if (group === 'release') return ['create', 'delete', 'delete-asset', 'edit', 'upload'].includes(rest[0]);
  if (group === 'repo') return ['delete', 'create', 'edit', 'archive', 'unarchive', 'rename', 'fork', 'sync'].includes(rest[0]);
  return group === 'api' && githubApi(rest).writes;
}

function githubArgs(argv: string[]): string[] {
  const args = argv.slice(1);
  while (/^--(repo|hostname|repo-owner)(=|$)|^-R/.test(args[0] ?? '')) {
    const opt = args.shift()!;
    if (['--repo', '--hostname', '--repo-owner', '-R'].includes(opt)) args.shift();
  }
  return args;
}

export function githubApiPath(endpoint: string): string {
  return endpoint.replace(/^https:\/\/api\.github\.com(?=\/)/i, '');
}

function githubApi(rest: string[]) {
  let method: string | undefined, endpoint: string | undefined, fields = false, input = false, mutation = false, repositoryMutation = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--') { endpoint ??= rest[i + 1]; break; }
    if (arg === '-X' || arg === '--method') method = rest[++i];
    else if (arg.startsWith('--method=')) method = arg.slice(9);
    else if (arg.startsWith('-X')) method = arg.slice(2).replace(/^=/, '');
    else {
      const field = /^(?:--(?:raw-field|field|input)(?:=(.*))?|-[fF](.*))$/.exec(arg);
      if (field) {
        fields = true;
        input ||= /^--input(?:=|$)/.test(arg);
        const value = field[1] ?? (field[2]?.replace(/^=/, '') || rest[++i]);
        if (value?.startsWith('query=')) {
          const query = value.slice(6);
          const file = query.startsWith('@') && /^(?:-F|--field(?:=|$))/.test(arg);
          // Keep the triage rule conservative for opaque query arguments.
          mutation ||= query.startsWith('@') || graphQLMutation(query);
          repositoryMutation ||= file || graphQLMutation(query, repositoryMutations);
        }
      } else if (['-H', '--header', '--hostname', '--cache', '-q', '--jq', '-t', '--template'].includes(arg)) i++;
      else if (!arg.startsWith('-')) endpoint ??= arg;
    }
  }
  const rawEndpoint = endpoint ?? '';
  endpoint = githubApiPath(rawEndpoint);
  const graph = /^\/?graphql(?:[/?]|$)/i.test(endpoint);
  const restWrites = method === undefined ? fields : /^(POST|PATCH|PUT|DELETE)$/i.test(method);
  const writes = graph ? input || mutation || rawEndpoint !== endpoint && restWrites : restWrites;
  return { endpoint, graph, writes, repositoryMutation: input || repositoryMutation };
}

const repositoryMutations = new Set([
  'mergePullRequest', 'createCommitOnBranch', 'createRef', 'updateRef', 'updateRefs',
  'deleteRef', 'mergeBranch', 'enablePullRequestAutoMerge',
  'updatePullRequestBranch', 'revertPullRequest', 'addPullRequestToMergeQueue',
]);

function graphQLMutation(query: string, fields?: ReadonlySet<string>): boolean {
  const tokens = (query.match(/#[^\r\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|[_A-Za-z][_0-9A-Za-z]*|[{}()[\]:@]|\.\.\./g) ?? [])
    .filter(token => !token.startsWith('#') && !token.startsWith('"'));
  let depth = 0, argumentsDepth = 0, atDefinition = true, mutation = false;
  let fragment = false, hasMutation = false, hasRepositoryFragment = false, inlineFragment = false;
  const rootSelections: boolean[] = [];
  for (const [i, token] of tokens.entries()) {
    if (depth === 0 && atDefinition) {
      mutation = token === 'mutation';
      fragment = token === 'fragment' && tokens[i + 3] === 'Mutation';
      if (mutation && !fields) return true;
      hasMutation ||= mutation;
    }
    if (argumentsDepth === 0 && rootSelections.at(-1)) {
      if (token === '...' && ['on', '@', '{'].includes(tokens[i + 1])) inlineFragment = true;
      if (fields?.has(token) && tokens[i + 1] !== ':' && !['@', '...', 'on'].includes(tokens[i - 1])) {
        if (mutation) return true;
        hasRepositoryFragment = true;
      }
    }
    if (argumentsDepth === 0 && token === '{') {
      // Inline fragments keep selecting on the same object as their parent.
      rootSelections.push(depth === 0 ? mutation || fragment : inlineFragment);
      inlineFragment = false;
    }
    if (argumentsDepth === 0 && token === '}') rootSelections.pop();
    if (token === '(' || token === '[') argumentsDepth++;
    if (token === ')' || token === ']') argumentsDepth--;
    if (token === '{' || token === '(' || token === '[') depth++;
    if (token === '}' || token === ')' || token === ']') depth--;
    atDefinition = depth === 0 && token === '}';
  }
  return hasMutation && hasRepositoryFragment;
}

export function githubMergeCommand(argv: string[]): boolean {
  if (argv[0] !== 'gh') return false;
  if (argv.some((arg, i) => /^(?:pr:merge|repo:sync)$/.test(`${arg}:${argv[i + 1]}`))) return true;
  if (!argv.includes('api')) return false;
  const endpoint = argv.some(arg => /^\/?repos\/[^/]+\/[^/]+\/(?:pulls\/\d+\/merge|merges|git\/refs?)(?:[/?]|$)/i.test(githubApiPath(arg)));
  const graph = argv.some(arg => /^\/?graphql$/i.test(githubApiPath(arg)));
  return endpoint && githubWriteRule(argv) || graph && (githubWriteRule(argv) || argv.some(arg => /^--input(?:=|$)/.test(arg)));
}

export function githubRepositoryWrite(argv: string[]): boolean {
  if (argv[0] !== 'gh') return false;
  const [group, ...rest] = githubArgs(argv);
  if (group === 'repo' && rest[0] === 'create' && rest.some(arg => /^--push(?:=|$)/.test(arg))) return true;
  if (group === 'pr' && ['merge', 'update-branch'].includes(rest[0]) || group === 'repo' && rest[0] === 'sync') return true;
  if (group !== 'api') return false;
  const { endpoint, graph, writes, repositoryMutation } = githubApi(rest);
  if (graph) return repositoryMutation;
  return writes && /^\/?repos\/[^/?]+\/[^/?]+\/(?:(?:contents|git\/(?:refs?|commits|trees|blobs))(?:[/?]|$)|(?:merges|merge-upstream|pulls\/\d+\/(?:merge|update-branch)|branches\/[^?]+\/rename|transfer|generate)(?:\?|\/?$))/i.test(endpoint);
}
