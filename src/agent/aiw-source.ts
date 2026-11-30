import { basename, isAbsolute } from 'node:path';
import { realpathSync } from 'node:fs';
import { commandInvocations } from './guard.ts';

const sourceName = /^(?:AIW_\w+|HEYA_AIW_BIN|QWEN_BIN|QWEN_HOME|PATH|HOME|BASH_ENV|ENV|ZDOTDIR|SHELLOPTS|BASHOPTS)$/;
const sourceAssignment = (word: string) => word.includes('=') && sourceName.test(word.split('=', 1)[0]) && word !== 'AIW_NO_FORWARD=1';
export function aiwSourceRefusal(command: string, bin?: string): string | undefined {
  for (const argv of commandInvocations(command)) {
    const program = basename(argv[0]);
    if (sourceAssignment(argv[0]) || ['source', '.'].includes(program)
      || /^(?:bash|zsh|sh|dash|ksh)$/.test(program) && argv.slice(1).some(word => word === '--login' || /^-[A-Za-z]*[li][A-Za-z]*$/.test(word))
      || ['export', 'unset', 'typeset', 'declare', 'readonly', 'local'].includes(program) && argv.slice(1).some(word => sourceName.test(word.split('=', 1)[0]))
      || program === 'arch' && argv.slice(1).some(word => ['-e', '-d', '-u', '-c', '-env'].includes(word))
      || program === 'exec' && argv.slice(1).includes('-l')
      || program === 'env' && argv.slice(1).some((word, i, args) => {
        // env options and assignments stop at its command. Arguments of that command are data.
        if (args.slice(0, i).some(prev => !prev.startsWith('-') && !prev.includes('='))) return false;
        return sourceAssignment(word) || /^(?:-|-[iuPCS].*|--ignore-environment|--(?:unset|chdir|split-string)(?:=.*)?)$/.test(word);
      })) return '派单不能在命令里改配置或执行环境来源；这条没有执行';
    if (program === 'aiw' && argv[0].includes('/')) {
      try {
        if (!isAbsolute(argv[0]) || !bin || realpathSync(argv[0]) !== realpathSync(bin)) return '不能确认这处派单程序的配置，请用已配置的 aiw 入口；这条没有执行';
      } catch { return '派单程序不可确认；这条没有执行'; }
    }
  }
}
