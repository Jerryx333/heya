// Git's own global options come before the subcommand.
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path']);
export function gitCommand(argv: string[]): { sub: string | undefined; args: string[]; configAlias: boolean } | undefined {
  if (argv[0] !== 'git') return;
  let k = 1;
  let configAlias = false;
  while (k < argv.length && argv[k].startsWith('-')) {
    const option = argv[k++];
    if (option === '--config-env') configAlias ||= /^alias\./i.test(argv[k] ?? '');
    else if (option.startsWith('--config-env=')) configAlias ||= /^alias\./i.test(option.slice('--config-env='.length));
    if (GIT_OPTIONS_WITH_VALUE.has(option)) k++;
  }
  return { sub: argv[k], args: argv.slice(k + 1), configAlias };
}
export function gitRule(rule: string, argv: string[], configAlias = false): boolean {
  const git = gitCommand(argv);
  if (!git) return false;
  if (rule === 'repository-write') return (
    configAlias || git.configAlias ||
    argv.some((arg, i) => arg === '-c' && /^alias\./i.test(argv[i + 1] ?? '') || /^-calias\./i.test(arg))
    || ['push', 'send-pack'].includes(git.sub ?? '') || ['subtree', 'lfs'].includes(git.sub ?? '') && git.args[0] === 'push'
  );
  if (rule === 'git-reset-hard') return git.sub === 'reset' && git.args.includes('--hard');
  if (rule === 'git-clean') return git.sub === 'clean';
  if (rule !== 'git-force-push' || git.sub !== 'push') return false;
  let end = false;
  return git.args.some(arg => {
    if (!end && arg === '--') { end = true; return false; }
    if (!end && arg.startsWith('--')) return /^--force(?:-with-lease)?(?:=|$)/.test(arg);
    if (!end && arg.startsWith('-')) return /^-[A-Za-z]*f/.test(arg);
    return arg.startsWith('+');
  });
}

export function gitConfigAlias(config: ReadonlyMap<string, string>): boolean {
  // Git serializes both 'key=value' and 'key'='value'. Keep spaces inside
  // quoted values from being mistaken for the start of another key.
  const parameters = config.get('GIT_CONFIG_PARAMETERS')?.match(/(?:'[^']*'|\\.|[^\s'\\])+/g) ?? [];
  if (parameters.some(parameter => /^'?alias\.[^\s'=]+'?=/i.test(parameter))) return true;
  const count = Number(config.get('GIT_CONFIG_COUNT'));
  if (!Number.isSafeInteger(count) || count <= 0) return false;
  return [...config].some(([name, value]) => {
    const index = /^GIT_CONFIG_KEY_(0|[1-9][0-9]*)$/.exec(name)?.[1];
    return index !== undefined && Number(index) < count && /^alias\./i.test(value) && config.has(`GIT_CONFIG_VALUE_${index}`);
  });
}

// Only literal assignments to exported Git configuration affect later commands.
export function exportGitConfig(argv: string[], config: Map<string, string>): void {
  for (const word of argv) {
    const assignment = /^(GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+))=([\s\S]*)$/.exec(word);
    if (assignment) config.set(assignment[1], assignment[2]);
  }
}
