import { basename } from 'node:path';

const wrappers = new Set(['npx', 'bunx']);
const deployScripts = /^(?:update-(?:local|peer)|build-dist|publish-(?:dist(?:-windows)?|runtime|skills))\.sh$/;

export function releaseCommand(argv: string[]): boolean {
  const [program, ...args] = argv;
  if (!wrappers.has(program)) return directRelease(program, args);
  return args.some((arg, i) => !arg.startsWith('-') && directRelease(basename(arg).replace(/@[^@]+$/, ''), args.slice(i + 1)));
}

function directRelease(program: string, args: string[]): boolean {
  if (deployScripts.test(program)) return true;
  if (program === 'heya' || program === 'cli.ts') return args[0] === 'launchd' || args[0] === 'setup' && !args.includes('--dry-run') || /^daemon (?:start|stop|restart|reload)$/.test(args.slice(0, 2).join(' '));
  if (program === 'launchctl') return /^(?:bootstrap|bootout|kickstart|load|unload)$/.test(args[0] ?? '') && args.some(arg => /(?:ai\.heya\.|ai\.heya\.)/.test(arg));
  if (program === 'vercel') return !args.some(arg => /^--(?:help|version)$|^-[hv]$/.test(arg)) && !['inspect', 'ls', 'list', 'logs', 'whoami', 'project', 'env', 'teams', 'domains'].includes(args[0] ?? '');
  if (program === 'wrangler') return args.includes('deploy') || args.includes('publish');
  if (['npm', 'pnpm', 'yarn'].includes(program)) return args.includes('publish') || args.includes('deploy');
  if (program === 'gh') return args.some((arg, i) => arg === 'release' && ['create', 'upload'].includes(args[i + 1]));
  if (program === 'docker' || program === 'podman') return args.some(arg => arg === 'push' || arg === '--push');
  if (program === 'xcrun') return args.includes('altool') && args.some(arg => /^--upload(?:-app|-package)?$/.test(arg)) || args.includes('notarytool') && (args.includes('submit') || args.includes('upload'));
  if (program === 'fastlane') return args.some(arg => /^(?:pilot|deliver|upload.*|testflight|appstore|beta|release|submit)(?:$|:)/.test(arg));
  return program === 'xcodebuild' && args.includes('-exportArchive') && args.includes('-exportOptionsPlist');
}

// Package managers' command launchers also accept a separator and versioned binaries.
const packageOptionsWithValue: Record<string, ReadonlySet<string>> = {
  npm: new Set(['--prefix', '--userconfig', '--globalconfig', '--workspace', '-w',
    '--package', '--loglevel', '--registry', '--cache', '--location', '--script-shell', '--node-options']),
  pnpm: new Set(['--dir', '-C', '--filter', '-F', '--workspace', '--package',
    '--prefix', '--userconfig', '--globalconfig', '--loglevel', '--registry', '--cache', '--location', '--script-shell', '--node-options']),
  yarn: new Set(['--cwd', '--use-yarnrc', '--cache-folder', '--modules-folder', '--mutex', '--registry', '--package', '-p']),
};

export function packageCommand(program: string, argv: string[]): string[] | string | undefined {
  if (!Object.hasOwn(packageOptionsWithValue, program)) return;
  let i = 1;
  let call: string | undefined;
  while (argv[i]?.startsWith('-')) {
    const option = argv[i++];
    if (option === '--') break;
    if (program === 'npm' && (option === '-c' || option === '--call')) call = argv[i++];
    else if (program === 'npm' && option.startsWith('--call=')) call = option.slice(7);
    else if (packageOptionsWithValue[program].has(option)) i++;
  }
  const action = argv[i++];
  if (program === 'npm' ? action !== 'exec' && action !== 'x' :
    action !== 'exec' && action !== 'dlx') return;
  while (argv[i]?.startsWith('-')) {
    const option = argv[i++];
    if (option === '--') break;
    if (program === 'npm' && (option === '-c' || option === '--call')) return argv[i];
    if (program === 'npm' && option.startsWith('--call=')) return option.slice(7);
    if (option === '--package' || program !== 'npm' && option === '-p') i++;
  }
  if (call !== undefined) return call;
  const command = argv.slice(i);
  if (!command.length) return;
  command[0] = command[0].replace(/(?<=[^/])@[^/@]+$/, '');
  return command;
}

export function sshCommandIndex(argv: string[]): number | undefined {
  if (argv[0] !== 'ssh') return;
  let i = 1;
  const skipOptions = () => {
    while (argv[i]?.startsWith('-') && argv[i] !== '-') {
      const option = argv[i++];
      if (option === '--') break;
      const value = /[BbcDEeFIiJLlmOoPpQRSWw]/.exec(option.slice(1));
      if (value && value.index === option.length - 2) i++;
    }
  };
  skipOptions();
  i++; // host
  skipOptions();
  return i < argv.length ? i : undefined;
}
