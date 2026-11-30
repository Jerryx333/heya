import { realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWindows } from '../platform/os.ts';
import { readPrivateFile } from '../platform/private-read.ts';
import { isWindowsKeyReader, windowsNodeArgv } from '../platform/windows.ts';

export const WINDOWS_INIT_KEY_FILE = 'init-api-key';
export const WINDOWS_INIT_KEY_NAME = /^init-api-key-[0-9a-f]{12}$/;
const windowsKeyName = new RegExp(WINDOWS_INIT_KEY_NAME.source, 'i');

export function initKeyCommand(file: string): string[] {
  return windowsNodeArgv(fileURLToPath(new URL('../cli.ts', import.meta.url)), ['read-key-file', file]);
}

export function isInitKeyCommand(argv: readonly string[], bridge: boolean): boolean {
  const file = argv[3];
  if (!isWindowsKeyReader(argv, 'read-key-file') || !file || !win32.isAbsolute(file)) return false;
  const name = win32.basename(file);
  if (bridge ? name !== 'bridge-key' || win32.basename(win32.dirname(file)) !== 'free' : !windowsKeyName.test(name)) return false;
  return true;
}

export function readInitKeyCli(home: string, args: readonly string[]): number {
  try {
    const [file] = args;
    if (args.length !== 1 || !file || !isAbsolute(file)) throw new Error();
    const local = relative(resolve(home), file);
    if (!(isWindows ? windowsKeyName : WINDOWS_INIT_KEY_NAME).test(local) && local !== join('free', 'bridge-key')) throw new Error();
    // Resolve the state directory, then reject links that redirect a key elsewhere.
    const root = realpathSync(home);
    const path = join(root, local);
    const key = readPrivateFile(path, 4096, !isWindows).replace(/[\r\n]+$/, '');
    if (!key || /[\s\p{Cc}]/u.test(key)) throw new Error();
    process.stdout.write(key);
    return 0;
  } catch {
    process.stderr.write('无法读取初始化密钥文件。\n');
    return 1;
  }
}
