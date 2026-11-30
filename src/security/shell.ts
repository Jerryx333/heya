import { isWindows } from '../platform/os.ts';
import { basename, isAbsolute } from 'node:path';

// One word for a POSIX shell command line: single-quoted, a quote inside written as '\''. For the few
// places heya has to hand a shell a line (ssh's remote command, hc's terminal.run); heya's own tools
// run without a shell.
export const shellQuote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

// The login shell heya starts programs through: the owner's own when $SHELL is an absolute
// path whose name is one of the POSIX shells heya knows to run with `-l -i -c`, else zsh.
// A bare name or a shell heya does not know is not run (it could resolve elsewhere).
const LOGIN_SHELLS = new Set(['zsh', 'bash', 'sh', 'dash', 'ksh']);
export const loginShell = (env: NodeJS.ProcessEnv = process.env): string => {
  if (isWindows) throw new Error('Windows 暂不支持 POSIX 登录 shell');
  const shell = env.SHELL;
  return shell && isAbsolute(shell) && LOGIN_SHELLS.has(basename(shell)) ? shell : '/bin/zsh';
};
