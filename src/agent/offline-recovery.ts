import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const DAEMON = /^ai\.heya\.(?:daemon|peer-daemon)$/;
const LABEL = /^ai\.heya\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

// This is a grammar for one literal simple command, not a shell tokenizer that
// silently drops operators. Tilde and the final log glob are the only expansions.
export function offlineRecovery(command: unknown, home: string, root: string, cwd: unknown, uid: number): boolean {
  if (typeof command !== 'string' || /[^\t A-Za-z0-9_./~*-]/.test(command) || !isAbsolute(home)) return false;
  home = home.replace(/\/+$/, '') || '/';
  const [program, verb, ...args] = command.trim().split(/[ \t]+/);
  const domain = `gui/${uid}`;
  const job = (name: string) => name.startsWith(`${domain}/`) && LABEL.test(name.slice(domain.length + 1));
  const expandHome = (path: string) => path.startsWith('~/') ? home + path.slice(1) : path;

  if (program === 'launchctl' || program === '/bin/launchctl') {
    if (verb === 'list') return args.length === 1 && LABEL.test(args[0]!);
    if (verb === 'print') return args.length === 1 && job(args[0]!);
    if (verb === 'kickstart') return args.length === 2 && args[0] === '-k' && job(args[1]!) && DAEMON.test(args[1]!.slice(domain.length + 1));
    if (verb !== 'bootstrap' || args.length !== 2 || args[0] !== domain) return false;
    const path = expandHome(args[1]!);
    const directory = join(home, 'Library', 'LaunchAgents');
    return path.startsWith(`${directory}/`) && path.endsWith('.plist') &&
      DAEMON.test(path.slice(directory.length + 1, -6)) && regularFile(path);
  }

  if (program === 'heya' || program === join(root, 'bin', 'heya')) {
    return (verb === 'status' || verb === 'doctor') && (args.length === 0 || args.length === 1 && args[0] === '--json');
  }
  if (verb === undefined) {
    return program === join(root, 'bin', 'heya-watchdog') || (typeof cwd === 'string' ? resolve(cwd) : process.cwd()) === root &&
      (program === 'bin/heya-watchdog' || program === './bin/heya-watchdog');
  }

  if (!['cat', '/bin/cat', 'tail', '/usr/bin/tail'].includes(program ?? '')) return false;
  const files = (program === 'tail' || program === '/usr/bin/tail') && verb === '-n' && /^[1-9]\d{0,3}$/.test(args[0] ?? '')
    ? args.slice(1) : [verb, ...args];
  return files.length > 0 && files.every(file => {
    const path = expandHome(file);
    if (!path.startsWith(`${home}/`)) return false;
    const rest = path.slice(home.length + 1);
    if (!/^\.heya[A-Za-z0-9_-]*\/logs\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*|\*)$/.test(rest)) return false;
    if (!path.endsWith('/*')) return regularFile(path);
    const directory = path.slice(0, -2);
    try {
      if (realpathSync(directory) !== directory) return false;
      const entries = readdirSync(directory).filter(name => !name.startsWith('.'));
      return entries.length > 0 && entries.every(name => regularFile(join(directory, name)));
    } catch { return false; }
  });
}

function regularFile(path: string): boolean {
  try { return lstatSync(path).isFile() && realpathSync(path) === path; }
  catch { return false; }
}
