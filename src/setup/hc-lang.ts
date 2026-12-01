import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// LANG of an installed herdr job (ai.heya.hc), kept when setup rewrites it so the terminal setup runs in
// does not change it (#1429: setup from a zh_CN terminal turned example-mac-a's en_US job into zh_CN). Read with
// plutil (XML or binary): the `LANG=` argument handed to /usr/bin/env, as set, UTF-8 or not (LANG=C stays).
// undefined when there is no job yet, the file is unreadable or has no plain LANG value; the job is then
// rendered as a fresh one (the terminal's UTF-8 locale, else en_US.UTF-8).
export function installedLang(plist: string): string | undefined {
  if (!existsSync(plist)) return undefined;
  const result = spawnSync('/usr/bin/plutil', ['-extract', 'ProgramArguments', 'json', '-o', '-', plist], { encoding: 'utf8' });
  if (result.status !== 0) return undefined;
  let args: unknown;
  try { args = JSON.parse(result.stdout); } catch { return undefined; }
  if (!Array.isArray(args) || args[0] !== '/usr/bin/env') return undefined;
  const lang = args.find((arg): arg is string => typeof arg === 'string' && arg.startsWith('LANG='))?.slice(5);
  return lang && /^[A-Za-z0-9_.@-]{1,64}$/.test(lang) ? lang : undefined;
}
