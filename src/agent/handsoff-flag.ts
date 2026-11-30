import { isWindows } from '../platform/os.ts';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashAgentToken } from './token.ts';
import { DatabaseSync } from 'node:sqlite';
import { recordHandsoff } from '../store/task-handsoff.ts';
import { taskAncestor } from './task-ancestor.ts';
import { approvedSwitch } from './switch-cli.ts';

// Best-effort global diagnostics: no command text, token, file contents or task-page event.
export function logHandsoff(home: string, reason: 'error' | 'protected'): void {
  try { appendFileSync(join(home, 'agent', 'handsoff.log'), JSON.stringify({ at: Date.now(), reason }) + '\n', { mode: 0o600 }); } catch { /* Logging never blocks work. */ }
}

export const handsoffOn = (home: string): boolean => !isWindows && existsSync(join(home, 'agent', 'handsoff-on'));
// Enrollment is stamped when a session is created. Old sessions keep their
// original fast path, even if the daemon is unavailable after the switch flips.
export function markHandsoffSession(home: string, tokenHash: string): void {
  const dir = join(home, 'agent', 'handsoff-sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, tokenHash), '', { mode: 0o600 });
}
export const handsoffSessionOn = (home: string, token: string): boolean => handsoffOn(home)
  && existsSync(join(home, 'agent', 'handsoff-sessions', hashAgentToken(token)));
export function setHandsoff(home: string, on: boolean): void {
  const flag = join(home, 'agent', 'handsoff-on');
  if (!on) { rmSync(flag, { force: true }); return; }
  mkdirSync(join(home, 'agent'), { recursive: true, mode: 0o700 });
  if (!existsSync(flag)) writeFileSync(flag, `${new Date().toISOString()}\n`, { mode: 0o600, flag: 'wx' });
}
export function handsoffCli(args: readonly ['status'], home: string): string;
export function handsoffCli(args: readonly string[], home: string, ancestor?: (home: string) => boolean, approve?: typeof approvedSwitch): string | Promise<string>;
export function handsoffCli(args: readonly string[], home: string, ancestor: (home: string) => boolean = taskAncestor, approve = approvedSwitch): string | Promise<string> {
  if (isWindows) return 'Windows 暂不支持主导不动手模式。';
  if (args.length !== 1 || !['on', 'off', 'status'].includes(args[0]!)) throw new Error('handsoff: 用法 heya handsoff on|off|status');
  if (args[0] !== 'status') {
    if (process.env.HEYA_AGENT_TOKEN !== undefined) return approve(home, 'handsoff', args[0] === 'on').then(() => handsoffCli(['status'], home));
    if (ancestor(home)) throw new Error('handsoff: 任务会话改变总开关需要守卫的老板批准');
    const on = args[0] === 'on';
    if (on !== handsoffOn(home)) {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const db = new DatabaseSync(join(home, 'heya.db'));
      try { setHandsoff(home, on); recordHandsoff(db, 0, on ? 'switch-on' : 'switch-off', '老板批准：terminal'); } finally { db.close(); }
    }
  }
  return handsoffOn(home) ? '主导不动手已打开：仅开启时新建的任务参加；无可用别家时自动自己做。' : '主导不动手已关闭。';
}

export const LEGACY_HANDSOFF_PROMPTS = [
  '\n\n主导只做四件事：弄清要什么、派单、验收、回报。写代码、改成果交给别家。先运行 heya task order --do <做什么> --not <不做什么> --where <文件和现状> --accept <验收命令或证据> --risk low|medium|high，再 heya task pick --order <编号> [--need write,image,shell] [--review] 按分工挑人，拿输出的路径运行 aiw <座位> <目录> <超时> <文件>；派到别的工作区时 pick 带 --dir <派单工作目录绝对路径>，让上次输出附件导出到派单目录。多张可分别开，修改用 --id <编号>。运行后 heya task order --run <编号> --seat <实际座位> --run-id <aiw运行目录>（评审加 --review；成品不在任务目录时加 --dir <成品工作目录绝对路径>），验收后 heya task order --result <编号> pass|fail [哪条没过] [--review]；追加先 pick 回同一执行，两次同条验收失败时按分工顺序换下一个并带原笔记。高风险派单等老板审批。笔记、说明、临时文件可自己写。老板已让你自己做、没有可用的别家可写座位、或最近派单失败且无其他可用别家时自己干，不停下问老板。需要明确接手时运行 heya task self <原因>，总是允许并记录原因。',
  '\n\n主导只做四件事：弄清要什么、派单、验收、回报。写代码、改成果交给别家。先运行 heya task order --do <做什么> --not <不做什么> --where <文件和现状> --accept <验收命令或证据> --risk low|medium|high，再 heya task pick --order <编号> [--need write,image,shell] [--review] 按分工挑人，拿输出的路径运行 aiw <座位> <目录> <超时> <文件>；派到别的工作区时 pick 带 --dir <派单工作目录绝对路径>，让上次输出附件导出到派单目录。多张可分别开，修改用 --id <编号>。运行后 heya task order --run <编号> --seat <实际座位> --run-id <aiw运行目录>（评审加 --review；成品不在任务目录时加 --dir <成品工作目录绝对路径>），验收后 heya task order --result <编号> pass|fail [哪条没过] [--review]；追加先 pick 回同一执行，两次同条验收失败时按分工顺序换下一个并带原笔记。高风险派单等老板审批。笔记、说明、临时文件可自己写。老板已让你自己做、没有可用的别家可写座位、或最近派单失败且无其他可用别家时自己干，不停下问老板。改动小、机械合并、只差几行不算自己做的理由，照样派单。需要明确接手时运行 heya task self <原因>，总是允许并记录原因。',
] as const;

export const HANDSOFF_PROMPT = '\n\n主导弄清需求、派单、验收并回报；代码和成果派给别家，小改、机械合并也照派。先 heya task order，再 heya task pick --order <编号>（跨工作区加 --dir <绝对路径>），用生成的说明派单；派完登记 --run，验收登记 --result，细则见 heya task rules dispatch。高风险派单等审批。老板已让你自己做、没有可用别家，或派单失败且无其他别家时，跑 heya task self <原因> 后直接接手。';
