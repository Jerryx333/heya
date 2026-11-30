import { localProgram } from './platform/index.ts';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export type OwnerHookExec = (file: string, args: string[]) => Promise<void>;
const exec: OwnerHookExec = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 60_000, maxBuffer: 1024 * 1024 }, error => {
    if (error) reject(new Error('owner-hook: 安装或卸载失败')); else resolve();
  });
});
export async function ownerHook(args: string[], run: OwnerHookExec = exec): Promise<string> {
  const [action, flag, host] = args;
  if (!['install', 'uninstall'].includes(action ?? '') ||
      !(args.length === 1 || (args.length === 3 && flag === '--host' && /^[A-Za-z0-9._-]+$/.test(host) && !host.startsWith('-')))) {
    throw new Error('owner-hook: 用法 heya owner-hook install|uninstall [--host <ssh 主机>]');
  }
  const script = fileURLToPath(new URL('../deploy/owner-session-hook.sh', import.meta.url));
  if (host) {
    const options = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];
    await run(localProgram('/usr/bin/ssh'), [...options, host, 'mkdir -p -m 700 ~/.heya/owner-sessions']);
    await run(localProgram('/usr/bin/scp'), [...options, script, `${host}:.heya/owner-sessions/hook.sh`]);
    await run(localProgram('/usr/bin/ssh'), [...options, host, `/bin/sh ~/.heya/owner-sessions/hook.sh ${action}`]);
  } else await run(localProgram('/bin/sh'), [script, action]);
  return `Sessions hook 已${action === 'install' ? '安装' : '卸载'}（${host ?? '本机'}）`;
}
