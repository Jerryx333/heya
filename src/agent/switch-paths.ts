// 用途：只核对已识别修改操作的目标是否命中开关标记。
// 运行：由 shadow-act.ts 调用；测试 test/switch-review.test.ts。
// 依赖：Node 路径工具；不读取脚本或目标文件。
import { AUTOPILOT_DEFAULT_FLAG } from './autopilot-default.ts';
import { homedir } from 'node:os';
import { dirname, matchesGlob, resolve } from 'node:path';

type PathsEnv = { cwd?: string; switchCwd?: string; handsoffHome?: string };
export function expandSwitchPath(path: string, env: PathsEnv): string {
  return path.replace(/^\$(?:HEYA_HOME|\{HEYA_HOME\})(?=\/|$)/, () => env.handsoffHome ?? resolve(homedir(), '.heya'))
    .replace(/^(?:~|\$(?:HOME|\{HOME\}))(?=\/|$)/, () => homedir());
}
export function protectedSwitchPath(path: string, env: PathsEnv, ancestors = false): boolean {
  if (!path) return false;
  const expanded = expandSwitchPath(path, env);
  if (expanded.startsWith('$') || expanded.startsWith('~')) return false;
  const full = resolve(expandSwitchPath(env.cwd ?? env.switchCwd ?? '.', env), expanded);
  const homes = [resolve(homedir(), '.heya'), ...(env.handsoffHome ? [resolve(env.handsoffHome)] : [])];
  return homes.some(home => {
    const dir = resolve(home, 'agent');
    return ['handsoff-on', 'privacy-mask-on', AUTOPILOT_DEFAULT_FLAG, 'handsoff-sessions'].some(name => {
      const marker = resolve(dir, name);
      if (full === marker || matchesGlob(marker, full)) return true;
      // sessions 的任意子路径都是标记；通配符也按具体路径匹配，不截断成父目录。
      if (name === 'handsoff-sessions') {
        const prefix = full.split('/').slice(0, marker.split('/').length).join('/');
        if (matchesGlob(marker, prefix)) return true;
      }
      if (ancestors) for (let parent = dirname(marker); ; parent = dirname(parent)) {
        if (full === parent || matchesGlob(parent, full)) return true;
        if (parent === dirname(parent)) break;
      }
      return false;
    });
  });
}
