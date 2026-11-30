import { accessSync, chmodSync, constants, lstatSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { delimiter, join, resolve } from 'node:path';
import { loginShell, shellQuote } from '../security/shell.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import type { Commands, HookIpc, LocalIpc, PrivateFiles } from './types.ts';

export const posixIpc: LocalIpc = {
  hcEndpoint: ({ session, home }) => ({
    kind: 'unix',
    // The core runs under env -i, and macOS has no /run/user.
    address: join(home, '.local', 'state', 'herdr-core', session, `${session}.sock`),
  }),
  connect: endpoint => connect(endpoint.address),
};

// Leave ample room below the kernel's measured command line limit.
export const START_LINE_LIMIT = 256 * 1024;

export const posixCommands: Commands = {
  agentLaunch(argv, firstPrompt, shell = loginShell(), codexPathPrefix) {
    // Quote the post-profile PATH as TOML for Codex. Its configured environment
    // may already set PATH, so inheriting the launcher's PATH alone isn't enough.
    const encodePath = shellQuote('process.stdout.write(JSON.stringify(process.env.PATH).replaceAll(String.fromCharCode(127), "\\\\u007f"))');
    const setup = !codexPathPrefix ? '' : `export PATH=${shellQuote(codexPathPrefix)}:"$PATH"; `
      + `heya_path_config=$(unset NODE_OPTIONS && "${'$'}{HEYA_NODE:-node}" -e ${encodePath}) || exit 1; `;
    const suffix = !codexPathPrefix ? '' : ' -c "shell_environment_policy.set.PATH=$heya_path_config"';
    const commandLine = (promptArgs: readonly string[]) => `${setup}exec ${argv.map(shellQuote).join(' ')}${suffix}${promptArgs.map(arg => ` ${shellQuote(arg)}`).join('')}`;
    let line = commandLine([]);
    let promptDropped: true | undefined;
    if (firstPrompt) {
      // Both CLIs need -- before a prompt starting with a dash. NUL cannot cross exec.
      const full = commandLine([argv[0] === 'agy' ? '-i' : '--', firstPrompt]);
      if (firstPrompt.includes('\0') || Buffer.byteLength(full) > START_LINE_LIMIT) promptDropped = true;
      else line = full;
    }
    // Embed the arguments in the line even when startup files reset positional args.
    return { argv: [shell, '-l', '-i', '-c', line, 'heya-agent'], ...(promptDropped && { promptDropped }) };
  },
  findExecutable(name) {
    if (!name) return undefined;
    const paths = name.includes('/') ? [resolve(name)] : (process.env.PATH ?? '').split(delimiter).map(dir => resolve(dir, name));
    return paths.find(path => {
      try {
        accessSync(path, constants.X_OK);
        return statSync(path).isFile();
      } catch { return false; }
    });
  },
};

export const posixPrivateFiles: PrivateFiles = { protect: chmodSync, write: atomicWritePrivate };

export const posixHookIpc: HookIpc = {
  listener(home) {
    const directory = join(home, 'agent'), path = join(directory, 'hook.sock');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    try {
      const previous = lstatSync(path);
      if (!previous.isSocket()) throw new Error('Hook socket path is not a socket');
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return { async listen(server) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(path, () => { server.off('error', reject); resolve(); });
      });
      try { chmodSync(path, 0o600); }
      catch (error) { await new Promise<void>(resolve => server.close(() => resolve())); throw error; }
    } };
  },
  connect: home => ({ socket: connect(join(home, 'agent', 'hook.sock')) }),
};
