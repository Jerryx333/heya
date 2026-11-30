const knownErrors = new Set(['stop-daemon-before-migration', 'live-home-requires---live',
  'directory-required: use --home or HEYA_HOME', 'usage: --home DIRECTORY [--dry-run] [--live]',
  'account-identity-requires-active-catalog', 'account-identity-source-changed', 'account-identity-migration-pending', 'Invalid config: agents',
  'runtime-capability-missing', 'runtime-invalid-pick', 'runtime-template-missing', 'runtime-runner-mismatch',
  'runtime-no-readonly', 'runtime-credential-missing', 'runtime-credential-mismatch', 'runtime-transport-collision',
  'runtime-alias-collision', 'runtime-retired-invalid']);
export function migrationError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return knownErrors.has(message) || /^Invalid config: [A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/.test(message)
    ? message : 'input values suppressed';
}

export function migrationArgs(args: string[], fallback?: string) {
  let home: string | undefined, dryRun = false, live = false;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (seen.has(arg)) throw new Error('usage: --home DIRECTORY [--dry-run] [--live]');
    seen.add(arg);
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--live') live = true;
    else if (arg === '--home' && args[i + 1] && !args[i + 1]!.startsWith('-')) home = args[++i];
    else throw new Error('usage: --home DIRECTORY [--dry-run] [--live]');
  }
  home ??= fallback;
  if (!home) throw new Error('directory-required: use --home or HEYA_HOME');
  return { home, dryRun, live };
}
