import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// 派单新流程第一步（docs/design/tasks.md「派单新流程：先只记不拦」）的开关。
// 开关是一个标记文件，在就是开；`heya shadow on|off` 写它，不用重启。关着时这一层什么都不做。
export const shadowFlag = (home: string): string => join(home, 'agent', 'shadow-on');
export function shadowOn(home: string): boolean {
  try { return existsSync(shadowFlag(home)); } catch { return false; }
}
export function setShadow(home: string, on: boolean): void {
  if (!on) { rmSync(shadowFlag(home), { force: true }); return; }
  mkdirSync(join(home, 'agent'), { recursive: true, mode: 0o700 });
  writeFileSync(shadowFlag(home), `${new Date().toISOString()}\n`, { mode: 0o600 });
}
export function shadowSince(home: string): number | undefined {
  try { return statSync(shadowFlag(home)).mtimeMs; } catch { return; }
}

// 这个路径在不在某个 git 工作树里（往上找.git）。钩子进程里用：删仓库里的文件算改仓库，不算删老板的文件。
export function inGitTree(path: string): boolean {
  try {
    for (let dir = path, n = 0; n < 40; n++) {
      if (existsSync(join(dir, '.git'))) return true;
      const up = dirname(dir);
      if (up === dir) return false;
      dir = up;
    }
  } catch { /* 判断不了就当不在。 */ }
  return false;
}

